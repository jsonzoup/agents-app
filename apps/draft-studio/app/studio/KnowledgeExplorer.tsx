"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import type { KnowledgeGraphResult } from "../../lib/types";
import type { KnowledgeHit } from "../../lib/studio/knowledge";
import { studioRequest } from "./api";
import DocumentReader from "./DocumentReader";
import type { EvidenceRef } from "../../lib/studio/domain";
type Claim = { id: string; data: { title: string; kind: string; status: string; occurredAt?: string; supports: EvidenceRef[]; refutes: EvidenceRef[] } };
export default function KnowledgeExplorer() {
  const [readiness, setReadiness] = useState<{ code: string; label: string; detail: string; action: string }>();
  useEffect(() => { let active = true; const load = () => studioRequest<{ readiness: NonNullable<typeof readiness> }>("/knowledge/engine").then(value => { if (active) setReadiness(value.readiness); }).catch(() => undefined); void load(); const timer = setInterval(() => void load(), 10000); return () => { active = false; clearInterval(timer); }; }, []);
  const [q, setQ] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [warnings, setWarnings] = useState<string[]>([]), [hits, setHits] = useState<KnowledgeHit[]>([]), [graph, setGraph] = useState<KnowledgeGraphResult>(), [selected, setSelected] = useState(""), [claims, setClaims] = useState<Claim[]>([]);
  const [claimKind, setClaimKind] = useState(""), [claimFrom, setClaimFrom] = useState(""), [claimTo, setClaimTo] = useState(""), [claimOffset, setClaimOffset] = useState(0), [claimTotal, setClaimTotal] = useState(0);
  const [searched, setSearched] = useState(""), [original, setOriginal] = useState<{ id: string; version: number }>();
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ q: searched, kind: claimKind, from: claimFrom ? `${claimFrom}T00:00:00.000Z` : "", to: claimTo ? `${claimTo}T23:59:59.999Z` : "", offset: String(claimOffset) });
    void studioRequest<{ items: Claim[]; total: number }>(`/knowledge/claims?${query}`).then(value => { if (active) { setClaims(value.items); setClaimTotal(value.total); } }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [searched, claimKind, claimFrom, claimTo, claimOffset]);
  const openOriginal = (id: string, version: number) => setOriginal({ id, version });
  return <section className="ds-card"><div className="ds-heading"><h2>沿着问题检索与探索</h2>{readiness && <span className="ds-tag">{readiness.label}</span>}</div>{readiness && readiness.code !== "ready" && <div className="ds-knowledge-notice" role="status"><p>{readiness.detail}</p><Link className="ds-source-link" href={readiness.action === "embedding" ? "/settings?tab=模型&provider=embedding" : "/settings?tab=知识引擎"}>{readiness.action === "embedding" ? "配置语义检索" : "管理知识引擎"} →</Link></div>}<form className="ds-search" onSubmit={async event => {
    event.preventDefault(); setBusy(true); setError(""); setWarnings([]); setSearched(q.trim()); setClaimOffset(0);
    const params = encodeURIComponent(q.trim());
    try {
      const results = await Promise.allSettled([studioRequest<{ hits: KnowledgeHit[]; warnings: string[] }>(`/knowledge/search?q=${params}`), studioRequest<KnowledgeGraphResult>(`/knowledge/graph?q=${params}`)]);
      if (results[0].status === "fulfilled") { setHits(results[0].value.hits); setWarnings(results[0].value.warnings); } else { setHits([]); setError(results[0].reason.message); }
      if (results[1].status === "fulfilled") { setGraph(results[1].value); setSelected(""); } else { setGraph(undefined); setWarnings(old => [...old, "图谱暂不可用，原文检索结果仍保留。"]); }
    } finally { setBusy(false); }
  }}><input aria-label="输入研究问题" placeholder="例如：NVIDIA 的交付为什么仍受供电限制？" maxLength={4000} value={q} onChange={event => setQ(event.target.value)}/><button className="ds-primary" disabled={busy || !q.trim()}>{busy ? "正在检索…" : "检索知识"}</button></form>{error && <p role="alert" className="ds-error">{error}</p>}{warnings.map(warning => <p className="ds-muted" key={warning}>{warning}</p>)}{hits.map(hit => <article className="ds-row" id={`quote-${hit.documentId}-${hit.documentVersion}`} key={`${hit.documentId}:${hit.documentVersion}:${hit.paragraphId}`}><div><a href={hit.url} target="_blank" rel="noreferrer">{hit.title} ↗</a><blockquote>{hit.quote}</blockquote><button onClick={() => openOriginal(hit.documentId, hit.documentVersion)}>查看归档原文</button><small>原文版本 {hit.documentVersion}{hit.page ? ` · 第 ${hit.page} 页` : ""} · {hit.modes.join(" / ")} · {hit.paragraphId}</small></div></article>)}{<section><h3>已登记的主张与事件</h3><div className="ds-search"><select aria-label="主张或事件" value={claimKind} onChange={event => { setClaimKind(event.target.value); setClaimOffset(0); }}><option value="">主张与事件</option><option value="claim">主张</option><option value="event">事件</option></select><input type="date" aria-label="事件开始日期" value={claimFrom} onChange={event => { setClaimFrom(event.target.value); setClaimOffset(0); }}/><input type="date" aria-label="事件结束日期" value={claimTo} onChange={event => { setClaimTo(event.target.value); setClaimOffset(0); }}/></div>{claims.map(claim => <article className="ds-row" key={claim.id}><div><h3>{claim.data.title}</h3><small>{claim.data.occurredAt ? new Date(claim.data.occurredAt).toLocaleString("zh-CN") : "主张"} · {claim.data.status} · {claim.data.supports.length} 条支持 / {claim.data.refutes.length} 条反证</small>{([ ["支持", claim.data.supports], ["反证", claim.data.refutes] ] as const).map(([label, refs]) => <details key={label}><summary>{label}依据 · {refs.length}</summary>{refs.map((ref, index) => <blockquote key={index}>{ref.quote}<p><button onClick={() => openOriginal(ref.documentId, ref.documentVersion)}>原文版本 {ref.documentVersion}{ref.page ? ` · 第 ${ref.page} 页` : ""}</button></p></blockquote>)}</details>)}</div></article>)}<div className="ds-actions"><button disabled={!claimOffset} onClick={() => setClaimOffset(old => Math.max(0, old - 30))}>上一页依据</button><small>{claimTotal} 条主张与事件</small><button disabled={claimOffset + 30 >= claimTotal} onClick={() => setClaimOffset(old => old + 30)}>下一页依据</button></div></section>}{original && <DocumentReader key={`${original.id}:${original.version}`} id={original.id} latest={original.version} onClose={() => setOriginal(undefined)}/>}</section>;
}
