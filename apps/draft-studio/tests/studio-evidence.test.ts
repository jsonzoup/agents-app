import {handoff,seedEditorial,narrative} from "./fixtures/editorial";
import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { archiveDocument, digest, briefSchema, validateEvidence, type ResearchBrief } from "../lib/studio/domain";
import { graphWorkspace } from "../lib/studio/graph";

test("incorrect whitespace suggests only a unique exact original without accepting the altered quote", () => {
  const text = "First line,\nsecond line. Other text.";
  const doc = { paragraphs: [{ id: "p", text }] } as any;
  const ref = { documentId: "d", documentVersion: 1, paragraphId: "p", quote: "First line, second line." };
  expect(() => validateEvidence({} as any, ref, () => doc)).toThrow('First line,\\nsecond line.');
  expect(validateEvidence({} as any, { ...ref, quote: "First line,\nsecond line." }, () => doc).quote).toBe("First line,\nsecond line.");
  const repeated = { paragraphs: [{ id: "p", text: "First line,\nsecond line. First line,\nsecond line." }] } as any;
  expect(() => validateEvidence({} as any, ref, () => repeated)).not.toThrow('找到唯一空白差异');
});

test("entity profiles preserve researched summaries and exact evidence, never substitute aliases or visual prompts", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-entity-profile-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const { conversation } = service.createProject("实体验证", "article", "entity");
    const doc = archiveDocument(repo, { url: "https://example.com/ai-model", title: "研究模型", publisher: "fixture", text: "DeepSeek（深度求索）开发开放模型，模型卡列出了评测条件与使用限制。" });
    const evidence = [{ documentId: doc.data.documentId, documentVersion: 1, paragraphId: doc.data.paragraphs[0].id, quote: doc.data.text }];
    const tools = service.tools(conversation), signal = new AbortController().signal;
    const args = tools.knowledge_entity_save.schema.parse({ id: "deepseek", name: "DeepSeek", aliases: ["深度求索"], type: "公司", summary: "DeepSeek 开发开放模型，模型卡说明评测条件与使用限制。", evidence, expectedRevision: 0, idempotencyKey: "entity-summary" });
    await tools.knowledge_entity_save.execute(args, signal);
    const entity = graphWorkspace(repo).entities[0]; expect(entity.summary).toBe(String(args.summary)); expect(entity.aliases).toEqual(["深度求索"]);
    expect(entity.sourceIds).toEqual([doc.id]);
    const read = await tools.knowledge_entity_read.execute({ query: "深度求索" }, signal) as { items: { id: string; revision: number }[] };
    expect(read.items[0]).toMatchObject({ id: "deepseek", revision: 1 });
    await expect(tools.knowledge_entity_save.execute({ ...args, evidence: [{ ...evidence[0], quote: "并不存在的原句" }], idempotencyKey: "fake" }, signal)).rejects.toThrow();
    for (const summary of ["内置视觉实体目录。蓝色鲸鱼意象", "探针 7：校验原句。DeepSeek 开发模型。", "准确 Logo 需要官方素材。视觉风格简洁。"]) {
      await expect(tools.knowledge_entity_save.execute({ ...args, summary, expectedRevision: 1, idempotencyKey: `bad-${summary}` }, signal)).rejects.toThrow("不能保存");
    }
    const { summary: _summary, ...omitted } = args;
    await expect(tools.knowledge_entity_save.execute({ ...omitted, expectedRevision: 1, idempotencyKey: "omit" }, signal)).rejects.toThrow("已有简介");
    repo.put("knowledge_entity", "alias-only", { name: "Old", aliases: ["旧别名"], type: "公司", evidence }, 0);
    expect(graphWorkspace(repo).entities.find(item => item.id === "alias-only")?.summary).toBe("");
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("entity research admits one durable goal session and explicitly requires web search, original reading and profile persistence", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-entity-research-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const accepted: { conversation: unknown; text: string; mode?: string; task?: import("../lib/studio/task-prompt").TaskPrompt }[] = [];
    service.accept = ((conversation, text, _key, _attachments, _source, mode, _admission, task) => { accepted.push({ conversation, text, mode, task }); return {} as any; }) as typeof service.accept;
    const first = service.researchEntity("DeepSeek", "entity-research"), second = service.researchEntity("DeepSeek", "entity-research");
    expect(second.run.id).toBe(first.run.id); expect(second.conversation.sessionId).toBe(first.conversation.sessionId);
    expect(repo.list("research").total).toBe(1);
    expect(accepted[0].mode).toBe("goal");
    expect(accepted[0].text).toBe("为知识库研究并补全实体「DeepSeek」的真实简介");
    for (const required of ["web_search", "web_read", "knowledge_entity_read", "knowledge_entity_save", "summary", "不生成选题", "Logo"]) expect(accepted[0].task?.instructions).toContain(required);
    expect(first.run.data.budget.documents).toBe(8);
    expect(() => service.researchEntity("Different", "entity-research")).toThrow();
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("document selections preserve exact stable paragraphs, expose coverage and reject foreign IDs", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-selections-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const doc = archiveDocument(repo, { title: "长文", publisher: "机构", url: "https://example.com/selection", text: "第一段解释原理。\n\n第二段给出 API 成本。\n\n第三段描述使用边界。" });
    const { conversation } = service.createProject("测试", "article", "select");
    const tool = service.tools(conversation).document_read, signal = new AbortController().signal;
    const selected = await tool.execute({ documentId: doc.data.documentId, version: 1, query: "api" }, signal) as typeof doc & { selection: { partial: boolean; matchedParagraphs: number; totalCharacters: number } };
    expect(selected.data.paragraphs).toEqual([doc.data.paragraphs[1]]);
    expect(selected.data.text).toBe(doc.data.paragraphs[1].text);
    expect(selected.selection).toMatchObject({ partial: true, matchedParagraphs: 1, totalCharacters: doc.data.text.length });
    const empty = await tool.execute({ documentId: doc.data.documentId, version: 1, query: "未出现的词" }, signal) as typeof doc;
    expect(empty.data.paragraphs).toHaveLength(0);
    const multi=await tool.execute({documentId:doc.data.documentId,version:1,query:'API, 使用边界'},signal) as typeof selected;
    expect(multi.data.paragraphs).toEqual(doc.data.paragraphs.slice(1));
    const keywords=await tool.execute({documentId:doc.data.documentId,version:1,query:'API 成本 使用边界'},signal) as typeof selected;
    expect(keywords.data.paragraphs[0]).toEqual(doc.data.paragraphs[1]);
    await expect(tool.execute({ documentId: doc.data.documentId, version: 1, paragraphIds: ["foreign"] }, signal)).rejects.toThrow("不属于");
    expect(await tool.execute({ documentId: doc.data.documentId, version: 1 }, signal)).toEqual(doc);
    const long=archiveDocument(repo,{title:'分页全文',publisher:'机构',url:'https://example.com/paged',text:Array.from({length:9},(_,i)=>`第${i}段：${'原文内容'.repeat(400)}`).join('\n\n')});
    const collected:typeof long.data.paragraphs=[];let offset=0;
    for(let page=0;page<10;page++){
      const value=await tool.execute({documentId:long.data.documentId,version:1,paragraphOffset:offset},signal) as typeof long & {selection:{nextParagraphOffset:number|null}};
      collected.push(...value.data.paragraphs);
      if(value.selection.nextParagraphOffset===null)break;
      expect(value.selection.nextParagraphOffset).toBeGreaterThan(offset);offset=value.selection.nextParagraphOffset;
    }
    expect(collected).toEqual(long.data.paragraphs);
    await expect(tool.execute({documentId:long.data.documentId,version:1,paragraphOffset:1,query:'原文'},signal)).rejects.toThrow('不能同时');
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("hypothesis changes and event associations hand off frozen versions without rewriting earlier conclusions", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-hypothesis-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const created = service.createProject("为什么没有按时交付？", "article", "hypothesis"), tools = service.tools(created.conversation), signal = new AbortController().signal;
    const doc = archiveDocument(repo, { title: "交付记录", publisher: "团队", url: "https://example.com/delivery", text: "编码时间下降，验收排队时间增加，最终交付时间没有缩短。" });
    const ref = { documentId: doc.data.documentId, documentVersion: 1, paragraphId: doc.data.paragraphs[0].id, quote: doc.data.text };
    const question = { id: "delivery", question: "编码变快就能按时交付吗？", hypothesis: "编码提速应该带来同等比例的整体交付提速。", method: "reverse_evidence", connectionReason: "比较局部工作与从需求到验收的完整流程。", readerSituation: "每周等待交付结果的小团队", alternatives: ["需求复杂度发生变化"], falsification: "如果验收时间增加抵消编码收益，则原假设不成立。", gaps: [], supports: [], refutes: [ref], status: "exploring", conclusion: "", expectedRevision: 0, idempotencyKey: "question-one" };
    const first = await tools.research_question_save.execute(question, signal) as { id: string; revision: number };
    await tools.knowledge_claim_save.execute({ id: "delay", kind: "event", title: "验收排队导致交付等待", occurredAt: "2024-07-23T08:00:00Z", supports: [ref], refutes: [], entityIds: [], status: "supported", expectedRevision: 0, idempotencyKey: "event" }, signal);
    const brief = briefSchema.parse({ editorial:handoff([ref]), question: question.question, thesis: "局部编码提速不足以保证完整交付提速。", mechanism: "验收等待抵消了编码环节的时间收益。", readerValue: "帮助团队发现等待环节，减少错误的资源投入。", readerSituation: question.readerSituation, method: question.method, connectionReason: question.connectionReason, alternatives: question.alternatives, bounds: ["仅描述本团队记录"], gaps: [], supports: [ref], refutes: [], searchHistory: [], titles: [1, 2, 3].map(n => ({ text: `代码快了，交付为何仍在等 ${n}`, reason: "保留局部与整体的差异" })), lenses: ["developer"], kind: "official_announcement", sourceAttribution: "团队记录", status: "accepted", decisionReason: "可帮助识别真实流程瓶颈", questionIds: ["delivery"], claimIds: ["delay"] });
    const saved = await tools.research_create.execute({ brief, idempotencyKey: "brief" }, signal) as { id: string; revision: number };
    await tools.project_evidence_attach.execute({ briefId: saved.id, briefRevision: saved.revision, expectedRevision: 1, idempotencyKey: "attach" }, signal);
    await tools.research_question_save.execute({ ...question, status: "refuted", conclusion: "证据不支持原假设，需关注验收环节。", expectedRevision: first.revision, idempotencyKey: "question-two" }, signal);
    const context = await tools.project_read.execute({}, signal) as { evidenceBundle: { questions: { revision: number; data: { status: string } }[]; claims: { revision: number }[] } };
    expect(context.evidenceBundle.questions[0].data.status).toBe("exploring"); expect(context.evidenceBundle.questions[0].revision).toBe(1);
    expect(repo.get("research_question", first.id)?.data.status).toBe("refuted"); expect(context.evidenceBundle.claims[0].revision).toBe(1);
    expect(repo.claims({ kind: "event", from: "2024-07-01", to: "2024-08-01" }).total).toBe(1);
    expect(repo.claims({ kind: "event", from: "2025-01-01" }).total).toBe(0);
    await expect(tools.research_create.execute({ brief: { ...brief, questionIds: ["foreign"] }, idempotencyKey: "foreign-question" }, signal)).rejects.toThrow("不属于当前研究");
    expect(repo.usage(created.project.id).find(row => row.resource === "questions")?.used).toBe(1);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
test("article receives frozen research version and quotes; edits invalidate downstream work without losing history", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-handoff-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const document = archiveDocument(repo, { title: "原始报告", url: "https://example.com/report", publisher: "研究机构", text: "第一版研究显示：局部提速并不保证端到端交付改善。" });
    const ref = { documentId: document.data.documentId, documentVersion: 1, paragraphId: document.data.paragraphs[0].id, quote: document.data.text };
    const brief = { supports: [ref], refutes: [], gaps: [], searchHistory: [], thesis: "旧结论" } as unknown as ResearchBrief;
    repo.put("brief", "brief", brief, 0);
    repo.put("topic", "topic", { briefId: "brief", briefRevision: 1, evidenceHash: digest([ref]) }, 0);
    const { project, conversation } = service.createProject("作品", "article", "create", "topic");
    repo.put("brief", "brief", { ...brief, thesis: "新判断，不得替换旧交接" }, 1);
    const details = service.topicDetails("topic");
    expect(details.brief?.revision).toBe(1); expect(details.brief?.data.thesis).toBe("旧结论");
    expect(details.evidence?.supports[0].quote).toBe(document.data.text);
    expect(details.evidence?.supports[0].url).toBe("https://example.com/report");
    expect(() => service.topicDetails("missing")).toThrow("选题不存在");
    const tools = service.tools(conversation), signal = new AbortController().signal;
    const context = await tools.project_read.execute({}, signal) as { evidenceBundle: { revision: number; brief: { thesis: string }; supports: { quote: string; paragraph: { text: string }; independenceKey: string }[] } };
    expect(context.evidenceBundle.brief.thesis).toBe("旧结论");
    expect(context.evidenceBundle.revision).toBe(1); expect(context.evidenceBundle.supports[0].quote).toBe(document.data.text);
    expect(repo.version("brief", "brief", 1)?.data.thesis).toBe("旧结论");
    const handoff = await tools.research_brief_read.execute({ id: 'brief' }, signal) as { revision: number; data: { thesis: string } };
    expect(handoff.revision).toBe(1); expect(handoff.data.thesis).toBe('旧结论');
    expect((await tools.research_brief_read.execute({}, signal) as { items: unknown[] }).items).toHaveLength(1);
    repo.put('brief', 'foreign-brief', { ...brief, ownerId: 'another-research' }, 0);
    await expect(tools.research_brief_read.execute({ id: 'foreign-brief' }, signal)).rejects.toThrow('其他会话');
    await expect(tools.video_script_save.execute({ value: { narration: "旧脚本" }, expectedRevision: 0, expectedContentRevision: 1, idempotencyKey: "script" }, signal)).rejects.toThrow("version");
    repo.put("video_script",project.id,{narration:"旧脚本",contentRevision:1,stale:false},0);
    const asset = await service.artifacts.save({ ownerId: project.id, ownerType: "project", bytes: Buffer.from("old"), extension: "txt", mime: "text/plain", role: "illustration", title: "旧图", sourceRevision: 1 });
    const saved = service.saveArticle(project.id, "新标题", "用户编辑", 1);
    expect(repo.get("asset", asset.id)?.data.stale).toBe(true);
    expect(repo.get("video_script", project.id)?.data.stale).toBe(true);
    await expect(tools.video_script_save.execute({ value: narrative([{id:"one",narration:"过期后台口播"},{id:"two",narration:"第二幕"}]), expectedRevision: 2, expectedContentRevision: 1, idempotencyKey: "stale-script" }, signal)).rejects.toThrow("正文或证据已更新");
    expect(() => service.saveArticle(project.id, "后台覆盖", "过期内容", 1)).toThrow("更新");
    expect(repo.get("project", project.id)?.data.body).toBe("用户编辑");
    expect(repo.version("project", project.id, saved.revision)?.data.title).toBe("新标题");
    expect(repo.version("project", project.id, 1)?.data.title).toBe("作品");
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("direct creation can bind a research version; cross-session updates and stale background writes are rejected", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-direct-evidence-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const first = service.createProject("直接创作", "article", "a"), other = service.createProject("另一个项目", "article", "b");
    const doc = archiveDocument(repo, { title: "资料", publisher: "公开机构", url: "https://example.com/direct", text: "研究说明：当前证据只覆盖指定条件。" });
    const ref = { documentId: doc.data.documentId, documentVersion: 1, paragraphId: doc.data.paragraphs[0].id, quote: doc.data.text };
    repo.put("brief", "owned", { ownerId: first.project.id, supports: [ref], refutes: [], gaps: [], searchHistory: [], evidenceHash: digest([ref]) }, 0);
    const signal = new AbortController().signal, tools = service.tools(first.conversation);
    for (const kind of ["creative_brief", "visual_spec", "video_script", "scene"]) repo.put(kind, first.project.id, { value: "old", stale: false }, 0);
    const asset = await service.artifacts.save({ ownerId: first.project.id, ownerType: "project", bytes: Buffer.from("old"), extension: "txt", mime: "text/plain", role: "illustration", title: "旧图", sourceRevision: 1 });
    repo.put("project", first.project.id, { ...first.project.data, reviewId: "old-pass", status: "delivered" }, 1);
    const input = { briefId: "owned", briefRevision: 1, expectedRevision: 2, idempotencyKey: "attach" };
    const attached = await tools.project_evidence_attach.execute(input, signal) as { revision: number; data: { evidenceHash: string } };
    expect(attached.data.evidenceHash).toBe(digest([ref]));
    expect(attached.revision).toBe(3);
    expect(repo.get("project", first.project.id)?.data).toMatchObject({ status: "draft", body: "" });
    expect(repo.get("project", first.project.id)?.data.reviewId).toBeUndefined();
    for (const kind of ["creative_brief", "visual_spec", "video_script", "scene"]) expect(repo.get(kind, first.project.id)?.data).toMatchObject({ stale: true, invalidatedBy: 3 });
    expect(repo.get("asset", asset.id)?.data).toMatchObject({ stale: true, reason: "evidence updated" });
    expect(await tools.project_evidence_attach.execute(input, signal)).toEqual(attached);
    await expect(service.tools(other.conversation).project_evidence_attach.execute({ ...input, idempotencyKey: "foreign" }, signal)).rejects.toThrow("本文章");
    await expect(tools.research_patch.execute({ brief: { supports: [ref], refutes: [] }, id: "other", expectedRevision: 1, idempotencyKey: "foreign-brief" }, signal)).rejects.toThrow("来源简报只读");
    expect(() => service.saveArticle(first.project.id, "覆盖", "旧版本覆盖", 1)).toThrow("更新");
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("classification binds original version, deduplicates lenses and rejects foreign quotes or stale writes", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-classification-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const doc = archiveDocument(repo, { title: "部署报告", publisher: "机构", url: "https://example.com/deploy", text: "部署需要计算显存与吞吐成本，但本文没有提供企业经营结果。" });
    const other = archiveDocument(repo, { title: "其他报告", publisher: "机构", url: "https://example.com/other", text: "另一份研究中的结论不能作为本篇的分类依据。" });
    const ref = (value: typeof doc) => ({ documentId: value.data.documentId, documentVersion: value.data.version, paragraphId: value.data.paragraphs[0].id, quote: value.data.text });
    const created = service.createResearch("部署成本与企业经营有什么关联？", "classify");
    const tool = service.tools(created.conversation).document_classify, signal = new AbortController().signal;
    const args = { documentId: doc.data.documentId, version: 1, lenses: ["developer", "developer", "ceo"], topics: ["工程/部署成本"], rationale: "正文提供显存与吞吐分析，经营视角仅作为待补充的问题。", evidence: [ref(doc)], coverageGaps: ["缺少实际收入、采购和人员成本证据。"], expectedRevision: 0, idempotencyKey: "first" };
    const saved = await tool.execute(args, signal) as { revision: number; data: { lenses: string[]; coverageGaps: string[] } };
    expect(saved.data.lenses).toEqual(["developer", "ceo"]); expect(saved.data.coverageGaps).toEqual(args.coverageGaps);
    expect(await tool.execute(args, signal)).toEqual(saved);
    await expect(tool.execute({ ...args, evidence: [ref(other)], idempotencyKey: "foreign" }, signal)).rejects.toThrow("所选正文版本");
    await expect(tool.execute({ ...args, idempotencyKey: "stale" }, signal)).rejects.toThrow();
    await expect(tool.execute({ ...args, evidence: [{ ...ref(doc), quote: "模型编造的引文" }], idempotencyKey: "invented" }, signal)).rejects.toThrow("引用不存在");
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
