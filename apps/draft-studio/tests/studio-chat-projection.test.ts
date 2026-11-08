import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createConversationProjection } from "../lib/dsh-ui/projection.js";
import { chatEvent, chatCapabilities } from "../lib/studio/chat-transport";
import { eventMessage } from "../lib/studio/transcript";
import { StudioRepository } from "../lib/studio/repository";
import { StudioRuntime } from "../lib/studio/runtime";
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";

test("DSH source policy hides every injected user-role message and system prompt; cursor and raw history remain intact", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-chat-boundary-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const chat = repo.conversation("project", "p");
    for (const kind of ["system-prompt", "runtime-context", "skill-invocation", "agent-instructions", "tool-registry", "compact-checkpoint", "draft-studio-internal", "new-unknown-plugin"]) {
      const native = { seq: 1, type: "user/message", data: { id: kind, role: "user", source: { kind }, content: [{ type: "text", text: "PRIVATE_PROMPT_CANARY" }] } };
      expect(eventMessage(native)).toBeUndefined();
      const raw = repo.append(chat.id, "harness.event", native), projected = chatEvent(raw, repo);
      expect(projected.seq).toBe(raw.seq); expect(JSON.stringify(projected)).not.toContain("PRIVATE_PROMPT_CANARY");
      expect(JSON.stringify(repo.events(chat.id))).toContain("PRIVATE_PROMPT_CANARY");
    }
    const system = repo.append(chat.id, "harness.event", { type: "system/message", data: { message: { content: [{ type: "text", text: "SYSTEM_CANARY" }] } } });
    expect(JSON.stringify(chatEvent(system, repo))).not.toContain("SYSTEM_CANARY");
    repo.append(chat.id, "harness.event", { seq: 99, type: "tool/call", data: { callId: "skill-1", name: "skill", arguments: '{"name":"draft-studio-creator"}' } });
    const result = repo.append(chat.id, "harness.event", { seq: 100, type: "tool/result", data: { meta: { content: "META_CANARY" }, message: { toolCallId: "skill-1", content: [{ type: "text", text: "SKILL_CANARY" }], source: { replayState: "REPLAY_CANARY" } } } });
    expect(JSON.stringify(chatEvent(result, repo))).not.toMatch(/SKILL_CANARY|META_CANARY|REPLAY_CANARY/);
    repo.put("intent", "legacy-job", { conversation: chat, message: { id: "job-input" }, source: "job" }, 0);
    const legacy = repo.append(chat.id, "harness.event", { seq: 101, type: "user/message", data: { id: "job-input", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "OLD_JOB_PROMPT" }] } });
    expect(JSON.stringify(chatEvent(legacy, repo))).not.toContain("OLD_JOB_PROMPT");
    expect(JSON.stringify(chatCapabilities({ sessionId: "x", status: "idle", tools: [], skills: [], projections: { values: { systemPrompt: "PROMPT_CANARY", userQuestions: { active: [] }, contextPressure: { projectedTokens: 1 } } } }))).not.toContain("PROMPT_CANARY");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});
class SkillAdapter extends LlmAdapter {
  requests: GenerateOptions[] = [];
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options);
    yield { type: "block-start", index: 0, blockType: this.requests.length === 1 ? "tool-call" : "text" };
    yield { type: "block-end", index: 0, block: this.requests.length === 1 ? { type: "tool-call", id: ToolCallId("load-skill"), name: "skill", arguments: '{"name":"draft-studio-creator"}' } : { type: "text", text: "已完成" } };
    yield { type: "finish", reason: { kind: this.requests.length === 1 ? "tool-calls" : "stop" } };
  }
}
test("direct integration uses real published Harness, required project context reaches model, skill prompts never reach Chat", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-chat-kernel-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new SkillAdapter();
  const options = { home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [path.join(process.cwd(), "harness", "skills")], context: () => "CURRENT_PROJECT_CANARY" };
  let runtime = await StudioRuntime.create(options);
  try {
    const chat = repo.conversation("project", "p"); await runtime.prompt(chat, "write"); await (await runtime.get(chat)).agent.whenIdle();
    expect(adapter.requests).toHaveLength(2); expect(JSON.stringify(adapter.requests)).toContain("CURRENT_PROJECT_CANARY");
    const raw = repo.events(chat.id, 0, 5000); expect(JSON.stringify(raw)).toContain("你是小墨");
    const publicEvents = raw.map(value => chatEvent(value, repo)), serialized = JSON.stringify(publicEvents);
    expect(serialized).not.toContain("CURRENT_PROJECT_CANARY"); expect(serialized).not.toContain("你是小墨");
    expect(serialized).not.toContain("<skill"); expect(serialized).toContain("已完成"); expect(serialized).toContain("技能已加载");
    const projection = createConversationProjection(); projection.update(publicEvents);
    const snapshot = projection.source.getSnapshot();
    expect(snapshot.order.map((key: string) => snapshot.nodes.get(key).kind)).toContain("tool-call");
    expect(snapshot.order.map((key: string) => snapshot.nodes.get(key).kind)).toContain("assistant-step");
    await projection.dispose();
    await runtime.close(); runtime = await StudioRuntime.create(options);
    expect(String((await runtime.get(chat)).agent.session.id)).toBe(chat.sessionId);
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
