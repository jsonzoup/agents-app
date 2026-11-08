import {seedEditorial,narrative,observations} from "./fixtures/editorial";
import { test, expect } from "bun:test";
import { inspectMedia } from "../lib/studio/inspection";
import { digest } from "../lib/studio/domain";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import path from "node:path";
import sharp from "sharp";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";

test("independent visual Harness receives actual raster bytes, records skill hashes and never certifies full video or listening", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-inspection-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  service.jobs.deliver = async () => undefined;
  repo.put("review_policy", "default", { images: true, video: true }, 0);
  const skills = ["draft-studio-quality", "grill-with-docs", "grilling", "domain-modeling", "humanizer-zh"];
  let requests = 0, pixels = 0, omitCoverage = false;
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests++;
    const imageBlocks = body.messages.flatMap((message: { content?: unknown }) => Array.isArray(message.content) ? message.content : []).filter((block: { type: string }) => block.type === "image_url");
    for (const block of imageBlocks) { const image = await sharp(Buffer.from(block.image_url.url.split(",")[1], "base64")).metadata(); if (image.width === 40 && image.height === 30) pixels++; }
    const steps = body.messages.filter((message: { role: string }) => message.role === "tool").length;
    const textParts = body.messages.flatMap((message: { content: unknown }) => Array.isArray(message.content) ? message.content.filter((part: { type: string }) => part.type === "text").map((part: { text: string }) => part.text) : [message.content]).join("\n");
    const assetId = textParts.match(/素材 ID：([^；]+)/)?.[1];
    const delta = steps < skills.length ? { tool_calls: [{ index: 0, id: `load-${steps}`, type: "function", function: { name: "skill", arguments: JSON.stringify({ name: skills[steps] }) } }] } : { content: JSON.stringify({ status: "passed", inspected: omitCoverage ? [] : [assetId], issues: [], limitations: [] }) };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: steps < skills.length ? "tool_calls" : "stop" }], usage: { prompt_tokens: 100, completion_tokens: 30 } })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await service.settings.save({ inspection: { model: "fixture-vision", apiKey: "fixture-only", url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/chat/completions` } });
    const { project, conversation } = service.createProject("图片检查", "article", "create");
    seedEditorial(service,project.id);
    const png = await sharp({ create: { width: 40, height: 30, channels: 4, background: "blue" } }).png().toBuffer();
    const asset = await service.artifacts.save({ ownerType: "project", ownerId: project.id, title: "真实像素", role: "cover", mime: "image/png", extension: "png", sourceRevision: project.revision, bytes: png });
    const tools = service.tools(conversation), signal = new AbortController().signal;
    const submit = await tools.media_inspect.execute({ assetIds: [asset.id], expectedRevision: project.revision, idempotencyKey: "inspect" }, signal) as { id: string };
    const result = await service.jobs.wait(submit.id, 10000);
    expect(result.data.state).toBe("succeeded");
    const report = result.data.result as { data: { status: string; assets: { sha256: string; requestHash: string }[]; skillLoads: unknown[]; reviewerSessionId: string; coverage: { audio: boolean; fullVideoTimeline: boolean; images: boolean } } };
    expect(report.data.status).toBe("passed"); expect(report.data.coverage.images).toBe(true);
    expect(report.data.coverage.audio).toBe(false); expect(report.data.coverage.fullVideoTimeline).toBe(false);
    expect(report.data.reviewerSessionId).not.toBe(conversation.sessionId);
    expect(report.data.assets[0].sha256).toBe(asset.data.sha256); expect(report.data.assets[0].requestHash).toHaveLength(64);
    expect(report.data.skillLoads).toHaveLength(5); expect(requests).toBe(6); expect(pixels).toBe(6);
    omitCoverage = true;
    const next = await tools.media_inspect.execute({ assetIds: [asset.id], expectedRevision: project.revision, idempotencyKey: "omit" }, signal) as { id: string };
    expect((next as unknown as { state: string }).state).toBe("already_reviewed");
    expect(requests).toBe(6);
    const operationId = digest({ conversationId: conversation.id, key: "inspect" });
    const input = { projectId: project.id, contentRevision: project.revision, writerSessionId: conversation.sessionId, assetIds: [asset.id], operationId };
    const dependencies = { repo, artifacts: service.artifacts, runtime: () => service.getRuntime(), bind: async () => { throw new Error("Replay cannot request new model inspection"); } };
    const context = { signal, submitting: () => undefined, checkpoint: () => undefined };
    await expect(inspectMedia({ ...input, assetIds: ["foreign"] }, context, dependencies)).rejects.toThrow("同一检查操作");
    const original = repo.get("asset", asset.id)!; repo.put("asset", asset.id, { ...original.data, stale: true }, original.revision);
    const replay = await inspectMedia(input, context, dependencies);
    expect(replay.data.stale).toBe(true); expect(replay.data.status).toBe("incomplete");
    expect(requests).toBe(6);
  } finally { await service.close(); await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 30000);
