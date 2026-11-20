import {test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {reviewFeedback,validateReviewFeedback} from '../lib/studio/review-feedback';
import {StudioRepository,StudioError} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {workCheckpoint} from '../lib/studio/work-checkpoint';
import {seedEditorial} from './fixtures/editorial';

const quote='编码提速不能直接证明端到端交付提速。';
const scores=Object.fromEntries(['value','depth','clarity','engagement','reliability'].map(key=>[key,{score:85,quote,reason:'正文没有解释具体机制。',improvement:'无需改进'}])) as any;
const plan=[{dimension:'depth' as const,quote,reason:'局部到整体的推导缺少中间机制。',action:'解释其他交付环节如何限制端到端效率。',acceptance:'读者能复述局部提速不能等同于整体提速的原因。'}];
test('low scores require actionable repair and acceptance, not optional suggestions or a fabricated pass',()=>{
 expect(()=>validateReviewFeedback({status:'failed',issues:[],scores})).toThrow('repairPlan');
 expect(()=>validateReviewFeedback({status:'passed',issues:[],scores})).toThrow('repairPlan');
 expect(()=>validateReviewFeedback({status:'failed',issues:[{reason:'实际错误'}],scores})).toThrow('repairPlan');
 expect(()=>validateReviewFeedback({status:'failed',issues:[],scores,repairPlan:[{...plan[0],action:'无需改进；可选补充更多信息。'}]})).toThrow('repairPlan');
 expect(()=>validateReviewFeedback({status:'failed',issues:[],scores,repairPlan:plan})).not.toThrow();
 expect(()=>validateReviewFeedback({status:'incomplete',issues:[],scores})).not.toThrow();
 const old=reviewFeedback('old',{status:'failed',contentRevision:4,scores,totalScore:85,issues:[]});
 expect(old.failureReasons).toContain('综合评分 85，未达到90分门槛。');expect(old.guidance).toContain('旧报告缺少明确验收');
});

test('failed review reads return saved findings through both job tools and survive writer compaction without touching content',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'review-feedback-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);service.jobs.deliver=async()=>{};
 try{
  const p=service.createProject('检查点','article','p');seedEditorial(service,p.project.id);
  const current=repo.get<any>('project',p.project.id)!;
  const review=repo.conversation('research','review:partial');
  const partial={checked:['正文事实'],findings:[{quote,reason:'首创断言仍需核实'}],remaining:['最终报告']};
  service.jobs.register('quality_review',async (_input,ctx)=>{
   ctx.checkpoint({reportId:'partial',reviewConversationId:review.id});
   repo.put('quality_report','partial',{projectId:current.id,writerSessionId:p.conversation.sessionId,contentRevision:current.revision,contentHash:current.data.contentHash,evidenceHash:current.data.evidenceHash,status:'incomplete',issues:[],checkpoint:partial,error:{code:'REVIEW_STAGE_TIMEOUT',message:'阶段超时'}},0);
   throw new StudioError('REVIEW_STAGE_TIMEOUT','阶段超时',408);
  });
  const tools=service.tools(p.conversation),signal=new AbortController().signal;
  const job=await tools.quality_review_submit.execute({expectedRevision:current.revision,idempotencyKey:'check'},signal) as any;
  await service.jobs.wait(job.id,5000);
  const result=await tools.quality_report_read.execute({jobId:job.id},signal) as any;
  expect(result.report.checkpoint).toEqual(partial);expect(result.feedback.checkpoint.findings).toEqual(partial.findings);expect(result.feedback.status).toBe('incomplete');expect(result.errorCode).toBe('REVIEW_STAGE_TIMEOUT');
  const status=await tools.job_read.execute({jobId:job.id},signal) as any;expect(status.data.result.feedback.checkpoint).toEqual(partial);
  expect(workCheckpoint(repo,p.conversation)!.review[0].checkpoint).toEqual(partial);
  // Legacy jobs had no report pointer: bind by project/session/revision/time.
  const legacy=repo.get<any>('job',job.id)!;repo.put('job',legacy.id,{...legacy.data,checkpoint:undefined},legacy.revision);
  expect((await tools.quality_report_read.execute({jobId:job.id},signal) as any).reportId).toBe('partial');
  expect(repo.get('project',current.id)).toEqual(current);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},15000);

test('current writer checkpoint includes score reasons and acceptance while excluding other projects',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'review-context-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try{
  const c=repo.conversation('project','p');repo.put('project','p',{contentHash:'h',evidenceHash:'e'},0);
  repo.put('quality_report','r',{projectId:'p',contentRevision:1,contentHash:'h',evidenceHash:'e',status:'failed',scores,repairPlan:plan,issues:[]},0);
  repo.put('quality_report','other',{projectId:'other',status:'failed',repairPlan:[{action:'其他任务'}]},0);
  const feedback=workCheckpoint(repo,c)!.review;
  expect(feedback).toHaveLength(1);expect(feedback[0].scores?.depth.reason).toBe(scores.depth.reason);expect(feedback[0].repairPlan).toEqual(plan);expect(feedback[0].appliesToCurrent).toBe(true);
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});
