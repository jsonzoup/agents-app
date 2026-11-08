"use client";

type Props = { total: number; pageSize: number; offset: number; busy?: boolean; onChange: (offset: number) => void; label?: string; unit?: string };

export default function NumberedPagination({ total, pageSize, offset, busy, onChange, label = "资料分页", unit = "篇" }: Props) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(pages, Math.floor(offset / pageSize) + 1);
  const visible = pages <= 7 ? Array.from({ length: pages }, (_, index) => index + 1)
    : [...new Set([1, pages, ...Array.from({ length: 5 }, (_, index) => Math.min(Math.max(current - 2, 1), pages - 4) + index)])].sort((a, b) => a - b);
  return <nav className="ds-numbered-pagination" aria-label={label}>
    <span className="ds-pagination-summary">{total ? `${offset + 1}–${Math.min(offset + pageSize, total)} / ${total} ${unit}` : label === "资料分页" ? "共 0 篇资料" : `共 0 ${unit}`}</span>
    <div className="ds-pagination-pages">
      <button type="button" disabled={busy || current === 1} onClick={() => onChange((current - 2) * pageSize)}>上一页</button>
      {visible.map((page, index) => <span className="ds-pagination-item" key={page}>
        {index > 0 && page - visible[index - 1] > 1 && <span className="ds-pagination-ellipsis" aria-hidden="true">…</span>}
        <button type="button" aria-label={`第 ${page} 页`} aria-current={page === current ? "page" : undefined} disabled={busy || !total} onClick={() => onChange((page - 1) * pageSize)}>{page}</button>
      </span>)}
      <button type="button" disabled={busy || current === pages} onClick={() => onChange(current * pageSize)}>下一页</button>
    </div>
  </nav>;
}
