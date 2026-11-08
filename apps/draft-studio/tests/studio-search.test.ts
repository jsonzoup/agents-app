import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseDuckDuckGo, searchWeb, searchEndpoints } from "../lib/studio/search";
import { StudioSettings } from "../lib/studio/settings";
import { knowledgeStatus } from "../lib/studio/knowledge-status";

const html = `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2Fexample.com%2Farticle%3Fversion%3D2">New &amp; original</a><a class="result__snippet">Full <b>discovery</b> snippet &#x4E2D;</a></div>`;
test("DuckDuckGo parses organic links, preserves meaningful parameters, rejects challenges and empty shells", () => {
  expect(parseDuckDuckGo(html + html)).toEqual([{ title: "New & original", url: "https://example.com/article?version=2", snippet: "Full discovery snippet 中", evidence: false }]);
  expect(parseDuckDuckGo('<div class="no-results">No results found</div>')).toEqual([]);
  expect(() => parseDuckDuckGo('<form id="challenge-form">captcha</form>')).toThrow("验证");
  expect(() => parseDuckDuckGo("<html>empty shell</html>")).toThrow("结构");
  const bad = '<a class="result__a" href="http://[invalid">bad</a><a class="result__a" href="http://127.0.0.1/private">private</a>';
  expect(parseDuckDuckGo(bad + html)).toHaveLength(1);
});
test("Node search uses fixed keyless endpoint and never leaks configured secrets or silently falls back", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-search-"));
  try {
    const settings = new StudioSettings(home), snapshot = await settings.snapshot();
    snapshot.search = { model: "duckduckgo", url: "https://unrelated.example", apiKey: "fixture-do-not-send" };
    const calls: { url: string; options?: RequestInit }[] = [];
    const request = (async (url: string, options?: RequestInit) => { calls.push({ url, options }); return new Response(html); }) as unknown as typeof fetch;
    const signal = new AbortController().signal;
    const result = await searchWeb({ query: "问题".repeat(900), domains: ["example.com"], from: "2026-01-01", to: "2026-10-31" }, snapshot, signal, request);
    expect(calls).toHaveLength(1); expect(calls[0].url.startsWith(searchEndpoints.duckduckgo)).toBe(true);
    const url = new URL(calls[0].url); expect(url.searchParams.get("q")).toContain("after:2026-01-01"); expect(url.searchParams.get("q")!.length).toBeGreaterThan(1800);
    expect(JSON.stringify(calls)).not.toContain("fixture-do-not-send"); expect(calls[0].options?.method).toBe("GET"); expect(result.leads[0].evidence).toBe(false);
    expect((await searchWeb({ query: "test", domains: ["different.example"] }, snapshot, signal, request)).leads).toEqual([]);
    let count = 0; const limited = (async () => { count++; return new Response("do not echo secrets", { status: 429 }); }) as unknown as typeof fetch;
    await expect(searchWeb({ query: "test" }, snapshot, signal, limited)).rejects.toThrow("HTTP 429"); expect(count).toBe(1);
    snapshot.search.model = "toString"; await expect(searchWeb({ query: "test" }, snapshot, signal, request)).rejects.toThrow("请选择");
  } finally { await rm(home, { recursive: true, force: true }); }
});
test("DeepSeek native search authenticates only intended service and parses actual provider results", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-deepseek-search-"));
  try {
    const settings = new StudioSettings(home), snapshot = await settings.snapshot(); snapshot.chat.apiKey = "fixture-chat-key"; snapshot.chat.url = 'https://api.deepseek.com';
    snapshot.search = { model: "deepseek", url: searchEndpoints.deepseek, apiKey: "" };
    let calls = 0;
    const request = (async (_url: string, options: RequestInit) => { calls++; expect((options.headers as Record<string, string>).authorization).toBe("Bearer fixture-chat-key"); expect(JSON.parse(String(options.body))).toMatchObject({ count: 8, need_content: false }); return Response.json({ results: [{ title: "Original", url: "https://example.com/news", snippet: "lead", date: "2026-10-01" }] }); }) as unknown as typeof fetch;
    expect((await searchWeb({ query: "release", from: "2026-01-01" }, snapshot, new AbortController().signal, request)).leads[0].publishedAt).toBe("2026-10-01");
    snapshot.search.url = "https://another.example/search";
    await expect(searchWeb({ query: "release" }, snapshot, new AbortController().signal, request)).rejects.toThrow("密钥"); expect(calls).toBe(1);
    await expect(settings.save({ search: { ...snapshot.search, model: "toString" } })).rejects.toThrow("请选择");
    await settings.save({ search: { model: "tavily", url: searchEndpoints.tavily, apiKey: "fixture-tavily-key" } });
    await settings.save({ search: { model: "duckduckgo", url: searchEndpoints.duckduckgo } });
    expect((await settings.snapshot()).search.apiKey).toBe(""); expect((await settings.public()).search.configured).toBe(true);
  } finally { await rm(home, { recursive: true, force: true }); }
});
test("search rejects malformed responses, oversize responses, invalid dates and cancelled requests", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-search-errors-"));
  try {
    const snapshot = await new StudioSettings(home).snapshot(); snapshot.search = { model: "deepseek", url: searchEndpoints.deepseek, apiKey: "fixture" };
    const run = (response: Response) => searchWeb({ query: "test" }, snapshot, new AbortController().signal, (async () => response) as unknown as typeof fetch);
    await expect(run(Response.json({ text: "a model answer" }))).rejects.toThrow("格式无效");
    await expect(run(new Response("large", { headers: { "content-length": "2000001" } }))).rejects.toThrow("上限");
    await expect(run(new Response("x".repeat(2000001)))).rejects.toThrow("上限");
    await expect(searchWeb({ query: "test", from: "2026-11-01", to: "2026-10-01" }, snapshot, new AbortController().signal)).rejects.toThrow("开始日期");
    const controller = new AbortController(); controller.abort(new Error("cancelled"));
    await expect(searchWeb({ query: "test" }, snapshot, controller.signal, (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).rejects.toThrow("cancelled");
  } finally { await rm(home, { recursive: true, force: true }); }
});
test("search environment credentials never cross from Tavily into DeepSeek or keyless requests", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-search-env-"));
  const saved = Object.fromEntries(["SEARCH_MODEL", "SEARCH_API_KEY", "DEEPSEEK_SEARCH_API_KEY", "TAVILY_API_KEY"].map(key => [key, process.env[key]]));
  try {
    delete process.env.SEARCH_API_KEY; delete process.env.DEEPSEEK_SEARCH_API_KEY;
    process.env.TAVILY_API_KEY = "fixture-tavily-only"; process.env.SEARCH_MODEL = "deepseek";
    expect((await new StudioSettings(home).snapshot()).search.apiKey).toBe("");
    process.env.SEARCH_MODEL = "duckduckgo"; process.env.SEARCH_API_KEY = "fixture-generic";
    expect((await new StudioSettings(home).snapshot()).search.apiKey).toBe("");
    process.env.SEARCH_MODEL = "tavily"; delete process.env.SEARCH_API_KEY;
    const settings = new StudioSettings(home); expect((await settings.snapshot()).search.apiKey).toBe("fixture-tavily-only");
    await settings.save({ search: { model: "tavily", url: searchEndpoints.tavily } });
    expect((await settings.snapshot()).search.apiKey).toBe("fixture-tavily-only");
  } finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } await rm(home, { recursive: true, force: true }); }
});
test("knowledge readiness identifies missing embedding, engine, pending activation and real availability", () => {
  const base = { enabled: true, mode: "builtin", status: "running", embeddingConfigured: false, semanticAvailable: false, pending: true };
  expect(knowledgeStatus(base).code).toBe("embedding_missing");
  expect(knowledgeStatus({ ...base, enabled: false }).code).toBe("disabled");
  expect(knowledgeStatus({ ...base, embeddingConfigured: true, status: "stopped" }).code).toBe("engine_offline");
  expect(knowledgeStatus({ ...base, embeddingConfigured: true }).code).toBe("index_pending");
  expect(knowledgeStatus({ ...base, embeddingConfigured: true, pending: false, semanticAvailable: true }).code).toBe("ready");
  expect(knowledgeStatus({ ...base, mode: "external", pending: false }).code).toBe("semantic_unavailable");
});
