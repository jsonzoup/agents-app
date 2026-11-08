import {handoff,seedEditorial,narrative} from "./fixtures/editorial";
import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { handleStudioMcp } from "../lib/studio/mcp";
import { archiveDocument, validateEvidence, canonicalUrl, briefSchema, topicGate } from "../lib/studio/domain";
import { sourceForUrl, sourceCatalog } from "../lib/studio/sources";

test("MCP uses scoped credentials, advertises schemas, rejects invalid and cross-project operations", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-mcp-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const first = service.createProject("one", "article", "one"); const second = service.createProject("two", "article", "two");
    const token = service.token(first.conversation);
    const call = async (method: string, params: unknown, authorization = token) => {
      const response = await handleStudioMcp(new Request("http://127.0.0.1:8794/mcp", { method: "POST", headers: { host: "127.0.0.1:8794", authorization: `Bearer ${authorization}`, accept: "application/json, text/event-stream", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), service);
      return { status: response.status, body: response.status === 401 ? {} : await response.json() };
    };
    expect((await call("tools/list", {})).body.result.tools.some((tool: { name: string }) => tool.name === "article_save")).toBe(true);
    expect((await call("tools/call", { name: "project_read", arguments: {} })).body.result.structuredContent.result.owner.id).toBe(first.project.id);
    const save = await call("tools/call", { name: "article_save", arguments: { title: "new", body: "正文", topics: ["AI工具", "DeepSeek", "模型评测"], expectedRevision: 1, idempotencyKey: "write" } });
    expect(save.body.result.isError).not.toBe(true);
    expect(repo.get('project',first.project.id)?.data.topics).toEqual(['AI工具','DeepSeek','模型评测']);
    expect(repo.get("project", second.project.id)?.data.title).toBe("two");
    const conflict = await call("tools/call", { name: "article_save", arguments: { title: "bad", body: "覆盖", expectedRevision: 1, idempotencyKey: "write2" } });
    expect(conflict.body.result.isError).toBe(true);
    const invalid = await call("tools/call", { name: "article_save", arguments: { projectId: second.project.id, body: "bad" } });
    expect(invalid.body.error ?? invalid.body.result.isError).toBeTruthy();
    expect((await call("tools/list", {}, "bad")).status).toBe(401);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 15000);

test("evidence remains tied to immutable original versions and independent sources", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-evidence-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const first = archiveDocument(repo, { url: "https://example.com/a?utm_source=test&version=2", title: "原文", publisher: "Example", text: "第一段事实：在规定任务中减少了时间。\n\n第二段保留未知。" });
    const ref = { documentId: first.data.documentId, documentVersion: 1, paragraphId: first.data.paragraphs[0].id, quote: "在规定任务中减少了时间" };
    expect(validateEvidence(repo, ref)).toEqual(ref);
    archiveDocument(repo, { url: first.data.url, title: "更新", publisher: "Example", text: "更新后结论变化。" });
    expect(validateEvidence(repo, ref).documentVersion).toBe(1);
    expect(() => validateEvidence(repo, { ...ref, documentVersion: 2 })).toThrow("引用");
    expect(() => validateEvidence(repo, { ...ref, quote: "一定取代所有工作" })).toThrow("引用");
    expect(canonicalUrl("https://example.com/a?utm_medium=x&version=2&q=ai")).toBe("https://example.com/a?q=ai&version=2");
    const brief = briefSchema.parse({ editorial:handoff([ref]), question: "AI 编程是否减少交付时间？", thesis: "局部编码提速不自动意味着交付提速。", mechanism: "编码与集成测试的约束不同，需要分开衡量。", readerValue: "帮助团队判断应该优先优化的流程。", readerSituation: "小团队需要决定工具预算", method: "mechanism", connectionReason: "把局部时间与端到端流程区分分析。", alternatives: ["任务选择影响结果"], bounds: ["仅适用于相应任务"], gaps: [], supports: [ref], refutes: [], searchHistory: [], titles: [1, 2, 3].map(n => ({ text: `编码提速之后的交付问题 ${n}`, reason: "强调端到端约束" })), lenses: ["developer"], kind: "analysis", status: "accepted", decisionReason: "具有具体决策价值" });
    expect(topicGate(repo, brief).accepted).toBe(false);
    const changed = archiveDocument(repo, { url: first.data.url, title: "同一报告新版本", publisher: "Example", text: "另一版仍然是同一份报告，不能增加独立来源数。" });
    const sameReport = { ...brief, supports: [ref, { documentId: changed.data.documentId, documentVersion: changed.data.version, paragraphId: changed.data.paragraphs[0].id, quote: changed.data.text }] };
    expect(topicGate(repo, sameReport).independentSources).toBe(1);
    const syndicated = archiveDocument(repo, { url: "https://mirror.example/reprint", title: "转载", publisher: "Mirror", text: first.data.text.replaceAll("\n\n", "  ") });
    expect(topicGate(repo, { ...brief, supports: [ref, { documentId: syndicated.data.documentId, documentVersion: 1, paragraphId: syndicated.data.paragraphs[0].id, quote: syndicated.data.paragraphs[0].text }] }).independentSources).toBe(1);
    const second = archiveDocument(repo, { url: "https://other.example/report", title: "独立报告", publisher: "Other", text: "集成阶段耗时并未随着局部编码速度同步减少。" });
    brief.supports.push({ documentId: second.data.documentId, documentVersion: 1, paragraphId: second.data.paragraphs[0].id, quote: second.data.text });
    expect(topicGate(repo, brief).accepted).toBe(true);
    const feeds = sourceCatalog.filter(item => item.id.startsWith("anthropic"));
    expect(sourceForUrl("https://www.anthropic.com/engineering/test?lang=en", feeds)?.id).toBe("anthropic-engineering");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});
