import sharp from "sharp";
import { toutiaoCoverReferences, resolveImageInputs, type ImageReferences, type ImageSource } from "./image-input";
import { StudioError, StudioRepository, type StudioJob } from "./repository";
import { StudioArtifacts } from "./artifacts";
import { StudioSettings } from "./settings";
import { publicFetch } from "./sources";
import { retryPublicGet, PublicHttpError } from './public-network';
import type { JobContext } from "./jobs";
import { digest } from "./domain";
import { requestVoice, downloadVoice, voiceCues, voiceSrt, type VoiceWord } from "../../server/video-voice";

export type ImageInput = ImageReferences & { projectId: string; sessionId: string; contentRevision: number; visualRevision?: number; referenceSources?: ImageSource[]; prompt: string; role: "cover" | "illustration"; size: "1024x1024" | "1536x1024" | "1024x1536"; format?: "cards" | "rich_article" | "cover_portrait" | "cover_landscape" | "cover_toutiao" | "cover_toutiao_list" };
export type VoiceInput = { projectId: string; sessionId: string; contentRevision: number; scriptRevision?: number; narration: string; sceneId: string; voice: string; rate: number; operationId: string; reuseFromJobId?: string };
type ImageResponse = { data?: { b64_json?: string; url?: string; task_id?: string; id?: string; status?: string }[] | { task_id?: string; id?: string; status?: string; result?: ImageResponse }; task_id?: string; id?: string; status?: string; result?: ImageResponse; output?: ImageResponse };
function imageValue(result: ImageResponse): { b64_json?: string; url?: string } | undefined {
  if (Array.isArray(result.data)) return result.data.find(item => item.b64_json || item.url);
  return result.result ? imageValue(result.result) : result.output ? imageValue(result.output) : result.data?.result ? imageValue(result.data.result) : undefined;
}
function remoteValue(result: ImageResponse) { return Array.isArray(result.data) ? result.data[0] : result.data ?? result; }
export class StudioMedia {
  constructor(private repo: StudioRepository, private artifacts: StudioArtifacts, private settings: StudioSettings) {}
  async voice(input: VoiceInput, context: JobContext) {
    const saved = context.savedCheckpoint as { voice?: Awaited<ReturnType<typeof requestVoice>>; result?: { audioAssetId: string; timestampAssetId: string; subtitleAssetId: string; stale: boolean } } | undefined;
    if (saved?.result) {
      const ids = [saved.result.audioAssetId, saved.result.timestampAssetId, saved.result.subtitleAssetId];
      const stale = this.voiceOutdated(input) || ids.some(id => this.repo.get("asset", id)?.data.stale);
      for (const id of ids) {
        const { asset } = await this.artifacts.read(id);
        if (asset.data.ownerType !== "project" || asset.data.ownerId !== input.projectId || asset.data.sourceRevision !== input.contentRevision) throw new StudioError("MEDIA_VERSION", "语音检查点不属于当前任务。", 422);
        if (stale && !asset.data.stale) this.repo.put("asset", id, { ...asset.data, stale: true }, asset.revision);
      }
      return { ...saved.result, stale: Boolean(stale), listening: "not_verified", resumed: true };
    }
    const config = (await this.settings.bindSession(input.sessionId)).tts;
    let prepared = saved?.voice;
    let reusedBytes: Buffer | undefined;
    if (!prepared && input.reuseFromJobId) {
      context.checkpoint({ reuseFromJobId: input.reuseFromJobId });
      const source = this.repo.get<StudioJob>("job", input.reuseFromJobId), old = source?.data.input as VoiceInput | undefined;
      const provider = (source?.data.config as { providers?: { tts?: { url: string; model: string } } })?.providers?.tts;
      if (!source || source.data.ownerType !== "project" || source.data.ownerId !== input.projectId || source.data.kind !== "voice_generate" || !old || old.sceneId !== input.sceneId || old.narration !== input.narration || old.voice !== input.voice || old.rate !== input.rate || provider?.url !== config.url || provider.model !== config.model) throw new StudioError("VOICE_REUSE_MISMATCH", "原语音与当前口播或配置不匹配，不能复用。", 422);
      const checkpoint = source.data.checkpoint as typeof saved;
      if (checkpoint?.voice && source.data.submission === "submitted") {
        prepared = checkpoint.voice;
        context.checkpoint({ voice: prepared }, prepared.requestId ?? source.data.remoteId ?? input.operationId);
      } else if (source.data.state === "succeeded") {
        const result = source.data.result as { audioAssetId: string; timestampAssetId: string };
        const audio = await this.artifacts.read(result.audioAssetId), timing = await this.artifacts.read(result.timestampAssetId);
        for (const item of [audio, timing]) if (item.asset.data.ownerType !== "project" || item.asset.data.ownerId !== input.projectId || item.asset.data.sourceRevision !== old.contentRevision) throw new StudioError("VOICE_REUSE_MISMATCH", "原语音素材归属或版本不匹配。", 422);
        if (audio.asset.data.role !== "narration" || timing.asset.data.role !== "word_timestamps") throw new StudioError("VOICE_REUSE_MISMATCH", "原语音素材类型不匹配。", 422);
        const timestamps = JSON.parse(timing.bytes.toString("utf8")) as { sceneId: string; words: VoiceWord[] };
        if (timestamps.sceneId !== input.sceneId || !Array.isArray(timestamps.words) || !timestamps.words.length) throw new StudioError("VOICE_REUSE_MISMATCH", "原字时间戳缺失或不匹配。", 422);
        prepared = { url: "", words: timestamps.words, requestId: source.data.remoteId };
        reusedBytes = audio.bytes;
      } else throw new StudioError("VOICE_REUSE_UNAVAILABLE", "原语音没有可用检查点，停止复用，不重新合成。", 422);
    }
    if (!prepared) {
      if (context.remoteId) throw new StudioError("VOICE_CHECKPOINT_MISSING", "语音检查点缺失，不能重新发起付费请求。");
      context.submitting();
      try { prepared = await requestVoice(input.narration, { ...config, voice: input.voice, rate: input.rate }, context.signal); }
      catch (error) {
        context.signal.throwIfAborted();
        const message = error instanceof Error ? error.message : "";
        const http = message.match(/HTTP (\d{3})/)?.[1];
        const code = (error as { cause?: { code?: string } })?.cause?.code;
        const network = typeof code === "string" && /^(?:E[A-Z]+|UND_ERR_[A-Z_]+)$/.test(code) ? code : undefined;
        throw new StudioError(http ? "VOICE_PROVIDER_HTTP" : network ? "VOICE_TRANSPORT" : "VOICE_RESPONSE_INVALID", http ? `语音服务返回HTTP ${http}，请核对语音模型、业务空间与音色权限；原提交保留，不自动重提。` : network ? `语音连接中断（${network}），无法确认远端是否受理；保留原任务，不自动重提。` : "语音响应不完整或字时间戳无效，无法确认可用结果；保留原任务，不自动重提。", 502);
      }
      context.checkpoint({ voice: prepared }, prepared.requestId ?? input.operationId);
    }
    const bytes = reusedBytes ?? await downloadVoice(prepared, context.signal).catch(error => {
      context.signal.throwIfAborted();
      throw new StudioError("VOICE_DOWNLOAD_FAILED", `语音已生成，但下载未完成；保留原音频和时间戳检查点，可恢复下载，无需再次生成。${error instanceof StudioError ? ` ${error.message}` : ""}`, 502);
    });
    context.signal.throwIfAborted();
    const save = (value: Uint8Array, extension: string, mime: string, role: string) => this.artifacts.save({ ownerType: "project", ownerId: input.projectId, bytes: value, extension, mime, role, title: `${input.sceneId} ${role}`, sourceRevision: input.contentRevision, idempotencyKey: `voice:${input.operationId}:revision:${input.contentRevision}:${role}` });
    const audio = await save(bytes, "wav", "audio/wav", "narration");
    const words: VoiceWord[] = prepared.words;
    const timestamps = await save(Buffer.from(JSON.stringify({ sceneId: input.sceneId, words })), "json", "application/json", "word_timestamps");
    const subtitles = await save(Buffer.from(voiceSrt(voiceCues(words, 0))), "srt", "application/x-subrip", "subtitles");
    const stale = this.voiceOutdated(input);
    const scenes = input.scriptRevision ? this.repo.version<{ scenes?: { id: string; narration: string }[] }>("video_script", input.projectId, input.scriptRevision)?.data.scenes : undefined;
    const sceneIndex = scenes?.findIndex(scene => scene.id === input.sceneId && scene.narration === input.narration) ?? -1;
    for (const asset of [audio, timestamps, subtitles]) {
      const provenanceId = `voice:${asset.id}`;
      if (!this.repo.get("media_provenance", provenanceId)) this.repo.put("media_provenance", provenanceId, { projectId: input.projectId, sessionId: input.sessionId, assetId: asset.id, sceneId: input.sceneId, narration: input.narration, sequence: sceneIndex >= 0 ? sceneIndex + 1 : undefined, narrationHash: digest(input.narration), scriptRevision: input.scriptRevision, contentRevision: input.contentRevision, model: config.model, voice: input.voice, rate: input.rate, reusedFromJobId: input.reuseFromJobId }, 0);
    }
    if (stale) for (const asset of [audio, timestamps, subtitles]) this.repo.put("asset", asset.id, { ...asset.data, stale: true }, asset.revision);
    const result = { audioAssetId: audio.id, timestampAssetId: timestamps.id, subtitleAssetId: subtitles.id, stale, model: config.model, voice: input.voice, rate: input.rate, listening: "not_verified", transcriptionIsNotListening: true };
    context.checkpoint({ result }, prepared.requestId ?? input.operationId);
    return result;
  }
  async image(input: ImageInput, context: JobContext) {
    const prior = context.savedCheckpoint as { assetId?: string; response?: ImageResponse } | undefined;
    if (prior?.assetId) {
      const { asset } = await this.artifacts.read(prior.assetId);
      if (asset.data.ownerType !== "project" || asset.data.ownerId !== input.projectId || asset.data.sourceRevision !== input.contentRevision || asset.data.role !== input.role) throw new StudioError("MEDIA_VERSION", "图片检查点不属于当前任务。", 422);
      const stale = asset.data.stale || this.outdated(input, "visual_spec", input.visualRevision);
      if (stale && !asset.data.stale) this.repo.put("asset", asset.id, { ...asset.data, stale: true }, asset.revision);
      return { assetId: asset.id, stale, visualReview: "not_verified", resumed: true };
    }
    const config = (await this.settings.bindSession(input.sessionId)).image;
    if (!config.apiKey) throw new StudioError("IMAGE_NOT_CONFIGURED", "尚未配置图片服务。", 503);
    if (config.model !== "gpt-image-2") throw new StudioError("IMAGE_MODEL_REQUIRED", "封面和插图使用已配置的 GPT Image 2 服务。", 422);
    const endpoint = new URL(config.url);
    const headers = { authorization: `Bearer ${config.apiKey}` };
    let remoteId = context.remoteId, result: ImageResponse;
    const request = async (url: URL, init: RequestInit = {}) => {
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(180_000)]);
      const read = async () => {
      let response: Response;
      try { response = await fetch(url, { ...init, headers: { ...headers, ...(init.headers as Record<string,string> | undefined) }, redirect: "error", signal }); }
      catch (error) {
        context.signal.throwIfAborted();
        // Never echo fetch messages: they can contain signed URLs or credentials.
        const network = (error as {cause?:{code?:unknown}})?.cause?.code;
        const hint = typeof network === 'string' && /^(?:E[A-Z_]+|UND_ERR_[A-Z_]+)$/.test(network) ? `（${network}）` : '';
        const failure = new StudioError(signal.aborted ? 'IMAGE_PROVIDER_TIMEOUT' : 'IMAGE_PROVIDER_TRANSPORT', `图片服务${init.method === 'POST' ? '提交' : '查询'}${signal.aborted ? '超时' : `连接失败${hint}`}。${init.method === 'POST' ? '尚未取得任务编号，无法确认是否受理，不自动重新生成。' : '原任务编号已保留，可恢复查询，无需重新生成。'}`, 502);
        // Retry only read-only task queries; a POST may already have been charged.
        if (init.method !== 'POST') throw error;
        throw failure;
      }
      if (!response.ok && init.method !== 'POST') { void response.body?.cancel().catch(() => undefined); throw new PublicHttpError(response.status, response.headers.get('retry-after') ?? undefined); }
      if (!response.ok) { void response.body?.cancel().catch(() => undefined); throw new StudioError("IMAGE_PROVIDER_FAILED", `图片服务返回 HTTP ${response.status}。`, 502); }
      const reader = response.body?.getReader(); if (!reader) throw new StudioError("IMAGE_EMPTY", "图片服务返回空响应。", 422);
      const chunks: Uint8Array[] = []; let size = 0;
      try { while (true) { const item = await reader.read(); if (item.done) break; size += item.value.byteLength; if (size > 48 * 1024 * 1024) throw new StudioError("IMAGE_TOO_LARGE", "图片响应超过上限。", 422); chunks.push(item.value); } }
      catch (error) { context.signal.throwIfAborted(); if (error instanceof StudioError) throw error; throw new StudioError('IMAGE_RESPONSE_INTERRUPTED', '图片服务响应读取中断；已保留任务编号或提交状态，不自动重新生成。', 502); }
      finally { await reader.cancel().catch(() => undefined); }
      const text = Buffer.concat(chunks).toString("utf8");
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { throw new StudioError('IMAGE_RESPONSE_INVALID', '图片服务返回的不是有效 JSON；未取得的任务编号不能猜测，不自动重复生成。', 502); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new StudioError('IMAGE_RESPONSE_INVALID', '图片服务返回了无效结果，保留提交状态，不自动重复生成。', 502);
      if ('error' in parsed) throw new StudioError('IMAGE_PROVIDER_REJECTED', '图片服务返回了错误结果，未获得可用图片；请核查服务端任务记录，不自动重复生成。', 502);
      return parsed as ImageResponse;
      };
      try { return init.method === 'POST' ? await read() : await retryPublicGet(read, signal); }
      catch (error) { context.signal.throwIfAborted(); if (error instanceof StudioError && !(error instanceof PublicHttpError)) throw error;
        const network=(error as {cause?:{code?:unknown};code?:unknown})?.cause?.code ?? (error as {code?:unknown})?.code;
        const hint=typeof network==='string'&&/^(?:E[A-Z_]+|UND_ERR_[A-Z_]+)$/.test(network)?`（${network}）`:'';
        throw new StudioError('IMAGE_STATUS_FAILED', `图片任务状态查询失败${error instanceof PublicHttpError ? `（HTTP ${error.httpStatus}）` : hint}；已保留任务编号，可恢复查询，不会重新生成。`,502);
      }
    };
    if (!remoteId) {
      const effective = toutiaoCoverReferences(this.repo, input.projectId, input.contentRevision, input.format, input);
      if (digest(effective.referenceAssetIds ?? []) !== digest(input.referenceAssetIds ?? [])) throw new StudioError('IMAGE_REFERENCE_CHANGED', '头条计划缺少当前公众号封面，请重新 media_prepare；未提交生成。', 409);
      const row = this.repo.db.prepare("SELECT id FROM studio_conversations WHERE session_id=? AND owner_type='project' AND owner_id=?").get(input.sessionId, input.projectId) as {id:string}|undefined;
      const hasReferences = Boolean(input.referenceImageId || input.referenceImageIds?.length || input.referenceAssetIds?.length);
      if (hasReferences && !row) throw new StudioError('BAD_SESSION', '参考图缺少当前作品会话。', 422);
      const references = row ? await resolveImageInputs(this.repo, this.artifacts, this.repo.conversationById(row.id)!, input) : [];
      if (input.referenceSources && digest(references.map(image => image.source)) !== digest(input.referenceSources)) throw new StudioError('IMAGE_REFERENCE_CHANGED', '参考图与冻结计划不一致，未提交生成。', 409);
      if (input.preserveLayout && !references.length) throw new StudioError('IMAGE_REFERENCE_REQUIRED', '局部编辑必须提供原图。', 422);
      const prompt = input.preserveLayout ? `${input.prompt}\n\n第一张参考图是原图。严格保留原图的主体、元素、配色、字体风格、相对位置、边距和布局，仅修改用户明确指定的内容；不要新增、删除或移动其他元素，不重新设计。保持原画幅比例。` : input.format === "cover_toutiao" ? `${input.prompt}

第一张参考图是当前公众号宽幅封面。以它作为同一作品的视觉母版：保持主题、标题层级、背景、配色、主体元素、图形隐喻和品牌识别统一；为头条约 839:654 的版面重新排布和适度缩放，不能拉伸变形，也不能直接从上下或左右硬裁掉文字和主体。

头条文章封面最终将从画面中央裁为约 839:654（宽高比约 1.28:1）。请将完整主体与文字放在原图中央，左右保留足够裁切余量，文字和主体不要贴近最终画面边缘。` : input.format === "cover_toutiao_list" ? `${input.prompt}

第一张参考图是当前公众号宽幅封面。保持同一作品的主题、标题层级、背景、配色和主体元素统一；为头条列表约 3:2 版面重新排布，不能拉伸变形，也不能硬裁掉文字和主体。` : input.format === "cover_landscape" ? `${input.prompt}

最终封面将从画面中央裁切为约 2.35:1 的宽幅。请在原始画面中央 40% 高度内完整放置所有文字、标志和主体，文字上下左右均留出充足空白；禁止在上下边缘放置文字、横幅或重要内容。裁切后的文字也不能紧贴边缘。` : input.prompt;
      const target = new URL(endpoint);
      if (references.length) {
        target.pathname = target.pathname.replace(/\/generations\/?$/, '/edits');
        if (!/\/images\/edits\/?$/.test(target.pathname)) throw new StudioError('IMAGE_EDIT_UNSUPPORTED', '无法确定标准图片编辑接口，未提交生成。', 422);
      }
      // RightAPI documents JSON data URLs on images/edits, including async jobs.
      // Base64 stays in the outbound request, never in durable plans or logs.
      context.signal.throwIfAborted();
      context.submitting();
      result = await request(target, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ model: config.model, prompt, n: 1, size: input.preserveLayout ? 'auto' : input.size, output_format: 'png', async: true, ...(references.length ? { image: references.map(image => `data:${image.mime};base64,${image.bytes.toString('base64')}`) } : {}) }) });
      const value = remoteValue(result); remoteId = result.task_id ?? value?.task_id ?? result.id ?? value?.id;
      // A completed synchronous response must also be durable before decoding.
      context.checkpoint({ response: result }, remoteId ?? "synchronous-response");
    } else if (remoteId === "synchronous-response") {
      result = (context.savedCheckpoint as { response: ImageResponse }).response;
    } else result = prior?.response ?? {};
    const deadline = Date.now() + 15 * 60_000;
    while (!imageValue(result!)) {
      if (!remoteId) throw new StudioError("REMOTE_STATUS_UNKNOWN", "图片响应没有结果或任务标识，不能自动重提。");
      if (Date.now() >= deadline) throw new StudioError("IMAGE_WAIT_TIMEOUT", "图片仍在远端生成，已保留任务标识。", 504);
      const taskUrl = new URL(`/v1/tasks/${encodeURIComponent(remoteId)}`, endpoint.origin);
      result = await request(taskUrl);
      const status = result.status ?? remoteValue(result)?.status;
      if (["failed", "cancelled", "canceled"].includes(status ?? "")) throw new StudioError("IMAGE_REMOTE_FAILED", "远端图片任务没有成功。", 422);
      context.checkpoint({ response: result }, remoteId);
      if (!imageValue(result)) await new Promise<void>((resolve, reject) => { const abort = () => { clearTimeout(timer); reject(context.signal.reason); }; const timer = setTimeout(() => { context.signal.removeEventListener("abort", abort); resolve(); }, 1500); context.signal.addEventListener("abort", abort, { once: true }); });
    }
    const value = imageValue(result!)!;
    let bytes: Buffer;
    try { bytes = value.b64_json ? Buffer.from(value.b64_json, "base64") : (await publicFetch(value.url!, context.signal)).bytes; }
    catch (error) { context.signal.throwIfAborted(); const network=(error as {cause?:{code?:unknown};code?:unknown})?.cause?.code??(error as {code?:unknown})?.code; const hint=typeof network==='string'&&/^(?:E[A-Z_]+|UND_ERR_[A-Z_]+)$/.test(network)?`（${network}）`:''; throw new StudioError('IMAGE_DOWNLOAD_FAILED',`图片已在远端生成，但下载失败${error instanceof PublicHttpError?`（HTTP ${error.httpStatus}）`:hint}；原结果已保存，请恢复下载，不要重新生成。`,502); }
    const image = sharp(bytes, { limitInputPixels: 36_000_000 });
    let metadata: sharp.Metadata;
    try { metadata = await image.metadata(); } catch { throw new StudioError('INVALID_IMAGE', '图片服务结果无法解码为有效图片，远端结果已保留，不能当作生成成功。',422); }
    if (!metadata.width || !metadata.height) throw new StudioError("INVALID_IMAGE", "图片没有有效尺寸。", 422);
    const ratio = input.preserveLayout ? undefined : input.format === "cover_landscape" ? 2.35 : input.format === "cover_toutiao" ? 839 / 654 : input.format === "cover_toutiao_list" ? 1.5 : undefined;
    let layoutOriginal: { width: number; height: number } | undefined;
    if (input.preserveLayout) {
      const row = this.repo.db.prepare('SELECT id FROM studio_conversations WHERE session_id=?').get(input.sessionId) as {id:string}|undefined;
      if (!row) throw new StudioError('BAD_SESSION', '原图会话不存在。', 422);
      const [original] = await resolveImageInputs(this.repo, this.artifacts, this.repo.conversationById(row.id)!, input);
      if (!original || Math.abs(metadata.width / metadata.height / (original.width / original.height) - 1) > 0.025) throw new StudioError('IMAGE_EDIT_ASPECT', '编辑结果改变了原图画幅，远端结果已保留；不替换当前封面。', 422);
      layoutOriginal = original;
    }
    const width = ratio ? Math.min(metadata.width, Math.round(metadata.height * ratio)) : metadata.width;
    const height = ratio ? Math.min(metadata.height, Math.round(metadata.width / ratio)) : metadata.height;
    const crop = ratio && input.role === "cover" ? { left: Math.floor((metadata.width - width) / 2), top: Math.floor((metadata.height - height) / 2), width, height } : undefined;
    const source = layoutOriginal ? await sharp(bytes, { limitInputPixels: 36_000_000 }).resize(layoutOriginal.width, layoutOriginal.height, { fit: "fill" }).png().toBuffer() : crop ? await sharp(bytes, { limitInputPixels: 36_000_000 }).extract(crop).png().toBuffer() : bytes;
    const sourceMetadata = crop || layoutOriginal ? await sharp(source).metadata() : metadata;
    // Keep PNG compatibility (including transparency) while targeting roughly 1 MiB.
    // Work from the original bytes on every pass to avoid accumulating losses.
    let normalized = await sharp(source).png(input.preserveLayout ? { effort: 7 } : { palette: true, quality: 85, effort: 7 }).toBuffer();
    for (const scale of [0.85, 0.7, 0.55, 0.4, 0.3]) {
      if (input.preserveLayout || normalized.length <= 1024 * 1024) break;
      normalized = await sharp(source, { limitInputPixels: 36_000_000 })
        .resize({ width: Math.max(1, Math.round(sourceMetadata.width! * scale)), height: Math.max(1, Math.round(sourceMetadata.height! * scale)), fit: "inside", withoutEnlargement: true })
        .png({ palette: true, quality: 80, effort: 7 }).toBuffer();
    }
    context.signal.throwIfAborted();
    const dimensions = await sharp(normalized).metadata();
    const asset = await this.artifacts.save({ ownerType: "project", ownerId: input.projectId, bytes: normalized, extension: "png", mime: "image/png", role: input.role, title: input.format === "cards" ? "知识贴图" : input.role === "cover" ? "GPT Image 封面" : "GPT Image 插图", sourceRevision: input.contentRevision, width: dimensions.width, height: dimensions.height, format: input.format, idempotencyKey: `image:${remoteId}:${digest(input)}` });
    const stale = this.outdated(input, "visual_spec", input.visualRevision);
    if (!this.repo.get("media_provenance", `image:${asset.id}`)) this.repo.put("media_provenance", `image:${asset.id}`, { projectId: input.projectId, sessionId: input.sessionId, assetId: asset.id, contentRevision: input.contentRevision, visualRevision: input.visualRevision, model: config.model, promptHash: digest(input.prompt), referenceSources: input.referenceSources ?? [], preserveLayout: Boolean(input.preserveLayout), role: input.role }, 0);
    if (stale) this.repo.put("asset", asset.id, { ...asset.data, stale: true }, asset.revision);
    context.checkpoint({ assetId: asset.id }, remoteId ?? "synchronous-response");
    return { assetId: asset.id, width: dimensions.width, height: dimensions.height, stale, visualReview: "not_verified", model: config.model, ...(remoteId ? { remoteId } : {}) };
  }
  private outdated(input: { projectId: string; contentRevision: number }, kind: string, expected?: number) {
    const section = this.repo.get(kind, input.projectId);
    return this.repo.get("project", input.projectId)?.revision !== input.contentRevision || section?.revision !== expected || Boolean(section?.data.stale);
  }
  private voiceOutdated(input:VoiceInput){
    const script=this.repo.get('video_script',input.projectId),scenes=script?.data.scenes as {id:string;narration:string}[]|undefined;
    return this.repo.get('project',input.projectId)?.revision!==input.contentRevision||Boolean(script?.data.stale)||!scenes?.some(scene=>scene.id===input.sceneId&&scene.narration===input.narration);
  }
}
