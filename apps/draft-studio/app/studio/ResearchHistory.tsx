"use client";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { studioRequest } from "./api";
import NumberedPagination from "./NumberedPagination";
import ResearchStatus from "./ResearchStatus";
type Run = { id: string; createdAt: string; topicCount: number; executionStatus?: string; data: { title: string; status: string; stopReason?: string } };
export default function ResearchHistory({ selected, onSelect, onClose }: { selected: string; onSelect: (id: string | null) => void; onClose: () => void }) {
  const [q, setQ] = useState(""), [offset, setOffset] = useState(0), [items, setItems] = useState<Run[]>([]), [total, setTotal] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => { setOffset(0); }, [selected]);
  useEffect(() => {
    let active = true; setBusy(true); setError("");
    const load = async () => { try {
      const result = await studioRequest<{ items: Run[]; total: number }>(`/research-history?${new URLSearchParams({ q, pinnedId: selected, offset: String(offset), limit: "20" })}`);
      if (!active) return;
      setItems(result.items); setTotal(result.total); setBusy(false);
      if (offset && offset >= result.total) setOffset(Math.max(0, Math.floor((result.total - 1) / 20) * 20));
    } catch (error) { if (active) { setError((error as Error).message); setBusy(false); } } };
    void load(); const timer = setInterval(() => void load(), 5000);
    return () => { active = false; clearInterval(timer); };
  }, [q, offset, selected]);
  return <nav className="ds-research-history" aria-label="研究记录列表">
    <header><strong>研究记录</strong><button aria-label="收起研究记录列表" onClick={onClose}><X size={15}/></button></header>
    <div className="ds-history-search"><input aria-label="搜索研究记录" value={q} placeholder="搜索研究方向或记录 ID" onChange={event => { setQ(event.target.value); setOffset(0); }}/>{q && <button aria-label="清除研究记录搜索" onClick={() => { setQ(""); setOffset(0); }}><X size={13}/></button>}</div>
    <button className="ds-history-all" aria-current={!selected ? "page" : undefined} onClick={() => { setQ(""); setOffset(0); onSelect(null); }}>选题池 · 不限研究</button>
    {error && <p className="ds-error" role="alert">{error}</p>}
    <div className="ds-history-rows">{items.map(run => <button key={run.id} aria-current={selected === run.id ? "page" : undefined} onClick={() => onSelect(run.id)}><strong>{run.data.title}</strong><small>{new Date(run.createdAt).toLocaleString("zh-CN")} · {run.topicCount} 个选题</small><ResearchStatus status={run.data.status} executionStatus={run.executionStatus} stopReason={run.data.stopReason}/></button>)}</div>
    {!busy && !items.length && <p className="ds-muted">没有匹配的研究记录，清除搜索可浏览其他记录。</p>}
    <NumberedPagination label="研究记录分页" unit="条记录" total={total} offset={offset} pageSize={20} busy={busy} onChange={setOffset}/>
  </nav>;
}
