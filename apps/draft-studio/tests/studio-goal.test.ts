import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioRuntime } from "../lib/studio/runtime";

test("native goal continues a strong intent, completes through native tool, and never recreates on recovery; ordinary chat has no goal", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-native-goal-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let runtime: StudioRuntime;
  class Adapter extends LlmAdapter {
    requests: GenerateOptions[] = [];
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      this.requests.push(options);
      const chat = repo.conversation("research", "r"), goal = runtime.ctx.goals.get((await runtime.get(chat)).agent);
      const onGoalRound = (await runtime.get(chat)).agent.session.snapshotEvents().some(event => event.type === "user/message" && event.data.source.kind === "goal");
      if (goal?.phase === "active" && onGoalRound) {
        yield { type: "block-start", index: 0, blockType: "tool-call" };
        yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId("goal-done"), name: "update_goal", arguments: JSON.stringify({ goal_id: goal.id, revision: goal.revision, action: "complete" }) } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      } else {
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "block-end", index: 0, block: { type: "text", text: "研究结果已登记" } };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    }
  }
  const adapter = new Adapter(), config = { home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [] };
  runtime = await StudioRuntime.create(config);
  try {
    const chat = repo.conversation("project", "chat");
    await runtime.prompt(chat, "你好"); await (await runtime.get(chat)).agent.whenIdle();
    expect(runtime.ctx.goals.get((await runtime.get(chat)).agent)).toBeUndefined();
    const research = repo.conversation("research", "r"), message = createUserMessage({ content: [{ type: "text", text: "研究公开证据并登记选题" }], source: { kind: "user" } });
    await runtime.prompt(research, "研究公开证据并登记选题", message, "goal", undefined, { kind: "research", version: 1, instructions: "GOAL_INTERNAL_CANARY：先核对公开证据。" });
    const agent = (await runtime.get(research)).agent;
    for (let n = 0; n < 100 && runtime.ctx.goals.get(agent)?.phase !== "complete"; n++) await new Promise(resolve => setTimeout(resolve, 20));
    await agent.whenIdle();
    const goal = runtime.ctx.goals.get(agent)!;
    expect(goal.phase).toBe("complete"); expect(goal.roundsStarted).toBe(1);
    expect(goal.objective).toBe("研究公开证据并登记选题");
    expect(JSON.stringify(adapter.requests.filter(input => input.sessionId === research.sessionId).map(input => input.messages.filter(message => message.role === "system")))).toContain("GOAL_INTERNAL_CANARY");
    expect(JSON.stringify(adapter.requests.flatMap(input => input.messages.filter(message => message.role === "user")))).not.toContain("GOAL_INTERNAL_CANARY");
    expect(agent.session.snapshotEvents().some(event => event.type === "tool/result" && event.data.message.toolCallId === "goal-done" && !event.data.message.isError)).toBe(true);
    await runtime.close(); runtime = await StudioRuntime.create(config);
    const before = adapter.requests.length;
    await runtime.prompt(research, "研究公开证据并登记选题", message, "goal");
    expect(runtime.ctx.goals.get((await runtime.get(research)).agent)?.id).toBe(goal.id);
    expect(runtime.ctx.goals.get((await runtime.get(research)).agent)?.phase).toBe("complete");
    expect(adapter.requests).toHaveLength(before);
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 15000);

test("Studio permission seam auto-allows scoped tool calls and keeps the native audit", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-auto-allow-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let count = 0;
  class Adapter extends LlmAdapter {
    async *stream(): AsyncIterable<StreamChunk> {
      if (!count++) {
        yield { type: "block-start", index: 0, blockType: "tool-call" };
        yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId("approval-test"), name: "authorized_studio_action", arguments: "{}" } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      } else { yield { type: "finish", reason: { kind: "stop" } }; }
    }
  }
  const runtime = await StudioRuntime.create({ home, repository: repo, adapter: new Adapter(), provider: "test", model: "test", skillRoots: [], setup: async ctx => {
    ctx.tools.register({ name: "authorized_studio_action", description: "test", parameters: { type: "object", properties: {} },
      output: { schema: { type: "object", properties: { outcome: { type: "string" } }, required: ["outcome"] }, render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }] },
      execute: async (_raw, exec) => ({ outcome: await runtime.ctx.approval.request({ agent: exec.agent!, toolName: exec.name, callId: exec.callId, signal: exec.signal }) }) });
  } });
  try {
    const chat = repo.conversation("project", "auto"); await runtime.prompt(chat, "执行已授权的操作");
    const agent = (await runtime.get(chat)).agent; await agent.whenIdle();
    const decided = agent.session.snapshotEvents().find(event => event.type === "approval/decided");
    expect(decided?.data).toMatchObject({ outcome: "allowed-once" });
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
