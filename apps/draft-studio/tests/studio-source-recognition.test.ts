import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { StudioRepository } from "../lib/studio/repository";
import { addSource } from "../lib/studio/source-management";
import { SourceRecognition, smartRuleSchema, type Recognition } from "../lib/studio/source-recognition";
import { discoveredArticleUrl, saveDiscoveredCandidates, type SourceFeed } from "../lib/studio/sources";
import { catalogPolicyForUrl } from "../lib/studio/source-policy";
import { StudioService } from "../lib/studio/service";
import { createServer } from "node:http";
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { handleStudioMcp } from "../lib/studio/mcp";

async function fixture() {
  const home = await mkdtemp(path.join(tmpdir(), "draft-smart-source-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const feed = addSource(repo, { title: "AI blog", url: "https://example.com/blog" });
  const conversation = repo.conversation("research", "maintenance");
  repo.put<Recognition>("source_recognition", conversation.ownerId, { sourceId: feed.id, sourceRevision: feed.revision, runId: conversation.ownerId, conversationId: conversation.id, status: "running", batchId: "b" }, 0);
  const smart = new SourceRecognition(repo), signal = new AbortController().signal;
  const links = [{ title: "AI report", url: "https://example.com/blog/ai-report" }, { title: "About", url: "https://example.com/about" }];
  await smart.inspect(conversation, signal, async () => links);
  const rule = smartRuleSchema.parse({ method: "公开栏目发现文章", collect: "人工智能研究与工程知识", rationale: "当前栏目存在明确文章链接，排除网站运营信息。", paths: ["/blog/ai-*"], samples: [links[0].url], rejectUrls: [links[1].url] });
  return { home, repo, feed, conversation, smart, signal, rule, links, close: async () => { repo.close(); await rm(home, { recursive: true, force: true }); } };
}
const full = (url: string) => ({ url, title: "AI research article", publisher: "fixture", text: "AI research explains model evaluation and production constraints. ".repeat(16) });

test("all task MCPs include web tools; source search uses frozen provider and durable budgets without ingesting references", async () => {
  const f = await fixture(), service = new StudioService(f.home, f.repo), originalFetch = globalThis.fetch;
  let requests = 0, reads = 0;
  try {
    const chats = [service.createResearch("研究 AI 最新变化", "research").conversation, service.createProject("创作", "article", "write").conversation, f.conversation];
    await service.settings.save({ search: { model: "deepseek", url: "https://api.deepseek.com/v1/tools/search", apiKey: "fixture-search-only" } });
    globalThis.fetch = (async (input, init) => {
      requests++; expect(String(input)).toBe("https://api.deepseek.com/v1/tools/search");
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer fixture-search-only");
      return Response.json({ results: [{ title: "AI research", url: "https://example.com/blog/ai-report", snippet: "lead" }] });
    }) as typeof fetch;
    for (const chat of chats) {
      const tools = service.tools(chat);
      for (const name of ["web_search", "web_read"]) expect(tools[name]).toBeDefined();
      const result = await tools.web_search.execute(tools.web_search.schema.parse({ query: "AI research", questionId: "source", domains: ["example.com"] }), f.signal) as { searchRecordId: string };
      expect(f.repo.get("research_search", result.searchRecordId)?.data).toMatchObject({ conversationId: chat.id, questionId: "source", provider: "deepseek" });
    }
    // Changing global settings does not change the already-bound source session.
    await service.settings.save({ search: { model: "duckduckgo", url: "https://html.duckduckgo.com/html/" } });
    const tools = service.tools(f.conversation), search = (query = "AI evaluation") => tools.web_search.execute(tools.web_search.schema.parse({ query, questionId: "source" }), f.signal);
    f.repo.put("research", f.conversation.ownerId, { budget: { documents: 9, questions: 1, readsPerQuestion: 9, searchesPerQuestion: 2, topics: 1, concurrency: 1, supplementalReserve: 0 } }, 0);
    const cachedSearch = await search(); expect(await search()).toEqual(cachedSearch);
    await expect(search("new AI query")).rejects.toThrow("搜索次数已达上限"); expect(requests).toBe(4);
    const read = service.sourceRecognition.readReference.bind(service.sourceRecognition);
    service.sourceRecognition.readReference = (chat, url, refresh, signal) => read(chat, url, refresh, signal, async target => { reads++; return full(target); });
    const reference = () => tools.web_read.execute(tools.web_read.schema.parse({ url: "https://example.com/blog/ai-report", questionId: "source" }), f.signal);
    const first = await reference(); expect(await reference()).toEqual(first); expect(reads).toBe(1);
    expect(f.repo.list("source_reference").total).toBe(1); expect(f.repo.list("document_version").total).toBe(0);
    const aborted = new AbortController(); aborted.abort();
    await expect(tools.web_read.execute({ url: "https://example.com/blog/ai-other", questionId: "source" }, aborted.signal)).rejects.toThrow();
    f.smart.finish(f.conversation, "needs_adapter", "保留参考和缺口，尚未激活规则。");
    await expect(reference()).rejects.toThrow("已经结束"); await expect(search()).rejects.toThrow("已经结束");
  } finally { globalThis.fetch = originalFetch; await service.close(); await f.close(); }
});

test("reference reading bounds failures and refresh, preserves full originals, and rejects cancelled or irrelevant results", async () => {
  const f = await fixture();
  try {
    let reads = 0;
    const read = async (url: string) => { reads++; return full(url); };
    const first = await f.smart.readReference(f.conversation, f.links[0].url, false, f.signal, read);
    expect(first.data).toMatchObject({ evidence: false, text: full(f.links[0].url).text });
    expect(await f.smart.readReference(f.conversation, f.links[0].url, false, f.signal, read)).toEqual(first);
    await f.smart.readReference(f.conversation, f.links[0].url, true, f.signal, read);
    await expect(f.smart.readReference(f.conversation, "https://example.com/privacy", false, f.signal, async url => full(url))).rejects.toThrow("不采集");
    await expect(f.smart.readReference(f.conversation, f.links[0].url, true, f.signal, read)).rejects.toThrow("预算");
    expect(reads).toBe(2); expect(f.repo.list("document_version").total).toBe(0);
    expect(f.repo.list("source_reference").total).toBe(2);
  } finally { await f.close(); }
});

test("reference results arriving after cancellation are not persisted and restart does not reset attempt budget", async () => {
  const f = await fixture();
  try {
    await expect(f.smart.readReference(f.conversation, f.links[0].url, false, f.signal, async url => {
      f.smart.finish(f.conversation, "needs_adapter", "任务停止，不能接收晚到的网页。");
      return full(url);
    })).rejects.toThrow("已经结束");
    expect(f.repo.list("source_reference").total).toBe(0);
    const binding = f.repo.get<Recognition>("source_recognition", f.conversation.ownerId)!;
    f.repo.put("source_recognition", binding.id, { ...binding.data, status: "running" }, binding.revision);
    const reopened = new StudioRepository(path.join(f.home, "db.sqlite")), smart = new SourceRecognition(reopened);
    try {
      for (let i = 0; i < 2; i++) await expect(smart.readReference(f.conversation, f.links[0].url, false, f.signal, async () => { throw new Error("HTTP 403"); })).rejects.toThrow("403");
      await expect(smart.readReference(f.conversation, f.links[0].url, false, f.signal, async url => full(url))).rejects.toThrow("预算");
    } finally { reopened.close(); }
  } finally { await f.close(); }
});

test("AI rules persist versions, trial without ingestion and atomically activate real useful full text", async () => {
  const f = await fixture();
  try {
    const draft = f.smart.propose(f.conversation, f.rule, 1, "draft");
    expect(f.smart.propose(f.conversation, f.rule, 1, "draft").id).toBe(draft.id);
    expect(() => f.smart.activate(f.conversation, draft.id, 1, "early")).toThrow("实际正文");
    const trial = await f.smart.trial(f.conversation, draft.id, 1, f.signal, async url => full(url));
    expect(trial.data.trial?.passed).toBe(true); expect(f.repo.list("document_version").total).toBe(0);
    const active = f.smart.activate(f.conversation, draft.id, trial.revision, "activate");
    expect(active.feed.data).toMatchObject({ status: "verified", enabled: true, smartRuleId: draft.id });
    expect(f.repo.version("source_rule", draft.id, 1)?.data.status).toBe("proposed");
    expect(discoveredArticleUrl(active.feed.data, "https://example.com/blog/ai-new")).toBe(true);
    expect(discoveredArticleUrl(active.feed.data, "https://example.com/blog/unrelated")).toBe(false);
    expect(catalogPolicyForUrl("https://example.com/blog/unrelated", [active.feed]).policy).toBeUndefined();
    saveDiscoveredCandidates(f.repo, f.feed.id, [...f.links, ...f.links]);
    expect(f.repo.list("source_candidate").total).toBe(1);
    expect(f.smart.finish(f.conversation, "completed", "正文和排除项验证通过，规则已生效。").data.status).toBe("completed");
  } finally { await f.close(); }
});

test("scope, broad rules, fabricated samples and redirect/negative errors cannot enable a source", async () => {
  const f = await fixture();
  try {
    expect(() => f.smart.binding(f.repo.conversation("research", "other"))).toThrow("权限");
    for (const paths of [["/**"], ["/*"], ["/blog/(a+)+"], ["/blog/../../*"]]) expect(smartRuleSchema.safeParse({ ...f.rule, paths }).success).toBe(false);
    expect(() => f.smart.propose(f.conversation, { ...f.rule, samples: ["https://other.example/blog/ai-report"] }, 1, "fake")).toThrow("真实发现");
    expect(() => f.smart.propose(f.conversation, { ...f.rule, feedUrl: "https://other.example/feed" }, 1, "rss")).toThrow("发现入口");
    const draft = f.smart.propose(f.conversation, { ...f.rule, rejectUrls: [f.links[0].url, f.links[1].url] }, 1, "bad");
    const result = await f.smart.trial(f.conversation, draft.id, 1, f.signal, async () => full("https://example.com/privacy"));
    expect(result.data.trial?.passed).toBe(false); expect(result.data.trial?.failures.length).toBe(2);
    expect(() => f.smart.activate(f.conversation, draft.id, result.revision, "no")).toThrow();
    expect(f.repo.get<SourceFeed>("source_feed", f.feed.id)?.data.enabled).toBe(false); expect(f.repo.list("document_version").total).toBe(0);
  } finally { await f.close(); }
});

test("source edits, cancellation and failed trials preserve previous effective rules", async () => {
  const f = await fixture();
  try {
    const draft = f.smart.propose(f.conversation, f.rule, 1, "draft");
    const trial = await f.smart.trial(f.conversation, draft.id, 1, f.signal, async url => full(url));
    f.repo.put("source_feed", f.feed.id, { ...f.feed.data, status: "disabled", enabled: false }, 1);
    expect(() => f.smart.activate(f.conversation, draft.id, trial.revision, "stale")).toThrow("旧规则");
    await f.smart.inspect(f.conversation, f.signal, async () => f.links);
    const newer = f.smart.propose(f.conversation, f.rule, 2, "new");
    const aborted = new AbortController();
    await expect(f.smart.trial(f.conversation, newer.id, 1, aborted.signal, async url => { aborted.abort(); return full(url); })).rejects.toThrow();
    expect(f.repo.get("source_rule", newer.id)?.data.status).toBe("proposed");
    expect(f.repo.list("document_version").total).toBe(0);
    const verified = await f.smart.trial(f.conversation, newer.id, 1, f.signal, async url => full(url));
    const active = f.smart.activate(f.conversation, newer.id, verified.revision, "paused");
    expect(active.feed.data.enabled).toBe(false);
    await f.smart.inspect(f.conversation, f.signal, async () => f.links);
    const failed = f.smart.propose(f.conversation, f.rule, active.feed.revision, "failed");
    await expect(f.smart.trial(f.conversation, failed.id, 1, f.signal, async () => { throw new Error("HTTP 403"); })).rejects.toThrow("预算");
    expect(f.repo.get<SourceFeed>("source_feed", f.feed.id)?.data.smartRuleId).toBe(newer.id);
  } finally { await f.close(); }
});

test("AI rule activation never overrides a manual disable on an unverified source", async () => {
  const f = await fixture();
  try {
    const paused = f.repo.put<SourceFeed>("source_feed", f.feed.id, { ...f.feed.data, disabledByUser: true }, f.feed.revision);
    await f.smart.inspect(f.conversation, f.signal, async () => f.links);
    const rule = f.smart.propose(f.conversation, f.rule, paused.revision, "manual-off");
    const trial = await f.smart.trial(f.conversation, rule.id, rule.revision, f.signal, async url => full(url));
    const result = f.smart.activate(f.conversation, rule.id, trial.revision, "keep-off");
    expect(result.feed.data).toMatchObject({ status: "verified", enabled: false, disabledByUser: true });
    expect(result.feed.data.verifiedDocument).toBeDefined();
  } finally { await f.close(); }
});

test("single/batch admission shares durable scoped sessions; queued cancellation and duplicate clicks are safe", async () => {
  const f = await fixture(), service = new StudioService(f.home, f.repo);
  try {
    service.jobs.drain = async () => {};
    const first = service.recognizeSources([f.feed.id], "one");
    expect(service.recognizeSources([f.feed.id], "one")).toEqual(first);
    expect(service.recognizeSources([f.feed.id], "two").items[0].id).toBe(first.items[0].id);
    const record = first.items[0], chat = f.repo.conversation("research", record.id);
    const tools = service.tools(chat);
    expect(Object.keys(tools)).toContain("source_rule_trial"); expect(tools.article_save).toBeUndefined(); expect(tools.web_read).toBeDefined(); expect(tools.web_search).toBeDefined();
    service.cancelJob(record.data.jobId!);
    expect(f.repo.get<Recognition>("source_recognition", record.id)?.data.status).toBe("cancelled");
    const second = service.recognizeSources([f.feed.id], "three");
    expect(second.items[0].id).not.toBe(record.id);
    expect(f.repo.conversation("research", record.id).sessionId).toBe(chat.sessionId);
    service.cancelJob(second.items[0].data.jobId!);
  } finally { await service.close(); await f.close(); }
});

test("source hints remain in the durable queue, cancel independently and never compete with another source session", async () => {
  const f = await fixture(), service = new StudioService(f.home, f.repo);
  try {
    service.jobs.drain = async () => {};
    const first = service.recognizeSources([f.feed.id], "queued-hints").items[0], chat = f.repo.conversation("research", first.id);
    const initialRun = f.repo.get("research", first.id)!;
    f.repo.consume(first.id,'sourceTrials',3,3);
    const hint = await service.submit(chat, "只抓技术博客，可从 RSS 找到正文入口。", "queued-hint");
    expect(f.repo.usage(first.id)).toEqual([]);
    expect(hint?.data.state).toBe("queued");
    expect(f.repo.events(chat.id).some(event => event.kind === "harness.event")).toBe(false);
    const next = [...f.repo.scan<import("../lib/studio/repository").StudioJob>("job", { ownerId: first.id })].find(job => (job.data.input as any).intentId === hint!.id)!;
    service.cancelJob(next.id);
    expect(f.repo.get("intent", hint!.id)?.data.state).toBe("cancelled");
    expect(f.repo.get("research", first.id)?.data.status).toBe(initialRun.data.status);
    expect(service.jobs.read(first.data.jobId!).data.state).toBe("queued");
    const followup = service.accept(chat, "请保留教程栏目。", "goal-hint", [], "user", "goal");
    expect(service.accept(chat, "请保留教程栏目。", "goal-hint", [], "user", "goal").id).toBe(followup.id);
    expect(() => service.accept(f.conversation, "旧会话补充", "old-hint")).toThrow("另一个识别会话");
    const saved = f.repo.get<Recognition>("source_recognition", first.id)!;
    f.repo.put("source_recognition", saved.id, { ...saved.data, status: "completed" }, saved.revision);
    expect(service.recognizeSources([f.feed.id], "again").items[0].id).toBe(first.id);
    await service.cancelConversation(chat);
    expect([...f.repo.scan<import("../lib/studio/repository").StudioJob>("job", { ownerId: first.id })].every(job => job.data.state === "cancelled")).toBe(true);
    expect(f.repo.get("intent", followup.id)?.data.state).toBe("cancelled");
  } finally { await service.close(); await f.close(); }
});

test("native goal discovers scoped MCP tools, proposes/trials/activates and preserves the exact session after restart", async () => {
  const f = await fixture(); let service: StudioService, calls = 0;
  let started!: () => void, proceed!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; }), gate = new Promise<void>(resolve => { proceed = resolve; });
  class Adapter extends LlmAdapter {
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      calls++;
      if (calls === 1) { started(); await gate; }
      expect(options.tools?.some(tool => tool.name === "mcp__draft_studio__source_rule_trial")).toBe(true);
      expect(options.tools?.some(tool => tool.name === "mcp__draft_studio__article_save")).toBe(false);
      for (const name of ["web_search", "web_read"]) expect(options.tools?.some(tool => tool.name === `mcp__draft_studio__${name}`)).toBe(true);
      const record = [...f.repo.scan<Recognition>("source_recognition")].find(item => item.id !== "maintenance")!;
      const draft = f.repo.list("source_rule", { equals: { conversationId: record.data.conversationId }, limit: 1 }).items[0];
      const spec = !f.repo.get("source_inspection", record.id) ? { name: "source_inspect", args: {} }
        : !draft ? { name: "source_rule_propose", args: { rule: f.rule, expectedSourceRevision: f.repo.get("source_feed", f.feed.id)!.revision, idempotencyKey: "native-propose" } }
        : draft.data.status === "proposed" ? { name: "source_rule_trial", args: { ruleId: draft.id, expectedRevision: draft.revision } }
        : draft.data.status === "tested" ? { name: "source_rule_activate", args: { ruleId: draft.id, expectedRevision: draft.revision, idempotencyKey: "native-activate" } }
        : record.data.status === "running" ? { name: "source_recognition_finish", args: { status: "completed", summary: "已识别 AI 正文路径，实际正文与负例检查通过，规则已保存。" } } : undefined;
      if (spec) {
        yield { type: "block-start", index: 0, blockType: "tool-call" };
        yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId(`smart-${calls}`), name: `mcp__draft_studio__${spec.name}`, arguments: JSON.stringify(spec.args) } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      } else { yield { type: "finish", reason: { kind: "stop" } }; }
    }
  }
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const response = await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, { method: incoming.method, headers: incoming.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), service);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch { outgoing.writeHead(500); outgoing.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const options = { adapter: new Adapter(), mcpUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp` };
  service = new StudioService(f.home, f.repo, options);
  const inspect = service.sourceRecognition.inspect.bind(service.sourceRecognition), trial = service.sourceRecognition.trial.bind(service.sourceRecognition);
  service.sourceRecognition.inspect = (conversation, signal) => inspect(conversation, signal, async () => f.links);
  service.sourceRecognition.trial = (conversation, id, revision, signal) => trial(conversation, id, revision, signal, async url => full(url));
  try {
    const target = service.recognizeSources([f.feed.id], "native").items[0], chat = f.repo.conversation("research", target.id);
    await ready;
    const early = service.accept(chat, "先关注 AI 技术正文，排除关于我们。", "early-hint");
    const earlyJob = [...f.repo.scan<import("../lib/studio/repository").StudioJob>("job", { ownerId: target.id })].find(item => (item.data.input as any).intentId === early.id)!;
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(service.jobs.read(earlyJob.id).data.state).toBe("queued"); expect(calls).toBe(1);
    proceed();
    const job = await service.jobs.wait(target.data.jobId!, 10000);
    expect(job.data.state).toBe("succeeded");
    expect((await service.jobs.wait(earlyJob.id, 10000)).data.state).toBe("succeeded");
    expect(f.repo.get<Recognition>("source_recognition", target.id)?.data.status).toBe("completed");
    expect(f.repo.get<SourceFeed>("source_feed", f.feed.id)?.data.smartRuleId).toBeDefined();
    const runtime = await service.getRuntime(), { agent } = await runtime.get(chat); await agent.whenIdle();
    expect(runtime.ctx.goals.get(agent)?.phase).toBe("complete");
    const results = f.repo.events(chat.id, 0, 500).filter(event => event.kind === "harness.event" && (event.data as { type: string }).type === "tool/result");
    expect(results.length).toBe(6); expect(JSON.stringify(results)).not.toContain('"isError":true');
    const followup = service.accept(chat, "请参考已验证的栏目，补充说明为什么排除导航。", "user-hint");
    expect(service.accept(chat, "请参考已验证的栏目，补充说明为什么排除导航。", "user-hint").id).toBe(followup.id);
    expect(() => service.accept(chat, "another hint", "next-hint")).toThrow("处理中");
    const continuation = [...f.repo.scan<import("../lib/studio/repository").StudioJob>("job", { ownerId: target.id })].find(item => (item.data.input as any).intentId === followup.id)!;
    expect((await service.jobs.wait(continuation.id, 10000)).data.state).toBe("succeeded");
    await agent.whenIdle();
    expect(f.repo.get("intent", followup.id)?.data.state).toBe("accepted");
    expect(f.repo.conversation("research", target.id).sessionId).toBe(chat.sessionId);
    expect(f.repo.get<Recognition>("source_recognition", target.id)?.data.jobId).toBe(continuation.id);
    service.jobs.drain = async () => {};
    const deferred = service.accept(chat, "补充说明这些路径的适用范围。", "restart-hint");
    const deferredJob = [...f.repo.scan<import("../lib/studio/repository").StudioJob>("job", { ownerId: target.id })].find(item => (item.data.input as any).intentId === deferred.id)!;
    await service.close(); const before = calls;
    service = new StudioService(f.home, f.repo, options); await service.recover();
    expect((await service.jobs.wait(deferredJob.id, 10000)).data.state).toBe("succeeded");
    expect(calls).toBeGreaterThan(before); expect(f.repo.conversation("research", target.id).sessionId).toBe(chat.sessionId);
    expect(f.repo.get("intent", deferred.id)?.data.state).toBe("accepted");
    await service.close(); const after = calls;
    service = new StudioService(f.home, f.repo, options); await service.recover();
    expect(calls).toBe(after);
  } finally { proceed(); await service.close(); await new Promise<void>(resolve => server.close(() => resolve())); await f.close(); }
}, 30000);
