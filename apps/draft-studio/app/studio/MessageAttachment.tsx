"use client";
import type { MessageBlock } from "../../lib/studio/transcript";
export default function MessageAttachment({ block, base }: { block: MessageBlock; base: string }) {
  if (!["image", "file"].includes(block.type) || !block.attachment || !/^[a-f0-9]{64}$/.test(block.attachment.attachmentId)) return null;
  const [path,query]=base.split('?');
  const url = `/api/studio${path}/attachments/${block.type}/${block.attachment.attachmentId}${query?'?'+query:''}`, name = block.attachment.name ?? "附件";
  return <figure style={{ margin: "12px 0" }}>{block.type === "image" && <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={name} loading="lazy" style={{ maxWidth: "100%", maxHeight: 300, objectFit: "contain", borderRadius: 10 }}/></a>}<figcaption><a href={url} target="_blank" rel="noreferrer">{name}</a> · {Math.ceil(block.attachment.bytes / 1024)} KB</figcaption></figure>;
}
