"use client";
import { useEffect, useRef, useState } from "react";
import { MessageSquare, X } from "lucide-react";
import Conversation from "./Conversation";
import NumberedPagination from "./NumberedPagination";
import ResearchStatus from "./ResearchStatus";
import { studioRequest } from "./api";

type RecordRow = { id: string; createdAt: string; data: { status: string; summary?: string }; research?: { data: { status: string; summary?: string; stopReason?: string } }; topicCount: number; articleCount: number; executionStatus: string };
export default function HotspotWorkDrawer({ selected, chat, onSelect, onClose }: { selected: string; chat: boolean; onSelect: (id: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), close = useRef(onClose);
  close.current = onClose;
  const [q, setQ] = useState(""), [offset, setOffset] = useState(0), [rows, setRows] = useState<RecordRow[]>([]), [total, setTotal] = useState(0), [busy, setBusy] = useState(true), [error, setError] = useState("");
  useEffect(() => {
    const focus = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden"; dialog.current?.showModal();
    return () => { document.body.style.overflow = overflow; focus?.focus(); };
  }, []);
  useEffect(() => {
    let active = true; setBusy(true); setError("");
    const load = () => studioRequest<{ items: RecordRow[]; total: number }>(`/hotspots/history?${new URLSearchParams({ q, offset: String(offset), limit: "20" })}`).then(result => {
      if (!active) return;
      setRows(result.items); setTotal(result.total); setBusy(false); setError("");
      if (offset && offset >= result.total) setOffset(Math.max(0, Math.floor((result.total - 1) / 20) * 20));
    }).catch(cause => { if (active) { setError(cause.message); setBusy(false); } });
    void load(); const timer = setInterval(() => void load(), 5000);
    return () => { active = false; clearInterval(timer); };
  }, [q, offset]);
  return <dialog ref={dialog} className={`ds-hotspot-work-drawer${chat && selected ? " has-chat" : ""}`} aria-label="小墨的嗅探工作" onCancel={event => { event.preventDefault(); close.current(); }} onClick={event => {
    if (event.target === dialog.current && event.clientX < event.currentTarget.getBoundingClientRect().left) close.current();
  }}>
    <header><div><small>小墨的工作</small><h2>嗅探记录</h2></div><button aria-label="关闭嗅探工作" onClick={onClose}><X size={18}/></button></header>
    <div className="ds-hotspot-work-body"><section className="ds-hotspot-history" aria-label="嗅探记录列表">
      <input aria-label="搜索嗅探记录" placeholder="搜索记录或结果" value={q} onChange={event => { setQ(event.target.value); setOffset(0); }}/>
      {error && <p role="alert" className="ds-error">{error}</p>}
      <div className="ds-hotspot-history-rows">{rows.map(row => <button key={row.id} aria-current={selected === row.id ? "page" : undefined} onClick={() => onSelect(row.id)}><strong>{new Date(row.createdAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</strong><small>{row.topicCount} 个热点 · {row.articleCount} 篇收录</small><ResearchStatus status={row.research?.data.status ?? row.data.status} executionStatus={row.executionStatus} stopReason={row.research?.data.stopReason}/><p>{row.research?.data.summary || row.data.summary || "本轮尚未保存总结"}</p></button>)}</div>
      {!busy && !rows.length && <p className="ds-muted">{q ? "没有匹配的嗅探记录" : "还没有嗅探记录"}</p>}
      {busy && <p role="status" className="ds-muted">正在读取记录…</p>}
      <NumberedPagination label="嗅探记录分页" unit="条记录" total={total} offset={offset} pageSize={20} busy={busy} onChange={setOffset}/>
    </section>{chat && selected ? <aside className="ds-hotspot-work-chat" aria-label="本轮嗅探聊天"><Conversation key={selected} ownerType="research" ownerId={selected}/></aside> : <div className="ds-hotspot-work-empty"><MessageSquare size={26}/><p>选择一条嗅探记录，查看小墨的聊天与工具执行过程。</p><small>查看记录不会重新启动嗅探。</small></div>}</div>
  </dialog>;
}
