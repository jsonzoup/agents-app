import sharp from "sharp";
import { z } from "zod";
import { StudioError, type Conversation, type StudioRepository } from "./repository";
import { type StudioArtifacts, type StudioAsset } from "./artifacts";
import { digest } from "./domain";
import type { SettingsSnapshot } from "./settings";

const id = z.string().min(1).max(200), attachmentId = z.string().regex(/^[a-f0-9]{64}$/);
export const imageReferenceShape = {
  referenceAssetIds: z.array(id).max(4).optional(),
  referenceImageIds: z.array(attachmentId).max(4).optional(),
  referenceImageId: attachmentId.optional(),
  preserveLayout: z.boolean().optional(),
};
export type ImageReferences = { referenceAssetIds?: string[]; referenceImageIds?: string[]; referenceImageId?: string; preserveLayout?: boolean };
export type ImageSource = { type: "asset" | "attachment"; id: string; sha256: string };

/** Resolve registered IDs only. Never accept a path/URL or expose base64 in a tool result. */
export async function resolveImageInputs(repo: StudioRepository, artifacts: StudioArtifacts, conversation: Conversation, input: ImageReferences) {
  const requested = [
    ...(input.referenceAssetIds ?? []).map(id => ({ type: "asset" as const, id })),
    ...[...(input.referenceImageId ? [input.referenceImageId] : []), ...(input.referenceImageIds ?? [])].map(id => ({ type: "attachment" as const, id })),
  ];
  if (requested.length > 4 || new Set(requested.map(item => `${item.type}:${item.id}`)).size !== requested.length) throw new StudioError("IMAGE_REFERENCE_LIMIT", "每次最多使用4张不同的作品图片或当前会话上传图。", 422);
  const images = [];
  let total = 0;
  for (const source of requested) {
    let assetId: string, expectedBytes: number | undefined;
    if (source.type === "asset") {
      const row = repo.get<StudioAsset>("asset", source.id);
      if (conversation.ownerType !== "project" || !row || row.data.ownerType !== "project" || row.data.ownerId !== conversation.ownerId) throw new StudioError("FORBIDDEN", "参考素材不属于当前作品。", 403);
      assetId = row.id;
    } else {
      const link = repo.get<{ attachment: { bytes: number } }>("conversation_attachment", `${conversation.id}:image:${source.id}`);
      const registered = link && repo.get<{ assetId: string }>("native_attachment", `image:${source.id}`);
      if (!link || !registered) throw new StudioError("ATTACHMENT_NOT_FOUND", "参考图不属于当前聊天。", 404);
      assetId = registered.data.assetId; expectedBytes = link.data.attachment.bytes;
    }
    const row = repo.get<StudioAsset>("asset", assetId);
    if (!row || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(row.data.mime)) throw new StudioError("INVALID_IMAGE", "只能查看或参考已登记的栅格图片。", 422);
    total += row.data.bytes;
    if (row.data.bytes > 8 * 1024 * 1024 || total > 16 * 1024 * 1024) throw new StudioError("IMAGE_REFERENCE_LIMIT", "单张图片最多8MB，参考图合计最多16MB。", 422);
    const { asset, bytes } = await artifacts.read(assetId);
    if (source.type === "attachment" && (digest(bytes) !== source.id || bytes.length !== expectedBytes)) throw new StudioError("ATTACHMENT_CORRUPT", "上传图片与登记字节不一致。", 409);
    let metadata: sharp.Metadata;
    try { metadata = await sharp(bytes, { limitInputPixels: 36_000_000 }).metadata(); }
    catch { throw new StudioError("INVALID_IMAGE", "图片无法解码。", 422); }
    const mime = `image/${metadata.format === "jpg" ? "jpeg" : metadata.format}`;
    if (!metadata.width || !metadata.height || mime !== asset.data.mime || Math.max(metadata.width, metadata.height) > 12000) throw new StudioError("INVALID_IMAGE", "图片尺寸或实际格式与登记不符。", 422);
    images.push({ source: { ...source, sha256: digest(bytes) } as ImageSource, bytes, mime, width: metadata.width, height: metadata.height, label: `${source.type === "asset" ? "作品素材" : "聊天上传图"} ${source.id}；${asset.data.title}` });
  }
  if (input.preserveLayout && !images.length) throw new StudioError("IMAGE_REFERENCE_REQUIRED", "保留布局的编辑必须提供原图。", 422);
  return images;
}

/** Only reuse credentials at the same known provider's official vision endpoint. */
export function imageViewConnection(config: SettingsSnapshot) {
  if (config.inspection.apiKey && config.inspection.model) return config.inspection;
  const chat = config.chat, url = new URL(chat.url);
  if (chat.apiKey && url.hostname === "open.bigmodel.cn" && chat.model === "glm-5.3-flash") return { ...chat, url: "https://open.bigmodel.cn/api/paas/v4/chat/completions" };
  if (chat.apiKey && /^mimo-v2\.6-(?:flash|pro|pro-ultraspeed)$/.test(chat.model)) return chat;
  throw new StudioError("IMAGE_VIEW_NOT_CONFIGURED", "请配置支持图片的视觉模型；媒体审校开关不影响看图。", 503);
}
