import path from "node:path";
import os from "node:os";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import env from "@next/env";

if (!process.argv.includes("--live")) throw new Error("真实验证须显式传入 --live；会调用已配置的文本服务。");
env.loadEnvConfig(process.cwd());
const root = await mkdtemp(path.join(os.tmpdir(), "draft-live-verification-"));
process.env.DRAFT_STUDIO_HOME = root;
const [{ StudioRepository }, { StudioService }, { handleStudioMcp }, { readPublicDocument }, { archiveDocument, digest }] = await Promise.all([
  import("../lib/studio/repository"), import("../lib/studio/service"), import("../lib/studio/mcp"), import("../lib/studio/sources"), import("../lib/studio/domain"),
]);
const repo = new StudioRepository(path.join(root, "db/workspace.sqlite")); let service: InstanceType<typeof StudioService>;
const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
    const response = await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, { method: incoming.method, headers: incoming.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), service);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch { outgoing.writeHead(500); outgoing.end(); }
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
service = new StudioService(root, repo, { mcpUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp` });
const startedAt = new Date().toISOString(); let timedOut = false, stage = "source_read";
const timeout = setTimeout(() => { timedOut = true; void service.close(); }, 240_000);
try {
  const sources = [];
  for (const url of ["https://huggingface.co/blog/llama31", "https://github.com/vllm-project/vllm/releases/tag/v0.6.3"]) {
    const original = await readPublicDocument(url); const record = archiveDocument(repo, original); service.knowledge.index(record.data);
    sources.push({ documentId: record.data.documentId, version: record.data.version, title: record.data.title, url: record.data.url, hash: record.data.hash, characters: record.data.text.length });
  }
  stage = "project_create";
  const { project, conversation } = service.createProject("开放模型下载后，为什么不等于开箱即用？", "article", "live-text");
  // Direct provided originals suffice for this bounded test; no paid media,
  // embedding, inspection or broad internet search is requested.
  const intent = `这是一次真实文本创作验收。写一篇约350–500字中文短文章，面向想尝试AI工具的普通人，问题是“开放模型下载后，为什么不等于开箱即用？”。依据下面两份已登记、年代已知的历史资料，只讲可由原文支持的机制，不能把2024年的发布写成今天新闻；不用最新价格或虚构亲测。公开资料信息：${JSON.stringify(sources)}。
先真实加载 draft-studio-creator、draft-studio-research、draft-studio-editorial 技能，使用原生todo。先 knowledge_search 查找量化安装与工具调用支持，再 document_read 用 query 选段（如 quantization、tool calling），不要反复全文读取，挑选精确段落原句；无需网页搜索或重复抓取。保存完整 research_save 简报（首次不传id且expectedRevision=0。字段以工具schema为准，method=mechanism，lenses=["enthusiast"]，kind=analysis，status=accepted，有三个准确标题、支持、反证搜索说明、边界；没有证据的问题写为边界，不能编造反证），用 project_evidence_attach 绑定，再 article_save。不要生成图片、视频、TTS或调用knowledge_sync。
随后 quality_review_submit，使用 job_wait 等待；审校独立会话自行加载全套技能。按返回问题自行修复（需要时读取当前revision），最多四轮；零问题 passed 后立即调用 delivery_save 完成本地纯文字交付，期间不要再改稿。failed/incomplete 仅针对报告问题做最小修复，不新增未经证据支持的事实。不能用最终聊天文字替代这些实际工具操作；不要提问或等待人批准。所有写操作使用不同幂等键并遵守当前revision。`;
  stage = "harness_execution";
  await service.submit(conversation, intent, "live-intent");
  const runtime = await service.getRuntime(), deadline = Date.now() + 230_000;
  while (!timedOut && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const current = repo.get("project", project.id);
    if (current?.data.status === "delivered") break;
    const handle = await runtime.get(conversation);
    const active = repo.list("job", { equals: { ownerId: project.id }, limit: 100 }).items.some(job => ["queued", "running", "waiting"].includes(String(job.data.state)));
    if (handle.agent.status === "idle" && !active && repo.latestMessage(conversation.id)) break;
  }
  const events = []; let after = 0;
  while (true) { const page = repo.events(conversation.id, after, 500); if (!page.length) break; events.push(...page); after = page.at(-1)!.seq; }
  const current = repo.get("project", project.id)!;
  const report = { startedAt, finishedAt: new Date().toISOString(), realModel: true, paidMediaCalled: false, homeIsolation: true, timedOut, sessionId: conversation.sessionId, bodyCharacters: Array.from(String(current.data.body).replace(/\s/g, "")).length,
    status: current.data.status, sourceSamples: sources, contentHash: current.data.contentHash,
    toolCalls: events.filter(event => event.kind === "harness.event" && (event.data as { type: string }).type === "tool/call").map(event => { const data = (event.data as { data: { name: string; callId: string } }).data; return { name: data.name, callId: data.callId }; }),
    reports: [...repo.scan("quality_report")].map(record => ({ id: record.id, ...record.data })),
    jobs: [...repo.scan("job")].map(record => ({ id: record.id, kind: record.data.kind, state: record.data.state, error: record.data.error, errorCode: record.data.errorCode })),
    reviewerOutputs: repo.db.prepare("SELECT data FROM studio_events WHERE kind='review.output'").all().map(row => JSON.parse(String(row.data))),
    usage: events.filter(event => event.kind === "harness.event" && (event.data as { data?: { usage?: unknown } }).data?.usage).map(event => (event.data as { data: { usage: unknown } }).data.usage),
    lastResponse: repo.latestMessage(conversation.id), deliveryCount: [...repo.scan("delivery")].length, cost: "服务未返回金额；不推断费用", audio: "not_verified" };
  const output = process.argv[process.argv.indexOf("--report") + 1];
  if (process.argv.includes("--report") && path.isAbsolute(output)) {
    await writeFile(output, JSON.stringify(report, null, 2), { mode: 0o600 });
    if (current.data.body) await writeFile(`${output}.md`, `# ${current.data.title}\n\n${current.data.body}\n`);
    const delivery = [...repo.scan<{ assets: { id: string; role: string }[] }>("delivery")].at(-1);
    const bundle = delivery?.data.assets.find(asset => asset.role === "delivery_bundle");
    if (bundle) await writeFile(`${output}.zip`, (await service.artifacts.read(bundle.id)).bytes, { mode: 0o600 });
  }
  console.log(JSON.stringify({ status: report.status, toolCalls: report.toolCalls.length, reports: report.reports.length, deliveryCount: report.deliveryCount, timedOut: report.timedOut, reportHash: digest(report) }));
  if (report.status !== "delivered") process.exitCode = 1;
} catch (error) {
  const { StudioError } = await import("../lib/studio/repository");
  const report = { startedAt, finishedAt: new Date().toISOString(), status: "failed", stage, realModelAttempted: stage === "harness_execution", homeIsolation: true, userHomeTouched: false, paidMediaCalled: false, timedOut, errorCode: error instanceof StudioError ? error.code : "VERIFICATION_FAILED", reason: error instanceof StudioError ? error.message : "验证阶段失败；未输出原始异常以免泄露配置。", audio: "not_verified", cost: "服务未返回金额；不推断费用" };
  const output = process.argv[process.argv.indexOf("--report") + 1];
  if (process.argv.includes("--report") && path.isAbsolute(output)) await writeFile(output, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.error(JSON.stringify(report)); process.exitCode = 1;
}
finally {
  clearTimeout(timeout);
  // Native MCP disposal retains its loopback transport until the Context has
  // released it. Close idle sockets only after host teardown.
  const diagnostic = setInterval(() => console.log(JSON.stringify({ shutdown: service.shutdownPhase })), 10000); diagnostic.unref();
  await service.close(); clearInterval(diagnostic); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  repo.close();
  const resolved = path.resolve(root);
  if (path.dirname(resolved).toLowerCase() !== path.resolve(os.tmpdir()).toLowerCase() || !path.basename(resolved).startsWith("draft-live-verification-")) throw new Error("Unexpected verification Home");
  await rm(resolved, { recursive: true, force: true });
  console.log(JSON.stringify({ shutdown: "closed", isolatedHomeRemoved: true }));
}
