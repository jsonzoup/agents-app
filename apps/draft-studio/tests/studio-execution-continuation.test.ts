import {test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {LlmAdapter,LlmError,ToolCallId,createUserMessage,type StreamChunk} from '@deepseek-ai/dsh-llm';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {StudioRuntime} from '../lib/studio/runtime';
import {StudioExecutionBudget} from '../lib/studio/execution-budget';
import {bindTaskPrompt,currentTaskPrompt} from '../lib/studio/task-prompt';

test('idle model failure closes its clock, preserves failure and allows a fresh window on continuation',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-error-clock-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 class Adapter extends LlmAdapter {async *stream():AsyncIterable<StreamChunk>{throw new LlmError('fixture exhausted connection','INVALID_REQUEST');}}
 const runtime=await StudioRuntime.create({home,repository:repo,adapter:new Adapter(),provider:'fixture',model:'fixture',skillRoots:[]});
 try{
  const c=repo.conversation('project','p'),budget=new StudioExecutionBudget(repo);budget.start(c,Date.now()-5*60_000);
  await runtime.prompt(c,'continue');await(await runtime.get(c)).agent.whenIdle();
  expect(budget.status(c)).toMatchObject({status:'settled',reason:'execution_error'});
  expect(JSON.stringify(repo.events(c.id,0,500))).toContain('fixture exhausted connection');
  budget.start(c);expect(budget.status(c)).toMatchObject({status:'active',requests:0});
  expect(Date.parse(budget.status(c)!.deadline)-Date.now()).toBeGreaterThan(29*60_000);
  repo.put('job','pending',{conversationId:c.id,state:'running'},0);
  await runtime.prompt(c,'pending work');await(await runtime.get(c)).agent.whenIdle();
  expect(budget.status(c)?.status).toBe('active');
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('job notices retain the native admitted generation scope; new human chat replaces it',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-task-notice-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try{
  const c=repo.conversation('project','p'),task={kind:'generation',version:1 as const,instructions:'portrait video only'};
  bindTaskPrompt(repo,c,'user',task);bindTaskPrompt(repo,c,'job');
  repo.put('intent','receipt',{conversation:c,source:'job',message:{id:'job'}},0);
  expect(currentTaskPrompt(repo,c,['user','job'])).toEqual(task);
  bindTaskPrompt(repo,c,'human');expect(currentTaskPrompt(repo,c,['user','job','human'])).toBeUndefined();
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test('exhausted text review keeps failure visible but does not cancel remaining video work',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-review-media-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 class Adapter extends LlmAdapter{calls=0;async *stream():AsyncIterable<StreamChunk>{
  this.calls++;if(this.calls===1){yield{type:'block-start',index:0,blockType:'tool-call'};yield{type:'block-end',index:0,block:{type:'tool-call',id:ToolCallId('review'),name:'fixture_review',arguments:'{}'}};yield{type:'finish',reason:{kind:'tool-calls'}};}
  else{yield{type:'block-start',index:0,blockType:'text'};yield{type:'block-end',index:0,block:{type:'text',text:'Continue video draft; review remains failed.'}};yield{type:'finish',reason:{kind:'stop'}};}
 }}
 const adapter=new Adapter(),runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'fixture',model:'fixture',skillRoots:[],setup:async ctx=>{
  ctx.tools.register({name:'fixture_review',description:'closed review gate',parameters:{type:'object',properties:{}},output:{schema:{type:'object'},render:()=>[]},execute:async()=>{throw new Error('QUALITY_CYCLE_STOPPED: review remains failed');}});
 }});
 try{
  const c=repo.conversation('project','p'),budget=new StudioExecutionBudget(repo);budget.start(c);await runtime.prompt(c,'finish video draft');await(await runtime.get(c)).agent.whenIdle();
  expect(adapter.calls).toBe(2);expect(JSON.stringify(repo.events(c.id,0,500))).toContain('QUALITY_CYCLE_STOPPED');
  expect(budget.status(c)?.reason).not.toBe('quality_stopped');
  budget.start(c);for(let i=0;i<3;i++)budget.failure(c,'review_submit','QUALITY_CYCLE_STOPPED: review remains failed',true,String(i),'same');expect(budget.status(c)?.reason).toBeUndefined();
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('native goal job wait stops before another paid step and resumes once on a result',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-wait-native-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 let runtime:StudioRuntime;
 class Adapter extends LlmAdapter {
  calls=0;
  async *stream():AsyncIterable<StreamChunk>{
   this.calls++;
   yield{type:'block-start',index:0,blockType:'tool-call'};
   yield{type:'block-end',index:0,block:{type:'tool-call',id:ToolCallId(`call-${this.calls}`),name:this.calls===1?'fixture_wait':'fixture_finish',arguments:'{}'}};
   yield{type:'finish',reason:{kind:'tool-calls'}};
  }
 }
 const adapter=new Adapter(),c=repo.conversation('project','p');new StudioExecutionBudget(repo).start(c);
 runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'fixture',model:'fixture',skillRoots:[],setup:async ctx=>{
  for(const name of ['fixture_wait','fixture_finish'])ctx.tools.register({name,description:name,parameters:{type:'object',properties:{}},output:{schema:{type:'object'},render:()=>[]},execute:async()=>{
   if(name==='fixture_wait')await runtime.waitForJob(c);
   else {const agent=(await runtime.get(c)).agent,goal=runtime.ctx.goals.get(agent);if(goal?.phase==='active')runtime.ctx.goals.complete(agent,goal);await runtime.waitForJob(c);}
   return{};
  }});
 }});
 try{
  await runtime.prompt(c,'make portrait video',undefined,'goal');const agent=(await runtime.get(c)).agent;await agent.whenIdle();
  await new Promise(r=>setTimeout(r,80));expect(adapter.calls).toBe(1);
  expect(runtime.ctx.goals.get(agent)).toMatchObject({phase:'active',activation:'disarmed'});
  expect(repo.get('session_job_wait',c.id)?.data.waiting).toBe(true);
  await runtime.prompt(c,'actual job result');await agent.whenIdle();
  expect(adapter.calls).toBe(2);expect(runtime.ctx.goals.get(agent)?.phase).toBe('complete');
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('soft deadlines do not inject work or wake a suspended background wait',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-wait-clock-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {conversation}=service.createProject('clock','article','clock');
  new StudioExecutionBudget(repo).start(conversation,Date.now()-9*60000);
  repo.put('session_job_wait',conversation.id,{waiting:true},0);
  await service.checkResearchDeadlines();
  expect(repo.list('intent').total).toBe(0);expect(repo.get('session_job_wait',conversation.id)?.data.waiting).toBe(true);
  expect(new StudioExecutionBudget(repo).status(conversation)?.noticeAt).toBeDefined();
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('native completed delivery stops at its committed step without reentrant goal writes or extra requests',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-delivery-native-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 const c=repo.conversation('project','p');repo.put('project','p',{status:'draft',contentHash:'hash'},0);
 repo.put('intent','i',{conversation:c,source:'user',text:'selected outputs'},0);repo.put('quality_cycle','p',{status:'stopped'},0);
 class Adapter extends LlmAdapter {calls=0;async *stream():AsyncIterable<StreamChunk>{this.calls++;yield{type:'block-start',index:0,blockType:'tool-call'};yield{type:'block-end',index:0,block:{type:'tool-call',id:ToolCallId('deliver'),name:'mcp__draft_studio__delivery_save',arguments:'{}'}};yield{type:'finish',reason:{kind:'tool-calls'}};}}
 const adapter=new Adapter(),runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'fixture',model:'fixture',skillRoots:[],setup:async ctx=>{
  ctx.tools.register({name:'mcp__draft_studio__delivery_save',description:'save actual edition',parameters:{type:'object',properties:{}},output:{schema:{type:'object'},render:()=>[]},execute:async()=>{repo.put('delivery','d',{projectId:'p',status:'draft',contentRevision:1,contentHash:'hash',intentId:'i',missingOutputs:[]},0);return{};}});
 }});
 try{
  new StudioExecutionBudget(repo).start(c);await runtime.prompt(c,'selected outputs',undefined,'goal');const agent=(await runtime.get(c)).agent;await agent.whenIdle();await new Promise(r=>setTimeout(r,30));
  expect(adapter.calls).toBe(1);expect(runtime.ctx.goals.get(agent)?.phase).toBe('complete');expect(new StudioExecutionBudget(repo).status(c)?.reason).toBe('delivered');
  expect(repo.get('work_report',`${c.id}:${new StudioExecutionBudget(repo).status(c)!.startedAt}`)?.data).toMatchObject({status:'incomplete',remaining:['处理当前文本审校未通过的问题']});
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('scene metadata updates retain saved code idempotently; missing code fails before overwriting',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-scene-code-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project,conversation}=service.createProject('scene','article','scene'),tools=service.tools(conversation),signal=new AbortController().signal;
  const base={expectedRevision:0,expectedContentRevision:1,idempotencyKey:'missing',value:{orientation:'portrait',scenes:[]}};
  await expect(tools.scene_save.execute(base,signal)).rejects.toThrow('renderer');
  expect(repo.get('scene',project.id)).toBeUndefined();
  const code='from manimlib import *\nclass DraftVideoScene(Scene):\n    def construct(self):\n        self.mark_scene("one")\n        self.wait(10)\n        self.mark_scene("two")\n        self.wait(10)\n        self.mark_scene("__end__")\n';
  const saved=await tools.scene_save.execute({...base,idempotencyKey:'code',value:{renderer:'manimgl',orientation:'portrait',sceneCode:code}},signal) as any;
  const update={...base,expectedRevision:saved.revision,idempotencyKey:'metadata',value:{renderer:'manimgl',orientation:'portrait',sceneCode:code}};
  const updated=await tools.scene_save.execute(update,signal) as any;
  expect(updated.data.sceneCode).toBe(code);
  expect((await tools.scene_save.execute(update,signal) as any).revision).toBe(updated.revision);
  expect(repo.get('scene_variant',`${project.id}:portrait`)?.data.sceneCode).toBe(code);
  await expect(tools.scene_save.execute({...base,expectedRevision:updated.revision,idempotencyKey:'other-direction',value:{orientation:'landscape'}},signal)).rejects.toThrow('renderer');
  expect(repo.get('scene',project.id)?.data.orientation).toBe('portrait');
  repo.put('intent','selected',{conversation,source:'user',text:'portrait only'},0);
  repo.put('generation_request','selected',{selection:{outputs:['video_portrait'],channels:['article']}},0);
  await expect(tools.scene_save.execute({...base,expectedRevision:updated.revision,idempotencyKey:'not-selected',value:{renderer:'manimgl',orientation:'landscape',sceneCode:code}},signal)).rejects.toThrow('本轮未选择横版');
  expect(repo.list('job').total).toBe(0);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('render submission reuses saved scene code and rejects empty/truncated asset IDs before enqueue',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-render-preflight-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project,conversation}=service.createProject('render','article','render'),tools=service.tools(conversation),signal=new AbortController().signal;
  const sceneCode='from manimlib import *\nclass DraftVideoScene(Scene):\n    def construct(self):\n        self.mark_scene("one")\n        self.wait(10)\n        self.mark_scene("two")\n        self.wait(10)\n        self.mark_scene("__end__")\n';
  const saved=await tools.scene_save.execute({value:{renderer:'manimgl',orientation:'portrait',sceneCode},expectedRevision:0,expectedContentRevision:1,idempotencyKey:'scene'},signal) as any;
  const ids:Record<string,string>={};
  for(const role of ['cover','narration','word_timestamps']){const a=await service.artifacts.save({ownerType:'project',ownerId:project.id,bytes:Buffer.from(role),extension:'txt',mime:'text/plain',role,title:role,sourceRevision:1});ids[role]=a.id;}
  const args={spec:{orientation:'portrait',coverAssetId:ids.cover,scenes:[{id:'one',narration:'one',duration:10,audioAssetId:ids.narration,timestampAssetId:ids.word_timestamps},{id:'two',narration:'two',duration:10,audioAssetId:ids.narration,timestampAssetId:ids.word_timestamps}]},expectedRevision:1,sectionRevision:saved.revision,idempotencyKey:'render'};
  service.prepareVideo=(async()=>({gaps:[],dependencies:[],scenes:args.spec.scenes,coverAssetId:ids.cover,compositionRevision:0,scriptRevision:undefined})) as any;
  let submitted:any;service.jobs.submit=((job:any)=>{submitted=job;return{id:'accepted'};}) as any;
  expect((await tools.video_render_submit.execute(args,signal) as any).id).toBe('accepted');
  expect(submitted.input.spec.sceneCode).toBe(sceneCode);
  submitted=undefined;
  await expect(tools.video_render_submit.execute({...args,idempotencyKey:'bad',spec:{...args.spec,coverAssetId:''}},signal)).rejects.toThrow('coverAssetId');
  expect(submitted).toBeUndefined();
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('automatic receipt reconciles an already committed passed edition without any model call',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-completed-recovery-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 class Adapter extends LlmAdapter {calls=0;async *stream():AsyncIterable<StreamChunk>{this.calls++;yield{type:'finish',reason:{kind:'stop'}};}}
 const adapter=new Adapter(),runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'fixture',model:'fixture',skillRoots:[]});
 try{
  const c=repo.conversation('project','p');repo.put('project','p',{status:'draft',contentHash:'hash'},0);
  repo.put('intent','i',{conversation:c,source:'user',text:'ordinary request'},0);
  repo.put('delivery','d',{projectId:'p',status:'delivered',contentRevision:1,contentHash:'hash',intentId:'i',missingOutputs:[],coverage:{text:true}},0);
  repo.append(c.id,'harness.event',{type:'tool/call',data:{turn:1,step:1,callId:'d',name:'mcp__draft_studio__delivery_save'}});
  repo.append(c.id,'harness.event',{type:'tool/result',data:{turn:1,step:1,message:{toolCallId:'d',isError:false}}});
  const agent=(await runtime.get(c)).agent;runtime.ctx.goals.create(agent,{objective:'ordinary request'});new StudioExecutionBudget(repo).start(c,Date.now()-1000);
  await runtime.prompt(c,'automatic result',createUserMessage({source:{kind:'draft-studio-recovery',form:'notice'},content:[{type:'text',text:'automatic result'}]}));
  expect(adapter.calls).toBe(0);expect(runtime.ctx.goals.get(agent)?.phase).toBe('complete');expect(new StudioExecutionBudget(repo).status(c)?.reason).toBe('delivered');
  expect(repo.get('work_report',`${c.id}:${new StudioExecutionBudget(repo).status(c)!.startedAt}`)?.data.status).toBe('completed');
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});


test('an admitted media job receives one bounded continuation, but cancellation and a second timeout remain terminal',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-media-deadline-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try {
  const {conversation}=service.createProject('video','article','deadline-video');
  const budget=new StudioExecutionBudget(repo), now=Date.now(); budget.start(conversation,now-31*60000);
  repo.put('job','pending-video',{ownerType:'project',ownerId:conversation.ownerId,conversationId:conversation.id,kind:'video_render',state:'running',input:{}},0);
  await service.checkResearchDeadlines();
  expect(budget.status(conversation)).toMatchObject({status:'active',mediaContinuation:true});
  expect(Date.parse(budget.status(conversation)!.deadline)).toBeGreaterThan(now+29*60000);
  const entry=repo.get<any>('execution_budget',conversation.id)!; repo.put('execution_budget',conversation.id,{...entry.data,deadline:new Date(now-1).toISOString()},entry.revision);
  await service.checkResearchDeadlines(); expect(budget.status(conversation)).toMatchObject({status:'settled',reason:'time_limit'});
  const {conversation:cancelled}=service.createProject('cancelled','article','deadline-cancel'); budget.start(cancelled,now-31*60000); budget.settle(cancelled,'cancelled');
  repo.put('job','cancelled-video',{ownerType:'project',ownerId:cancelled.ownerId,conversationId:cancelled.id,kind:'video_render',state:'running',input:{}},0);
  await service.checkResearchDeadlines(); expect(budget.status(cancelled)).toMatchObject({status:'settled',reason:'cancelled'});
 } finally { await service.close();repo.close();await rm(home,{recursive:true,force:true}); }
});


test('a late successful media receipt resumes only its own timed out turn once',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-late-receipt-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{const {conversation}=service.createProject('video','article','late');const budget=new StudioExecutionBudget(repo);budget.start(conversation,Date.now()-31*60000);budget.settle(conversation,'time_limit');const job=repo.put<any>('job','late',{ownerType:'project',ownerId:conversation.ownerId,conversationId:conversation.id,kind:'voice_generate',state:'running',input:{}},0);service.jobs.update(job.id,{state:'succeeded',result:{audioAssetId:'fixture'}});await service.jobs.deliver();expect(budget.status(conversation)).toMatchObject({status:'active',mediaContinuation:true});const intents=[...repo.scan<any>('intent')].filter(i=>i.data.conversation.id===conversation.id&&i.data.source==='job');expect(intents).toHaveLength(1);await service.jobs.deliver();expect([...repo.scan<any>('intent')].filter(i=>i.data.conversation.id===conversation.id&&i.data.source==='job')).toHaveLength(1);
 const other=service.createProject('stopped','article','stopped').conversation;budget.start(other,Date.now()-31*60000);budget.settle(other,'cancelled');const cancelled=repo.put<any>('job','late-cancelled',{ownerType:'project',ownerId:other.ownerId,conversationId:other.id,kind:'voice_generate',state:'running',input:{}},0);service.jobs.update(cancelled.id,{state:'succeeded',result:{audioAssetId:'fixture'}});await service.jobs.deliver();expect(budget.status(other)).toMatchObject({status:'settled',reason:'cancelled'});expect([...repo.scan<any>('intent')].filter(i=>i.data.conversation.id===other.id)).toHaveLength(0);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});
