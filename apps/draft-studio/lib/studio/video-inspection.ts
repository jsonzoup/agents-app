import { digest } from "./domain";
import { StudioRepository, StudioError } from "./repository";
import { StudioArtifacts } from "./artifacts";
import { latestImageObservation } from "./inspection-history";

type Result = { inputHash: string; movieAssetId: string; subtitleAssetId: string; projectAssetId: string; stale: boolean; plan: { frames: { assetId: string; time: number; reasons: string[] }[]; sampling: unknown; technicalFindings: string[]; coverage: Record<string, unknown>; captions: unknown; duration: number } };
type Inspection = { projectId: string; contentRevision: number; contentHash: string; reviewerSessionId: string; writerSessionId: string; stale: boolean; status: string; inspected: string[]; issues: unknown[]; assets: { id: string; sha256: string }[] };

/** Aggregates only persisted independent observations. It neither runs a
 * reviewer nor signs a final pass on behalf of the creative agent. */
export async function videoInspection(repo: StudioRepository, artifacts: StudioArtifacts, projectId: string, writerSessionId: string, operationId: string) {
  const project = repo.get("project", projectId), result = repo.get<Result>("video_result", operationId);
  if (!project || !result) throw new StudioError("VIDEO_RESULT_MISSING", "没有找到当前作品的渲染结果。", 404);
  const main = await artifacts.inspect(result.data.movieAssetId);
  if (main.data.ownerType !== "project" || main.data.ownerId !== projectId) throw new StudioError("FORBIDDEN", "视频不属于当前作品。", 403);
  const records = [...repo.scan<Inspection>("media_inspection", { projectId, contentRevision: project.revision, writerSessionId, stale: false })];
  const covered: (Result["plan"]["frames"][number] & { sha256: string; inspectionId: string })[] = [];
  const missing: (Result["plan"]["frames"][number] & { reason: string })[] = [], issues: unknown[] = [];
  const stale = result.data.stale || main.data.stale || main.data.sourceRevision !== project.revision;
  for (const frame of result.data.plan.frames) {
    const asset = await artifacts.inspect(frame.assetId);
    if (asset.data.ownerType !== "project" || asset.data.ownerId !== projectId || asset.data.sourceRevision !== main.data.sourceRevision) throw new StudioError("VIDEO_FRAME_OWNER", "视频帧与成片归属或版本不符。", 422);
    const observed = records.filter(report => report.data.contentHash === project.data.contentHash && report.data.reviewerSessionId !== writerSessionId && report.data.inspected.includes(frame.assetId) && report.data.assets.some(item => item.id === frame.assetId && item.sha256 === asset.data.sha256));
    const latest = latestImageObservation(observed, { id: frame.assetId, sha256: asset.data.sha256 }, { projectId, contentRevision: project.revision, contentHash: String(project.data.contentHash), writerSessionId });
    const passed = !stale && !asset.data.stale && latest?.data.status === "passed" && latest.data.issues.length === 0 ? latest : undefined;
    if (passed) covered.push({ ...frame, sha256: asset.data.sha256, inspectionId: passed.id });
    else { missing.push({ ...frame, reason: stale || asset.data.stale ? "素材或作品已过期" : observed.length ? "检查存在问题或未完成" : "没有独立检查此字节版本" }); issues.push(...observed.flatMap(report => report.data.issues)); }
  }
  // A corrupt subtitle/bundle fails even when every image was seen.
  for (const id of [result.data.subtitleAssetId, result.data.projectAssetId]) {
    const asset = await artifacts.inspect(id);
    if (asset.data.ownerType !== "project" || asset.data.ownerId !== projectId || asset.data.stale || asset.data.sourceRevision !== project.revision) throw new StudioError("VIDEO_OUTPUT_STALE", "字幕或工程包已过期或不属于当前成片。", 422);
  }
  return { operationId, inputHash: result.data.inputHash, resultHash: digest(result.data), movie: { assetId: main.id, sha256: main.data.sha256 }, duration: result.data.plan.duration, stale,
    coverage: { plan: result.data.plan.sampling, covered, missing, sampleImagesComplete: covered.length > 0 && missing.length === 0, technical: result.data.plan.coverage, actualListening: "not_verified", fullAudioVisualApproval: false },
    technicalFindings: result.data.plan.technicalFindings, issues,
    nextInspectionBatches: Array.from({ length: Math.ceil(missing.length / 12) }, (_, index) => missing.slice(index * 12, index * 12 + 12).map(frame => frame.assetId)),
    status: stale ? "stale" : missing.length || result.data.plan.technicalFindings.length ? "inspection_required" : "samples_checked_audio_pending",
    limitations: ["仅证明列出的实际采样帧；不代表逐帧观看或动画连续性审校通过。", "真实听音本轮未验证，不签发完整音画审校通过。"] };
}
