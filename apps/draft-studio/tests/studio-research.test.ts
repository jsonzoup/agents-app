import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioResearch } from "../lib/studio/research";
import { archiveDocument, researchBudget } from "../lib/studio/domain";
import { StudioService } from "../lib/studio/service";
import { createServer } from "node:http";

test("search preserves long queries, explicit sites and dates in provider request and research history", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-search-constraints-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  const requests: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk;
    requests.push(JSON.parse(text)); response.setHeader("content-type", "application/json"); response.end(JSON.stringify({ results: [{ title: "线索", url: "https://example.com/original", content: "This is a search snippet, not evidence." }] }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await service.settings.save({ search: { model: "tavily", apiKey: "fixture", url: `http://127.0.0.1:${(server.address() as { port: number }).port}` } });
    const { run, conversation } = service.createResearch("核对检索范围", "r"), tool = service.tools(conversation).web_search;
    const args = tool.schema.parse({ query: "完整上下文".repeat(400), questionId: "cost", domains: ["example.com"], from: "2026-01-01", to: "2026-10-31" });
    await tool.execute(args, new AbortController().signal);
    const cached = await tool.execute(args, new AbortController().signal);
    expect(cached).toHaveProperty("searchRecordId");
    expect(requests).toHaveLength(1); expect(requests[0]).toMatchObject({ query: args.query, include_domains: ["example.com"], start_date: "2026-01-01", end_date: "2026-10-31" });
    const history = repo.list("research_search", { equals: { ownerId: run.id } }).items[0];
    expect(history.data).toMatchObject({ query: args.query, domains: ["example.com"], from: "2026-01-01", to: "2026-10-31" });
    expect((history.data.leads as { evidence: boolean }[])[0].evidence).toBe(false);
    expect(repo.list("research_search").total).toBe(1);
    const progress = await service.tools(conversation).progress_read.execute({}, new AbortController().signal) as { researchBudget: ReturnType<StudioResearch["status"]>; searches: { items: unknown[] } };
    expect(progress.researchBudget.perQuestion[0].searches.remaining).toBe(5);
    expect(progress.searches.items).toHaveLength(1);
    repo.consume(run.id, "searches:cost", 6, 5);
    await expect(tool.execute({ ...args, query: "one more query" }, new AbortController().signal)).rejects.toThrow("cost」的搜索次数已达上限（6/6）");
    const finish = service.tools(conversation).research_finish;
    await finish.execute(finish.schema.parse({ status: "needs_research", summary: "该问题搜索额度触顶，保存已取得的证据与仍需验证的缺口。", expectedRevision: run.revision, idempotencyKey: "budget-finish" }), new AbortController().signal);
    expect(repo.get("research", run.id)?.data.status).toBe("needs_research");
    expect(service.research.status(run.id).perQuestion[0].searches.remaining).toBe(0);
    expect(requests).toHaveLength(1);
    await expect(tool.execute({ ...args, from: "2026-11-01" }, new AbortController().signal)).rejects.toThrow("开始日期");
    expect(requests).toHaveLength(1); expect(tool.schema.safeParse({ ...args, domains: ["https://example.com/?token=invalid"] }).success).toBe(false);
    expect(tool.schema.safeParse({ ...args, from: "2026-02-30" }).success).toBe(false);
  } finally { await service.close(); await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("round budget survives restart, cache and unchanged refresh do not charge, failed reads refund, concurrent questions are bounded", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-budget-"));
  let repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("research", "run", { budget: { ...researchBudget, documents: 3, supplementalReserve: 1 } }, 0);
    let research = new StudioResearch(repo), calls = 0;
    const fetch = async () => { calls++; return archiveDocument(repo, { title: "正文", url: "https://example.com/a", publisher: "机构", text: "完整证据原句" }); };
    await research.read("run", "a", "https://example.com/a", false, false, fetch);
    await research.read("run", "a", "https://example.com/a?utm_source=retry", false, false, fetch);
    await research.read("run", "a", "https://example.com/a", false, true, fetch);
    expect(calls).toBe(2);
    expect(repo.usage("run").find(row => row.resource === "documents")?.used).toBe(1);
    await expect(research.read("run", "a", "https://example.com/fail", false, false, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(repo.usage("run").find(row => row.resource === "documents")?.used).toBe(1);
    let release!: () => void; const blocked = new Promise<void>(resolve => { release = resolve; });
    const first = research.question("run", "a", () => blocked), second = research.question("run", "b", () => blocked);
    await expect(research.question("run", "c", async () => undefined)).rejects.toThrow("正在探索");
    release(); await Promise.all([first, second]);
    await research.question("run", "c", async () => undefined);
    repo.close(); repo = new StudioRepository(path.join(home, "db.sqlite")); research = new StudioResearch(repo);
    expect(research.budget("run").documents).toBe(3);
    expect(repo.usage("run").find(row => row.resource === "documents")?.used).toBe(1);
    await research.read("run", "a", "https://example.com/a", false, false, fetch);
    expect(calls).toBe(2);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("activities paginate all research and projects together without dropping interleaved records", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-activities-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    for (let index = 0; index < 75; index++) repo.put(index % 2 ? "research" : "project", String(index).padStart(3, "0"), { title: `活动 ${index}` }, 0);
    const first = repo.activities({ limit: 30 }), second = repo.activities({ limit: 30, offset: 30 }), third = repo.activities({ limit: 30, offset: 60 });
    expect(first.total).toBe(75);
    expect(new Set([...first.items, ...second.items, ...third.items].map(item => `${item.type}:${item.id}`)).size).toBe(75);
    expect(repo.activities({ type: "research" }).total).toBe(37);
    expect(repo.activities({ q: "活动 74" }).items).toHaveLength(1);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("local and owner-prefixed question IDs share quotas and old cached results after restart", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-question-alias-"));
  const repo = new StudioRepository(path.join(home, "db.sqlite")), research = new StudioResearch(repo);
  try {
    repo.put("research", "run", { budget: { ...researchBudget, searchesPerQuestion: 2 } }, 0);
    // Simulate historical accounting under both forms without resetting usage.
    repo.question("run", "run:cost", 8); repo.question("run", "cost", 8);
    repo.consume("run", "searches:run:cost", 2);
    repo.consume("run", "searches:cost", 2);
    await expect(research.search("run", "run:cost", { query: "new" }, new AbortController().signal, async () => "unexpected")).rejects.toThrow("（2/2）");
    expect(research.status("run").questions.used).toBe(1);
    expect(research.status("run").perQuestion).toHaveLength(1);
    expect(research.status("run").perQuestion[0].searches.used).toBe(2);
    repo.put("research_search_cache", (await import("../lib/studio/domain")).digest({ ownerId: "run", questionId: "run:cost", identity: { query: "cached" } }), { result: "preserved" }, 0);
    expect(await research.search("run", "cost", { query: "cached" }, new AbortController().signal, async () => "unexpected")).toBe("preserved");
    await research.read("run", "run:cost", "https://example.com/original", false, false, async () => archiveDocument(repo, { url: "https://example.com/original", title: "原文", publisher: "机构", text: "引用原句" }));
    expect(research.status("run").perQuestion[0].reads.used).toBe(1);
    expect(research.status("run").questions.used).toBe(1);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("search caches successful exact queries across restart, joins duplicates and reports the specific exhausted quota", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-search-budget-"));
  let repo = new StudioRepository(path.join(home, "db.sqlite")), research = new StudioResearch(repo), calls = 0;
  const signal = new AbortController().signal;
  try {
    repo.put("research", "run", { budget: { ...researchBudget, searchesPerQuestion: 2 } }, 0);
    const search = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 5)); return { leads: [{ url: "https://example.com/original", evidence: false }] }; };
    const [a, b] = await Promise.all([research.search("run", "commerce", { query: "same" }, signal, search), research.search("run", "commerce", { query: "same" }, signal, search)]);
    expect(a).toEqual(b); expect(calls).toBe(1);
    repo.close(); repo = new StudioRepository(path.join(home, "db.sqlite")); research = new StudioResearch(repo);
    expect(await research.search("run", "commerce", { query: "same" }, signal, search)).toEqual(a); expect(calls).toBe(1);
    await expect(research.search("run", "commerce", { query: "failure" }, signal, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    await expect(research.search("run", "commerce", { query: "another" }, signal, search)).rejects.toThrow("commerce」的搜索次数已达上限（2/2）");
    expect(calls).toBe(1);
    const status = research.status("run");
    expect(status.documents.remaining).toBe(60);
    expect(status.perQuestion[0].searches.remaining).toBe(0);
    expect(status.perQuestion[0].reads.remaining).toBe(8);
    expect(await research.search("run", "commerce", { query: "same" }, signal, search)).toEqual(a);
    await research.read("run", "commerce", "https://example.com/original", false, false, async () => archiveDocument(repo, { url: "https://example.com/original", title: "AI study", publisher: "example", text: "Original full text evidence" }));
    expect(research.status("run").documents.remaining).toBe(59);
    expect(repo.list("research_search_cache").total).toBe(1);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});
