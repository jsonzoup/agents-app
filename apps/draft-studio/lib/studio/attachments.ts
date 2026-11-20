import { Context } from "@deepseek-ai/cordis";
import AttachmentStore, { AttachmentId, AttachmentError, ImageVariantId, type SaveImageAttachment, type SaveFileAttachment, type ImageAttachmentRef, type FileAttachmentRef, type ImageAttachmentLimits, type ImageRequestTarget } from "@deepseek-ai/dsh-attachment";
import sharp from "sharp";
import { StudioArtifacts } from "./artifacts";
import { StudioRepository, type Conversation } from "./repository";
import { digest } from "./domain";

/** Native attachment seam backed by registered Home assets. No directory
 * discovery: only explicitly uploaded bytes and their exact references. */
export class StudioAttachments extends AttachmentStore {
  readonly imageLimits: ImageAttachmentLimits = { maxImageBytes: 8 * 1024 * 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 16 * 1024 * 1024, maxImagePixels: 36_000_000, maxImageDimension: 12000, mediaTypes: ["image/png", "image/jpeg", "image/webp", "image/gif"] };
  private artifacts: StudioArtifacts;
  readonly home: string; readonly repo: StudioRepository;
  constructor(ctx: Context, options: { home: string; repository: StudioRepository }) { super(ctx); this.home = options.home; this.repo = options.repository; this.artifacts = new StudioArtifacts(this.home, this.repo); }
  private displayName(value?: string) { return (value ?? "attachment").replaceAll("\\", "/").split("/").at(-1)!.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 160) || "attachment"; }
  private async decode(input: SaveImageAttachment) {
    if (!this.imageLimits.mediaTypes.includes(input.mediaType)) throw new AttachmentError("不支持此图片格式。", "UNSUPPORTED_IMAGE_TYPE");
    if (input.data.length > this.imageLimits.maxImageBytes) throw new AttachmentError("图片超过 8MB。", "IMAGE_TOO_LARGE");
    try {
      const image = sharp(input.data, { limitInputPixels: this.imageLimits.maxImagePixels, animated: false });
      const metadata = await image.metadata();
      if (`image/${metadata.format === "jpg" ? "jpeg" : metadata.format}` !== input.mediaType) throw new AttachmentError("图片声明格式与实际字节不符。", "IMAGE_TYPE_MISMATCH");
      if (!metadata.width || !metadata.height || Math.max(metadata.width, metadata.height) > this.imageLimits.maxImageDimension) throw new AttachmentError("图片尺寸过大或无效。", "IMAGE_DIMENSION_TOO_LARGE");
      return await image.rotate().resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
    } catch (error) { if (error instanceof AttachmentError) throw error; throw new AttachmentError("图片无法完整解码。", "INVALID_IMAGE"); }
  }
  async validateImage(input: SaveImageAttachment) { await this.decode(input); }
  async saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    const { data, info } = await this.decode(input), id = digest(data);
    if (data.length > this.imageLimits.maxImageBytes) throw new AttachmentError("标准化后的图片超过8MB，请裁剪后上传。", "IMAGE_TOO_LARGE");
    const asset = await this.artifacts.save({ ownerType: "research", ownerId: "uploaded-attachments", bytes: data, extension: "png", mime: "image/png", role: "user_attachment", title: this.displayName(input.name), area: "archive", idempotencyKey: `image:${id}` });
    if (!this.repo.get("native_attachment", `image:${id}`)) this.repo.put("native_attachment", `image:${id}`, { assetId: asset.id }, 0);
    return { attachmentId: AttachmentId(id), mediaType: "image/png", width: info.width, height: info.height, bytes: data.length, name: this.displayName(input.name) };
  }
  async readImage(ref: ImageAttachmentRef, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const record = this.repo.get<{ assetId: string }>("native_attachment", `image:${ref.attachmentId}`);
    if (!record) throw new AttachmentError("图片附件未登记。", "ATTACHMENT_NOT_FOUND");
    const { bytes } = await this.artifacts.read(record.data.assetId), metadata = await sharp(bytes).metadata();
    if (digest(bytes) !== String(ref.attachmentId) || bytes.length !== ref.bytes || metadata.width !== ref.width || metadata.height !== ref.height || ref.mediaType !== "image/png") throw new AttachmentError("图片附件引用或字节已变化。", "ATTACHMENT_CORRUPT");
    return { ref, data: new Uint8Array(bytes) };
  }
  async readImageRequest(ref: ImageAttachmentRef, target: ImageRequestTarget, signal?: AbortSignal) {
    const stored = await this.readImage(ref, signal);
    const { data, info } = await sharp(stored.data).resize({ width: Math.max(1, Math.floor(target.width)), height: Math.max(1, Math.floor(target.height)), fit: "inside", withoutEnlargement: true }).toColourspace("srgb").png().toBuffer({ resolveWithObject: true });
    return { variantId: ImageVariantId(digest({ id: ref.attachmentId, target, policy: "studio-png-v1" })), attachment: ref, data, mediaType: "image/png" as const, bytes: data.length, width: info.width, height: info.height, depth: "uchar" as const, space: "srgb" as const, hasAlpha: info.channels === 4 };
  }
  async saveFile(input: SaveFileAttachment): Promise<FileAttachmentRef> {
    const id = digest(input.data), name = this.displayName(input.name);
    const asset = await this.artifacts.save({ ownerType: "research", ownerId: "uploaded-attachments", bytes: input.data, extension: "bin", mime: "application/octet-stream", role: "user_attachment", title: name, area: "archive", idempotencyKey: `file:${id}` });
    if (!this.repo.get("native_attachment", `file:${id}`)) this.repo.put("native_attachment", `file:${id}`, { assetId: asset.id }, 0);
    return { attachmentId: AttachmentId(id), name, bytes: input.data.length };
  }
  async *readFileStream(ref: FileAttachmentRef, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const record = this.repo.get<{ assetId: string }>("native_attachment", `file:${ref.attachmentId}`);
    if (!record) throw new AttachmentError("文件附件未登记。", "ATTACHMENT_NOT_FOUND");
    const { bytes } = await this.artifacts.read(record.data.assetId);
    if (digest(bytes) !== String(ref.attachmentId) || bytes.length !== ref.bytes) throw new AttachmentError("文件附件引用或字节已变化。", "ATTACHMENT_CORRUPT");
    for (let offset = 0; offset < bytes.length; offset += 65536) { signal?.throwIfAborted(); yield new Uint8Array(bytes.subarray(offset, offset + 65536)); }
  }
  async link(conversation: Conversation, value: { type: "image"; attachment: ImageAttachmentRef } | { type: "file"; attachment: FileAttachmentRef }) {
    const key = `${conversation.id}:${value.type}:${value.attachment.attachmentId}`;
    if (!this.repo.get("conversation_attachment", key)) this.repo.put("conversation_attachment", key, { conversationId: conversation.id, ...value }, 0);
    return value;
  }
  linked(conversation: Conversation, type: "image" | "file", attachmentId: string) {
    const value = this.repo.get<{ type: "image" | "file"; attachment: ImageAttachmentRef | FileAttachmentRef }>("conversation_attachment", `${conversation.id}:${type}:${attachmentId}`);
    if (!value) throw new AttachmentError("附件不属于当前会话。", "ATTACHMENT_NOT_FOUND");
    return value.data;
  }
}
