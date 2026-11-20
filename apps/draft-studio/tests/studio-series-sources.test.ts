import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { archiveDocument } from "../lib/studio/domain";
import { recordDocumentReading, requirePlanningReads, planningResearchTrail } from "../lib/studio/research-reading";
import { toolFailure } from "../lib/studio/tool-errors";

test("source receipts distinguish archived, searched and actually returned paragraphs", () => {
  const home = mkdtempSync(path.join(tmpdir(), "series-source-receipts-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("research", "r", { title: "研究", status: "running" }, 0);
    const chat = repo.conversation("research", "r");
    const document = archiveDocument(repo, { url: "https://example.org/paper", title: "论文", publisher: "作者", text: "第一段：解释关系。\n\n第二段：解释计算。" }).data;
    const refs = document.paragraphs.map(p => ({ documentId: document.documentId, documentVersion: document.version, paragraphId: p.id, quote: p.text }));
    repo.put("research_read", "archive-only", { ownerId: "r", documentId: document.documentId, version: document.version }, 0);
    assert.equal(planningResearchTrail(repo, "r").sourceReads, 0);
    assert.throws(() => requirePlanningReads(repo, "r", refs), /尚未读取/);
    try { requirePlanningReads(repo, "r", refs); } catch (error) {
      const failure = toolFailure(error);
      assert.equal(failure.retryMode, "correct_input");
      assert.equal(failure.issues[0].code, "paragraph_not_read");
      assert.match(failure.issues[0].message, /paragraphIds/);
    }
    recordDocumentReading(repo, chat, document, document.paragraphs.slice(0, 1), "document_read");
    requirePlanningReads(repo, "r", refs.slice(0, 1));
    assert.throws(() => requirePlanningReads(repo, "r", refs), /尚未读取/);
    recordDocumentReading(repo, chat, document, document.paragraphs.slice(0, 1), "document_read");
    assert.equal(planningResearchTrail(repo, "r").sourceReads, 1);
    assert.throws(() => requirePlanningReads(repo, "other", refs.slice(0, 1)), /尚未读取/);
    recordDocumentReading(repo, chat, document, document.paragraphs.slice(1), "document_read");
    requirePlanningReads(repo, "r", refs);
  } finally { repo.close(); rmSync(home, { recursive: true, force: true }); }
});

test("planning uses Wiki as a source map and must read exact original paragraphs before saving materials", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "series-source-tools-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  (service as any).executeIntent = async () => {};
  try {
    service.series.save("s", { title: "看懂 AI", goal: "从具体问题解释关系", mode: "outline", time: "09:00", timeZone: "Asia/Shanghai", enabled: false, generation: { channels: ["article"], outputs: ["text"], instruction: "" } }, 0);
    const plan = service.series.plan("s")!, chat = repo.conversation("research", plan.data.researchId), tools = service.tools(chat), signal = new AbortController().signal;
    assert(tools.knowledge_wiki_read); assert(tools.knowledge_entity_read); assert(tools.web_read); assert(tools.web_search); assert(tools.knowledge_search); assert(tools.workflow_prepare); assert(tools.series_plan_patch);
    const doc = archiveDocument(repo, { url: "https://example.org/attention", title: "原始机制", publisher: "作者", text: "查询与键决定关系分数。\n\n值按照权重汇集。" }).data;
    const ref = { documentId: doc.documentId, documentVersion: doc.version, paragraphId: doc.paragraphs[1].id, quote: doc.paragraphs[1].text };
    repo.put("knowledge_entity", "attention", { name: "注意力", aliases: ["attention"], summary: "用于解释信息间关系及汇集过程", type: "AI 术语", evidence: [ref] }, 0);
    const wiki = await tools.knowledge_wiki_read.execute({ entryId: "attention" }, signal) as any;
    assert.equal(wiki.sources[0].url, doc.url); assert.match(wiki.guidance, /原始来源才是证据/);
    const args = { outline: ["关系怎样计算"], rationale: "用可跟随的例子解释计算，并保留条件。", learning: { materials: [{ id: "primary", kind: "paper", purpose: "核对机制", location: "计算部分", evidence: [ref] }], episodes: [], gaps: [] }, expectedRevision: plan.revision, idempotencyKey: "save" };
    await assert.rejects(() => tools.series_outline_save.execute(args, signal), /尚未读取/);
    await assert.rejects(() => tools.series_plan_patch.execute({ outline: args.outline, materials: args.learning.materials, expectedRevision: plan.revision, idempotencyKey: "batch-unread" }, signal), /尚未读取/);
    await tools.document_read.execute({ documentId: doc.documentId, version: doc.version, paragraphIds: [doc.paragraphs[0].id] }, signal);
    await assert.rejects(() => tools.series_outline_save.execute(args, signal), /尚未读取/);
    await tools.document_read.execute({ documentId: doc.documentId, version: doc.version, paragraphIds: [ref.paragraphId] }, signal);
    await tools.series_outline_save.execute(args, signal);
    const saved = service.series.plan("s")!;
    assert.equal(saved.data.materials?.[0].sources[0].title, doc.title);
    assert.equal(saved.data.researchTrail?.wikiReads, 1); assert.equal(saved.data.researchTrail?.sourceReads, 2);
    assert.equal(saved.data.status, "review"); assert.equal(repo.list("project").total, 0);
  } finally { await service.close(); repo.close(); rmSync(home, { recursive: true, force: true }); }
});
