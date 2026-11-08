import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LlmAdapter, type GenerateOptions, type StreamChunk, createUserMessage } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioRuntime } from "../lib/studio/runtime";
import { chatEvent, chatCapabilities } from "../lib/studio/chat-transport";
import { bindTaskPrompt, taskInstructions, publicGoalValue } from "../lib/studio/task-prompt";
import { conversationEvents } from "../lib/studio/http";
import { StudioService } from "../lib/studio/service";
import { createServer } from "node:http";
import { handleStudioMcp } from "../lib/studio/mcp";

class Capture extends LlmAdapter {
  requests: GenerateOptions[] = [];
  async *stream(input: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(input);
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "block-end", index: 0, block: { type: "text", text: "已处理" } };
    yield { type: "finish", reason: { kind: "stop" } };
  }
}

test("native first step receives literal task rules as system only; restore, followup and scope stay correct", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-task-prompt-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new Capture();
  const options = { home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [] };
  let runtime = await StudioRuntime.create(options);
  try {
    const chat = repo.conversation("project", "one"), rules = "INTERNAL_RULE_CANARY {{not_a_variable}}", request = "请为我写一篇文章。";
    await runtime.prompt(chat, request, undefined, "chat", undefined, { kind: "generation", version: 1, instructions: rules, context: "UNTRUSTED_DOCUMENT_CANARY" });
    await (await runtime.get(chat)).agent.whenIdle();
    const first = adapter.requests[0];
    expect(JSON.stringify(first.messages.filter(m => m.role === "system"))).toContain(rules);
    expect(JSON.stringify(first.messages.filter(m => m.role === "system"))).not.toContain("UNTRUSTED_DOCUMENT_CANARY");
    expect(JSON.stringify(first.messages)).toContain("UNTRUSTED_DOCUMENT_CANARY");
    expect(JSON.stringify(first.messages.filter(m => m.role === "user"))).not.toContain("INTERNAL_RULE_CANARY");
    expect(JSON.stringify(first.messages.filter(m => m.role === "user"))).toContain(request);
    expect(JSON.stringify(repo.events(chat.id).map(e => chatEvent(e, repo)))).not.toContain("INTERNAL_RULE_CANARY");
    expect(JSON.stringify(repo.events(chat.id).map(e => chatEvent(e, repo)))).not.toContain("UNTRUSTED_DOCUMENT_CANARY");
    await runtime.close(); runtime = await StudioRuntime.create(options);
    const handle = await runtime.get(chat);
    const assembly = await handle.agent.ctx.systemPrompt.assemble({ scope: handle.agent });
    expect(JSON.stringify(assembly.sections)).toContain(rules);
    expect(adapter.requests).toHaveLength(1);
    await runtime.prompt(chat, "只聊一下，不继续上一轮生成。"); await handle.agent.whenIdle();
    expect(JSON.stringify(adapter.requests.at(-1)!.messages.filter(m => m.role === "system").at(-1))).not.toContain("INTERNAL_RULE_CANARY");
    const other = repo.conversation("project", "other"); await runtime.prompt(other, "另一篇"); await (await runtime.get(other)).agent.whenIdle();
    expect(JSON.stringify(adapter.requests.at(-1))).not.toContain("INTERNAL_RULE_CANARY");
    const research = repo.conversation("research", "r");
    bindTaskPrompt(repo, research, "first", { kind: "entity-profile", version: 1, instructions: rules });
    expect(() => bindTaskPrompt(repo, research, "first", { kind: "entity-profile", version: 1, instructions: "changed" })).toThrow("快照不一致");
    bindTaskPrompt(repo, research, "clue");
    bindTaskPrompt(repo, research, "queued", { kind: "hotspot", version: 1, instructions: "QUEUED_CANARY" });
    expect(taskInstructions(repo, research, ["first", "clue"])).toBe(rules);
    expect(taskInstructions(repo, other, ["first"])).toBe("");
    expect(taskInstructions(repo, research, ["first", "clue", "queued"])).toBe("QUEUED_CANARY");
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 20000);

test("legacy entity template is projected to request in acceptance, replay, SSE and pages; human text and attachments survive", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-task-legacy-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const chat = repo.conversation("research", "entity"); repo.put("research", "entity", { title: "知识条目补全：deepseek" }, 0);
    const request = "为知识库研究并补全实体「deepseek」的真实简介", text = `${request}。先加载 draft-studio-research；INTERNAL_LEGACY_CANARY`;
    const message = createUserMessage({ content: [{ type: "text", text }], source: { kind: "user" } });
    repo.put("intent", "old", { conversation: chat, text, message, source: "user" }, 0);
    const pending = repo.append(chat.id, "input.accepted", { text, messageId: message.id, source: "user" });
    const event = repo.append(chat.id, "harness.event", { seq: 1, type: "user/message", data: { ...message, content: [...message.content, { type: "file", attachment: { attachmentId: "keep", bytes: 1 } }] } });
    expect((chatEvent(pending, repo).data as any).text).toBe(request);
    expect(JSON.stringify(chatEvent(event, repo))).toContain("keep");
    expect(JSON.stringify(repo.history(chat.id).events.map(e => chatEvent(e, repo)))).not.toContain("INTERNAL_LEGACY_CANARY");
    const reader = conversationEvents(repo, chat.id, 0, new AbortController().signal, 1000, true).getReader();
    const streamed = new TextDecoder().decode((await reader.read()).value); await reader.cancel();
    expect(streamed).not.toContain("INTERNAL_LEGACY_CANARY"); expect(streamed).toContain(request);
    expect(JSON.stringify(repo.events(chat.id))).toContain("INTERNAL_LEGACY_CANARY");
    repo.append(chat.id, "harness.event", { seq: 3, type: "tool/call", data: { callId: "goal", name: "get_goal", arguments: "{}" } });
    const goalResult = repo.append(chat.id, "harness.event", { seq: 4, type: "tool/result", data: { message: { toolCallId: "goal", content: [{ type: "text", text: JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ goal: { objective: text, phase: "complete" } }) }] }) }] } } });
    expect(JSON.stringify(chatEvent(goalResult, repo))).not.toContain("INTERNAL_LEGACY_CANARY");
    expect(JSON.stringify(chatEvent(goalResult, repo))).toContain(request);
    const capability = { sessionId: chat.sessionId, status: "idle", tools: [], skills: [], projections: { values: { goal: { goal: { objective: text, phase: "complete" } }, systemPrompt: "PRIVATE" } } };
    expect(JSON.stringify(chatCapabilities(capability, repo, chat.id))).not.toContain("INTERNAL_LEGACY_CANARY");
    expect(JSON.stringify(chatCapabilities(capability, repo, chat.id))).not.toContain("PRIVATE");
    const unchanged = '{ "status": "done", "value": 0, "arguments": "{}" }';
    expect(publicGoalValue(repo, chat.id, unchanged)).toBe(unchanged);
    const formatted = { content: [{ type: "text", text: '"done"' }, { type: "text", text: '1.00' }] };
    expect(publicGoalValue(repo, chat.id, formatted)).toBe(formatted);
    const human = createUserMessage({ content: [{ type: "text", text }], source: { kind: "user" } });
    const humanEvent = repo.append(chat.id, "harness.event", { seq: 2, type: "user/message", data: human });
    expect(JSON.stringify(chatEvent(humanEvent, repo))).toContain("INTERNAL_LEGACY_CANARY");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("real admission keeps research, hotspot and generation requests concise and their complete instructions durable", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-task-admission-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  (service as unknown as { executeIntent: () => Promise<void> }).executeIntent = async () => {};
  try {
    const entity = service.researchEntity("deepseek", "entity");
    const schedule = service.scheduler.ensureDefault();
    const research = service.scheduler.runNow(schedule.id, "research");
    const hotspots = service.hotspots.run("hotspots");
    const project = service.createProject("文章", "article", "new");
    service.requestGeneration(project.project.id, { channels: ["wechat"], outputs: ["title", "text"], instruction: "用日常语言" }, project.project.revision, "generation");
    for (const intent of repo.scan<any>("intent")) {
      expect(intent.data.text.length).toBeLessThan(160);
      expect(intent.data.task.instructions.length).toBeGreaterThan(100);
      expect(intent.data.message.content).toEqual([{ type: "text", text: intent.data.text }]);
      expect(repo.get<any>("task_prompt", `${intent.data.conversation.id}:${intent.data.message.id}`)?.data.task).toEqual(intent.data.task);
      expect(JSON.stringify(repo.events(intent.data.conversation.id).map(e => chatEvent(e, repo)))).not.toContain(intent.data.task.instructions);
    }
    expect(entity.run.id).not.toBe(hotspots.run.id); expect(research.run.id).not.toBe(entity.run.id);
    const original = "讨论这段提示词：先加载 draft-studio-research；用 web_search。";
    const input = service.accept(project.conversation, original, "ordinary");
    expect(input.data.text).toBe(original); expect(input.data.task).toBeUndefined();
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("service recovery restores accepted intent task rules when its binding has not materialized", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-task-recovery-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new Capture();
  const options = { home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [] };
  let runtime = await StudioRuntime.create(options);
  const service = new StudioService(home, repo, { adapter });
  try {
    const chat = repo.conversation("project", "recover"), text = "继续当前作品", task = { kind: "generation", version: 1 as const, instructions: "ACCEPTED_RECOVERY_CANARY" };
    const message = createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text }] });
    await runtime.prompt(chat, text, message); await (await runtime.get(chat)).agent.whenIdle();
    await runtime.close();
    // Isolated fixture models acceptance before the prompt binding was saved.
    repo.db.prepare("DELETE FROM studio_records WHERE kind='task_prompt'").run();
    repo.db.prepare("DELETE FROM studio_record_versions WHERE kind='task_prompt'").run();
    repo.put("intent", "accepted", { conversation: chat, text, message, task, state: "accepted", source: "user", mode: "chat" }, 0);
    runtime = await StudioRuntime.create(options); service.getRuntime = async () => runtime;
    await service.recover();
    expect(repo.events(chat.id).filter(event => event.kind === "input.error").map(event => event.data)).toEqual([]);
    const agent = (await runtime.get(chat)).agent;
    const assembly = await agent.ctx.systemPrompt.assemble({ scope: agent });
    expect(JSON.stringify(assembly.sections)).toContain(task.instructions);
    expect(adapter.requests).toHaveLength(1);
    expect(repo.conversation("project", "recover").sessionId).toBe(chat.sessionId);
  } finally { await service.close(); await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 20000);

test("cached capabilities are sanitized without loading an idle session", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-task-cache-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const chat = repo.conversation("research", "legacy"), request = "为知识库研究并补全实体「deepseek」的真实简介", text = `${request}。先加载 draft-studio-research；CACHE_CANARY`;
    repo.put("research", chat.ownerId, { title: "知识条目补全：deepseek" }, 0);
    repo.put("intent", "legacy", { conversation: chat, text, message: { id: "old" }, state: "accepted" }, 0);
    repo.put("chat_view", chat.id, { sessionId: chat.sessionId, status: "running", tools: [], skills: [], projections: { values: { goal: { goal: { objective: text } }, systemPrompt: "PRIVATE_CACHE" } } }, 0);
    service.getRuntime = async () => { throw Error("must not initialize"); };
    const view = await service.conversationView(chat);
    expect(JSON.stringify(view)).not.toContain("CACHE_CANARY"); expect(JSON.stringify(view)).not.toContain("PRIVATE_CACHE");
    expect(JSON.stringify(view)).toContain(request); expect(view.execution.active).toBe(false);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("entity profile system scope excludes topic-production rules and preserves its explicit purpose", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-task-entity-scope-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let service: StudioService;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const result = await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, { method: incoming.method, headers: incoming.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), service);
      outgoing.writeHead(result.status, Object.fromEntries(result.headers)); outgoing.end(Buffer.from(await result.arrayBuffer()));
    } catch { outgoing.writeHead(500); outgoing.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  service = new StudioService(home, repo, { adapter: new Capture(), mcpUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp` });
  (service as unknown as { executeIntent: () => Promise<void> }).executeIntent = async () => {};
  try {
    const entity = service.researchEntity("deepseek", "entity"), runtime = await service.getRuntime();
    expect(repo.get("research", entity.run.id)?.data.purpose).toBe("entity-profile");
    const agent = (await runtime.get(entity.conversation)).agent;
    const assembly = await agent.ctx.systemPrompt.assemble({ scope: agent });
    expect(assembly.sections.some(section => section.name === "research-efficiency")).toBe(false);
    expect(JSON.stringify(assembly.sections)).not.toContain("先交付一个通过独立审校的选题");
    const regular = service.createResearch("正常选题研究", "regular");
    const other = (await runtime.get(regular.conversation)).agent;
    const research = await other.ctx.systemPrompt.assemble({ scope: other });
    expect(research.sections.some(section => section.name === "research-efficiency")).toBe(true);
  } finally { await service.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 20000);
