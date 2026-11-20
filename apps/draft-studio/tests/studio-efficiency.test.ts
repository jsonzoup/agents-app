import {seedEditorial,narrative,observations} from "./fixtures/editorial";
import {test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {StudioRepository} from '../lib/studio/repository';
import {StudioExecutionBudget} from '../lib/studio/execution-budget';
import {StudioService} from '../lib/studio/service';
import {StudioRuntime} from '../lib/studio/runtime';
import {LlmAdapter,ToolCallId,type GenerateOptions,type StreamChunk} from '@deepseek-ai/dsh-llm';
import {digest} from '../lib/studio/domain';
import {modelToolResult} from '../lib/studio/tool-receipts';

test('different corrected arguments do not exhaust task on the same validation code', async () => {
 const home=await mkdtemp(path.join(tmpdir(),'studio-corrected-args-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try {
  const c=repo.conversation('project','p'),budget=new StudioExecutionBudget(repo);budget.start(c);
  for(let n=0;n<4;n++)budget.failure(c,'composition_save','COMPOSITION_ASSET_INVALID: read available assets',true,`step-${n}`,`input-${n}`);
  expect(budget.status(c)?.reason).toBeUndefined();
  budget.failure(c,'composition_save','COMPOSITION_ASSET_INVALID: read available assets',true,'step-5','input-3');
  budget.failure(c,'composition_save','COMPOSITION_ASSET_INVALID: read available assets',true,'step-6','input-3');
  expect(budget.status(c)?.reason).toBe('tool_loop');
 } finally {repo.close();await rm(home,{recursive:true,force:true});}
});

test('write receipts avoid echoing scene code and complete result remains authoritative',()=>{
 const original={id:'p',revision:5,data:{sceneCode:'x'.repeat(100000),contentRevision:3,stale:false}};
 const receipt=modelToolResult('scene_save',original);expect(JSON.stringify(receipt).length).toBeLessThan(500);expect(original.data.sceneCode.length).toBe(100000);
});

test('research receipts send exact paragraphs once and bound discovery without discarding stored results',()=>{
 const original={id:'d:1',revision:1,data:{text:'准确原句。',paragraphs:[{id:'p1',text:'准确原句。',page:2}]},selection:{partial:false}};
 for(const name of ['web_read','document_read','document_archive']){
  const receipt=modelToolResult(name,original) as any;
  expect(receipt.data.text).toBeUndefined();expect(receipt.data.paragraphs).toEqual(original.data.paragraphs);expect(receipt.selection).toEqual(original.selection);
 }
 expect(original.data.text).toBe('准确原句。');
 const gate={accepted:false,issues:['仍有证据缺口，需要继续研究。']};
 expect((modelToolResult('research_save',{id:'b',revision:1,data:{status:'accepted',supports:['large']},deterministicGate:gate}) as any).deterministicGate).toEqual(gate);
 const candidates={total:30,items:Array.from({length:30},(_,n)=>({id:`c${n}`,revision:1,data:{title:`标题${n}`,url:`https://example.com/${n}`,sourceId:'s',status:'pending',discoveredFrom:'large'.repeat(500)}}))};
 expect((modelToolResult('source_discover',candidates) as any).items).toHaveLength(8);expect(candidates.items).toHaveLength(30);
 expect(JSON.stringify(modelToolResult('source_discover',candidates))).not.toContain('discoveredFrom');
});

test('time-first guidance uses elapsed time; cumulative usage and request counts cannot interrupt productive work',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-budget-guidance-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try{
  const c=repo.conversation('research','r'),b=new StudioExecutionBudget(repo);b.start(c);
  expect(b.guidance(c)).not.toContain('现在进入交付收尾'); const stableGuidance=b.guidance(c);
  const entry=repo.get('execution_budget',c.id)!;repo.put('execution_budget',c.id,{...entry.data,reservedTokens:340000,requests:20},entry.revision);
  expect(b.guidance(c)).not.toContain('现在进入交付收尾');expect(b.guidance(c)).toContain('仅统计');expect(b.guidance(c)).toBe(stableGuidance);
  const last=repo.get('execution_budget',c.id)!;repo.put('execution_budget',c.id,{...last.data,requests:45},last.revision);
  expect(b.reserve(c,2000000,8192)).toBeDefined();expect(b.status(c)?.reason).toBeUndefined();
  const timed=repo.get('execution_budget',c.id)!;repo.put('execution_budget',c.id,{...timed.data,softDeadline:new Date(Date.now()-1).toISOString()},timed.revision);
  expect(b.guidance(c)).toContain('现在进入交付收尾');
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test('legacy one-session schema migrates preserving identities, events, foreign keys and selected chat across reopen',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-session-migrate-')),file=path.join(home,'db.sqlite');
 let raw=new DatabaseSync(file);raw.exec(`CREATE TABLE studio_conversations(id TEXT PRIMARY KEY,owner_type TEXT NOT NULL,owner_id TEXT NOT NULL,session_id TEXT NOT NULL UNIQUE,state TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(owner_type,owner_id));INSERT INTO studio_conversations VALUES('old','project','p','draft-old','ready','2026-01-01');`);raw.close();
 let repo=new StudioRepository(file);
 try{
  const original=repo.conversation('project','p');expect(original.sessionId).toBe('draft-old');repo.append(original.id,'fixture',{retained:true});
  const next=repo.newConversation('project','p');expect(next.sessionId).not.toBe(original.sessionId);
  expect(()=>repo.selectConversation('project','other',next.id)).toThrow('不属于');
  expect(repo.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  repo.close();repo=new StudioRepository(file);
  expect(repo.conversation('project','p').id).toBe(next.id);expect(repo.events(original.id)).toHaveLength(1);
  repo.put('conversation_archive',original.id,{archivedAt:new Date().toISOString()},0);
  expect(()=>repo.selectConversation('project','p',original.id)).toThrow('归档');
  repo.append(next.id,'harness.status',{status:'running'});repo.acquire('studio-host','test');
  repo.newConversation('project','p');expect(repo.executionStatus('project','p')).toBe('running');
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test('time, reservation and identical tool-failure budgets persist, reject calls and never roll back exhaustion',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-budgets-')),file=path.join(home,'db.sqlite');let repo=new StudioRepository(file);
 try{
  const c=repo.conversation('project','p');let budget=new StudioExecutionBudget(repo);budget.start(c);
  const r=budget.reserve(c,100,50);budget.record(c,r,{inputTokens:20,outputTokens:5,cacheReadTokens:10});
  expect(budget.status(c)?.reservedTokens).toBe(35);expect(budget.status(c)?.inputTokens).toBe(30);
  const deadline=budget.status(c)!.deadline;repo.close();repo=new StudioRepository(file);budget=new StudioExecutionBudget(repo);
  expect(budget.start(c).data.deadline).toBe(deadline);
  expect(budget.reserve(c,2000000,1)).toBeDefined();expect(budget.status(c)?.reason).toBeUndefined();
  budget.settle(c,'finished');budget.start(c);
  for(let n=0;n<3;n++)budget.failure(c,'scene_save',{error:'SCENE_NOT_SAVED'},true);
  expect(budget.status(c)?.reason).toBe('tool_loop');expect(()=>budget.reserve(c,1,1)).toThrow('三轮模型决策');
  budget.settle(c,'tool_loop');budget.start(c,Date.now()-31*60000);
  expect(()=>budget.reserve(c,1,1)).toThrow('30分钟');expect(budget.status(c)?.reason).toBe('time_limit');
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

class MeteredAdapter extends LlmAdapter{
 calls=0;
 async *stream(_options:GenerateOptions):AsyncIterable<StreamChunk>{this.calls++;yield{type:'block-start',index:0,blockType:'text'};yield{type:'block-end',index:0,block:{type:'text',text:'完成'}};yield{type:'usage',usage:{inputTokens:17,outputTokens:3}};yield{type:'finish',reason:{kind:'stop'}};}
}
test('real Harness request seam meters usage, stops exhausted calls and does not carry old chat into new session',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-budget-native-')),repo=new StudioRepository(path.join(home,'db.sqlite')),adapter=new MeteredAdapter();
 const runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'test',model:'test',skillRoots:[]});
 try{
  const c=repo.conversation('project','p'),budget=new StudioExecutionBudget(repo);budget.start(c);
  await runtime.prompt(c,'old secret context');await(await runtime.get(c)).agent.whenIdle();
  expect(adapter.calls).toBe(1);expect(budget.status(c)?.inputTokens).toBe(17);expect(budget.status(c)?.outputTokens).toBe(3);
  const next=repo.newConversation('project','p');budget.start(next);expect((await runtime.get(next)).agent.session.snapshotEvents().some(event=>event.type==='user/message')).toBe(false);
  const b=repo.get('execution_budget',next.id)!;repo.put('execution_budget',next.id,{...b.data,maxTokens:1},b.revision);
  await runtime.prompt(next,'new request');await(await runtime.get(next)).agent.whenIdle();expect(adapter.calls).toBe(2);
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('new/archived article chats retain assets; deadline cancels jobs and archived tools cannot mutate',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-chats-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project,conversation}=service.createProject('preserve','article','p');repo.append(conversation.id,'fixture',{kept:true});
  const asset=await service.artifacts.save({ownerType:'project',ownerId:project.id,bytes:Buffer.from('kept'),extension:'txt',mime:'text/plain',role:'attachment',title:'kept',sourceRevision:1});
  const next=await service.newProjectConversation(project.id,true,conversation.id);
  expect(repo.events(next.id)).toEqual([]);expect(repo.events(conversation.id)).toHaveLength(1);expect((await service.artifacts.read(asset.id)).bytes.toString()).toBe('kept');
  expect(()=>service.accept(conversation,'no','blocked')).toThrow('归档');
  const budget=new StudioExecutionBudget(repo);budget.start(next,Date.now()-31*60000);
  const job=service.jobs.enqueue({kind:'not-executed',ownerType:'project',ownerId:project.id,conversationId:next.id,input:{},config:{}});
  await service.checkResearchDeadlines();expect(budget.status(next)?.status).toBe('settled');expect(service.jobs.read(job.id).data.state).toBe('cancelled');
  expect(repo.get('project',project.id)?.data.title).toBe('preserve');
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('deadline polling ignores historical request quotas and stops only at the wall-clock deadline',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-last-request-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {conversation}=service.createProject('last authorized request','article','last');
  const budget=new StudioExecutionBudget(repo);budget.start(conversation);
  const entry=repo.get('execution_budget',conversation.id)!;
  repo.put('execution_budget',conversation.id,{...entry.data,maxRequests:1},entry.revision);
  const reservation=budget.reserve(conversation,10,10);await service.checkResearchDeadlines();
  expect(budget.status(conversation)?.status).toBe('active');expect(repo.events(conversation.id).some(x=>x.kind==='input.error')).toBe(false);
  budget.record(conversation,reservation,{inputTokens:10,outputTokens:3});
  expect(budget.reserve(conversation,10,10)).toBeDefined();
  const active=repo.get('execution_budget',conversation.id)!;repo.put('execution_budget',conversation.id,{...active.data,deadline:new Date(Date.now()-1).toISOString()},active.revision);
  await service.checkResearchDeadlines();expect(budget.status(conversation)?.status).toBe('settled');expect(budget.status(conversation)?.reason).toBe('time_limit');
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('same narration with different keys and unchanged scenes reuse audio; changed narration invalidates only affected scene',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-voice-reuse-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo),signal=new AbortController().signal;
 try{
  await service.settings.save({tts:{apiKey:'fixture',url:'http://127.0.0.1:1/tts',model:'fixture'}});
  const {project,conversation}=service.createProject('voice','article','p'),tools=service.tools(conversation);
  seedEditorial(service,project.id);
  const section=await tools.video_script_save.execute({value:narrative([{id:'a',narration:'same text'},{id:'b',narration:'before'}]),expectedRevision:0,expectedContentRevision:1,idempotencyKey:'script'},signal) as {revision:number};
  const ids=[] as string[];
  for(const role of ['narration','word_timestamps','subtitles']){
   const a=await service.artifacts.save({ownerType:'project',ownerId:project.id,bytes:Buffer.from(role),extension:'txt',mime:'text/plain',role,title:role,sourceRevision:1});ids.push(a.id);
   repo.put('media_provenance',`voice:${a.id}`,{sceneId:'a',narrationHash:digest('same text')},0);
  }
  const config=service.settings.describe(await service.settings.bindSession(conversation.sessionId));
  const prior=repo.put('job','prior',{kind:'voice_generate',ownerType:'project',ownerId:project.id,conversationId:conversation.id,state:'succeeded',input:{sceneId:'a',narration:'same text',voice:'fixture',rate:1,contentRevision:1},config,result:{audioAssetId:ids[0],timestampAssetId:ids[1],subtitleAssetId:ids[2]}},0);
  await tools.video_script_save.execute({value:narrative([{id:'a',narration:'same text'},{id:'b',narration:'after'}]),expectedRevision:section.revision,expectedContentRevision:1,idempotencyKey:'changed-b'},signal);
  const reused=await (service as any).buildTools(conversation).voice_generate_submit.execute({sceneId:'a',narration:'same text',voice:'fixture',rate:1,expectedRevision:1,idempotencyKey:'brand-new-key'},signal) as {id:string;reused:boolean};
  expect(reused.id).toBe(prior.id);expect(reused.reused).toBe(true);expect(repo.list('job').total).toBe(1);expect(ids.every(id=>!repo.get('asset',id)?.data.stale)).toBe(true);
  const script=repo.get('video_script',project.id)!;await tools.video_script_save.execute({value:narrative([{id:'a',narration:'new text'},{id:'b',narration:'after'}]),expectedRevision:script.revision,expectedContentRevision:1,idempotencyKey:'changed-a'},signal);
  expect(ids.every(id=>repo.get('asset',id)?.data.stale)).toBe(true);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('native repeated tool failures stop at the committed boundary instead of another paid step',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-native-loop-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 class Loop extends LlmAdapter{calls=0;async *stream(_options:GenerateOptions):AsyncIterable<StreamChunk>{this.calls++;yield{type:'block-start',index:0,blockType:'tool-call'};yield{type:'block-end',index:0,block:{type:'tool-call',id:ToolCallId(`fail-${this.calls}`),name:'fixture_save',arguments:'{}'}};yield{type:'finish',reason:{kind:'tool-calls'}};}}
 const adapter=new Loop(),runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'test',model:'test',skillRoots:[],setup:async ctx=>{ctx.tools.register({name:'fixture_save',description:'fixture failure',parameters:{type:'object',properties:{}},output:{schema:{type:'object'},render:()=>[]},execute:async()=>{throw new Error('SCENE_NOT_SAVED');}});}});
 try{const c=repo.conversation('project','p'),budget=new StudioExecutionBudget(repo);budget.start(c);await runtime.prompt(c,'save');await(await runtime.get(c)).agent.whenIdle();expect(adapter.calls).toBe(3);expect(budget.status(c)?.reason).toBe('tool_loop');expect(repo.events(c.id).filter(e=>e.kind==='harness.event'&&(e.data as any).type==='tool/result')).toHaveLength(3);}
 finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('native batch failures allow a repair decision and do not cancel already running media',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-native-batch-repair-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 let repaired=false,completed=0;
 class Batch extends LlmAdapter{
  calls=0;
  async *stream(_options:GenerateOptions):AsyncIterable<StreamChunk>{
   this.calls++;
   const names=this.calls===1?Array(8).fill('fixture_image'):this.calls===2?['fixture_repair']:this.calls===3?Array(8).fill('fixture_image'):[];
   for(const [index,name]of names.entries()){yield{type:'block-start',index,blockType:'tool-call'};yield{type:'block-end',index,block:{type:'tool-call',id:ToolCallId(`batch-${this.calls}-${index}`),name,arguments:'{}'}};}
   yield{type:'finish',reason:{kind:names.length?'tool-calls':'stop'}};
  }
 }
 const adapter=new Batch(),runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'test',model:'test',skillRoots:[],setup:async ctx=>{
  ctx.tools.register({name:'fixture_image',description:'image preflight',parameters:{type:'object',properties:{}},output:{schema:{type:'object'},render:()=>[]},execute:async()=>{if(!repaired)throw new Error('VISUAL_SPEC_STALE: update spec first');completed++;return{};}});
  ctx.tools.register({name:'fixture_repair',description:'repair spec',parameters:{type:'object',properties:{}},output:{schema:{type:'object'},render:()=>[]},execute:async()=>{repaired=true;return{};}});
 }});
 try{
  const c=repo.conversation('project','p'),budget=new StudioExecutionBudget(repo);budget.start(c);
  repo.put('job','existing-media',{kind:'image_generate',ownerType:'project',ownerId:'p',conversationId:c.id,state:'running',submission:'submitted',remoteId:'existing'},0);
  await runtime.prompt(c,'make images');await(await runtime.get(c)).agent.whenIdle();
  expect(adapter.calls).toBe(4);expect(completed).toBe(8);expect(budget.status(c)?.reason).toBeUndefined();expect(repo.get('job','existing-media')?.data.state).toBe('running');
  const failures=repo.events(c.id).filter(e=>e.kind==='harness.event'&&(e.data as any).type==='tool/result'&&(e.data as any).data.message.isError);
  expect(failures).toHaveLength(8);
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('batch failure count survives restart, counts model decisions, retains root error and reports real stop reason',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-batch-counter-')),file=path.join(home,'db.sqlite');let repo=new StudioRepository(file);
 try{
  const c=repo.conversation('project','p');let budget=new StudioExecutionBudget(repo);budget.start(c);
  for(let n=0;n<8;n++)budget.failure(c,'image_generate_submit','VISUAL_SPEC_STALE: update spec',true,'step-1');
  expect(budget.status(c)?.reason).toBeUndefined();expect(repo.get('execution_failures',`${c.id}:image_generate_submit`)?.data.count).toBe(1);
  repo.close();repo=new StudioRepository(file);budget=new StudioExecutionBudget(repo);
  budget.failure(c,'image_generate_submit','VISUAL_SPEC_STALE: update spec',true,'step-2');expect(budget.status(c)?.reason).toBeUndefined();
  budget.failure(c,'image_generate_submit','VISUAL_SPEC_STALE: update spec',true,'step-3');expect(budget.status(c)?.reason).toBe('tool_loop');
  budget.failure(c,'image_generate_submit','EXECUTION_BUDGET_LIMIT: stopped',true,'step-3');
  expect(repo.get('execution_failures',`${c.id}:image_generate_submit`)?.data.signature).toBe('VISUAL_SPEC_STALE');
  expect(budget.stopMessage(c)).not.toContain('30分钟');
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test('a batch of completed media jobs wakes its original conversation once with all result IDs',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-media-batch-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo),notices:string[]=[];
 service.submit=async(_c,text)=>{notices.push(text);return {} as never;};
 try{
  const {project,conversation}=service.createProject('batch','article','p');
  let done!:()=>void;const barrier=new Promise<void>(resolve=>{done=resolve;});
  const first=service.jobs.enqueue({kind:'voice_generate',ownerType:'project',ownerId:project.id,conversationId:conversation.id,input:{},config:{}});
  const second=service.jobs.enqueue({kind:'voice_generate',ownerType:'project',ownerId:project.id,conversationId:conversation.id,input:{},config:{}});
  service.jobs.register('voice_generate',async()=>{await barrier;return {audioAssetId:'actual-audio-id',timestampAssetId:'actual-timestamps-id'};});
  await new Promise(resolve=>setTimeout(resolve,50));done();
  await service.jobs.wait(first.id,2000);await service.jobs.wait(second.id,2000);await service.jobs.deliver();
  expect(notices).toHaveLength(1);expect(notices[0]).toContain(first.id);expect(notices[0]).toContain(second.id);
  expect(notices[0]).toContain('actual-audio-id');expect(notices[0]).toContain('actual-timestamps-id');
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});


test('article patches are atomic, versioned, idempotent and preserve exact untouched text',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-patch-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo),signal=new AbortController().signal;
 try{
  const {project,conversation}=service.createProject('patch','article','p');const original=service.saveArticle(project.id,'标题','第一段保留。\n\n非必要细节删除。\n\n结论旧句。',1);
  const tool=service.tools(conversation).article_patch,args={edits:[{find:'非必要细节删除。\n\n',replace:''},{find:'结论旧句。',replace:'结论新句。'}],expectedRevision:original.revision,idempotencyKey:'patch'};
  const saved=await tool.execute(args,signal) as any;expect(saved.data.body).toBe('第一段保留。\n\n结论新句。');expect((await tool.execute(args,signal) as any).revision).toBe(saved.revision);
  await expect(tool.execute({...args,idempotencyKey:'stale'},signal)).rejects.toThrow('已更新');
  await expect(tool.execute({...args,expectedRevision:saved.revision,idempotencyKey:'overlap',edits:[{find:'第一段保留。',replace:'a'},{find:'保留',replace:'b'}]},signal)).rejects.toThrow('重叠');
  expect(repo.get('project',project.id)!.revision).toBe(saved.revision);
  expect((modelToolResult('article_patch',saved) as any).data).toBeUndefined();expect((modelToolResult('article_patch',saved) as any).paragraphIndex).toHaveLength(2);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('expired execution reaches native turn error with its real code and never sends a model request',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-native-deadline-code-')),repo=new StudioRepository(path.join(home,'db.sqlite')),adapter=new MeteredAdapter();
 const runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'test',model:'test',skillRoots:[]});
 try{
  const c=repo.conversation('project','p');new StudioExecutionBudget(repo).start(c,Date.now()-31*60000);
  await runtime.prompt(c,'continue');await(await runtime.get(c)).agent.whenIdle();
  const end=repo.events(c.id).findLast(e=>e.kind==='harness.event'&&(e.data as any).type==='turn/end')?.data as any;
  expect(end.data.reason.error.code).toBe('EXECUTION_BUDGET_LIMIT');expect(end.data.reason.error.message).toContain('30分钟');expect(adapter.calls).toBe(0);
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('stale visual preflight can be corrected before media submission without charging failed batch attempts',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-stale-media-repair-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project,conversation}=service.createProject('fixture','article','visual-repair'),tools=service.tools(conversation),signal=new AbortController().signal;
  await service.settings.save({image:{model:'gpt-image-2',url:'http://127.0.0.1:1/v1/images/generations',apiKey:'isolated-fixture'}});
  await tools.visual_spec_save.execute({value:{purpose:'解释当前流程',style:'simple',bounds:[]},expectedRevision:0,expectedContentRevision:1,idempotencyKey:'visual-first'},signal);
  const saved=service.saveArticle(project.id,'changed','updated body',1),visual=repo.get('visual_spec',project.id)!;
  seedEditorial(service,project.id);
  const input={prompt:'a card',role:'illustration',size:'1024x1536',format:'cards',expectedRevision:saved.revision,idempotencyKey:'card'};
  await expect((service as any).buildTools(conversation).image_generate_submit.execute(input,signal)).rejects.toThrow(`expectedRevision=${visual.revision}`);
  expect(repo.list('job').total).toBe(0);
  await tools.visual_spec_save.execute({value:{purpose:'解释当前流程',style:'simple, verified against edited body',bounds:[]},expectedRevision:visual.revision,expectedContentRevision:saved.revision,idempotencyKey:'visual-repair'},signal);
  let submitted:any;service.jobs.submit=((job:any)=>{submitted=job;return{id:'accepted'};}) as any;
  expect((await (service as any).buildTools(conversation).image_generate_submit.execute(input,signal) as any).id).toBe('accepted');
  expect(submitted.input.contentRevision).toBe(saved.revision);expect(submitted.input.visualRevision).toBe(repo.get('visual_spec',project.id)!.revision);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('late usage from a previous admission cannot charge the next task',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-budget-fence-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try{const c=repo.conversation('project','p'),b=new StudioExecutionBudget(repo);b.start(c,Date.now()-1000);const r=b.reserve(c,50,50);b.settle(c,'cancelled');b.start(c);b.record(c,r,{inputTokens:90,outputTokens:10});expect(b.status(c)?.inputTokens).toBe(0);expect(b.status(c)?.reservedTokens).toBe(0);}
 finally{repo.close();await rm(home,{recursive:true,force:true});}
});
