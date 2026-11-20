import {test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {StudioExecutionBudget} from '../lib/studio/execution-budget';
import {seedEditorial} from './fixtures/editorial';
import {turnIncludesRoundInput} from '../lib/studio/runtime';

test('an old notification turn cannot settle a newly admitted user round',()=>{
 const events=[{type:'turn/start',time:10,data:{turn:7}},{type:'user/message',time:11,data:{id:'old-notice'}},{type:'turn/end',time:12,data:{turn:7}},{type:'turn/start',time:13,data:{turn:8}},{type:'user/message',time:14,data:{id:'new-request'}}];
 expect(turnIncludesRoundInput(events,7,'new-request')).toBe(false);
 expect(turnIncludesRoundInput(events,8,'new-request')).toBe(true);
});

test('new human messages renew all task budgets; notices, empty input and duplicate delivery do not',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-user-round-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 // Exercise admission only, with no model or external service invocation.
 (service as any).executeIntent=async()=>{};
 try{
  const project=service.createProject('fixture','article','p');
  const research=service.createResearch('研究现有问题','r');
  const conversations=[project.conversation,research.conversation];
  for(const category of ['hotspot_run','knowledge_build_batch']){
   const owner=repo.put('research',category,{title:category,status:'needs_research'},0);
   repo.put(category,owner.id,{status:'failed'},0);conversations.push(repo.conversation('research',owner.id));
  }
  for(const c of conversations){
   const budget=new StudioExecutionBudget(repo);budget.start(c,Date.now()-40*60000);
   for(const resource of ['topicReviews','topicReviews:brief','documents','sourceTrials','sourceInspections','searches:q','aihot_queries'])repo.consume(c.ownerId,resource,1);
   const old=budget.status(c)!;repo.put('stage_block',`${c.id}:scene_save`,{start:old.startedAt,reason:'old'},0);
   if(c.ownerType==='project')repo.put('quality_cycle',c.ownerId,{status:'stopped',attempts:2,generation:'old'},0);
   else{const r=repo.get('research',c.ownerId)!;repo.put('research',r.id,{...r.data,finishedAt:new Date().toISOString()},r.revision);}
   const first=service.accept(c,'继续完成','continue');
   const active=budget.status(c)!;expect(active.status).toBe('active');expect(active.reason).toBeUndefined();expect(active.startedAt).not.toBe(old.startedAt);
   expect(repo.usage(c.ownerId)).toEqual([]);expect((repo.get('budget_round_history',first.id)!.data.usage as any[]).length).toBe(7);
   if(c.ownerType==='project')expect(repo.get('quality_cycle',c.ownerId)?.data).toMatchObject({attempts:0,status:'active'});
   else{expect(service.researchClock.status(c.ownerId)?.phase).toBe('exploring');expect(repo.get('research',c.ownerId)?.data.finishedAt).toBeUndefined();}
   repo.consume(c.ownerId,'topicReviews',1);
   expect(service.accept(c,'继续完成','continue').id).toBe(first.id);
   service.accept(c,'后台已完成','notice',[],'job');
   expect(()=>service.accept(c,'  ','blank')).toThrow('请输入');
   expect(repo.usage(c.ownerId)).toEqual([{resource:'topicReviews',used:1}]);expect(budget.status(c)?.startedAt).toBe(active.startedAt);
   const next=service.accept(c,'再试一次','next');expect(next.id).not.toBe(first.id);expect(repo.usage(c.ownerId)).toEqual([]);expect(budget.status(c)?.startedAt).not.toBe(active.startedAt);
   expect(repo.get('stage_block',`${c.id}:scene_save`)?.data.start).not.toBe(budget.status(c)?.startedAt);
  }
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},20000);

test('same article can be reviewed again after a user message without discarding failed history',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-review-new-round-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 (service as any).executeIntent=async()=>{};service.jobs.deliver=async()=>{};
 try{
  service.jobs.register('quality_review',async()=>{throw new Error('fixture failure');});
  const {project,conversation}=service.createProject('fixture','article','p');seedEditorial(service,project.id);
  const tools=service.tools(conversation),signal=new AbortController().signal;
  service.accept(conversation,'请审校','first');
  const first=await tools.quality_review_submit.execute({expectedRevision:1,idempotencyKey:'r1'},signal) as any;
  expect((await service.jobs.wait(first.id,5000)).data.state).toBe('failed');
  const duplicate=await tools.quality_review_submit.execute({expectedRevision:1,idempotencyKey:'r2'},signal) as any;expect(duplicate.id).toBe(first.id);
  service.accept(conversation,'继续审校','next');
  const next=await tools.quality_review_submit.execute({expectedRevision:1,idempotencyKey:'r3'},signal) as any;
  expect(next.id).not.toBe(first.id);await service.jobs.wait(next.id,5000);
  expect(repo.get('job',first.id)?.data.state).toBe('failed');expect(repo.get('project',project.id)?.revision).toBe(1);
  expect(repo.get('quality_cycle',project.id)?.data.attempts).toBe(1);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},20000);

test('new user round renews image review allowance without losing its old receipt',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-media-new-round-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 (service as any).executeIntent=async()=>{};service.jobs.deliver=async()=>{};
 try{
  const {project,conversation}=service.createProject('fixture','article','p');seedEditorial(service,project.id);
  repo.put('review_policy','default',{images:true,video:false},0);
  const asset=await service.artifacts.save({ownerType:'project',ownerId:project.id,sourceRevision:1,bytes:Buffer.from('fixture'),extension:'png',mime:'image/png',role:'cover',title:'fixture'});
  service.settings.bindSession=(async()=>({inspection:{apiKey:'fixture',model:'fixture'}})) as any;
  service.settings.describe=(()=>({hash:'fixture'})) as any;
  service.jobs.register('media_inspection',async()=>{throw new Error('fixture unavailable');});
  const tools=service.tools(conversation),signal=new AbortController().signal;
  service.accept(conversation,'检查封面','first');
  const submit=(idempotencyKey:string)=>tools.media_inspect.execute({assetIds:[asset.id],expectedRevision:1,idempotencyKey},signal) as Promise<any>;
  const first=await submit('one');await service.jobs.wait(first.id,5000);
  expect((await submit('two')).state).toBe('already_reviewed');
  service.accept(conversation,'再检查封面','next');
  const next=await submit('three');expect(next.id).not.toBe(first.id);await service.jobs.wait(next.id,5000);
  expect(repo.list('media_review_once').total).toBe(2);expect(repo.get('job',first.id)?.data.state).toBe('failed');
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},15000);
