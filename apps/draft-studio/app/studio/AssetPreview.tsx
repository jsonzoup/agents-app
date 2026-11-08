"use client";
export type PreviewAsset = { id: string; title: string; mime?: string; role: string; stale?: boolean };
export function AssetPreview({ asset }: { asset: PreviewAsset }) {
  const url = `/api/studio/assets/${encodeURIComponent(asset.id)}`;
  if (asset.mime?.startsWith("image/")) return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={asset.title} loading="lazy"/></a>;
  if (asset.mime?.startsWith("video/")) return <video aria-label={asset.title || "生成的视频"} src={url} controls playsInline preload="metadata"/>;
  if (asset.mime?.startsWith("audio/")) return <audio aria-label={asset.title || "生成的语音"} src={url} controls preload="none"/>;
  return null;
}
export const assetRoleLabel = (role: string) => ({ cover: "封面", illustration: "插图", video: "成片", narration: "口播音频", voice: "语音", video_project: "视频工程包", delivery_bundle: "作品与证据包", article_delivery: "正文", video_subtitles: "视频字幕", subtitles: "字幕", word_timestamps: "语音时间轴" }[role] ?? (/frame/.test(role) ? "视频检查画面" : role));
