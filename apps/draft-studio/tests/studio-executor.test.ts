import { test, expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StudioRepository } from '../lib/studio/repository';
import { StudioEffects } from '../lib/studio/effects';
import { StudioJobs } from '../lib/studio/jobs';
import { StudioExecutor } from '../lib/studio/executor';
import { textDeliveryComplete } from '../lib/studio/execution-completion';
const gate = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
async function fixture() { const home=await mkdtemp(path.join(tmpdir(),'studio-executor-'));const repo=new StudioRepository(path.join(home,'db.sqlite'));return {repo,async close(){repo.close();await rm(home,{recursive:true,force:true});}}; }

test('afterCommit respects nested rollback, outer rollback and committed error isolation',async()=>{
 const f=await fixture();try{
  const calls:string[]=[];
  f.repo.transaction(()=>{
   f.repo.afterCommit(()=>calls.push('outer'));
   try{f.repo.transaction(()=>{f.repo.afterCommit(()=>calls.push('rolled back'));throw Error('rollback');});}catch{}
   f.repo.transaction(()=>f.repo.afterCommit(()=>calls.push('inner')));expect(calls).toEqual([]);
  });expect(calls).toEqual(['outer','inner']);
  expect(()=>f.repo.transaction(()=>{f.repo.put('test','x',{},0);f.repo.afterCommit(()=>calls.push('never'));throw Error('rollback');})).toThrow();
  expect(f.repo.get('test','x')).toBeUndefined();expect(calls).toHaveLength(2);
  f.repo.transaction(()=>{f.repo.put('test','saved',{},0);f.repo.afterCommit(()=>{throw Error('wake failed');});});
  expect(f.repo.get('test','saved')).toBeDefined();expect(f.repo.postCommitErrors).toHaveLength(1);
 }finally{await f.close();}
});

test('effect generation fencing keeps replacements and synchronous slot reservations prevent overlap',async()=>{
 const f=await fixture(),q=new StudioEffects(f.repo),started=gate(),release=gate();const seen:number[]=[];let running=0,max=0;
 try{
  q.handle<{n:number}>('notice',async({n})=>{running++;max=Math.max(max,running);seen.push(n);if(n===1){started.resolve();await release.promise;}running--;},2);
  q.enqueue('notice','same',{n:1});await started.promise;
  q.enqueue('notice','same',{n:2});q.enqueue('notice','other',{n:3});release.resolve();await q.idle();
  expect(seen.filter(n=>n===2)).toHaveLength(1);expect(max).toBeLessThanOrEqual(2);expect(f.repo.db.prepare('SELECT * FROM studio_effects').all()).toEqual([]);
  expect(()=>f.repo.transaction(()=>{q.enqueue('notice','rollback',{n:9});throw Error('rollback');})).toThrow();await q.idle();expect(seen).not.toContain(9);
 }finally{release.resolve();await q.close();await f.close();}
});

test('failed notifications back off durably and restart retries notification without rerunning work',async()=>{
 const f=await fixture();let now=1000,q=new StudioEffects(f.repo,()=>now),calls=0;
 try{
  q.handle('notice',async()=>{calls++;throw Error('unavailable');});q.enqueue('notice','one',{});await q.idle();await q.idle();expect(calls).toBe(1);
  const row=f.repo.db.prepare('SELECT attempts,due,error FROM studio_effects').get() as {attempts:number;due:number;error:string};expect(row.attempts).toBe(1);expect(row.due).toBe(3000);expect(row.error).not.toContain('unavailable');
  await q.close();now=3000;q=new StudioEffects(f.repo,()=>now);q.handle('notice',async()=>{calls++;});await q.idle();expect(calls).toBe(2);expect(f.repo.db.prepare('SELECT * FROM studio_effects').all()).toEqual([]);
 }finally{await q.close();await f.close();}
});

test('job waits wake on committed terminal events and abort without polling the database',async()=>{
 const f=await fixture(),jobs=new StudioJobs(f.repo),release=gate();
 try{
  jobs.register('local',async()=>{await release.promise;return 'done';});const job=jobs.submit({kind:'local',ownerType:'project',ownerId:'p',input:{},config:{}},'one');
  const original=jobs.read.bind(jobs);let reads=0;jobs.read=(id:string)=>{reads++;return original(id);};
  const waiting=jobs.wait(job.id,2000);await new Promise(r=>setTimeout(r,250));const before=reads;await new Promise(r=>setTimeout(r,250));expect(reads).toBe(before);
  const abort=new AbortController(),cancelled=jobs.wait(job.id,2000,abort.signal);abort.abort();expect((await cancelled).data.state).toBe('running');
  release.resolve();expect((await waiting).data.state).toBe('succeeded');expect((await jobs.wait(job.id,0)).data.state).toBe('succeeded');
 }finally{release.resolve();await jobs.close();await f.close();}
});

test('executor serializes each session, deduplicates admission and allows independent sessions',async()=>{
 const e=new StudioExecutor(),release=gate(),started=gate(),seen:string[]=[];
 try{
  const first=e.run('a','s',async()=>{seen.push('a');started.resolve();await release.promise;});expect(e.run('a','s',async()=>{throw Error('duplicate');})).toBe(first);
  await started.promise;const second=e.run('b','s',async()=>{seen.push('b');});await e.run('c','other',async()=>{seen.push('c');});expect(seen).toEqual(['a','c']);release.resolve();await second;expect(seen).toEqual(['a','c','b']);
 }finally{release.resolve();await e.close();}
});

test('delivery completion requires exact turn, current intent and complete text selection',async()=>{
 const f=await fixture();try{
  const c=f.repo.conversation('project','p');f.repo.put('project','p',{status:'delivered'},0);
  const intent=f.repo.put('intent','i',{conversation:c,source:'user',text:'不要图片，生成视频'},0);
  f.repo.append(c.id,'harness.event',{type:'tool/call',data:{turn:1,step:0,callId:'call',name:'mcp__draft_studio__delivery_save'}});
  f.repo.append(c.id,'harness.event',{type:'tool/result',data:{turn:1,step:0,message:{toolCallId:'call',isError:false}}});
  expect(textDeliveryComplete(f.repo,c,1,0)).toBe(false);
  f.repo.put('intent','i',{...intent.data,text:'本地纯文字交付'},intent.revision);expect(textDeliveryComplete(f.repo,c,1,0)).toBe(true);expect(textDeliveryComplete(f.repo,c,2,0)).toBe(false);
  f.repo.put('generation_request','old',{sessionId:c.sessionId,selection:{outputs:['title','text'],channels:['article']}},0);
  f.repo.put('generation_request','i',{selection:{outputs:['text','video_portrait'],channels:['article']}},0);expect(textDeliveryComplete(f.repo,c,1,0)).toBe(false);
 }finally{await f.close();}
});

test('completed initial edition ends only its own goal after text review stops, never on the first unaudited save',async()=>{
 const f=await fixture();try{
  const c=f.repo.conversation('project','p');f.repo.put('project','p',{status:'draft',contentHash:'hash'},0);
  f.repo.put('intent','current',{conversation:c,source:'user',text:'生成初版'},0);
  const d=f.repo.put('delivery','edition',{projectId:'p',status:'draft',contentRevision:1,contentHash:'hash',intentId:'current',missingOutputs:[]},0);
  f.repo.append(c.id,'harness.event',{type:'tool/call',data:{turn:1,step:0,callId:'call',name:'mcp__draft_studio__delivery_save'}});
  f.repo.append(c.id,'harness.event',{type:'tool/result',data:{turn:1,step:0,message:{toolCallId:'call',isError:false}}});
  expect(textDeliveryComplete(f.repo,c,1,0)).toBe(false);
  f.repo.put('quality_cycle','p',{status:'stopped'},0);expect(textDeliveryComplete(f.repo,c,1,0)).toBe(true);
  f.repo.put('delivery','edition',{...d.data,missingOutputs:['视频']},d.revision);expect(textDeliveryComplete(f.repo,c,1,0)).toBe(false);
 }finally{await f.close();}
});

test('complete media edition ends its exact generation goal; missing outputs or another intent cannot',async()=>{
 const f=await fixture();try{
  const c=f.repo.conversation('project','p');f.repo.put('project','p',{status:'draft',contentHash:'hash'},0);
  f.repo.put('intent','i',{conversation:c,source:'user',text:'portrait video'},0);
  f.repo.put('generation_request','i',{selection:{outputs:['topics','video_portrait'],channels:['article']}},0);
  let d=f.repo.put('delivery','edition',{projectId:'p',status:'delivered',contentRevision:1,contentHash:'hash',intentId:'i',missingOutputs:[] as string[]},0);
  f.repo.append(c.id,'harness.event',{type:'tool/call',data:{turn:1,step:0,callId:'call',name:'mcp__draft_studio__delivery_save'}});
  f.repo.append(c.id,'harness.event',{type:'tool/result',data:{turn:1,step:0,message:{toolCallId:'call',isError:false}}});
  expect(textDeliveryComplete(f.repo,c,1,0)).toBe(true);
  d=f.repo.put('delivery','edition',{...d.data,missingOutputs:['竖版视频']},d.revision);expect(textDeliveryComplete(f.repo,c,1,0)).toBe(false);
  f.repo.put('delivery','edition',{...d.data,missingOutputs:[],intentId:'old'},d.revision);expect(textDeliveryComplete(f.repo,c,1,0)).toBe(false);
 }finally{await f.close();}
});

test('recovery working set keeps queued inputs but reconciles accepted history once per live session',async()=>{
 const f=await fixture();try{
  const c=f.repo.conversation('project','p'),archived=f.repo.conversation('project','archived');
  for(let n=0;n<120;n++)f.repo.put('intent',`i-${n}`,{conversation:c,state:'accepted',source:'user'},0);
  f.repo.put('intent','queued',{conversation:c,state:'queued'},0);f.repo.put('intent','dispatch',{conversation:c,state:'dispatching'},0);
  f.repo.put('intent','archived',{conversation:archived,state:'accepted'},0);f.repo.put('conversation_archive',archived.id,{},0);
  const rows=f.repo.recoveryIntents<{state:string}>();expect(rows).toHaveLength(3);expect(rows.filter(r=>r.data.state==='accepted')).toHaveLength(1);
 }finally{await f.close();}
});

test('native input authorization is rechecked after asynchronous session restoration',async()=>{
 const {StudioRuntime}=await import('../lib/studio/runtime');
 const {LlmAdapter}=await import('@deepseek-ai/dsh-llm');
 class NoCalls extends LlmAdapter { calls=0;async *stream():AsyncIterable<any>{this.calls++;yield{type:'finish',reason:{kind:'stop'}};} }
 const f=await fixture(),adapter=new NoCalls(),runtime=await StudioRuntime.create({home:path.dirname(f.repo.db.location()!),repository:f.repo,adapter,provider:'test',model:'test',skillRoots:[]});
 try{
  const c=f.repo.conversation('project','p'),release=gate(),started=gate(),get=runtime.get.bind(runtime);let authorized=true;
  runtime.get=async(chat)=>{started.resolve();await release.promise;return get(chat);};
  const pending=runtime.prompt(c,'must not be sent',undefined,'chat',()=>authorized);await started.promise;authorized=false;release.resolve();
  await expect(pending).rejects.toThrow('未重新投递');expect(adapter.calls).toBe(0);
  expect(f.repo.events(c.id).some(e=>e.kind==='harness.event'&&(e.data as any).type==='user/message')).toBe(false);
 }finally{await runtime.close();await f.close();}
});

test('review exhaustion leaves a goal able to continue media and yield on its real pending job',async()=>{
 const {StudioRuntime}=await import('../lib/studio/runtime');
 const {LlmAdapter,ToolCallId}=await import('@deepseek-ai/dsh-llm');
 const {StudioExecutionBudget}=await import('../lib/studio/execution-budget');
 class Exhausted extends LlmAdapter {
  calls=0;async *stream():AsyncIterable<any>{this.calls++;yield{type:'block-start',index:0,blockType:'tool-call'};yield{type:'block-end',index:0,block:{type:'tool-call',id:ToolCallId(`review-${this.calls}`),name:this.calls===1?'review_again':'media_wait',arguments:'{}'}};yield{type:'finish',reason:{kind:'tool-calls'}};}
 }
 const f=await fixture(),adapter=new Exhausted(),runtime=await StudioRuntime.create({home:path.dirname(f.repo.db.location()!),repository:f.repo,adapter,provider:'test',model:'test',skillRoots:[]});
 try{
  runtime.ctx.tools.register({name:'review_again',description:'fixture',parameters:{type:'object'},output:{schema:{},render:()=>[]},async execute(){throw Error('QUALITY_CYCLE_STOPPED: no improvement');}});
  const c=f.repo.conversation('project','p');new StudioExecutionBudget(f.repo).start(c);
  runtime.ctx.tools.register({name:'media_wait',description:'fixture pending media',parameters:{type:'object'},output:{schema:{},render:()=>[]},async execute(){await runtime.waitForJob(c);return{};}});
  await runtime.prompt(c,'create',undefined,'goal');await(await runtime.get(c)).agent.whenIdle();
  expect(adapter.calls).toBe(2);expect(new StudioExecutionBudget(f.repo).status(c)?.reason).not.toBe('quality_stopped');
  expect(runtime.ctx.goals.get((await runtime.get(c)).agent)?.phase).not.toBe('complete');
 }finally{await runtime.close();await f.close();}
});


test('a generic video request cannot finish on a text-only initial edition',async()=>{
 const f=await fixture();try{const c=f.repo.conversation('project','p');f.repo.put('project','p',{status:'draft',contentHash:'hash'},0);f.repo.put('intent','i',{conversation:c,source:'user',text:'制作竖版视频'},0);f.repo.put('quality_cycle','p',{status:'stopped'},0);f.repo.put('delivery','d',{projectId:'p',status:'draft',contentRevision:1,contentHash:'hash',intentId:'i',missingOutputs:[]},0);f.repo.append(c.id,'harness.event',{type:'tool/call',data:{turn:1,step:0,callId:'call',name:'mcp__draft_studio__delivery_save'}});f.repo.append(c.id,'harness.event',{type:'tool/result',data:{turn:1,step:0,message:{toolCallId:'call',isError:false}}});expect(textDeliveryComplete(f.repo,c,1,0)).toBe(false);f.repo.put('composition','p',{stale:false,contentRevision:1,value:{videos:{landscape:{assetId:'v'}}}},0);expect(textDeliveryComplete(f.repo,c,1,0)).toBe(false);f.repo.put('composition','p',{stale:false,contentRevision:1,value:{videos:{portrait:{assetId:'v'}}}},1);expect(textDeliveryComplete(f.repo,c,1,0)).toBe(true);}finally{await f.close();}
});
