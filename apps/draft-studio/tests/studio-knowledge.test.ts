import { test, expect } from "bun:test";
import { mkdtemp, rm, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioKnowledge } from "../lib/studio/knowledge";
import { StudioArtifacts } from "../lib/studio/artifacts";
import { archiveDocument, validateEvidence } from "../lib/studio/domain";
import { extractPublicHtml, parseDiscovery, sourceForUrl, type SourceFeed } from "../lib/studio/sources";
import { knowledgeTerms } from "../lib/studio/knowledge-terms";

test("an unresponsive backend cannot hold keyword evidence or swallow cancellation", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-bounded-recall-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const doc = archiveDocument(repo, { url: "https://example.org/harness", title: "Harness 原文", publisher: "research", text: "Harness execution needs verification before delivery." });
    let backendSignal: AbortSignal | undefined;
    const knowledge = new StudioKnowledge(repo, [{ name: "unresponsive", search: async (_query, signal) => { backendSignal = signal; return new Promise(() => {}); } }]);
    knowledge.rebuild();
    const start = Date.now(), result = await knowledge.search("Harness", 5);
    expect(Date.now() - start).toBeLessThan(14000); expect(backendSignal?.aborted).toBe(true);
    expect(result.hits.some(hit => hit.documentId === doc.data.documentId)).toBe(true);
    expect(result.warnings.some(warning => warning.includes("unresponsive暂不可用"))).toBe(true);
    const controller = new AbortController(), pending = knowledge.search("Harness", 5, controller.signal);
    controller.abort(new Error("user stopped")); await expect(pending).rejects.toThrow("user stopped");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
}, 20000);

test("natural Chinese questions recall mechanisms and prioritize independent originals without reindexing unchanged documents", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-natural-recall-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const first = archiveDocument(repo, { url: "https://original.example/cost", title: "推理成本", publisher: "original", text: "推理成本下降，可以减少每次调用的支出。\n\n推理成本之外，核查和交接仍占用时间。\n\n推理成本需要与任务总成本分开核算。" });
    archiveDocument(repo, { url: "https://mirror.example/cost", title: "转载", publisher: "mirror", text: first.data.text });
    const independent = archiveDocument(repo, { url: "https://independent.example/work", title: "流程成本", publisher: "independent", text: "推理成本只是一部分，返工仍需人工处理。" });
    repo.put("knowledge_entity", "nvidia", { name: "英伟达", aliases: ["NVIDIA"], evidence: [], type: "company" }, 0);
    const knowledge = new StudioKnowledge(repo); knowledge.rebuild();
    const indexCalls: string[] = [], index = knowledge.index.bind(knowledge);
    knowledge.index = document => { indexCalls.push(document.documentId); index(document); };
    knowledge.rebuild(); expect(indexCalls).toHaveLength(0);
    const result = await knowledge.search("普通人为何要关注推理成本", 2);
    expect(result.hits).toHaveLength(2);
    expect(new Set(result.hits.map(hit => hit.independenceKey)).size).toBe(2);
    expect(result.hits.some(hit => hit.documentId === independent.data.documentId)).toBe(true);
    expect(knowledgeTerms(repo, "NVIDIA 的新芯片")).toContain("英伟达");
    archiveDocument(repo, { url: "https://new.example/report", title: "新资料", publisher: "new", text: "登记的新资料增量进入关键词索引。" });
    knowledge.rebuild(); expect(indexCalls).toHaveLength(1);
    for (const hit of result.hits) expect(validateEvidence(repo, { documentId: hit.documentId, documentVersion: hit.documentVersion, paragraphId: hit.paragraphId, quote: hit.quote })).toBeTruthy();
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("paragraph index recalls old and current originals, expands bilingual aliases and degrades explicitly", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-knowledge-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const input = { title: "供应链变化", url: "https://example.com/report?version=public&utm_source=test", publisher: "研究机构", text: "英伟达的数据中心订单增长，交付周期仍受供电限制。" };
    const original = archiveDocument(repo, input);
    const latest = archiveDocument(repo, { ...input, text: "英伟达披露新的交付进度，但成本资料仍不完整。" });
    const knowledge = new StudioKnowledge(repo, [{ name: "weknora", search: async () => { throw new Error("offline"); } }]);
    knowledge.rebuild(); knowledge.rebuild();
    repo.put("knowledge_entity", "nvidia", { name: "英伟达", aliases: ["NVIDIA"] }, 0);
    const result = await knowledge.search("NVIDIA", 12);
    expect(result.hits.map(hit => hit.documentVersion).sort()).toEqual([1, 2]);
    expect(result.hits.find(hit => hit.documentVersion === 1)).toMatchObject({isLatest:false, latestVersion:2, fetchedAt:original.data.fetchedAt});
    expect(result.hits.find(hit => hit.documentVersion === 2)).toMatchObject({isLatest:true, latestVersion:2});
    expect(result.warnings).toContain("weknora暂不可用，保留原文关键词检索。");
    result.hits.forEach(hit => expect(validateEvidence(repo, { documentId: hit.documentId, documentVersion: hit.documentVersion, paragraphId: hit.paragraphId, quote: hit.quote }).quote).toBe(hit.quote));
    expect((await knowledge.search("供电", 12)).hits[0].documentVersion).toBe(1);
    expect(original.data.url).toBe("https://example.com/report?version=public");
    expect(latest.data.version).toBe(2);
    expect((repo.db.prepare("SELECT count(*) n FROM studio_paragraphs").get() as { n: number }).n).toBe(2);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("RSS and Atom skip invalid links, preserve meaningful parameters and separate same-domain sections", () => {
  const feed = { title: "research", url: "https://example.com/research", feedUrl: "https://example.com/feed", type: "rss" } as SourceFeed;
  const atom = `<feed><entry><title type="html">Study one</title><link rel="self" href="/feed/1"/><link rel="enclosure" href="/sound.mp3"/><link rel="alternate" href="/research/1?model=a&amp;utm_source=rss"/></entry><entry><title>missing link</title></entry><entry><link href="javascript:alert(1)"/></entry></feed>`;
  expect(parseDiscovery(feed, atom)).toEqual([{ title: "Study one", url: "https://example.com/research/1?model=a" }]);
  const other = { ...feed, url: "https://example.com/engineering" };
  expect(sourceForUrl("https://example.com/research/paper", [{ id: "r", data: feed }, { id: "e", data: other }])?.id).toBe("r");
  expect(sourceForUrl("https://example.com/research-other/paper", [{ id: "r", data: feed }])).toBeUndefined();
});

test("publisher related cards cannot replace the original main body; explicit paywalls are rejected", () => {
  const fulltext = "完整研究解释了方法、条件与适用边界。".repeat(50);
  expect(extractPublicHtml(`<main><h1>研究报告</h1><p>${fulltext}</p><article>相关文章短卡片</article></main>`)).toContain(fulltext);
  expect(() => extractPublicHtml(`<article>${fulltext}</article><script>{"isAccessibleForFree":false}</script>`)).toThrow("付费");
  expect(() => extractPublicHtml("<main>请登录后阅读</main>")).toThrow("付费");
  expect(() => extractPublicHtml("<article>只有摘要</article>")).toThrow("正文");
});

test("registered artifacts use month-relative paths, remain readable after Home copy, reject changed bytes", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-artifact-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const artifacts = new StudioArtifacts(home, repo);
    const saved = await artifacts.save({ ownerType: "project", ownerId: "p", bytes: Buffer.from("original"), extension: "txt", mime: "text/plain", title: "原文", role: "source", area: "archive" }, new Date("2026-02-28T23:59:00Z"));
    expect(saved.data.relativePath.startsWith("archive/2026/02/")).toBe(true);
    expect((await artifacts.read(saved.id)).bytes.toString()).toBe("original");
    const relocated = await mkdtemp(path.join(tmpdir(), "draft-relocated-"));
    try { await cp(path.join(home, "archive"), path.join(relocated, "archive"), { recursive: true }); expect((await new StudioArtifacts(relocated, repo).read(saved.id)).bytes.toString()).toBe("original"); }
    finally { await rm(relocated, { recursive: true, force: true }); }
    await writeFile(path.join(home, saved.data.relativePath), "modified");
    await expect(artifacts.read(saved.id)).rejects.toThrow("完整性");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});
