import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createServer } from "node:http";
import env from "@next/env";
if (!process.argv.includes("--live")) throw new Error("--live required: configured text model and public search will be used.");
env.loadEnvConfig(process.cwd());
const root = await mkdtemp(path.join(os.tmpdir(), "draft-live-entity-"));
process.env.DRAFT_STUDIO_HOME = root;
const [{ StudioRepository }, { StudioService }, { handleStudioMcp }] = await Promise.all([import("../lib/studio/repository"), import("../lib/studio/service"), import("../lib/studio/mcp")]);
const repo = new StudioRepository(path.join(root, "db/workspace.sqlite"));
let service: InstanceType<typeof StudioService>;
const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
    const response = await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, { method: incoming.method, headers: incoming.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), service);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch { outgoing.writeHead(500); outgoing.end(); }
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
service = new StudioService(root, repo, { mcpUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp` });
const startedAt = new Date().toISOString();
try {
  const target = service.researchEntity("DeepSeek", "live-profile");
  const runtime = await service.getRuntime(), deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const { agent } = await runtime.get(target.conversation);
    const state = repo.get("research", target.run.id)?.data.status;
    if (agent.status === "idle" && (state === "completed" || state === "needs_research" || repo.latestMessage(target.conversation.id))) break;
  }
  const timedOut = Date.now() >= deadline;
  if (timedOut) await runtime.cancel(target.conversation);
  const calls = repo.db.prepare("SELECT json_extract(data,'$.data.name') name FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='tool/call' ORDER BY seq").all(target.conversation.id) as { name: string }[];
  const entities = [...repo.scan("knowledge_entity")].map(item => item.data);
  const searched = calls.some(call => call.name.includes("web_search"));
  const report = { startedAt, finishedAt: new Date().toISOString(), isolatedHome: true, userHomeTouched: false, searched, timedOut, qualityPassed: false, toolCalls: calls,
    entities, sources: [...repo.scan("document_version")].map(item => ({ id: item.id, title: item.data.title, url: item.data.url, hash: item.data.hash })),
    state: repo.get("research", target.run.id)?.data.status, message: repo.latestMessage(target.conversation.id), cost: "未返回金额，不估算费用" };
  await writeFile("ENTITY_PROFILE_LIVE_VERIFICATION.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ searched, entities: entities.length, sources: report.sources.length, state: report.state }));
  if (timedOut || !searched || !entities.some(entity => typeof entity.summary === "string" && entity.summary.length > 10)) process.exitCode = 1;
} catch { console.error("Live entity research did not complete; no raw error/configuration emitted."); process.exitCode = 1; }
finally { await service.close(); repo.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
