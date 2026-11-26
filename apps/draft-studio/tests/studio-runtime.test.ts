import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LlmAdapter, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioRuntime } from "../lib/studio/runtime";
import { StudioChatAdapter } from "../lib/studio/chat-adapter";
import { StudioService } from "../lib/studio/service";
import { textModelPresets } from "../lib/studio/text-models";

class ScriptAdapter extends LlmAdapter {
  requests: GenerateOptions[] = [];
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options);
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "text-delta", index: 0, text: "已记住" };
    yield { type: "block-end", index: 0, block: { type: "text", text: "已记住" } };
    yield { type: "usage", usage: { inputTokens: 12, outputTokens: 4 } };
    yield { type: "finish", reason: { kind: "stop" } };
  }
}

test("legacy context readings recover routed capacity without generating or rewriting session history", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-context-")), repository = new StudioRepository(path.join(home, "db.sqlite"));
  const adapter = new ScriptAdapter(), options = { home, repository, adapter, provider: "test", model: "test", skillRoots: [] };
  let runtime = await StudioRuntime.create(options);
  try {
    const chat = repository.conversation("project", "legacy");
    expect((await runtime.contextStatus(chat)).pressure.projectedTokens).toBeUndefined();
    await runtime.prompt(chat, "Remember the original evidence."); await (await runtime.get(chat)).agent.whenIdle();
    const before = await runtime.contextStatus(chat);
    expect(before.pressure.pressureTokens).toBeGreaterThan(0); expect(before.pressure.contextWindow).toBeUndefined();
    await runtime.close();
    class CapacityAdapter extends ScriptAdapter {
      override async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 65536 } }; }
    }
    const restoredAdapter = new CapacityAdapter();
    runtime = await StudioRuntime.create({ ...options, adapter: restoredAdapter });
    const restored = await runtime.contextStatus(chat);
    expect(restored).toMatchObject({ sessionId: chat.sessionId, pressure: { ...before.pressure, contextWindow: 65536 }, compacting: false });
    // Closing and restoring may append a native lifecycle marker; measuring
    // the already-restored session must itself leave its log unchanged.
    expect((await runtime.inspect(chat)).projections.values.contextPressure).toEqual(restored.pressure);
    expect(restoredAdapter.requests).toHaveLength(0);
    expect((await runtime.contextStatus(chat)).revision).toBe(restored.revision);
    await runtime.prompt(chat, "Continue with a longer new piece of evidence."); await (await runtime.get(chat)).agent.whenIdle();
    expect((await runtime.contextStatus(chat)).revision).toBeGreaterThan(before.revision);
    expect(restoredAdapter.requests).toHaveLength(1);
  } finally { await runtime.close(); repository.close(); await rm(home, { recursive: true, force: true }); }
}, 20000);

test("existing GLM-5.3 Flash sessions show 512000 and dispatch input above the old 65536 limit", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-glm-context-")), repository = new StudioRepository(path.join(home, "db.sqlite"));
  const { model, url } = textModelPresets.bigmodel;
  class GlmFixture extends StudioChatAdapter {
    legacy = true;
    fixture = new ScriptAdapter();
    override async resolveModel(provider: string, modelId: string) {
      const info = await super.resolveModel(provider, modelId);
      return this.legacy ? { ...info, context: { contextWindow: 65_536 } } : info;
    }
    override stream(request: GenerateOptions) { return this.fixture.stream(request); }
  }
  const adapter = new GlmFixture(() => ({ model, baseURL: url, apiKey: "fixture" }));
  const options = { home, repository, adapter, provider: "draft-studio-chat", model, skillRoots: [] };
  let runtime = await StudioRuntime.create(options);
  try {
    const chat = repository.conversation("project", "legacy-glm");
    await runtime.prompt(chat, "Remember the original evidence.");
    await (await runtime.get(chat)).agent.whenIdle();
    const saved = await runtime.contextStatus(chat);
    expect(saved.pressure.contextWindow).toBe(65_536);
    await runtime.close();
    repository.put("session_config", chat.id, { providers: { chat: { model } } }, 0);
    repository.put("chat_context", chat.id, saved, 0);
    const service = new StudioService(home, repository);
    try {
      expect(await service.conversationContext(chat)).toMatchObject({ ...saved, pressure: { ...saved.pressure, contextWindow: 512_000 } });
    } finally { await service.close(); }

    adapter.legacy = false;
    runtime = await StudioRuntime.create(options);
    const input = "Evidence details. ".repeat(16_000);
    expect(input.length / 4).toBeGreaterThan(65_536);
    await runtime.prompt(chat, input);
    const { agent } = await runtime.get(chat); await agent.whenIdle();
    expect(adapter.fixture.requests).toHaveLength(2);
    expect(JSON.stringify(adapter.fixture.requests[1]?.messages)).toContain(input);
    expect(agent.session.requestContext()?.contextWindow).toBe(512_000);
    expect((await runtime.contextStatus(chat)).pressure.contextWindow).toBe(512_000);
  } finally { await runtime.close(); repository.close(); await rm(home, { recursive: true, force: true }); }
}, 30000);

test("inspect-only session materializes its header and an older empty diagnostic keeps its identity", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-empty-session-")), repository = new StudioRepository(path.join(home, "db.sqlite"));
  const adapter = new ScriptAdapter(), options = { home, repository, adapter, provider: "test", model: "test", skillRoots: [] };
  let runtime: StudioRuntime | undefined;
  try {
    runtime = await StudioRuntime.create(options);
    const chat = repository.conversation("research", "capability-discovery");
    repository.sessionState(chat.id, "ready");
    await runtime.inspect(repository.conversation("research", "capability-discovery"));
    await runtime.close(); runtime = await StudioRuntime.create(options);
    await runtime.inspect(repository.conversation("research", "capability-discovery"));
    expect(String((await runtime.get(chat)).agent.session.id)).toBe(chat.sessionId);
    expect(adapter.requests).toHaveLength(0);
    const lost = repository.conversation("project", "lost-user-project"); repository.sessionState(lost.id, "ready");
    await expect(runtime.inspect(repository.conversation("project", "lost-user-project"))).rejects.toThrow("原会话数据缺失");
  } finally { await runtime?.close(); repository.close(); await rm(home, { recursive: true, force: true }); }
}, 20000);
test("real Harness objects share one Context, isolate sessions and resume exact persisted identity", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-runtime-"));
  const repository = new StudioRepository(path.join(home, "db", "workspace.sqlite"));
  const adapter = new ScriptAdapter();
  const options = { home, repository, adapter, provider: "test", model: "test", skillRoots: [] };
  let runtime: StudioRuntime | undefined;
  try {
    runtime = await StudioRuntime.create(options);
    const first = repository.conversation("project", "one"), other = repository.conversation("project", "two");
    expect(repository.conversation("project", "one").sessionId).toBe(first.sessionId);
    await runtime.prompt(first, "remember unique-first");
    await (await runtime.get(first)).agent.whenIdle();
    await runtime.prompt(other, "unique-second");
    await (await runtime.get(other)).agent.whenIdle();
    expect(runtime.ctx.agents.list()).toHaveLength(2);
    expect(JSON.stringify(adapter.requests[1].messages)).not.toContain("unique-first");
    expect(repository.events(first.id).some(event => event.kind === "harness.event")).toBe(true);
    await runtime.close();
    runtime = await StudioRuntime.create(options);
    await runtime.prompt(repository.conversation("project", "one"), "continue");
    await (await runtime.get(first)).agent.whenIdle();
    expect(JSON.stringify(adapter.requests.at(-1)?.messages)).toContain("unique-first");
    expect(String((await runtime.get(first)).agent.session.id)).toBe(first.sessionId);
    const inspection = await runtime.inspect(first);
    expect(inspection.tools.some(tool => tool.name === "skill")).toBe(true);
    expect(inspection.tools.some(tool => tool.name === "todo_write")).toBe(true);
  } finally { await runtime?.close(); repository.close(); await rm(home, { recursive: true, force: true }); }
}, 20_000);

test("record concurrency, durable budgets and event replay reject conflicting writes", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-repo-"));
  const repo = new StudioRepository(path.join(home, "workspace.sqlite"));
  try {
    repo.put("project", "one", { title: "第一篇" }, 0);
    expect(() => repo.put("project", "one", { title: "覆盖" }, 0)).toThrow("已存在");
    const conversation = repo.conversation("research", "run");
    const event = repo.append(conversation.id, "progress", { phase: "read" }, "stable-event");
    expect(repo.append(conversation.id, "progress", {}, "stable-event").seq).toBe(event.seq);
    expect(repo.events(conversation.id, event.seq)).toHaveLength(0);
    expect(repo.acquire("session", "a")).toBe(true); expect(repo.acquire("session", "b")).toBe(false);
    repo.consume("round", "reads", 2); repo.consume("round", "reads", 2);
    expect(() => repo.consume("round", "reads", 2)).toThrow("预算");
    expect(repo.once("create", "k", "a", () => ({ n: 1 }))).toEqual({ n: 1 });
    expect(repo.once("create", "k", "a", () => ({ n: 2 }))).toEqual({ n: 1 });
    expect(() => repo.once("create", "k", "b", () => ({}))).toThrow("不同输入");
    expect(repo.list("project", { q: "第一" }).total).toBe(1);
    for (let n = 0; n < 230; n++) repo.put("asset", `a-${String(n).padStart(3, "0")}`, { ownerId: n % 2 ? "p" : "other", ownerType: "project", stale: false }, 0);
    const owned = [...repo.scan("asset", { ownerId: "p", stale: false })];
    expect(owned).toHaveLength(115); expect(new Set(owned.map(row => row.id)).size).toBe(115);
    for (const row of repo.scan("asset", { ownerId: "p", stale: false })) repo.put("asset", row.id, { ...row.data, stale: true }, row.revision);
    expect([...repo.scan("asset", { ownerId: "p", stale: false })]).toHaveLength(0);
    expect(repo.list("asset", { equals: { ownerId: "other", stale: false } }).total).toBe(115);
    expect(() => [...repo.scan("asset", { "invalid') OR 1=1 --": "x" })]).toThrow("筛选字段");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test('review request proposals cap the next request at remaining stage output before charging the parent',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'review-output-cap-')),repo=new StudioRepository(path.join(home,'db.sqlite'));const adapter=new ScriptAdapter();const runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'test',model:'test',skillRoots:[],route:async()=>({provider:'test',model:'test',maxTokens:12000})});
 try{const parent=repo.conversation('project','p'),review=repo.conversation('research','review:bounded');const {StudioExecutionBudget}=await import('../lib/studio/execution-budget');const budget=new StudioExecutionBudget(repo);budget.start(parent);repo.put('execution_parent',review.id,{conversationId:parent.id},0);repo.put('review_input',review.id,{plan:{mode:'full'}},0);repo.put('review_usage',review.id,{outputTokens:23950},0);
 await runtime.prompt(review,'check');const handle=await runtime.get(review);await handle.agent.whenIdle();expect(adapter.requests[0].maxTokens).toBe(50);
 await runtime.prompt(review,'continue');await handle.agent.whenIdle();expect(adapter.requests[1].maxTokens).toBe(46);
 const usage=repo.get('review_usage',review.id)!;repo.put('review_usage',review.id,{outputTokens:24000},usage.revision);const before=budget.status(parent)!.requests;
 await runtime.prompt(review,'no budget');await handle.agent.whenIdle();expect(adapter.requests).toHaveLength(2);expect(budget.status(parent)!.requests).toBe(before);expect(repo.get('review_stop',review.id)?.data.reason).toBe('stage_output_limit');
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});
