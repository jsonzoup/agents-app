import { test, expect } from "bun:test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { handleStudioMcp } from "../lib/studio/mcp";

class ToolAdapter extends LlmAdapter {
  requests: GenerateOptions[] = [];
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options);
    const step = this.requests.length;
    const spec = step === 1 ? { name: "skill", args: { name: "draft-studio-creator" } }
      : step === 2 ? { name: "mcp__draft_studio__project_read", args: {} }
      : step === 3 ? { name: "mcp__draft_studio__article_save", args: { title: "真实协议保存", body: "内容由 Harness 工具调用保存。", expectedRevision: 1, idempotencyKey: "wire-write" } } : undefined;
    if (spec) {
      const block = { type: "tool-call" as const, id: ToolCallId(`wire-${step}`), name: spec.name, arguments: JSON.stringify(spec.args) };
      yield { type: "block-start", index: 0, blockType: "tool-call" };
      yield { type: "block-end", index: 0, block };
      yield { type: "finish", reason: { kind: "tool-calls" } };
    } else {
      yield { type: "block-start", index: 0, blockType: "text" };
      yield { type: "block-end", index: 0, block: { type: "text", text: "已保存" } };
      yield { type: "finish", reason: { kind: "stop" } };
    }
  }
}

test("Harness native MCP client discovers, loads real skill and saves through loopback HTTP", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-wire-"));
  const repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new ToolAdapter();
  let service: StudioService;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const response = await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, {
        method: incoming.method, headers: incoming.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
      }), service);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch { outgoing.writeHead(500); outgoing.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  service = new StudioService(home, repo, { adapter, mcpUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp` });
  try {
    const { project, conversation } = service.createProject("协议验证", "article", "wire");
    const unrelated = service.createProject("另一篇", "article", "other");
    await service.submit(conversation, "加载技能并保存当前文章", "intent");
    const runtime = await service.getRuntime(); await (await runtime.get(conversation)).agent.whenIdle();
    expect(adapter.requests[0].tools?.some(tool => tool.name === "mcp__draft_studio__article_save")).toBe(true);
    expect(repo.get("project", project.id)?.data.body).toBe("内容由 Harness 工具调用保存。");
    expect(repo.get("project", unrelated.project.id)?.data.body).toBe("");
    expect(repo.events(conversation.id, 0, 500).some(event => event.kind === "skill.loaded")).toBe(true);
    const records = repo.events(conversation.id, 0, 500).filter(event => event.kind === "harness.event");
    expect(JSON.stringify(records)).toContain("mcp__draft_studio__article_save");
    const count = adapter.requests.length;
    await service.submit(conversation, "加载技能并保存当前文章", "intent");
    expect(adapter.requests).toHaveLength(count);
  } finally { await service.close(); await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 30_000);
