"use client";
export type SourceToggleFeed = { id: string; revision: number; enablement?: { canEnable: boolean; reason?: string }; data: { title: string; enabled: boolean; disabledByUser?: boolean } };
export default function SourceToggle({ feed, busy, onChange }: { feed: SourceToggleFeed; busy: boolean; onChange: (enabled: boolean) => void }) {
  const reason = feed.enablement?.reason ?? "请先智能识别或验证公开正文，通过后才能启用。";
  return <div className="ds-source-toggle"><div className="ds-actions" role="group" aria-label={`${feed.data.title} 的启停操作`}>
    <button type="button" aria-label={`启用知识源 ${feed.data.title}`} disabled={busy || feed.data.enabled || !feed.enablement?.canEnable} title={!feed.enablement?.canEnable ? reason : undefined} onClick={() => onChange(true)}>启用</button>
    <button type="button" aria-label={`禁用知识源 ${feed.data.title}`} disabled={busy || Boolean(feed.data.disabledByUser)} onClick={() => onChange(false)}>禁用</button>
  </div>{!feed.data.enabled && !feed.enablement?.canEnable && <small className="ds-muted">{reason}</small>}</div>;
}
