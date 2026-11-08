import { createServer } from "node:http";
import path from "node:path";
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioService } from "../../lib/studio/service";
import { StudioRepository } from "../../lib/studio/repository";
import { handleStudioMcp } from "../../lib/studio/mcp";
import { archiveDocument } from "../../lib/studio/domain";
class Adapter extends LlmAdapter {
  count = 0;
  async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (++this.count === 1) {
      yield { type: "block-start", index: 0, blockType: "tool-call" };
      yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId("read"), name: "mcp__draft_studio__knowledge_search", arguments: JSON.stringify({ query: "shutdown worker", limit: 3 }) } };
      yield { type: "finish", reason: { kind: "tool-calls" } };
    } else {
      yield { type: "block-start", index: 0, blockType: "text" };
      yield { type: "block-end", index: 0, block: { type: "text", text: "done" } };
      yield { type: "finish", reason: { kind: "stop" } };
    }
  }
}
const root = process.argv[2], repo = new StudioRepository(path.join(root, "db.sqlite")); let service: StudioService;
process.env.DRAFT_STUDIO_HOME = root;
const server = createServer(async (request, response) => {
  try {
    const chunks = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const result = await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, { method: request.method, headers: request.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), service);
    response.writeHead(result.status, Object.fromEntries(result.headers)); response.end(Buffer.from(await result.arrayBuffer()));
  } catch { response.writeHead(500); response.end(); }
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
service = new StudioService(root, repo, { adapter: new Adapter(), mcpUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp` });
service.knowledge.index(archiveDocument(repo, { url: "https://example.com/shutdown", publisher: "fixture", title: "shutdown worker", text: "Explicit registered shutdown worker document." }).data);
const { conversation } = service.createProject("node-shutdown", "article", "test");
await service.submit(conversation, "read", "input"); await (await (await service.getRuntime()).get(conversation)).agent.whenIdle();
console.log("idle");
const diagnostic = setInterval(() => console.log(`shutdown:${service.shutdownPhase}:${service.repo.list("job").items.map(job => job.data.state).join(",")}`), 3000); diagnostic.unref();
// Keep HTTP serving during native MCP disposal; the client may need to close
// its transport. Do not force-kill sockets before disposing the Context.
await Promise.all([service.close(), service.close()]); clearInterval(diagnostic); console.log("host-closed");
server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
repo.close(); console.log("closed");
