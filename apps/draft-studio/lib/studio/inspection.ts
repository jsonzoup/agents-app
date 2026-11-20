import { z } from "zod";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { StudioRepository, StudioError, type Conversation } from "./repository";
import { StudioArtifacts } from "./artifacts";
import type { StudioRuntime } from "./runtime";
import { qualityIssueSchema, digest, validateEvidence } from "./domain";
import type { JobContext } from "./jobs";

const responseSchema = z.object({ status: z.enum(["passed", "failed", "incomplete"]), inspected: z.array(z.string()), issues: z.array(qualityIssueSchema), limitations: z.array(z.string()) }).strict();
export type InspectionInput = { projectId: string; contentRevision: number; writerSessionId: string; assetIds: string[]; operationId: string };
export type InspectionImage = { mediaType: string; data: string; label: string };

/** Independent Harness judging actual bounded raster bytes. Extracted frames
 * are explicitly sample coverage; they cannot certify a full video timeline. */
export async function inspectMedia(input: InspectionInput, context: JobContext, dependencies: {
  repo: StudioRepository; artifacts: StudioArtifacts; runtime: () => Promise<StudioRuntime>;
  bind: (conversation: Conversation, images: InspectionImage[]) => Promise<void>;
  series?: unknown;
}) {
  const { repo, artifacts } = dependencies;
  const existing = repo.get<{ projectId: string; contentRevision: number; writerSessionId: string; assets: { id: string; sha256: string }[]; stale: boolean; status: string }>("media_inspection", input.operationId);
  if (existing) {
    if (existing.data.projectId !== input.projectId || existing.data.contentRevision !== input.contentRevision || existing.data.writerSessionId !== input.writerSessionId || digest(existing.data.assets.map(asset => asset.id).sort()) !== digest([...input.assetIds].sort())) throw new StudioError("INSPECTION_OPERATION_CONFLICT", "同一检查操作不能改用其他作品、版本或素材。", 422);
    let stale = existing.data.stale || repo.get("project", input.projectId)?.revision !== input.contentRevision;
    for (const record of existing.data.assets) { const { asset } = await artifacts.read(record.id); stale ||= asset.data.stale || asset.data.sha256 !== record.sha256; }
    return stale && !existing.data.stale ? repo.put("media_inspection", input.operationId, { ...existing.data, stale: true, status: "incomplete" }, existing.revision) : existing;
  }
  const project = repo.get("project", input.projectId);
  if (!project || project.revision !== input.contentRevision) throw new StudioError("VERSION_CONFLICT", "媒体审校输入已过期。", 422);
  const brief = typeof project.data.briefId === "string" && typeof project.data.briefRevision === "number" ? repo.version<{ supports: unknown[]; refutes: unknown[] }>("brief", project.data.briefId, project.data.briefRevision) : undefined;
  const allowedEvidence = [...(brief?.data.supports ?? []), ...(brief?.data.refutes ?? [])] as { documentId: string; documentVersion: number; paragraphId: string }[];
  const frozen = { project, series: dependencies.series, diagrams: input.assetIds.map(id => repo.get("diagram", id)?.data).filter(Boolean), visual: repo.get("visual_spec", project.id), script: repo.get("video_script", project.id), scene: repo.get("scene", project.id), evidence: allowedEvidence };
  const records = [], images: InspectionImage[] = [];
  if (new Set(input.assetIds).size !== input.assetIds.length || !input.assetIds.length || input.assetIds.length > 12) throw new StudioError("INSPECTION_LIMIT", "每次视觉检查需要 1–12 张不同的图片或真实提取帧。", 422);
  for (const id of input.assetIds) {
    context.signal.throwIfAborted();
    const { asset, bytes } = await artifacts.read(id);
    if (asset.data.ownerType !== "project" || asset.data.ownerId !== input.projectId || asset.data.sourceRevision !== input.contentRevision || asset.data.stale || !asset.data.mime.startsWith("image/")) throw new StudioError("INSPECTION_ASSET", "只能检查当前作品、当前版本的有效图片。", 422);
    // Derived bytes, transformation and source hashes are all part of coverage.
    const preview = await sharp(bytes, { limitInputPixels: 36_000_000 }).rotate().resize({ width: 1800, height: 2400, fit: "inside", withoutEnlargement: true }).png().toBuffer();
    if (preview.length > 5 * 1024 * 1024) throw new StudioError("INSPECTION_IMAGE_LIMIT", "检查图片超过请求上限。", 422);
    images.push({ mediaType: "image/png", data: preview.toString("base64"), label: `素材 ID：${asset.id}；用途：${asset.data.role}；标题：${asset.data.title}` });
    records.push({ id: asset.id, sha256: asset.data.sha256, requestHash: digest(preview), role: asset.data.role, transformation: "auto-orient;fit-inside-1800x2400;no-upscale;png" });
  }
  const conversation = repo.conversation("research", `review:media:${input.operationId}`), runtime = await dependencies.runtime();
  await dependencies.bind(conversation, images);
  const cancel = () => { void runtime.cancel(conversation).catch(() => undefined); };
  context.signal.addEventListener("abort", cancel, { once: true });
  try {
    context.signal.throwIfAborted();
    const attemptCursor = repo.cursor(conversation.id);
    await runtime.prompt(conversation, "请独立检查本次提供的实际画面。", undefined, "chat", undefined, { kind: "media-review", version: 1, instructions: `你是独立视觉审校员，图片的实际像素随本请求传入。先真实加载 draft-studio-quality、grill-with-docs、grilling、domain-modeling、humanizer-zh。逐张检查可读性、中文用语、事实暗示、图文含义、版面溢出、遮挡、边缘裁切、无工作台品牌水印。若有结构化 diagrams，逐项核对实际画面的箭头方向、顺序、数量、符号、单位、数值及示意标识，核对其与正文解释的位置和含义。对照冻结系列策划、口播、视觉规格和证据，检查字幕与画面是否传递同一含义。分帧只证明这些画面，不能证明转场、动画连续性或完整视频。没有音频输入，绝不能声称听音。返回唯一 JSON：{"status":"passed|failed|incomplete","inspected":["实际查看的素材ID"],"issues":[],"limitations":[]}。issues 使用 id,severity,category,quote,locator,reason,evidence,fix,affected 字段，affected 必须包含素材ID。evidence 仅可使用冻结包中的原句引用，没有则 [] 并说明缺口。`, context: `冻结作品：${JSON.stringify(frozen)}；输入素材：${JSON.stringify(records)}` });
    const handle = await runtime.get(conversation); await handle.agent.whenIdle(); context.signal.throwIfAborted();
    await runtime.ctx.sessions.flush(handle.agent.session);
    const events = []; let cursor = attemptCursor;
    while (true) { const page = repo.events(conversation.id, cursor, 500); if (!page.length) break; events.push(...page); cursor = page.at(-1)!.seq; }
    const loads = events.filter(event => event.kind === "skill.loaded").map(event => { const value = event.data as { callId: string; value: { name: string; content: string } }; return { name: value.value.name, hash: createHash("sha256").update(value.value.content).digest("hex"), callId: value.callId }; });
    for (const name of ["draft-studio-quality", "grill-with-docs", "grilling", "domain-modeling", "humanizer-zh"]) if (!loads.some(load => load.name === name)) throw new StudioError("SKILL_NOT_LOADED", `视觉审校没有实际加载 ${name}。`, 422);
    const native = events.filter(event => event.kind === "harness.event").map(event => event.data as { type: string; data: { message?: { content: { type: string; text?: string }[] } } });
    const text = native.filter(event => event.type === "assistant/message").at(-1)?.data.message?.content.filter(block => block.type === "text").map(block => block.text).join("\n") ?? "";
    const response = responseSchema.parse(JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "")));
    for (const issue of response.issues) issue.evidence.forEach(ref => {
      validateEvidence(repo, ref);
      if (!allowedEvidence.some(allowed => allowed.documentId === ref.documentId && allowed.documentVersion === ref.documentVersion && allowed.paragraphId === ref.paragraphId)) throw new StudioError("INVALID_EVIDENCE", "视觉审校引用不属于冻结证据包，未放行。", 422);
    });
    if (response.inspected.some(id => !input.assetIds.includes(id)) || response.issues.some(issue => !issue.affected.length || issue.affected.some(id => !input.assetIds.includes(id)))) throw new StudioError("INSPECTION_LOCATION", "视觉报告包含未输入的素材，未放行。", 422);
    const allCovered = input.assetIds.every(id => response.inspected.includes(id)), stale = repo.get("project", project.id)?.revision !== input.contentRevision || records.some(record => repo.get("asset", record.id)?.data.stale);
    const status = stale || !allCovered ? "incomplete" : response.status === "passed" && response.issues.length ? "failed" : response.status;
    return repo.put("media_inspection", input.operationId, { projectId: input.projectId, contentRevision: input.contentRevision, contentHash: project.data.contentHash, reviewerSessionId: conversation.sessionId, writerSessionId: input.writerSessionId, assets: records, skillLoads: loads, ...response, status, stale, coverage: { images: allCovered, fullVideoTimeline: false, transitions: false, audio: false, listening: "not_verified" }, limitations: [...response.limitations, "视觉检查为所列图片或采样帧；未验证完整视频、转场与听音。"] }, 0);
  } finally { context.signal.removeEventListener("abort", cancel); await runtime.release(conversation); }
}
