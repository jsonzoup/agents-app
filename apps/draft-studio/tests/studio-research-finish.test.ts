import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { handleStudioMcp } from "../lib/studio/mcp";

test("native goal yields after an unfinished job wait and wakes only on result delivery", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-job-yield-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let requests = 0;
  class Adapter extends LlmAdapter {
    async *stream(): AsyncIterable<StreamChunk> {
      requests++;
      yield { type: "block-start", index: 0, blockType: "tool-call" };
      yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId(`wait-${requests}`), name: "fixture_wait", arguments: "{}" } };
      yield { type: "finish", reason: { kind: "tool-calls" } };
    }
  }
  const { StudioRuntime } = await import("../lib/studio/runtime");
  let runtime: Awaited<ReturnType<typeof StudioRuntime.create>>;
  const conversation = repo.conversation("research", "yield");
  runtime = await StudioRuntime.create({ home, repository: repo, adapter: new Adapter(), provider: "test", model: "fixture", skillRoots: [], setup: async ctx => {
    ctx.tools.register({ name: "fixture_wait", description: "Wait pending job", parameters: { type: "object", properties: {} }, output: { schema: { type: "object" }, render: () => [{ type: "text", text: "等待自动通知" }] }, execute: async () => { await runtime.waitForJob(conversation); return { pending: true }; } });
  } });
  try {
    await runtime.prompt(conversation, "研究并等待独立审校", undefined, "goal");
    const { agent } = await runtime.get(conversation); await agent.whenIdle();
    expect(requests).toBe(1);
    expect(runtime.ctx.goals.get(agent)?.activation).toBe("disarmed");
    expect(agent.session.snapshotEvents().some(e => e.type === "tool/result" && !e.data.message.isError)).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 60)); expect(requests).toBe(1);
    await runtime.resumeWaitingGoal(conversation);
    await runtime.prompt(conversation, "后台审校结果已到达");
    await agent.whenIdle();
    expect(requests).toBe(2);
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 15000);

for (const result of ["needs_research", "completed", "rejected"]) test(`research_finish ${result} settles the native goal, runs without a page and does not restart on history/recovery`, async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-finish-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let requests = 0, runId = "";
  class Adapter extends LlmAdapter {
    async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
      requests++;
      if (requests === 1) {
        yield { type: "block-start", index: 0, blockType: "tool-call" };
        yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId("finish"), name: "mcp__draft_studio__research_finish", arguments: JSON.stringify({ status: result, summary: "已保存证据和剩余缺口，不凑选题数量。", expectedRevision: repo.get("research", runId)!.revision, idempotencyKey: "finish" }) } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      } else yield { type: "finish", reason: { kind: "stop" } };
    }
  }
  let service: StudioService;
  const server = createServer(async (request, response) => {
    try {
      const chunks = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const result = await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, { method: request.method, headers: request.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), service);
      response.writeHead(result.status, Object.fromEntries(result.headers)); response.end(Buffer.from(await result.arrayBuffer()));
    } catch { response.writeHead(500); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const options = { adapter: new Adapter(), mcpUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp` };
  service = new StudioService(home, repo, options);
  try {
    const target = service.createResearch("为何没有足够独立证据", "run"); runId = target.run.id;
    service.accept(target.conversation, "完成本轮研究并明确结果", "input", [], "user", "goal");
    // No UI/capability request is made: durable admission starts work itself.
    for (let n = 0; n < 200 && !repo.get("research", runId)?.data.finishedAt; n++) await new Promise(resolve => setTimeout(resolve, 20));
    expect(repo.get("research", runId)?.data.status).toBe(result);
    let runtime = await service.getRuntime(), agent = (await runtime.get(target.conversation)).agent;
    await agent.whenIdle();
    expect(requests).toBe(1);
    expect(runtime.ctx.goals.get(agent)?.phase).toBe(result === "needs_research" ? "blocked" : "complete");
    expect(agent.session.snapshotEvents().some(event => event.type === "tool/result" && event.data.message.toolCallId === "finish" && !event.data.message.isError)).toBe(true);
    await runtime.inspect(target.conversation); await runtime.inspect(target.conversation);
    expect(requests).toBe(1);
    // Emulate the legacy bug: saved terminal result but active/disarmed goal.
    if (result === "needs_research") runtime.ctx.goals.resume(agent, runtime.ctx.goals.get(agent)!);
    if (result === "needs_research") runtime.ctx.goals.disarm(agent);
    await service.close(); service = new StudioService(home, repo, options);
    await service.recover(); runtime = await service.getRuntime();
    await runtime.inspect(repo.conversation("research", runId));
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(requests).toBe(1);
    // A deliberate new message still starts work in the exact same session.
    service.accept(target.conversation, "我补充了一个线索，请继续分析", "followup");
    for (let n = 0; n < 100 && requests === 1; n++) await new Promise(resolve => setTimeout(resolve, 20));
    await (await runtime.get(target.conversation)).agent.whenIdle();
    expect(requests).toBe(2);
    expect((await runtime.inspect(target.conversation)).sessionId).toBe(target.conversation.sessionId);
  } finally { await service.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 20000);
