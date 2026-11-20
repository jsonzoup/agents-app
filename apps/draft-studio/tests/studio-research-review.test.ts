import {handoff,seedEditorial,narrative} from "./fixtures/editorial";
import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { archiveDocument, briefSchema, digest } from "../lib/studio/domain";
import { resolveTopicReview, topicReviewDecisionSchema } from "../lib/studio/research-review";
import { requireReviewSkills, topicReviewSkills } from "../lib/studio/review-skills";

test("review submission requires actual skill loads in the reviewer session", async () => {
 const home=await mkdtemp(path.join(tmpdir(),"review-skill-gate-")),repo=new StudioRepository(path.join(home,"db.sqlite"));
 try {
  const reviewer=repo.conversation("research","review:research:fixture"),other=repo.conversation("research","other");
  for(const name of topicReviewSkills.filter(name=>name!=="draft-studio-editorial-v2")) repo.append(reviewer.id,"skill.loaded",{value:{name,content:"loaded skill"}});
  repo.append(other.id,"skill.loaded",{value:{name:"draft-studio-editorial-v2",content:"loaded skill"}});
  expect(()=>requireReviewSkills(repo,reviewer,topicReviewSkills)).toThrow("draft-studio-editorial-v2");
  repo.append(reviewer.id,"skill.loaded",{value:{name:"draft-studio-editorial-v2",content:"loaded skill"}});
  expect(()=>requireReviewSkills(repo,reviewer,topicReviewSkills)).not.toThrow();
 } finally {repo.close();await rm(home,{recursive:true,force:true});}
});

test("hard-gate rejection has one effective decision and actionable reasons without discarding the model opinion", () => {
  const result = topicReviewDecisionSchema.parse({ decision: "accepted", explanationBenefit: true, readerRelevance: true, evidenceSupportsThesis: true, causalityBounded: true, titles: [1, 2, 3].map(() => ({ accurate: true, reason: "标题保持事实边界" })), reasons: ["模型认为有解释价值"], improvements: [] });
  const failed = resolveTopicReview(result, { accepted: false, issues: ["仍有证据缺口，需要继续研究。"], independentSources: 2 });
  expect(failed.accepted).toBe(false); expect(failed.decision).toBe("needs_research"); expect(failed.modelDecision).toBe("accepted");
  expect(failed.reasons).toContain("仍有证据缺口，需要继续研究。"); expect(failed.improvements).toContain("仍有证据缺口，需要继续研究。");
  expect(failed.deterministicGate.accepted).toBe(false);
  expect(resolveTopicReview(result, { accepted: true, issues: [], independentSources: 2 }).accepted).toBe(true);
  expect(resolveTopicReview({ ...result, evidenceSupportsThesis: false }, { accepted: true, issues: [], independentSources: 2 }).decision).toBe("needs_research");
  expect(resolveTopicReview({ ...result, decision: "rejected" }, { accepted: true, issues: [], independentSources: 2 }).decision).toBe("rejected");
});

test("new research round preserves evidence and provenance without reusing review quota or approval", async () => {
 const home=await mkdtemp(path.join(tmpdir(),"research-reopen-")),repo=new StudioRepository(path.join(home,"db.sqlite")),service=new StudioService(home,repo);
 try {
  const original=service.createResearch("为什么局部提速没有改善交付？","original");
  const doc=archiveDocument(repo,{url:"https://fixture.example/evidence",publisher:"Fixture",title:"原文",text:"局部效率不能代表整体交付。"});
  const ref={documentId:doc.data.documentId,documentVersion:doc.data.version,paragraphId:doc.data.paragraphs[0]!.id,quote:doc.data.text};
  const brief=briefSchema.parse({editorial:handoff([ref]),question:"为什么局部提速没有改善交付？",thesis:"局部效率不能直接代表整体交付效率。",mechanism:"等待和验收仍影响整个交付过程。",readerValue:"帮助小团队识别需要优化的实际环节。",readerSituation:"预算有限的小团队",method:"mechanism",connectionReason:"对比局部操作和整体交付。",alternatives:["任务难度不同"],bounds:["仅限已引用资料"],gaps:[],supports:[ref],refutes:[],searchHistory:[],titles:[1,2,3].map(n=>({text:`局部效率与整体交付 ${n}`,reason:"保留证据范围"})),lenses:["developer"],kind:"official_announcement",sourceAttribution:"原始资料自述",status:"accepted",decisionReason:"有明确解释价值"});
  repo.put("brief","source-brief",{...brief,ownerId:original.run.id,evidenceHash:digest([ref])},0);
  for(let i=0;i<5;i++)repo.consume(original.run.id,"topicReviews:source-brief",5);
  const next=service.reopenResearchRound(original.run.id,"round-key");
  expect(service.reopenResearchRound(original.run.id,"round-key").run.id).toBe(next.run.id);
  expect(next.run.id).not.toBe(original.run.id);expect(next.conversation.sessionId).not.toBe(original.conversation.sessionId);
  expect((next.brief.data as any).supports).toEqual([ref]);expect((next.brief.data as any).reopenedFrom).toEqual({runId:original.run.id,briefId:"source-brief",briefRevision:1});
  expect(repo.usage(next.run.id)).toEqual([]);expect(repo.usage(original.run.id).find((x:any)=>x.resource==="topicReviews:source-brief")?.used).toBe(5);
  expect(repo.list("topic_review",{equals:{ownerId:next.run.id}}).total).toBe(0);
 } finally {await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

class ResearchJudge extends LlmAdapter {
  allow = false;
  repaired = new Set<string>();
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const skills = ["draft-studio-editorial-v2", "draft-studio-research", "draft-studio-editorial", "draft-studio-quality", "grill-with-docs", "grilling", "domain-modeling", "humanizer-zh"];
    const step = options.messages.filter(message => message.role === "tool").length;
    const session=String(options.sessionId);
    if(step===skills.length&&!this.repaired.has(session)){
      this.repaired.add(session);yield {type:'block-start',index:0,blockType:'text'};yield {type:'block-end',index:0,block:{type:'text',text:'检查完成但尚未提交。'}};yield {type:'finish',reason:{kind:'stop'}};return;
    }
    if(step===skills.length){const system=JSON.stringify(options.messages.filter(m=>m.role==='system'));expect(system).toContain('你是独立选题审校员');expect(system).toContain('冻结输入');}
    const block = step < skills.length ? { type: "tool-call" as const, id: ToolCallId(`judge-${step}`), name: "skill", arguments: JSON.stringify({ name: skills[step] }) }
      : step === skills.length ? { type: "tool-call" as const, id: ToolCallId("judge-result"), name: "topic_review_result_submit", arguments: JSON.stringify({ decision: this.allow ? "accepted" : "rejected", explanationBenefit: this.allow, readerRelevance: this.allow, evidenceSupportsThesis: true, causalityBounded: true, titles: [1, 2, 3].map(() => ({ accurate: true, reason: "标题保持事实边界" })), reasons: [this.allow ? "解释了普通人的实际选择" : "只有参数没有现实解释收益"], improvements: this.allow ? [] : ["补充读者处境与机制"] }) } : { type: "text" as const, text: "选题审校已提交。" };
    yield { type: "block-start", index: 0, blockType: block.type }; yield { type: "block-end", index: 0, block }; yield { type: "finish", reason: { kind: step <= skills.length ? "tool-calls" : "stop" } };
  }
}

test("independent native research review blocks valueless brief, binds version, and links repeated topics across rounds", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-research-judge-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new ResearchJudge(), service = new StudioService(home, repo, { adapter });
  service.jobs.deliver = async () => undefined;
  try {
    const refs = ["first", "second"].map((name, index) => {
      const doc = archiveDocument(repo, { url: `https://${name}.example/report`, publisher: name, title: name, text: `独立资料${index}说明局部效率不一定改善总交付。` });
      return { documentId: doc.data.documentId, documentVersion: 1, paragraphId: doc.data.paragraphs[0].id, quote: doc.data.text };
    });
    const value = briefSchema.parse({ editorial:handoff(refs), question: "编码提速为何没有缩短交付？", thesis: "局部效率不能直接代表全程交付效率。", mechanism: "集成和验收仍然可能成为新的流程瓶颈。", readerValue: "帮助小团队判断应把预算花在哪个环节。", readerSituation: "预算有限的小型开发团队", method: "mechanism", connectionReason: "对照局部操作和完整交付的差异。", alternatives: ["任务复杂度不同"], bounds: ["仅覆盖所引资料"], gaps: [], supports: refs, refutes: [], searchHistory: [], titles: [1, 2, 3].map(n => ({ text: `代码写快之后的交付难题 ${n}`, reason: "强调读者的具体问题" })), lenses: ["developer"], kind: "analysis", status: "accepted", decisionReason: "具备明确的决策价值" });
    const first = service.createResearch("研究交付瓶颈", "one"), signal = new AbortController().signal;
    const brief = repo.put("brief", "b1", { ...value, ownerId: first.run.id, evidenceHash: digest(refs) }, 0), tools = service.tools(first.conversation);
    const review = async (id: string, revision: number, key: string, target = tools) => {
      const job = await target.topic_review_submit.execute({ briefId: id, expectedRevision: revision, idempotencyKey: key }, signal) as { id: string };
      const settled = await service.jobs.wait(job.id, 10000); expect(settled.data.state).toBe("succeeded");
      return settled.data.result as { id: string; data: { accepted: boolean; reviewerSessionId: string; skillLoads: unknown[] } };
    };
    const rejected = await review(brief.id, 1, "negative"); expect(rejected.data.accepted).toBe(false); expect(rejected.data.skillLoads).toHaveLength(8);
    expect((await tools.topic_submit.execute({ briefId: brief.id, reviewId: rejected.id, idempotencyKey: "reject" }, signal) as { accepted: boolean }).accepted).toBe(false);
    expect(repo.list("topic").total).toBe(0);
    adapter.allow=true;
    const reused=await review(brief.id,1,'different-key');expect(reused.id).toBe(rejected.id);expect(reused.data.accepted).toBe(false);
    expect(repo.usage(first.run.id).find(row=>row.resource==='topicReviews:b1:1')?.used).toBe(1);
    repo.put('brief',brief.id,{...brief.data,readerValue:'帮助小团队根据验收等待选择投入，用户补充了具体处境。'},1);
    const approved=await review(brief.id,2,'revised');expect(approved.data.accepted).toBe(true);
    repo.put('brief',brief.id,{...repo.get<any>('brief',brief.id)!.data,bounds:['用户补充的范围']},2);
    await expect(tools.topic_submit.execute({briefId:brief.id,reviewId:approved.id,idempotencyKey:'stale'},signal)).rejects.toThrow('独立价值审校');
    const current=await review(brief.id,3,'current');
    const topic = await tools.topic_submit.execute({ briefId: brief.id, reviewId: current.id, idempotencyKey: "insert" }, signal) as { id: string };
    repo.put('brief',brief.id,{...repo.get<any>('brief',brief.id)!.data,bounds:['再次改变范围']},3);
    await expect(review(brief.id,4,'over-limit')).rejects.toThrow();
    const second = service.createResearch("另一轮相同机制研究", "two"), otherTools = service.tools(second.conversation);
    repo.put("brief", "b2", { ...value, ownerId: second.run.id, evidenceHash: digest(refs) }, 0);
    const otherReview = await review("b2", 1, "other", otherTools);
    expect((await otherTools.topic_submit.execute({ briefId: "b2", reviewId: otherReview.id, idempotencyKey: "dedup" }, signal) as { id: string }).id).toBe(topic.id);
    expect(repo.list("topic").total).toBe(1); expect(repo.topics({ researchRunId: second.run.id, lens: "developer" }).total).toBe(1);
    expect(repo.topics({ researchRunId: second.run.id, lens: "investor" }).total).toBe(0);
    expect(repo.usage(second.run.id).some(row => row.resource === "topics")).toBe(false);
    expect(repo.list("topic_research").total).toBe(2);
    const jobs=repo.list('job').total,usage=repo.usage(second.run.id).find(r=>r.resource==='topicReviews')?.used;
    repo.put('brief','blocked',{...value,ownerId:second.run.id,gaps:['关键事实未核实'],evidenceHash:digest(refs)},0);
    await expect(otherTools.topic_review_submit.execute({briefId:'blocked',expectedRevision:1,idempotencyKey:'blocked'},signal)).rejects.toThrow('预检未通过');
    expect(repo.list('job').total).toBe(jobs);expect(repo.usage(second.run.id).find(r=>r.resource==='topicReviews')?.used).toBe(usage);expect(repo.list('review_preflight').total).toBe(1);
    const prior=[...repo.scan<any>('job',{ownerId:second.run.id,kind:'research_review'})][0];
    repo.put('job',prior.id,{...prior.data,state:'failed',errorCode:'SKILL_NOT_LOADED',error:'fixture environment failure'},prior.revision);
    const blocked=await otherTools.topic_review_submit.execute({briefId:'b2',expectedRevision:1,idempotencyKey:'new-key-after-failure'},signal) as any;
    expect(blocked.id).toBe(prior.id);expect(blocked.blocked).toBe(true);expect(blocked.reused).toBe(true);expect(repo.list('job').total).toBe(jobs);
    (service as any).executeIntent=async()=>{};
    service.accept(second.conversation,'请继续审校这个简报','user-new-round');
    const renewed=await review('b2',1,'new-round',otherTools);
    expect(renewed.id).not.toBe(otherReview.id);expect(renewed.data.accepted).toBe(true);
    expect(repo.usage(second.run.id).find(row=>row.resource==='topicReviews')?.used).toBe(1);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 30000);
