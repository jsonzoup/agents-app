import { test, expect } from "bun:test";
import { createServer } from "node:http";
import { StudioChatAdapter, compatibleUsage } from "../lib/studio/chat-adapter";
import type { GenerateOptions, StreamChunk } from "@deepseek-ai/dsh-llm";
import { resolveRetryPolicy } from "@deepseek-ai/dsh-llm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
test("compatible cache usage is translated into non-overlapping DSH buckets", () => {
  expect(compatibleUsage({prompt_tokens:100,completion_tokens:10,prompt_tokens_details:{cached_tokens:80}})).toEqual({inputTokens:20,outputTokens:10,cacheReadTokens:80,totalTokens:110});
  expect(compatibleUsage({prompt_tokens:100,completion_tokens:10,prompt_cache_hit_tokens:75,prompt_cache_miss_tokens:25})).toEqual({inputTokens:25,outputTokens:10,cacheReadTokens:75,totalTokens:110});
  expect(compatibleUsage({prompt_tokens:100,completion_tokens:10})).toEqual({inputTokens:100,outputTokens:10,totalTokens:110});
  expect(compatibleUsage({prompt_tokens:100,completion_tokens:10,prompt_tokens_details:{cached_tokens:101}})).toEqual({inputTokens:100,outputTokens:10,totalTokens:110});
  expect(compatibleUsage({prompt_tokens:100})).toBeUndefined();
});
import { StudioRepository } from "../lib/studio/repository";
import { StudioRuntime } from "../lib/studio/runtime";

test("finish marker survives a trailing socket failure or open socket, while retaining trailing usage", async () => {
  const original = globalThis.fetch;
  const adapter = new StudioChatAdapter(() => ({ baseURL: "https://fixture.example", apiKey: "fixture", model: "fixture" }));
  try {
    for (const mode of ["reset", "open", "usage"] as const) {
      let reads = 0, cancelled = false;
      globalThis.fetch = (async () => ({ ok: true, body: { getReader: () => ({
        read: async () => {
          reads++;
          if (reads === 1) return { done: false, value: new TextEncoder().encode('data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\n') };
          if (mode === "reset") throw new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } });
          if (mode === "open") return new Promise(() => {});
          return { done: false, value: new TextEncoder().encode('data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":2}}\n\ndata: [DONE]\n\n') };
        }, cancel: async () => { cancelled = true; }, releaseLock: () => {},
      }) } })) as unknown as typeof fetch;
      const chunks: StreamChunk[] = [];
      for await (const chunk of adapter.stream({ model: "fixture", messages: [] } as unknown as GenerateOptions)) chunks.push(chunk);
      expect(chunks.at(-1)).toEqual({ type: "finish", reason: { kind: "stop" } });
      expect(cancelled).toBe(true);
      if (mode === "usage") expect(chunks.find(chunk => chunk.type === "usage")).toMatchObject({ usage: { inputTokens: 11, outputTokens: 2 } });
    }
  } finally { globalThis.fetch = original; }
}, 5000);

test("compatible SSE ends on DONE while gateway socket remains open and preserves trailing usage", async () => {
  let closed = false;
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {}
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write('data: {"choices":[{"delta":{"content":"已完成"}}]}\n\n');
    res.write('data: {"choices":[{"finish_reason":"stop","delta":{}}]}\n\n');
    res.write('data: {"usage":{"prompt_tokens":12,"completion_tokens":3,"prompt_tokens_details":{"cached_tokens":9}},"choices":[]}\n\n');
    // Deliberately do not res.end(): transport EOF is not protocol completion.
    res.write('data: [DONE]\n\n'); res.on("close", () => { closed = true; });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 2000);
  try {
    const adapter = new StudioChatAdapter(() => ({ baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, apiKey: "fixture", model: "fixture" }));
    const chunks: StreamChunk[] = [];
    for await (const chunk of adapter.stream({ model: "fixture", messages: [], signal: controller.signal } as unknown as GenerateOptions)) chunks.push(chunk);
    expect(controller.signal.aborted).toBe(false);
    expect(chunks.some(chunk => chunk.type === "usage" && chunk.usage.inputTokens === 3 && chunk.usage.cacheReadTokens === 9 && chunk.usage.totalTokens === 15)).toBe(true);
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(chunks.some(chunk => chunk.type === "block-end" && chunk.block.type === "text" && chunk.block.text === "已完成")).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 30)); expect(closed).toBe(true);
  } finally { clearTimeout(timer); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}, 5000);

test("official retry resumes the same failed model step after a socket reset without repeating successful tools", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-model-retry-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let requests = 0, toolExecutions = 0;
  const bodies: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    bodies.push(JSON.parse(body)); requests++;
    if (requests === 2) { req.socket.destroy(); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const delta = requests === 1 ? { tool_calls: [{ index: 0, id: "read-once", function: { name: "fixture_read", arguments: "{}" } }] } : { content: "研究已继续，使用已有资料。" };
    res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: requests === 1 ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const adapter = new StudioChatAdapter(() => ({ baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, apiKey: "fixture", model: "fixture" }));
  const runtime = await StudioRuntime.create({ home, repository: repo, adapter, provider: "test", model: "fixture", skillRoots: [], setup: async ctx => {
    ctx.tools.register({ name: "fixture_read", description: "Read once", parameters: { type: "object", properties: {} }, output: { schema: { type: "object", properties: { found: { type: "boolean" } }, required: ["found"] }, render: () => [{ type: "text", text: "资料已读取" }] }, execute: async () => { toolExecutions++; return { found: true }; } });
  } });
  try {
    const conversation = repo.conversation("research", "retry");
    await runtime.prompt(conversation, "读取并研究"); const { agent } = await runtime.get(conversation); await agent.whenIdle();
    expect(requests).toBe(3); expect(toolExecutions).toBe(1); expect(bodies[1]).toEqual(bodies[2]);
    const events = agent.session.snapshotEvents();
    expect(events.filter(e => e.type === "turn/start")).toHaveLength(1);
    expect(events.filter(e => e.type === "llm/retry")).toHaveLength(1);
    expect(events.find(e => e.type === "llm/retry")?.data).toMatchObject({ retry: 1, maxRetries: 5, failure: { code: "TRANSPORT" } });
    expect(events.findLast(e => e.type === "turn/end")?.data).toMatchObject({ reason: { kind: "completed" } });
    expect(events.filter(e => e.type === "tool/result")).toHaveLength(1);
  } finally { await runtime.close(); repo.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(home, { recursive: true, force: true }); }
}, 10000);

test("adapter classifies HTTP failures, redacts provider bodies and preserves explicit cancellation", async () => {
  const original = globalThis.fetch;
  const adapter = new StudioChatAdapter(() => ({ baseURL: "https://fixture.example", apiKey: "fixture-private-key", model: "fixture" }));
  const collect = async (signal?: AbortSignal) => { for await (const _chunk of adapter.stream({ model: "fixture", messages: [], signal } as unknown as GenerateOptions)) {} };
  try {
    for (const [status, code] of [[401, "INVALID_CREDENTIAL"], [403, "INVALID_CREDENTIAL"], [400, "INVALID_REQUEST"], [429, "RATE_LIMIT"], [503, "SERVER"], [504, "TIMEOUT"]] as const) {
      globalThis.fetch = (async () => new Response("fixture-private-key provider-body-secret", { status, headers: { "retry-after": "2" } })) as unknown as typeof fetch;
      try { await collect(); throw new Error("expected failure"); } catch (error) {
        expect(error).toMatchObject({ code, failure: { status, providerRetryAfterMs: 2000 } });
        expect(String(error)).not.toContain("secret"); expect(String(error)).not.toContain("fixture-private-key");
      }
    }
    globalThis.fetch = (async () => { throw new TypeError("fetch failed at fixture-private-key", { cause: { code: "ECONNRESET" } }); }) as unknown as typeof fetch;
    await expect(collect()).rejects.toMatchObject({ code: "TRANSPORT" });
    const controller = new AbortController(), cancelled = new Error("user-cancelled"); controller.abort(cancelled);
    await expect(collect(controller.signal)).rejects.toBe(cancelled);
    globalThis.fetch = (async () => new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n', { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
    await expect(collect()).rejects.toMatchObject({ code: "TRANSPORT" });
    globalThis.fetch = (async () => new Response('data: provider-body-secret\n\n')) as unknown as typeof fetch;
    await expect(collect()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  } finally { globalThis.fetch = original; }
});

test("provider content rejection is explicit and never exposes provider prose", async () => {
  const original = globalThis.fetch;
  const adapter = new StudioChatAdapter(() => ({ baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4', apiKey: 'fixture-private-key', model: 'glm-5.3-flash' }));
  const collect = async () => { for await (const _chunk of adapter.stream({ model: 'glm-5.3-flash', messages: [] } as unknown as GenerateOptions)) {} };
  try {
    for (const response of [
      () => Response.json({ error: { code: '1301', message: 'fixture-private-key private article text' } }, { status: 400 }),
      () => new Response('data: {"error":{"code":"1301","message":"private article text"}}\n\n'),
      () => new Response('data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"content_filter"}]}\n\n'),
    ]) {
      globalThis.fetch = (async () => response()) as unknown as typeof fetch;
      try { await collect(); throw new Error('expected rejection'); } catch (error) {
        expect(error).toMatchObject({ code: 'CONTENT_FILTER' });
        expect(String(error)).toContain('内容安全检查');
        expect(String(error)).not.toContain('private');
      }
    }
    // A numeric code is provider-specific; other gateways cannot claim this meaning.
    const other = new StudioChatAdapter(() => ({ baseURL: 'https://fixture.example', apiKey: 'fixture', model: 'fixture' }));
    globalThis.fetch = (async () => Response.json({ error: { code: '1301', message: 'private' } }, { status: 400 })) as unknown as typeof fetch;
    await expect((async () => { for await (const _chunk of other.stream({ model: 'fixture', messages: [] } as unknown as GenerateOptions)) {} })()).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  } finally { globalThis.fetch = original; }
});

test("provider error inspection bounds bodies and cancels stalled error streams", async () => {
  const original = globalThis.fetch;
  const adapter = new StudioChatAdapter(() => ({ baseURL: 'https://fixture.example', apiKey: 'fixture', model: 'fixture' }));
  try {
    for (const stalled of [false, true]) {
      let cancelled = false;
      globalThis.fetch = (async () => new Response(new ReadableStream({
        start(controller) { if (!stalled) controller.enqueue(new Uint8Array(16_385)); },
        cancel() { cancelled = true; },
      }), { status: 400 })) as unknown as typeof fetch;
      await expect((async () => { for await (const _chunk of adapter.stream({ model: 'fixture', messages: [] } as unknown as GenerateOptions)) {} })()).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
      expect(cancelled).toBe(true);
    }
  } finally { globalThis.fetch = original; }
}, 3000);

test("native retries exhaust a finite budget, never retry authentication or content rejection, and cancellation stops backoff", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-retry-budget-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const original = globalThis.fetch;
  let requests = 0, status = 503, contentRejected = false;
  class FastAdapter extends StudioChatAdapter {
    override providerRetryPolicy() { return resolveRetryPolicy({ mode: "normal", maxRetries: 2, backoff: { initialDelayMs: 10, maxDelayMs: 20, jitterRatio: 0 } }, "test"); }
  }
  globalThis.fetch = (async () => { requests++; return new Response(contentRejected ? JSON.stringify({ error: { code: 'content_policy_violation', message: 'private' } }) : "private", { status }); }) as unknown as typeof fetch;
  const runtime = await StudioRuntime.create({ home, repository: repo, adapter: new FastAdapter(() => ({ baseURL: "https://fixture.example", apiKey: "fixture", model: "fixture" })), provider: "test", model: "fixture", skillRoots: [] });
  try {
    const run = async (id: string) => { const c = repo.conversation("research", id); await runtime.prompt(c, "继续"); const { agent } = await runtime.get(c); await agent.whenIdle(); return agent.session.snapshotEvents(); };
    let events = await run("server"); expect(requests).toBe(3); expect(events.filter(e => e.type === "llm/retry")).toHaveLength(2);
    expect(events.findLast(e => e.type === "turn/end")?.data).toMatchObject({ reason: { kind: "error", error: { code: "SERVER" } } });
    status = 401; requests = 0; events = await run("auth"); expect(requests).toBe(1); expect(events.filter(e => e.type === "llm/retry")).toHaveLength(0);
    status = 400; requests = 0; contentRejected = true; events = await run('content'); expect(requests).toBe(1); expect(events.filter(e => e.type === 'llm/retry')).toHaveLength(0);
    expect(events.findLast(e => e.type === 'turn/end')?.data).toMatchObject({ reason: { kind: 'error', error: { code: 'CONTENT_FILTER' } } });
    contentRejected = false;
    status = 503; requests = 0; const c = repo.conversation("research", "cancel");
    const { agent } = await runtime.get(c);
    // Cancel at the retry notification. Waiting for prompt's durable flush
    // before cancelling can exceed this fixture's 10ms backoff under disk load.
    const waiting = new Promise<void>((resolve, reject) => runtime.ctx.on("session/event", (session, event) => {
      if (String(session.id) === c.sessionId && event.type === "llm/retry") void runtime.cancel(c).then(resolve, reject);
    }));
    await runtime.prompt(c, "继续"); await waiting; await agent.whenIdle();
    expect(requests).toBe(1); expect(agent.session.snapshotEvents().filter(e => e.type === "llm/retry-started")).toHaveLength(0);
  } finally { globalThis.fetch = original; await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 10000);

test("production chat retry policy accepts long provider cooldowns and gives rate limits bounded recovery", () => {
  const adapter = new StudioChatAdapter(() => ({ baseURL: "https://fixture.example", apiKey: "fixture", model: "fixture" }));
  expect(adapter.providerRetryPolicy("draft-studio-chat")).toMatchObject({ mode: "normal", maxRetries: 8, maxDelayMs: 120_000 });
  expect(adapter.providerRetryPolicy("draft-studio-inspection")).toMatchObject({ mode: "normal", maxRetries: 3, maxDelayMs: 120_000 });
});
