import {seedEditorial,narrative,observations} from "./fixtures/editorial";
import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { archiveDocument, digest, qualityIssueSchema, validateReview } from "../lib/studio/domain";
import type { z } from "zod";
import JSZip from "jszip";
import { explicitLengthRequirement, bodyCharacterCount } from "../lib/studio/writing-constraints";

test("replacement length instructions do not reinstate quoted historical limits", () => {
  expect(explicitLengthRequirement([
    { intentId: "old", text: "正文600—900字" },
    { intentId: "new", text: "本次真实验收的最新篇幅要求明确调整为900—1400字，覆盖此前600—900字和约750字要求。这个范围由验收发起方修改。" },
  ])).toEqual({ min: 900, max: 1400, intentId: "new", source: "900—1400字" });
  expect(explicitLengthRequirement([{ intentId: "new", text: "不再按600—900字，正文900—1400字。" }])?.max).toBe(1400);
  expect(explicitLengthRequirement([{ intentId: "new", text: "之前要求600—900字；现在正文900—1400字，最后调整为1000—1500字。" }])?.max).toBe(1500);
});

test("writer save and project read expose the same exact count as review without changing content", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-count-feedback-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const { project, conversation } = service.createProject("计数", "article", "create");
    const tools = service.tools(conversation), signal = new AbortController().signal;
    const args = { title: "标题", body: "中文\n 😀 ", expectedRevision: project.revision, idempotencyKey: "save" };
    const saved = await tools.article_save.execute(args, signal) as { data: { body: string }; measurements: { bodyCharacters: number; titleCharacters: number } };
    expect(saved.data.body).toBe(args.body); expect(saved.measurements.bodyCharacters).toBe(3); expect(saved.measurements.titleCharacters).toBe(2);
    expect(await tools.article_save.execute(args, signal)).toEqual(saved);
    expect((await tools.project_read.execute({}, signal) as { measurements: unknown }).measurements).toEqual(saved.measurements);
    expect(repo.get("project", project.id)?.revision).toBe(2);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

class Review extends LlmAdapter {
  counts = new Map<string, number>();
  onFinal?: () => void;
  skipFinal = false;
  repeatInvalid=false;
  rating = 95;
  improvement='无需改进';
  repairPlan?:{dimension:string;quote:string;reason:string;action:string;acceptance:string}[];
  status:"passed"|"failed"|"incomplete"="passed";
  observationQuote?:string;
  quote="编码提速不能直接证明端到端交付提速。";
  issues: z.infer<typeof qualityIssueSchema>[] = [];
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const id = String(options.sessionId), step = (this.counts.get(id) ?? 0) + 1; this.counts.set(id, step);
    expect(options.tools?.some(tool => ["ask_user_question", "create_goal", "update_goal"].includes(tool.name))).toBe(false);
    const system = JSON.stringify(options.messages.filter(message => message.role === "system"));
    expect(system).toContain("先核对实际篇幅。旧审校意见不是事实");
    expect(system).toContain("不要求每句话重复全部限定");
    expect(system).toContain("fix本身不得增加冻结证据未支持的事实");
    expect(system).not.toContain('"reviewRules"');
    const skills = ["draft-studio-editorial-v2", "draft-studio-quality", "grill-with-docs", "grilling", "domain-modeling", "humanizer-zh"];
    if (step <= skills.length) {
      yield { type: "block-start", index: 0, blockType: "tool-call" };
      yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId(`${id}-${step}`), name: "skill", arguments: JSON.stringify({ name: skills[step - 1] }) } };
      yield { type: "finish", reason: { kind: "tool-calls" } };
    } else if (step === skills.length + 1 && this.skipFinal) {
      yield {type:'block-start',index:0,blockType:'text'};
      yield {type:'block-end',index:0,block:{type:'text',text:'检查已完成，尚未提交。'}};
      yield {type:'finish',reason:{kind:'stop'}};
    } else if (step === skills.length + 1 || this.repeatInvalid || this.skipFinal && step === skills.length + 2) {
      this.onFinal?.();
      yield { type: "block-start", index: 0, blockType: "tool-call" };
      yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId(`${id}-${step}`), name: "review_result_submit", arguments: JSON.stringify({ status: this.status, issues: this.issues,repairPlan:this.repairPlan,scores:Object.fromEntries(["value","depth","clarity","engagement","reliability"].map(key=>[key,{score:this.rating,quote:this.quote,reason:"依据正文的具体内容作出判断。",improvement:this.improvement}])),observations:observations(this.observationQuote??this.quote) }) } };
      yield { type: "finish", reason: { kind: "tool-calls" } };
    } else {
      yield { type: "block-start", index: 0, blockType: "text" };
      yield { type: "block-end", index: 0, block: { type: "text", text: "结构化报告已提交。" } };
      yield { type: "finish", reason: { kind: "stop" } };
    }
  }
}
test('two low scores stop further generation and retain the current score', async () => {
  const home=await mkdtemp(path.join(tmpdir(),'draft-score-limit-')),repo=new StudioRepository(path.join(home,'db.sqlite')),adapter=new Review(),service=new StudioService(home,repo,{adapter});
  service.jobs.deliver=async()=>undefined;adapter.rating=85;
  adapter.improvement='解释编码效率如何影响全程交付，并明确瓶颈与适用条件。';
  adapter.repairPlan=[{dimension:'depth',quote:adapter.quote,reason:'正文缺少局部效率到整体结果的机制说明。',action:adapter.improvement,acceptance:'读者能复述制约整体交付的环节，论点保持原证据边界。'}];
  try {
    const p=service.createProject('评分','article','p'), first=service.saveArticle(p.project.id,'评分',adapter.quote,1);
    seedEditorial(service,first.id);const tools=service.tools(p.conversation),signal=new AbortController().signal;
    const job1=await tools.quality_review_submit.execute({expectedRevision:first.revision,idempotencyKey:'one'},signal) as any;
    const result1=(await service.jobs.wait(job1.id,10000)).data.result as any;
    expect(result1.report.totalScore).toBe(85);expect(result1.report.status).toBe('failed');
    expect(result1.feedback.repairPlan[0].acceptance).toContain('复述');
    const next=service.saveArticle(first.id,'评分',adapter.quote+' 这是补充说明。',first.revision,'agent');seedEditorial(service,next.id);
    const job2=await tools.quality_review_submit.execute({expectedRevision:next.revision,idempotencyKey:'two'},signal) as any;
    const result2=(await service.jobs.wait(job2.id,10000)).data.result as any;
    expect(result2.cycle.data.status).toBe('stopped');
    const previous=(repo.list<any>('review_input').items.find(r=>r.data.revision===next.revision)!.data.priorReviews[0]);
    expect(previous.totalScore).toBe(85);expect(previous.scores.depth.improvement).toBe(adapter.improvement);expect(previous.repairPlan).toEqual(adapter.repairPlan);
    await expect(tools.article_save.execute({title:'不应继续',body:adapter.quote,expectedRevision:next.revision,idempotencyKey:'blocked'},signal)).rejects.toThrow('本次生成已停止');
    const {scoreForProject}=await import('../lib/studio/editorial-score');expect(scoreForProject(repo,repo.get('project',first.id))?.total).toBe(85);
  } finally {await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},30000);
test("independent Harness loads all review skills, binds hashes, releases its handle and never delivers a stale version", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-review-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new Review(), service = new StudioService(home, repo, { adapter });
  // Suppress result dispatch into an MCP writer: this test exercises the real
  // reviewer only; native writer-MCP transport has its own integration test.
  service.jobs.deliver = async () => undefined;
  repo.put("review_policy", "default", { images: true, video: false }, 0);
  try {
    const created = service.createProject("待审作品", "article", "p");
    repo.put("intent", "user-requirement", { conversation: created.conversation, text: "面向普通读者，不超过500字，不使用行业缩写。", state: "accepted", source: "user" }, 0);
    repo.put("intent", "job-notification", { conversation: created.conversation, text: "后台任务已结束，这不是用户的写作要求。", state: "accepted", source: "job" }, 0);
    let project = service.saveArticle(created.project.id, "待审作品", "编码提速不能直接证明端到端交付提速。", 1);
    const foreign = project;
    repo.put("quality_report", "foreign-channel", { projectId: "other-project", writerSessionId: created.conversation.sessionId, contentRevision: foreign.revision, status: "failed", issues: [] }, 0);
    project = repo.put("project", project.id, { ...project.data }, foreign.revision);
    const legacyReviewer = repo.conversation("research", "review:legacy");
    repo.put("review_input", legacyReviewer.id, { projectId: project.id, revision: project.revision }, 0);
    repo.put("quality_report", "same-channel", { reviewerSessionId: legacyReviewer.sessionId, writerSessionId: created.conversation.sessionId, contentRevision: project.revision, status: "failed", issues: [] }, 0);
    const source = archiveDocument(repo, { url: "https://example.com/research", publisher: "独立机构", title: "资料", text: "编码提速不能直接证明端到端交付提速。" });
    const ref = { documentId: source.data.documentId, documentVersion: 1, paragraphId: source.data.paragraphs[0].id, quote: source.data.text };
    repo.put("brief", "evidence", { supports: [ref], refutes: [], gaps: [], searchHistory: [] }, 0);
    const bound = repo.put("project", project.id, { ...project.data, briefId: "evidence", briefRevision: 1, evidenceHash: digest([ref]) }, project.revision);
    seedEditorial(service,bound.id);
    const tools = service.tools(created.conversation), signal = new AbortController().signal;
    const persona = await service.personaCatalog();
    persona.profile.data.systemPrompt = "仅供后续新任务的人设";
    persona.profile.data.areas.quality.skills = [];
    await service.savePersona(persona.profile.data, persona.profile.revision);
    const submit = await tools.quality_review_submit.execute({ expectedRevision: bound.revision, idempotencyKey: "review" }, signal) as { id: string };
    const settled = await service.jobs.wait(submit.id, 10000);
    expect(settled.data.state).toBe("succeeded");
    const result = settled.data.result as { reportId: string; report: { reviewerSessionId: string; writerSessionId: string; skillLoads: { name: string; hash: string }[] } };
    expect(result.report.reviewerSessionId).not.toBe(result.report.writerSessionId);
    const reviewer = repo.db.prepare("SELECT id FROM studio_conversations WHERE session_id=?").get(result.report.reviewerSessionId) as { id: string };
    expect(repo.get("assistant_binding", reviewer.id)?.data.root).toBe(repo.get("assistant_binding", created.conversation.id)?.data.root);
    expect(repo.get("assistant_binding", reviewer.id)?.data.systemPrompt).not.toBe("仅供后续新任务的人设");
    expect(result.report.skillLoads.map(load => load.name)).toEqual(["draft-studio-editorial-v2", "draft-studio-quality", "grill-with-docs", "grilling", "domain-modeling", "humanizer-zh"]);
    expect(result.report.skillLoads.every(load => load.hash.length === 64)).toBe(true);
    // Five skill calls and one structured submission: no seventh request just
    // to narrate an already committed report (which can otherwise time out).
    expect(adapter.counts.get(result.report.reviewerSessionId)).toBe(7);
    const frozen = repo.get<{ requirements: { text: string }[]; requirementsHash: string }>("review_input", reviewer.id)!;
    expect(frozen.data.requirements.map(item => item.text)).toEqual(["面向普通读者，不超过500字，不使用行业缩写。"]);
    expect((frozen.data as unknown as { priorReviews: { id: string }[] }).priorReviews.map(r => r.id)).toEqual(["same-channel"]);
    expect((frozen.data as unknown as { measurements: { bodyCharacters: number } }).measurements.bodyCharacters).toBe(Array.from(project.data.body).length);
    expect(repo.get("quality_report", result.reportId)?.data.requirementsHash).toBe(frozen.data.requirementsHash);
    expect(repo.get("quality_report", result.reportId)?.data.projectId).toBe(project.id);
    expect((await service.getRuntime()).ctx.agents.list()).toHaveLength(0);
    const deliveryArgs = { reportId: result.reportId, expectedRevision: bound.revision, idempotencyKey: "deliver" };
    const requested = repo.put("generation_request", "user-requirement", { selection: { channels: ["xiaohongshu"], outputs: ["cards"] } }, 0);
    await expect(tools.delivery_save.execute({ ...deliveryArgs, idempotencyKey: "missing-cards" }, signal)).rejects.toThrow("所选内容尚未完成");
    expect(repo.list("delivery", { status: "delivered" }).total).toBe(0);
    repo.put("generation_request", requested.id, { selection: { channels: ["wechat", "toutiao"], outputs: ["title", "text"] } }, requested.revision);
    const delivery = await tools.delivery_save.execute(deliveryArgs, signal) as { data: { assets: { id: string; role: string }[] } };
    expect(await tools.delivery_save.execute(deliveryArgs, signal)).toEqual(delivery);
    const bundle = delivery.data.assets.find(asset => asset.role === "delivery_bundle")!;
    const packed = await JSZip.loadAsync((await service.artifacts.read(bundle.id)).bytes);
    expect(await packed.file("article.md")!.async("string")).toContain("编码提速");
    expect(JSON.parse(await packed.file("manifest.json")!.async("string")).channel).toBe("article");
    expect(Object.keys(packed.files).some(file => file.startsWith("evidence/"))).toBe(true);
    const edited = service.saveArticle(project.id, "用户更新", "不能交付旧报告", repo.get("project", project.id)!.revision);
    await expect(tools.delivery_save.execute({ reportId: result.reportId, expectedRevision: edited.revision, idempotencyKey: "deliver-old" }, signal)).rejects.toThrow("过期");
    adapter.quote="不能交付旧报告";
    adapter.onFinal = () => { adapter.onFinal = undefined; service.saveArticle(project.id, "审校期间的编辑", "保留更新", edited.revision); };
    seedEditorial(service,repo.get("project",project.id)!.id);
    const next = await tools.quality_review_submit.execute({ expectedRevision: edited.revision, idempotencyKey: "review-again" }, signal) as { id: string };
    const outdated = (await service.jobs.wait(next.id, 10000)).data.result as { reportId: string; stale: boolean };
    expect(outdated.stale).toBe(true); expect(repo.get("quality_report", outdated.reportId)?.data.stale).toBe(true);
    const nextInput = repo.list<{ revision: number; priorReviews: { id: string }[] }>("review_input").items.find(row => row.data.revision === edited.revision)!;
    expect(nextInput.data.priorReviews.map(report => report.id)).toEqual([result.reportId]);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 30000);

test("explicit length preflight refuses paid review before admission without rewriting the work", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-length-review-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo, { adapter: new Review() });
  service.jobs.deliver = async () => undefined;
  try {
    const { project, conversation } = service.createProject("短文章", "article", "p");
    repo.put("intent", "constraint", { conversation, text: "写约350–500字，普通读者能读懂。", source: "user", state: "accepted" }, 0);
    const current = service.saveArticle(project.id, project.data.title, "读者需要知道具体限制。".repeat(60), 1);
    const doc = archiveDocument(repo, { url: "https://example.com/length", title: "原文", publisher: "fixture", text: current.data.body });
    const ref = { documentId: doc.data.documentId, documentVersion: 1, paragraphId: doc.data.paragraphs[0].id, quote: doc.data.text };
    repo.put("brief", "e", { supports: [ref], refutes: [], gaps: [], searchHistory: [] }, 0);
    const bound = repo.put("project", project.id, { ...current.data, briefId: "e", briefRevision: 1, evidenceHash: digest([ref]) }, current.revision);
    seedEditorial(service,bound.id);
    const tool = service.tools(conversation).quality_review_submit;
    await expect(tool.execute({ expectedRevision: bound.revision, idempotencyKey: "check" }, new AbortController().signal)).rejects.toThrow("正文实际");
    expect(repo.list("job").total).toBe(0); expect(repo.list("quality_attempt").total).toBe(0);
    expect(repo.get("project", project.id)?.data.body).toBe(current.data.body); expect(repo.list("delivery", { status: "delivered" }).total).toBe(0);
    expect(explicitLengthRequirement([{ intentId: "a", text: "350–500字" }, { intentId: "b", text: "最多600字" }])?.max).toBe(600);
    expect(explicitLengthRequirement([{ intentId: "c", text: "自然一点，别太长" }])).toBeUndefined();
    expect(bodyCharacterCount("中文\n 😀 ")).toBe(3);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 15000);

test("delivery rechecks image validity after asynchronous bundle generation", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-delivery-race-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter=new Review(), service = new StudioService(home, repo, { adapter });
  adapter.quote="工具的帮助要放在具体任务中看。";
  service.jobs.deliver = async () => undefined;
  repo.put("review_policy", "default", { images: true, video: false }, 0);
  try {
    const { project, conversation } = service.createProject("交付并发", "article", "p"), body = "工具的帮助要放在具体任务中看。";
    const current = service.saveArticle(project.id, project.data.title, body, 1);
    const doc = archiveDocument(repo, { url: "https://example.com/delivery-race", title: "原文", publisher: "fixture", text: body });
    const ref = { documentId: doc.data.documentId, documentVersion: 1, paragraphId: doc.data.paragraphs[0].id, quote: body };
    repo.put("brief", "e", { supports: [ref], refutes: [], gaps: [], searchHistory: [] }, 0);
    const bound = repo.put("project", project.id, { ...current.data, briefId: "e", briefRevision: 1, evidenceHash: digest([ref]) }, current.revision);
    const tools = service.tools(conversation), signal = new AbortController().signal;
    seedEditorial(service,bound.id);
    const job = await tools.quality_review_submit.execute({ expectedRevision: bound.revision, idempotencyKey: "check" }, signal) as { id: string };
    const result = (await service.jobs.wait(job.id, 10000)).data.result as { reportId: string };
    const asset = await service.artifacts.save({ ownerId: project.id, ownerType: "project", title: "fixture", role: "cover", extension: "png", mime: "image/png", bytes: Buffer.from("fixture bytes"), sourceRevision: bound.revision });
    repo.put("media_inspection", "fixture-inspection", { projectId: project.id, contentRevision: bound.revision, contentHash: bound.data.contentHash, writerSessionId: conversation.sessionId, reviewerSessionId: "independent-fixture", status: "passed", stale: false, inspected: [asset.id], issues: [], assets: [{ id: asset.id, sha256: asset.data.sha256 }] }, 0);
    const original = service.artifacts.save.bind(service.artifacts);
    service.artifacts.save = async (...args) => {
      const saved = await original(...args);
      if (args[0].role === "delivery_bundle") {
        const image = repo.get("asset", asset.id)!; repo.put("asset", asset.id, { ...image.data, stale: true }, image.revision);
      }
      return saved;
    };
    await expect(tools.delivery_save.execute({ reportId: result.reportId, imageAssetIds: [asset.id], expectedRevision: bound.revision, idempotencyKey: "race" }, signal)).rejects.toThrow("图片或审校失效");
    expect(repo.list("delivery", { status: "delivered" }).total).toBe(0); expect(repo.get("project", project.id)?.revision).toBe(bound.revision);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 15000);

test("unresolved minor issues fail the independent gate and foreign evidence cannot be submitted", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-review-boundary-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new Review(), service = new StudioService(home, repo, { adapter });
  service.jobs.deliver = async () => undefined;
  try {
    const { project, conversation } = service.createProject("质量边界", "article", "p");
    const body = "工具提速并不代表所有工作都能提速。", current = service.saveArticle(project.id, project.data.title, body, 1, "user", undefined, ["全面取代工作"]);
    const source = archiveDocument(repo, { title: "包内资料", publisher: "机构", url: "https://example.com/allowed", text: body });
    const foreign = archiveDocument(repo, { title: "包外资料", publisher: "其他机构", url: "https://example.com/foreign", text: "这是尚未交接给本次审校的其他资料。" });
    const ref = (doc: typeof source) => ({ documentId: doc.data.documentId, documentVersion: 1, paragraphId: doc.data.paragraphs[0].id, quote: doc.data.text });
    repo.put("brief", "frozen", { supports: [ref(source)], refutes: [], gaps: [], searchHistory: [] }, 0);
    const bound = repo.put("project", project.id, { ...current.data, briefId: "frozen", briefRevision: 1, evidenceHash: digest([ref(source)]) }, current.revision);
    adapter.quote=body;
    adapter.issues = [{ id: "minor", severity: "minor", category: "appropriateness", quote: "#全面取代工作", locator: { paragraph: "topics" }, reason: "话题夸大了正文结论。", evidence: [], fix: "使用与正文范围一致的话题。", affected: ["topics"] }];
    const tools = service.tools(conversation), signal = new AbortController().signal;
    seedEditorial(service,bound.id);
    const job = await tools.quality_review_submit.execute({ expectedRevision: bound.revision, idempotencyKey: "minor" }, signal) as { id: string };
    const result = (await service.jobs.wait(job.id, 10000)).data.result as { reportId: string; report: ReturnType<typeof validateReview> };
    expect(result.report.status).toBe("failed"); expect(result.report.issues).toHaveLength(1);
    expect(() => validateReview({ ...result.report, status: "passed" })).toThrow("未解决问题");
    await expect(tools.delivery_save.execute({ reportId: result.reportId, expectedRevision: bound.revision, idempotencyKey: "blocked" }, signal)).rejects.toThrow("未通过");
    const changed = service.saveArticle(project.id, "更新质量边界", body, bound.revision);
    adapter.issues = [{ ...adapter.issues[0], evidence: [ref(foreign)] }];
    seedEditorial(service,repo.get("project",project.id)!.id);
    const next = await tools.quality_review_submit.execute({ expectedRevision: changed.revision, idempotencyKey: "foreign" }, signal) as { id: string };
    const failed = await service.jobs.wait(next.id, 10000);
    expect(failed.data.state).toBe("failed");
    expect(repo.list("quality_report").total).toBe(2);expect(repo.list("quality_report",{status:"incomplete"}).total).toBe(1);
    const reviewChat = repo.list<{ projectId: string; revision: number }>("review_input").items.find(row => row.data.projectId === project.id && row.data.revision === changed.revision);
    expect(reviewChat).toBeDefined();
    const nativeResults = repo.events(reviewChat!.id, 0, 500).filter(event => event.kind === "harness.event");
    expect(JSON.stringify(nativeResults)).toContain("冻结证据包");
    expect(repo.list("delivery", { status: "delivered" }).total).toBe(0);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 30000);

test('missing review submission is repaired once in the same frozen task without reloading skills',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-protocol-')),repo=new StudioRepository(path.join(home,'db.sqlite')),adapter=new Review(),service=new StudioService(home,repo,{adapter});adapter.skipFinal=true;service.jobs.deliver=async()=>undefined;
 try{const p=service.createProject('补交审校','article','p');const current=service.saveArticle(p.project.id,'补交审校',adapter.quote,1);seedEditorial(service,current.id);
 const job=await service.tools(p.conversation).quality_review_submit.execute({expectedRevision:current.revision,idempotencyKey:'review'},new AbortController().signal) as {id:string};
 const done=await service.jobs.wait(job.id,10000);expect(done.data.state).toBe('succeeded');
 const result=done.data.result as any;expect(result.report.skillLoads).toHaveLength(6);expect(adapter.counts.get(result.report.reviewerSessionId)).toBe(8);
 const c=repo.db.prepare('SELECT id FROM studio_conversations WHERE session_id=?').get(result.report.reviewerSessionId) as {id:string};
 expect(repo.events(c.id,0,500).filter(e=>e.kind==='review.protocol_repair')).toHaveLength(1);
 const tasks=[...repo.scan<any>('task_prompt')].filter(t=>t.data.conversationId===c.id);expect(tasks).toHaveLength(2);expect(tasks[0].data.task).toEqual(tasks[1].data.task);expect(tasks[1].data.task.context).toContain(adapter.quote);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},20000);

test('delta review preserves a cross-surface unresolved issue when only one affected surface changed',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-delta-')),repo=new StudioRepository(path.join(home,'db.sqlite')),adapter=new Review(),service=new StudioService(home,repo,{adapter});service.jobs.deliver=async()=>undefined;
 try{const p=service.createProject('局部复检','article','p');const current=service.saveArticle(p.project.id,'局部复检',adapter.quote,1,'agent',undefined,undefined,undefined,'原'.repeat(95));seedEditorial(service,current.id);const tools=service.tools(p.conversation),signal=new AbortController().signal;
 adapter.issues=[{id:'cross',severity:'major',category:'fact',quote:adapter.quote,locator:{paragraph:'body'},reason:'正文与摘要共同涉及的事实范围需要核对。',evidence:[],fix:'修正共同事实边界。',affected:['body','summary']}];
 const first=await tools.quality_review_submit.execute({expectedRevision:current.revision,idempotencyKey:'first'},signal) as any;expect((await service.jobs.wait(first.id,10000)).data.state).toBe('succeeded');
 const next=service.saveArticle(current.id,current.data.title,current.data.body,current.revision,'agent',undefined,undefined,undefined,'新'.repeat(95));seedEditorial(service,next.id);adapter.issues=[];
 const second=await tools.quality_review_submit.execute({expectedRevision:next.revision,idempotencyKey:'next'},signal) as any;const done=await service.jobs.wait(second.id,10000);expect(done.data.state).toBe('succeeded');const report=repo.get<any>('quality_report',(done.data.result as any).reportId)!;expect(report.data.reviewPlan.mode).toBe('delta');expect(report.data.status).toBe('failed');expect(report.data.issues).toHaveLength(1);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},25000);

test('explicit incomplete submissions retain checkpoint findings and accept exact topic quotes',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-incomplete-')),repo=new StudioRepository(path.join(home,'db.sqlite')),adapter=new Review(),service=new StudioService(home,repo,{adapter});service.jobs.deliver=async()=>undefined;adapter.status='incomplete';adapter.observationQuote='#交付效率';
 try{const p=service.createProject('检查点','article','p');const current=service.saveArticle(p.project.id,'检查点',adapter.quote,1,'agent',undefined,['交付效率']);seedEditorial(service,current.id);
 adapter.onFinal=()=>{const review=[...repo.scan<any>('review_input')].find(r=>r.data.projectId===current.id)!;repo.put('review_checkpoint',review.id,{checked:['原句'],findings:[{quote:adapter.quote,reason:'仍需检查具体范围'}],remaining:['标题'],status:'incomplete'},0);};
 const job=await service.tools(p.conversation).quality_review_submit.execute({expectedRevision:current.revision,idempotencyKey:'partial'},new AbortController().signal) as any;const done=await service.jobs.wait(job.id,10000);expect(done.data.state).toBe('succeeded');const report=repo.get<any>('quality_report',(done.data.result as any).reportId)!;expect(report.data.status).toBe('incomplete');expect(report.data.checkpoint.remaining).toEqual(['标题']);expect(report.data.coverage.text).toBe(false);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},20000);

test('unchanged failed text review returns the saved failure instead of starting another reviewer',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-review-dedup-')),repo=new StudioRepository(path.join(home,'db.sqlite')),adapter=new Review(),service=new StudioService(home,repo,{adapter});service.jobs.deliver=async()=>undefined;
 try{
  service.jobs.register('quality_review',async()=>{throw new Error('fixture review environment unavailable');});
  const p=service.createProject('故障收敛','article','p'),current=service.saveArticle(p.project.id,'故障收敛',adapter.quote,1);seedEditorial(service,current.id);
  const tools=service.tools(p.conversation),signal=new AbortController().signal;
  const first=await tools.quality_review_submit.execute({expectedRevision:current.revision,idempotencyKey:'first'},signal) as any;
  expect((await service.jobs.wait(first.id,5000)).data.state).toBe('failed');
  const repeat=await tools.quality_review_submit.execute({expectedRevision:current.revision,idempotencyKey:'different'},signal) as any;
  expect(repeat.id).toBe(first.id);expect(repeat.reused).toBe(true);expect(repeat.blocked).toBe(true);
  expect(repo.list('job',{equals:{kind:'quality_review'}}).total).toBe(1);expect(repo.get('quality_cycle',current.id)?.data.attempts).toBe(1);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},15000);

test('repeated invalid feedback stops at the protocol limit and returns its original error and checkpoint',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-review-protocol-')),repo=new StudioRepository(path.join(home,'db.sqlite')),adapter=new Review(),service=new StudioService(home,repo,{adapter});service.jobs.deliver=async()=>undefined;
 adapter.rating=85;adapter.repeatInvalid=true;
 try{
  const p=service.createProject('反馈缺失','article','p'),current=service.saveArticle(p.project.id,'反馈缺失',adapter.quote,1);seedEditorial(service,current.id);const before=repo.get('project',current.id);
  adapter.onFinal=()=>{const review=repo.list<any>('review_input').items[0];if(!repo.get('review_checkpoint',review.id))repo.put('review_checkpoint',review.id,{checked:['正文'],findings:[{quote:adapter.quote,reason:'具体机制需核实'}],remaining:['提交结果'],status:'incomplete'},0);};
  const tools=service.tools(p.conversation),signal=new AbortController().signal;
  const job=await tools.quality_review_submit.execute({expectedRevision:current.revision,idempotencyKey:'invalid'},signal) as any;
  const done=await service.jobs.wait(job.id,15000);expect(done.data.state).toBe('failed');expect(done.data.errorCode).toBe('REVIEW_PROTOCOL_LIMIT');
  const result=await tools.quality_report_read.execute({jobId:job.id},signal) as any;
  expect(result.report.error.first.code).toBe('REVIEW_FEEDBACK_INCOMPLETE');expect(result.report.checkpoint.remaining).toEqual(['提交结果']);
  expect(adapter.counts.get(result.report.reviewerSessionId)).toBe(10);
  expect(repo.get('project',current.id)).toEqual(before);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},25000);

test('title-only correction reviews the promise locally and does not rerun full body review',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-title-review-')),repo=new StudioRepository(path.join(home,'db.sqlite')),adapter=new Review(),service=new StudioService(home,repo,{adapter});service.jobs.deliver=async()=>undefined;
 try{
  const p=service.createProject('原题','article','p'),current=service.saveArticle(p.project.id,'原题',adapter.quote,1);seedEditorial(service,current.id);
  const tools=service.tools(p.conversation),signal=new AbortController().signal;
  const first=await tools.quality_review_submit.execute({expectedRevision:current.revision,idempotencyKey:'first'},signal) as any;
  expect((await service.jobs.wait(first.id,10000)).data.state).toBe('succeeded');
  const next=service.saveArticle(current.id,'局部提速为何仍需全程核验',current.data.body,current.revision,'agent');seedEditorial(service,next.id);
  const second=await tools.quality_review_submit.execute({expectedRevision:next.revision,idempotencyKey:'title'},signal) as any;
  const done=await service.jobs.wait(second.id,10000);expect(done.data.state).toBe('succeeded');
  const report=repo.get<any>('quality_report',(done.data.result as any).reportId)!;
  expect(report.data.reviewPlan.mode).toBe('delta');expect(report.data.reviewPlan.changed).toEqual(['title']);expect(report.data.status).toBe('passed');
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},20000);
