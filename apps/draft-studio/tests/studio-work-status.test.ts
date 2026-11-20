import {test,expect} from "bun:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {StudioRepository} from "../lib/studio/repository";
import {StudioService} from "../lib/studio/service";
import {StudioExecutionBudget} from "../lib/studio/execution-budget";
import {workStatus,reportCommittedDelivery} from "../lib/studio/work-status";

test('finished source recognition ignores a stale waiting marker but active work and other questions remain visible', async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'source-wait-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try {
  const chat=repo.conversation('research','source'); repo.put('source_recognition','source',{status:'needs_adapter'},0);
  repo.append(chat.id,'harness.status',{status:'idle',waitingForUser:true});
  expect(repo.executionStatus('research','source')).toBe('idle');expect(repo.runningTasks().items.some(item=>item.ownerId==='source')).toBe(false);
  const other=repo.conversation('research','other');repo.append(other.id,'harness.status',{status:'idle',waitingForUser:true});
  expect(repo.executionStatus('research','other')).toBe('waiting');expect(repo.runningTasks().items.some(item=>item.ownerId==='other')).toBe(true);
  repo.put('job','pending',{ownerType:'research',ownerId:'source',state:'queued'},0);
  expect(repo.runningTasks().items.some(item=>item.ownerId==='source')).toBe(true);
 } finally {repo.close();await rm(home,{recursive:true,force:true});}
});

test('delivery boundary records actual approval, preserves reports and rejects stale or foreign rounds',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'delivery-report-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try{
  const c=repo.conversation('project','p'),budget=new StudioExecutionBudget(repo);
  repo.put('project','p',{contentHash:'hash'},0);repo.put('intent','i',{conversation:c,source:'user'},0);budget.start(c);
  let edition=repo.put('delivery','d',{projectId:'p',status:'draft',contentRevision:1,contentHash:'hash',intentId:'i',missingOutputs:[],coverage:{text:false}},0);
  reportCommittedDelivery(repo,c);budget.settle(c,'delivered');
  expect(workStatus(repo,'project','p')).toMatchObject({state:'incomplete',report:{remaining:['处理当前文本审校未通过的问题']}});
  edition=repo.put('delivery','d',{...edition.data,status:'delivered',coverage:{text:true}},edition.revision);
  reportCommittedDelivery(repo,c);expect(workStatus(repo,'project','p').state).toBe('incomplete');
  const next=budget.restart(c);reportCommittedDelivery(repo,c);expect(repo.get('work_report',`${c.id}:${next.data.startedAt}`)).toBeUndefined();
  repo.put('intent','new',{conversation:c,source:'user'},0);
  edition=repo.put('delivery','d2',{...edition.data,intentId:'i'},0);reportCommittedDelivery(repo,c);expect(repo.get('work_report',`${c.id}:${next.data.startedAt}`)).toBeUndefined();
  edition=repo.put('delivery','d2',{...edition.data,intentId:'new'},edition.revision);
  reportCommittedDelivery(repo,c);budget.settle(c,'delivered');expect(workStatus(repo,'project','p')).toMatchObject({state:'completed',report:{remaining:[]}});
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test("work reports remain scoped to a round and do not override errors or active jobs",async()=>{
 const home=await mkdtemp(path.join(tmpdir(),"work-report-")),repo=new StudioRepository(path.join(home,"db.sqlite")),service=new StudioService(home,repo);
 try {
  const target=service.createProject("状态报告测试","article","fixture"),chat=target.conversation,budget=new StudioExecutionBudget(repo),signal=new AbortController().signal;
  expect(workStatus(repo,"project",target.project.id).state).toBe("unreported");
  const tool=service.tools(chat).work_status_report;expect(tool).toBeDefined();
  budget.start(chat);
  await expect(tool.execute({status:"incomplete",summary:"部分完成",remaining:["图片"]},signal)).rejects.toThrow();
  await tool.execute({status:"incomplete",summary:"正文已完成",reason:"图片服务不可用",remaining:["图片"]},signal);
  budget.settle(chat,"finished");expect(workStatus(repo,"project",target.project.id)).toMatchObject({state:"incomplete",reason:"图片服务不可用"});
  await new Promise(resolve=>setTimeout(resolve,5));budget.start(chat);
  repo.put("job","pending",{ownerType:"project",ownerId:target.project.id,conversationId:chat.id,kind:"image_generate",state:"queued"},0);
  await expect(tool.execute({status:"completed",summary:"全部完成",remaining:[]},signal)).rejects.toThrow("后台工作");
  expect(workStatus(repo,"project",target.project.id).state).not.toBe("completed");
  const job=repo.get<any>("job","pending")!;repo.put("job",job.id,{...job.data,state:"failed"},job.revision);
  await tool.execute({status:"completed",summary:"本轮文字处理完成",remaining:[]},signal);budget.settle(chat,"execution_error");
  expect(workStatus(repo,"project",target.project.id)).toMatchObject({state:"incomplete",reason:"执行发生错误"});
  await tool.execute({status:"incomplete",summary:"保留结果并报告执行故障",reason:"执行发生错误",remaining:["恢复执行"]},signal);
  const next=budget.restart(chat);budget.settle(chat,"delivered");
  await tool.execute({status:"completed",summary:"交付后补齐最终报告",remaining:[]},signal);
  expect(workStatus(repo,"project",target.project.id)).toMatchObject({state:"completed",report:{startedAt:next.data.startedAt,summary:"交付后补齐最终报告"}});
  await expect(service.tools(chat).article_save.execute({title:"不允许收尾后修改",body:"关闭的轮次不能继续写正文",expectedRevision:1,idempotencyKey:"closed-write"},signal)).rejects.toThrow();
  budget.restart(chat);expect(workStatus(repo,"project",target.project.id).state).toBe("unreported");
 } finally {await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});
