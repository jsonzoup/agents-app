import { z } from "zod";
import { fromMarkdown } from "mdast-util-from-markdown";
import { StudioError, type StudioRepository } from "./repository";
import { generationOutputs, type OutputKind } from "./generation";

const assetId = z.string().min(1).max(200);
export const compositionSchema = z.object({
  richArticle: z.array(z.object({ afterParagraph: z.number().int().positive(), assetId, caption: z.string().max(300).default("") }).strict()).max(30).optional(),
  cards: z.array(assetId).max(30).optional(),
  coverPortrait: assetId.nullable().optional(), coverLandscape: assetId.nullable().optional(), coverToutiao: assetId.nullable().optional(), coverToutiaoList: assetId.nullable().optional(),
  videos: z.object({ landscape: z.object({ assetId, coverAssetId: assetId }).strict().nullable().optional(), portrait: z.object({ assetId, coverAssetId: assetId }).strict().nullable().optional() }).strict().optional(),
}).strict();
export type Composition = z.infer<typeof compositionSchema>;
export type SavedComposition = { projectId: string; contentHash: string; contentRevision: number; stale: boolean; value: Composition };

function hasArticleSectionHeading(body: string) {
  const blocks = fromMarkdown(body).children;
  return blocks.some((block, index) => block.type === "heading" && block.depth === 2
    && block.children.length > 0 && blocks[index + 1]?.type === "paragraph");
}

export function requireArticleSectionHeading(body: string) {
  if (!hasArticleSectionHeading(body)) throw new StudioError("ARTICLE_SECTION_HEADING_MISSING", "图文正文需要用 Markdown 二级标题（## 小标题）组织主要段落。请用能概括该节内容的小标题，并在标题下面接正文，再提交图文。", 422);
}
/** Retain valid bindings independently: replacing one stale video must not be
 * blocked by an unrelated old illustration, nor discard the valid other side. */
export function currentComposition(repo: StudioRepository, projectId: string, contentRevision: number, body: string, value: Composition): Composition {
  const valid = (patch: Composition) => { try { validateComposition(repo, projectId, contentRevision, body, patch); return true; } catch { return false; } };
  const result: Composition = {};
  if (value.richArticle) result.richArticle = value.richArticle.filter(item => valid({ richArticle: [item] }));
  if (value.cards) result.cards = [...new Set(value.cards)].filter(id => valid({ cards: [id] }));
  for (const field of ['coverPortrait', 'coverLandscape', 'coverToutiao', 'coverToutiaoList'] as const) if (value[field] === null || value[field] && valid({ [field]: value[field] })) result[field] = value[field];
  if (value.videos) {
    result.videos = {};
    for (const direction of ['portrait', 'landscape'] as const) if (value.videos[direction] === null || value.videos[direction] && valid({ videos: { [direction]: value.videos[direction] } })) result.videos[direction] = value.videos[direction];
  }
  return result;
}
export function missingCompositionOutputs(outputs: OutputKind[], content: { title: string; shortTitle?: string; shortBody?: string; summary?: string; topics?: string[]; body: string }, value?: Composition) {
  const ready: Record<OutputKind, boolean> = {
    title: Boolean(content.title.trim()), short_title: Boolean(content.shortTitle?.trim()), summary: Boolean(content.summary?.trim()) && Array.from(content.summary ?? "").length >= 90 && Array.from(content.summary ?? "").length <= 100, short_text: Boolean(content.shortBody?.trim()) && Array.from(content.shortBody ?? "").length < 1000, topics: Boolean(content.topics?.length), text: Boolean(content.body.trim()),
    rich_article: Boolean(outputs.includes("rich_article") && value?.richArticle?.length && value.coverLandscape && hasArticleSectionHeading(content.body)), cards: Boolean(value?.cards?.length),
    cover_portrait: Boolean(value?.coverPortrait), cover_landscape: Boolean(value?.coverLandscape), cover_toutiao: Boolean(value?.coverToutiao), cover_toutiao_list: Boolean(value?.coverToutiaoList),
    video_portrait: Boolean(value?.videos?.portrait), video_landscape: Boolean(value?.videos?.landscape),
  };
  return outputs.filter(output => !ready[output]).map(output => generationOutputs[output]);
}
export function validateComposition(repo: StudioRepository, projectId: string, contentRevision: number, body: string, value: Composition) {
  const use = (id: string, mime: "image/" | "video/", orientation?: "portrait" | "landscape", cover = false) => {
    const asset = repo.get<{ ownerType: string; ownerId: string; sourceRevision?: number; stale: boolean; mime: string; role: string; width?: number; height?: number }>("asset", id)?.data;
    const reason = !asset ? "素材未登记，不能使用任务ID或猜测ID" : asset.ownerType !== "project" || asset.ownerId !== projectId ? "素材不属于本作品" : asset.stale ? "素材已失效" : asset.sourceRevision !== contentRevision ? `素材属于内容版本 ${asset.sourceRevision ?? "未知"}，当前为 ${contentRevision}` : !asset.mime.startsWith(mime) ? `素材类型需要 ${mime}` : cover && asset.role !== "cover" ? "封面须使用 role=cover 的素材" : undefined;
    if (reason) throw new StudioError("COMPOSITION_ASSET_INVALID", `素材 ${id}：${reason}。先用 asset_list 获取当前有效素材及准确ID，再修正这一项；旧图片须实际查看并核对，相符时用 image_reuse 创建当前版本引用后绑定。不要原样重试或重做其余有效素材。`, 422);
    if (!asset) return;
    if (orientation) {
      if (!asset.width || !asset.height) throw new StudioError("COMPOSITION_GEOMETRY_UNKNOWN", "素材缺少实际尺寸，不能猜测横竖方向。请使用已登记尺寸的素材。", 422);
      if (orientation === "portrait" ? asset.width >= asset.height : asset.width <= asset.height) throw new StudioError("COMPOSITION_ORIENTATION", "素材横竖方向与所选内容不一致。", 422);
    }
  };
  const paragraphs = body.split(/\n\s*\n/).filter(value => value.trim());
  for (const item of value.richArticle ?? []) { if (item.afterParagraph > paragraphs.length) throw new StudioError("COMPOSITION_PARAGRAPH", "插图位置超过当前正文段落范围。", 422); use(item.assetId, "image/"); }
  if (new Set(value.cards).size !== (value.cards?.length ?? 0)) throw new StudioError("COMPOSITION_DUPLICATE", "贴图顺序中不能重复登记同一图片。", 422);
  value.cards?.forEach(id => use(id, "image/"));
  if (value.coverPortrait) use(value.coverPortrait, "image/", "portrait", true);
  if (value.coverLandscape) use(value.coverLandscape, "image/", "landscape", true);
  if (value.coverToutiao) use(value.coverToutiao, "image/", "landscape", true);
  if (value.coverToutiaoList) use(value.coverToutiaoList, "image/", "landscape", true);
  for (const direction of ["landscape", "portrait"] as const) { const video = value.videos?.[direction]; if (video) { use(video.assetId, "video/", direction); use(video.coverAssetId, "image/", direction, true); } }
}
