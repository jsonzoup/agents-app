import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StudioRepository } from '../lib/studio/repository';
import { StudioService } from '../lib/studio/service';
import { StudioSettings } from '../lib/studio/settings';
import { textDeliveryComplete } from '../lib/studio/execution-completion';
import { projectDeliveryBlocker, workStatus } from '../lib/studio/work-status';
import { digest } from '../lib/studio/domain';
import { toolFailure } from '../lib/studio/tool-errors';
import { StudioError } from '../lib/studio/repository';
import { seedEditorial } from './fixtures/editorial';
import { cardInput, expandEvidence } from '../lib/studio/evidence-handles';

async function fixture() {
 const home=await mkdtemp(path.join(tmpdir(),'series-recovery-')),repo=new StudioRepository(path.join(home,'workspace.sqlite'));
 return {home,repo,close:async()=>{repo.close();await rm(home,{recursive:true,force:true});}};
}
test('passed review plus an initial edition cannot end generation before approved delivery',async()=>{
 const f=await fixture();try{
  const c=f.repo.conversation('project','p');f.repo.put('project','p',{status:'draft',contentHash:'hash'},0);
  f.repo.put('intent','i',{conversation:c,source:'user',text:'完成本期'},0);
  let edition=f.repo.put('delivery','d',{projectId:'p',status:'draft',intentId:'i',contentRevision:1,contentHash:'hash',missingOutputs:[]},0);
  let cycle=f.repo.put('quality_cycle','p',{status:'passed'},0);
  f.repo.append(c.id,'harness.event',{type:'tool/call',data:{turn:1,step:2,callId:'call',name:'mcp__draft_studio__delivery_save'}});
  f.repo.append(c.id,'harness.event',{type:'tool/result',data:{turn:1,step:2,message:{toolCallId:'call',isError:false}}});
  assert.equal(textDeliveryComplete(f.repo,c,1,2),false);
  edition=f.repo.put('delivery','d',{...edition.data,status:'delivered',coverage:{text:true}},edition.revision);
  assert.equal(textDeliveryComplete(f.repo,c,1,2),true);assert.equal(textDeliveryComplete(f.repo,c,2,2),false);
  f.repo.put('delivery','d',{...edition.data,status:'draft'},edition.revision);
  cycle=f.repo.put('quality_cycle','p',{status:'stopped'},cycle.revision);
  assert.equal(textDeliveryComplete(f.repo,c,1,2),true);
 }finally{await f.close();}
});
test('series diagnostics distinguish pending review, stale card, failed review and missing approved delivery',async()=>{
 const f=await fixture();try{
  f.repo.put('project','p',{contentHash:'h',evidenceHash:'e'},0);
  assert.match(projectDeliveryBlocker(f.repo,'p'),/尚未完成文本审校/);
  const card=f.repo.put('creative_brief','p',{stale:false,promise:'original'},0);
  let report=f.repo.put('quality_report','r',{projectId:'p',contentRevision:1,contentHash:'h',evidenceHash:'e',editorialCardHash:digest(card.data),status:'passed'},0);
  assert.match(projectDeliveryBlocker(f.repo,'p'),/文本审校已通过.*尚未保存/);
  f.repo.put('creative_brief','p',{...card.data,promise:'new cover'},card.revision);
  assert.match(projectDeliveryBlocker(f.repo,'p'),/创作卡.*原报告已过期/);
  report=f.repo.put('quality_report','r',{...report.data,editorialCardHash:digest(f.repo.get('creative_brief','p')!.data),status:'incomplete'},report.revision);
  assert.match(projectDeliveryBlocker(f.repo,'p'),/审校未完成.*不代表正文不合格/);
  f.repo.put('project','p',{contentHash:'changed',evidenceHash:'e'},1);
  assert.match(projectDeliveryBlocker(f.repo,'p'),/正文或证据更新/);
 }finally{await f.close();}
});
test('provider failure diagnostic is scoped to the latest round and does not leak raw requests',async()=>{
 const f=await fixture();try{
  const c=f.repo.conversation('project','p');
  f.repo.put('execution_budget',c.id,{startedAt:'2020-01-01T00:00:00Z',status:'settled',reason:'execution_error'},0);
  f.repo.append(c.id,'harness.event',{type:'turn/end',data:{reason:{kind:'error',error:{code:'RATE_LIMIT',message:'private provider request'}}}});
  assert.match(workStatus(f.repo,'project','p').reason!,/HTTP 429/);
  assert.doesNotMatch(workStatus(f.repo,'project','p').reason!,/private/);
  f.repo.put('execution_budget',c.id,{startedAt:'2099-01-01T00:00:00Z',status:'settled',reason:'execution_error'},1);
  assert.equal(workStatus(f.repo,'project','p').reason,'执行发生错误');
 }finally{await f.close();}
});
test('retry retains unchanged approval and blocks cover-less review before spending reviewer quota',async()=>{
 const f=await fixture(),service=new StudioService(f.home,f.repo);(service as any).executeIntent=async()=>{};
 try{
  service.series.save('s',{title:'测试系列',goal:'解释一个实际概念',mode:'ongoing',time:'09:00',timeZone:'Asia/Shanghai',enabled:false,generation:{channels:['article'],outputs:['text','cover_toutiao'],instruction:''}},0);
  const ep=service.series.runNow('s','start').episode,chat=f.repo.conversation('project',ep.data.projectId);
  const p=service.saveArticle(ep.data.projectId,'测试标题','局部提速不等于全程改善。',1,'agent');
  const seeded=seedEditorial(service,p.id);const card=f.repo.get('creative_brief',p.id)!;
  f.repo.put('quality_report','passed',{projectId:p.id,status:'passed',contentRevision:p.revision,contentHash:p.data.contentHash,evidenceHash:seeded.project.data.evidenceHash,editorialCardHash:digest(card.data),stale:false},0);
  const intent=f.repo.list<any>('intent',{limit:1}).items[0];f.repo.put('intent',intent.id,{...intent.data,state:'accepted'},intent.revision);
  const budget=f.repo.get<any>('execution_budget',chat.id)!;f.repo.put('execution_budget',chat.id,{...budget.data,status:'settled',reason:'finished'},budget.revision);
  service.series.reconcile('s');service.series.runNow('s','retry',true);
  assert.equal(f.repo.get('quality_cycle',p.id)?.data.status,'passed');
  assert.equal(f.repo.get('quality_cycle',p.id)?.data.lastReportId,'passed');
  const current=f.repo.get('creative_brief',p.id)!;
  f.repo.put('creative_brief',p.id,{...current.data,surfacePromises:(current.data.surfacePromises as any[]).filter(v=>v.surface!=='cover')},current.revision);
  await assert.rejects(()=>service.tools(chat).quality_review_submit.execute({expectedRevision:p.revision,idempotencyKey:'no-cover'},new AbortController().signal),/先在创作卡核对封面承诺/);
  assert.equal(f.repo.list('job').total,0);
  assert.equal(f.repo.get('quality_cycle',p.id)?.data.attempts,0);
 }finally{await service.close();await f.close();}
});
test('continuing an idle task refreshes saved search credentials while freezing media and other sessions',async()=>{
 const f=await fixture();try{
  const settings=new StudioSettings(f.home);
  await settings.save({search:{model:'deepseek',url:'https://api.deepseek.com/v1/tools/search',clearKey:true},image:{model:'fixture',url:'https://images.example/v1',apiKey:'image-original'}});
  const first=await settings.bindSession('draft-old'),unrelated=await settings.bindSession('draft-unrelated');
  await settings.save({search:{model:'deepseek',url:'https://api.deepseek.com/v1/tools/search',apiKey:'search-fixture'},image:{model:'fixture-new',url:'https://images.example/v1',apiKey:'image-next'}});
  assert.equal(await settings.refreshTextForTask('draft-old'),true);
  const next=await settings.bindSession('draft-old');assert.equal(next.search.apiKey,'search-fixture');assert.deepEqual(next.image,first.image);
  assert.deepEqual(await settings.bindSession('draft-unrelated'),unrelated);
  assert.equal(await settings.refreshTextForTask('draft-old'),false);
  const {readdir}=await import('node:fs/promises');const files=await readdir(path.join(f.home,'config','sessions','history'));
  assert.deepEqual(JSON.parse(await readFile(path.join(f.home,'config','sessions','history',files[0]),'utf8')),first);
  assert.equal(toolFailure(new StudioError('REVIEW_STALE','重新独立审校',422)).retryMode,'correct_input');
 }finally{await f.close();}
});

test('omitted duplicate card evidence uses only explicit nested references and retains all evidence gates',async()=>{
 const f=await fixture(),service=new StudioService(f.home,f.repo);try{
  const target=service.createProject('卡片证据测试','article','card-fixture'),seed=seedEditorial(service,target.project.id);
  const {evidence:_evidence,...card}=seed.card;
  const input=cardInput.parse(card);
  const result=service.validateCreativeCard(target.project.id,input);
  assert.deepEqual(result.evidence,seed.refs);
  await assert.rejects(()=>service.tools(target.conversation).creative_brief_save.execute({value:input,expectedRevision:0,expectedContentRevision:seed.project.revision,idempotencyKey:'wrong-card-revision'},new AbortController().signal),/expectedRevision=1.*expectedContentRevision=1/);
  assert.throws(()=>cardInput.parse({...card,evidence:[]}),/Too small/);
  const empty={...card,firsthandEvidence:[],titlePromises:card.titlePromises.map(p=>({...p,evidence:[]}))};
  assert.throws(()=>service.validateCreativeCard(target.project.id,cardInput.parse(empty)),/Too small/);
  const fake={documentId:'foreign',documentVersion:1,paragraphId:'unknown',quote:'并无此原句'};
  assert.throws(()=>service.validateCreativeCard(target.project.id,cardInput.parse({...card,titlePromises:card.titlePromises.map(p=>({...p,evidence:[fake]}))})),/原文|证据/);
  f.repo.put('selected_evidence','f'.repeat(64),{ownerType:'project',ownerId:'other',ref:seed.refs[0]},0);
  assert.throws(()=>expandEvidence(f.repo,target.conversation,cardInput.parse({...card,titlePromises:card.titlePromises.map(p=>({...p,evidence:[{evidenceId:'f'.repeat(64)}]}))})),/不属于当前任务/);
 }finally{await service.close();await f.close();}
});
