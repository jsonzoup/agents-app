import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createServer } from "node:http";
import env from "@next/env";
if (!process.argv.includes("--live")) throw new Error("--live required: one source uses the configured text model and public website.");
env.loadEnvConfig(process.cwd());
const root = await mkdtemp(path.join(os.tmpdir(), "draft-live-source-"));
process.env.DRAFT_STUDIO_HOME = root;
const [{ StudioRepository }, { StudioService }, { handleStudioMcp }, { sourceCatalog }] = await Promise.all([import("../lib/studio/repository"), import("../lib/studio/service"), import("../lib/studio/mcp"), import("../lib/studio/sources")]);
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
  const source = sourceCatalog.find(item => item.id === "hf-blog")!; repo.put("source_feed", source.id, source.data, 0);
  const target = service.recognizeSources([source.id], "live-source").items[0], conversation = repo.conversation("research", target.id);
  const deadline = Date.now() + 240000;
  let job = service.jobs.read(target.data.jobId!);
  while (Date.now() < deadline && ["queued", "running", "waiting"].includes(job.data.state)) { job = await service.jobs.wait(job.id, 5000); }
  if (["queued", "running", "waiting"].includes(job.data.state)) { service.cancelJob(job.id); await service.jobs.wait(job.id, 10000); }
  const record = repo.get("source_recognition", target.id), feed = repo.get("source_feed", source.id);
  const calls = repo.db.prepare("SELECT json_extract(data,'$.data.name') name FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='tool/call' ORDER BY seq").all(conversation.id);
  const rules = [...repo.scan<import("../lib/studio/source-recognition").SmartRule>("source_rule")].map(item => ({ id: item.id, revision: item.revision, status: item.data.status, input: item.data.input, trial: item.data.trial ? { ...item.data.trial, positives: item.data.trial.positives.map(doc => ({ url: doc.url, title: doc.title, hash: doc.hash, characters: doc.text.length })) } : undefined }));
  const usage = repo.db.prepare("SELECT json_extract(data,'$.type') type, json_extract(data,'$.data') data FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type') LIKE '%usage%' ORDER BY seq").all(conversation.id);
  const passed = job.data.state === "succeeded" && record?.data.status === "completed" && Boolean(feed?.data.smartRuleId);
  await writeFile("SOURCE_RECOGNITION_LIVE_VERIFICATION.json", JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), isolatedHome: true, userHomeTouched: false, sourceId: source.id, passed, jobState: job.data.state, result: record?.data, rules, calls, usage, cost: "服务未返回金额，不估算费用。" }, null, 2));
  console.log(JSON.stringify({ passed, state: record?.data.status, calls: calls.length, rules: rules.length }));
  if (!passed) process.exitCode = 1;
} finally { await service.close(); repo.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
