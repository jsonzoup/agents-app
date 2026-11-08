import { test, expect } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { ResearchExecutionClock, researchTiming } from "../lib/studio/research-execution";
import { StudioChatAdapter } from "../lib/studio/chat-adapter";
import { StudioExecutionBudget } from '../lib/studio/execution-budget';

test('ten minutes is a delivery target, not cancellation; both guards retain one thirty-minute clock across restart',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'studio-time-first-')),file=path.join(home,'db.sqlite');
  let repo=new StudioRepository(file),service=new StudioService(home,repo);
  try{
    const {run,conversation}=service.createResearch('研究必须完成而不是提前耗尽累计额度','time-first'),started=Date.now()-12*60000;
    const budget=new StudioExecutionBudget(repo);budget.start(conversation,started);service.researchClock.start(run.id,new Date(started).toISOString());
    const row=repo.get('execution_budget',conversation.id)!;repo.put('execution_budget',conversation.id,{...row.data,requests:200,inputTokens:4000000,reservedTokens:4000000},row.revision);
    await service.checkResearchDeadlines();
    expect(budget.status(conversation)?.status).toBe('active');expect(budget.reserve(conversation,40000,8192)).toBeDefined();
    expect(repo.get('research',run.id)?.data.finishedAt).toBeUndefined();
    expect(Date.parse(budget.status(conversation)!.deadline)-started).toBe(30*60000);
    const deadline=service.researchClock.status(run.id)!.deadline;expect(deadline).toBe(budget.status(conversation)!.deadline);
    await service.close();repo.close();repo=new StudioRepository(file);service=new StudioService(home,repo);
    expect(new StudioExecutionBudget(repo).start(conversation).data.deadline).toBe(deadline);expect(service.researchClock.start(run.id,new Date().toISOString())?.data.deadline).toBe(deadline);
  }finally{await service.close();repo.close();}
});

test('active legacy quota records adopt time-first policy without resetting elapsed time or stopped work',async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'studio-policy-upgrade-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
  try{
    const {run,conversation}=service.createResearch('历史任务采用时间优先策略','upgrade'),started=Date.now()-12*60000;
    const old={startedAt:new Date(started).toISOString(),softDeadline:new Date(started+6*60000).toISOString(),deadline:new Date(started+10*60000).toISOString(),status:'active',requests:45,inputTokens:1000000,outputTokens:5000,reservedTokens:1005000,maxRequests:45,maxTokens:1000000};
    repo.put('execution_budget',conversation.id,old,0);repo.put('research_execution',run.id,old,0);
    const budget=new StudioExecutionBudget(repo);expect(budget.reserve(conversation,20000,8192)).toBeDefined();
    await service.checkResearchDeadlines();expect(budget.status(conversation)?.status).toBe('active');expect(service.researchClock.status(run.id)?.phase).toBe('finishing');
    expect(budget.status(conversation)?.startedAt).toBe(old.startedAt);expect(budget.status(conversation)?.inputTokens).toBe(1000000);
    budget.settle(conversation,'token_limit');expect(()=>budget.reserve(conversation,1,1)).toThrow('已停止');
  }finally{await service.close();repo.close();}
});

test("persisted deadline survives restart, cancels review and fences late writes without granting a pass", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-research-clock-"));
  let repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const target = service.createResearch("默认多视角研究，检查原始证据", "clock");
    service.researchClock.start(target.run.id, new Date(Date.now() - researchTiming.hardMs - 1000).toISOString());
    const clock = service.researchClock.status(target.run.id)!;
    expect(clock.phase).toBe("expired");
    expect(clock.remainingMs).toBe(0);
    repo.consume(target.run.id, "documents", 60);
    repo.put("brief", "saved-brief", { ownerId: target.run.id, thesis: "保存的判断" }, 0);
    const job = service.jobs.enqueue({ kind: "review-not-started", ownerId: target.run.id, ownerType: "research", conversationId: target.conversation.id, input: {}, config: {} });
    await service.close(); repo.close();
    repo = new StudioRepository(path.join(home, "db.sqlite")); service = new StudioService(home, repo);
    expect(service.researchClock.status(target.run.id)?.deadline).toBe(clock.deadline);
    await service.recover();
    expect(repo.get("research", target.run.id)?.data.status).toBe("needs_research");
    expect(repo.get("research", target.run.id)?.data.stopReason).toBe("time_limit");
    expect(repo.get("brief", "saved-brief")?.data.thesis).toBe("保存的判断");
    expect(service.jobs.read(job.id).data.state).toBe("cancelled");
    expect(service.research.status(target.run.id).documents.used).toBe(1);
    await service.checkResearchDeadlines();
    expect(repo.events(target.conversation.id).filter(e => e.kind === "research.deadline")).toHaveLength(1);
    await expect(service.tools(target.conversation).web_search.execute({ query: "AI", questionId: "q" }, new AbortController().signal)).rejects.toMatchObject({ code: "RESEARCH_TIME_LIMIT" });
    const fresh = new ResearchExecutionClock(repo).start(target.run.id, new Date().toISOString())!;
    expect(fresh.data.deadline > clock.deadline).toBe(true);
    expect(service.research.status(target.run.id).documents.used).toBe(1);
  } finally { await service.close(); repo.close(); }
});

test("compatible model provides native compaction a conservative working context", async () => {
  const adapter = new StudioChatAdapter(() => ({ apiKey: "fixture", baseURL: "http://127.0.0.1", model: "compatible" }));
  expect((await adapter.resolveModel("test", "compatible")).context.contextWindow).toBe(65536);
});

test("an exhausted model retry stops the business run promptly instead of leaving running forever", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-research-error-"));
  const repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const target = service.createResearch("验证模型连接失败的研究收尾", "error");
    service.researchClock.start(target.run.id, new Date(Date.now() - 1000).toISOString());
    repo.append(target.conversation.id, "harness.event", { type: "turn/end", time: Date.now(), data: { reason: { kind: "error", error: { code: "TRANSPORT", message: "文本连接已中断" } } } });
    await service.checkResearchDeadlines();
    expect(repo.get("research", target.run.id)?.data.stopReason).toBe("execution_error");
    expect(repo.get("research", target.run.id)?.data.status).toBe("needs_research");
    expect(service.researchClock.status(target.run.id)?.status).toBe("settled");
  } finally { await service.close(); repo.close(); }
});
