"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, BookOpen, List, Network, X } from "lucide-react";
import KnowledgeGraphExplorer from "../KnowledgeGraphExplorer";
import CopilotMarkdown from "../CopilotMarkdown";
import NumberedPagination from "./NumberedPagination";
import { studioRequest } from "./api";
import type { KnowledgeGraphResult, KnowledgeRelationHit, KnowledgeSourceHit } from "../../lib/types";

type Entry = { id: string; name: string; type: string; hasSource?: boolean };
type Source = KnowledgeSourceHit & { quotes?: string[] };
type Detail = Entry & { revision?: number; updatedAt?: string; aliases?: string[]; summary: string; sources: Source[]; relations: (KnowledgeRelationHit & { relationType?: string; alternatives?: string[]; evidence?: (Source & { quote: string })[] })[] };
type Graph = Omit<KnowledgeGraphResult, "engine"> & { matched?: number; truncated?: boolean; neighborTotal?: number };
const pageSize = 35;
const relationLabels: Record<string, string> = { association: "关联", support: "支持", refute: "反驳", causal_claim: "因果主张" };

export default function KnowledgeWiki({ query, onOpenSource, onResearch, researchBusy }: { query: string; onOpenSource: (source: KnowledgeSourceHit) => void; onResearch: (name: string) => Promise<void>; researchBusy: boolean }) {
  const [mode, setMode] = useState<"graph" | "index">("graph");
  const [graph, setGraph] = useState<Graph>(), [focus, setFocus] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0);
  const [graphError, setGraphError] = useState(""), [indexError, setIndexError] = useState(""), [graphBusy, setGraphBusy] = useState(true), [indexBusy, setIndexBusy] = useState(true);
  const [trail, setTrail] = useState<string[]>([]), [detail, setDetail] = useState<Detail>(), [detailError, setDetailError] = useState(""), [detailBusy, setDetailBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const selected = trail.at(-1) ?? "";
  const panel = useRef<HTMLElement>(null), opener = useRef<HTMLElement | null>(null);
  const body = useRef<HTMLElement>(null);
  useEffect(() => { setFocus(""); setOffset(0); setTrail([]); }, [query]);
  useEffect(() => {
    const controller = new AbortController(); setGraphBusy(true); setGraphError("");
    studioRequest<Graph>(`/knowledge/wiki/graph?${new URLSearchParams({ q: query, focus })}`, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setGraph(value); }).catch(cause => { if (!controller.signal.aborted) setGraphError(cause.message); }).finally(() => { if (!controller.signal.aborted) setGraphBusy(false); });
    return () => controller.abort();
  }, [query, focus, retry]);
  useEffect(() => {
    const controller = new AbortController(); setIndexBusy(true); setIndexError("");
    studioRequest<{items: Entry[]; total: number}>(`/knowledge/entries?${new URLSearchParams({q:query, offset:String(offset), limit:String(pageSize)})}`, {signal:controller.signal}).then(value => { if (!controller.signal.aborted) { setEntries(value.items); setTotal(value.total); } }).catch(cause => { if (!controller.signal.aborted) setIndexError(cause.message); }).finally(() => { if (!controller.signal.aborted) setIndexBusy(false); });
    return () => controller.abort();
  }, [query, offset, retry]);
  useEffect(() => {
    if (!selected) { setDetail(undefined); return; }
    const controller = new AbortController(); setDetail(undefined); setDetailError(""); setDetailBusy(true);
    studioRequest<Detail>(`/knowledge/entries/${encodeURIComponent(selected)}`, {signal:controller.signal}).then(value => { if (!controller.signal.aborted) setDetail(value); }).catch(cause => { if (!controller.signal.aborted) setDetailError(cause.message); }).finally(() => { if (!controller.signal.aborted) setDetailBusy(false); });
    if (body.current) body.current.scrollTop = 0;
    return () => controller.abort();
  }, [selected, retry]);
  const open = (id: string) => {
    if (!id) return;
    if (!selected) opener.current = document.activeElement as HTMLElement;
    setTrail(previous => previous.at(-1) === id ? previous : [...previous, id]);
  };
  const close = useCallback(() => { setTrail([]); opener.current?.focus(); }, []);
  useEffect(() => { if (selected) panel.current?.focus(); }, [Boolean(selected)]);
  useEffect(() => { if (!selected) return; const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.querySelector("dialog[open]")) { event.preventDefault(); close(); } }; document.addEventListener("keydown", escape); return () => document.removeEventListener("keydown", escape); }, [selected, close]);
  const sources = (items: Source[]) => items.map((source, index) => <div className="ds-wiki-evidence" key={`${source.id}:${index}`}><button className="ds-wiki-source" onClick={() => onOpenSource(source)}><BookOpen size={15}/><span>{source.title}</span><ArrowUpRight size={14}/></button>{source.quotes?.map((quote, i) => <blockquote className="ds-wiki-quote" key={i}>{quote}</blockquote>)}</div>);
  return <div className="ds-wiki-browser">
    <div className="ds-wiki-toolbar"><div role="group" aria-label="Wiki 展示方式"><button aria-pressed={mode === "graph"} onClick={() => setMode("graph")}><Network size={16}/>关系地图</button><button aria-pressed={mode === "index"} onClick={() => setMode("index")}><List size={16}/>词条索引</button></div><span>{total} 个词条{graph ? ` · ${graph.counts.relations} 条有依据的关系` : ""}</span></div>
    <div className={`ds-wiki-split ${selected ? "has-detail" : ""}`}>
      <div className="ds-wiki-map">
        {mode === "graph" ? <>
          <div className="ds-wiki-map-caption"><span>{focus ? "邻居视图" : query ? "搜索及关联节点" : "全库概览"} · 显示 {graph?.entities.length ?? 0} / {graph?.counts.entities ?? 0} 个有依据节点</span>{focus && <button onClick={() => setFocus("")}>返回全局视图</button>}</div>
          {graphBusy && <p role="status">正在加载 Wiki 图谱…</p>}
          {graphError && <p role="alert" className="ds-error">图谱读取失败：{graphError} <button onClick={() => setRetry(value => value + 1)}>重试图谱</button>，仍可使用词条索引。</p>}
          {!graphBusy && !graphError && graph && <KnowledgeGraphExplorer entities={graph.entities} relations={graph.relations} query={query} selectedId={selected} onSelect={open} onOpenSource={onOpenSource} showInspector={false} onFocus={id => { setFocus(id); open(id); }}/>}
          {graph?.truncated && <p className="ds-muted">当前范围共 {graph.matched} 个节点，显示前 250 个；可搜索词条或展开邻居缩小范围。</p>}
          {!graphBusy && !graphError && !graph?.entities.length && <p className="ds-empty">没有匹配的有依据节点。可在词条索引查看待补全词条。</p>}
        </> : <>
          {indexBusy && <p role="status">正在加载词条索引…</p>}
          {indexError && <p role="alert" className="ds-error">{indexError} <button onClick={() => setRetry(value => value + 1)}>重试索引</button></p>}
          <div className="ds-wiki-cards" aria-label="知识词条列表">{entries.map(item => <button className="ds-wiki-card" key={item.id} aria-pressed={selected === item.id} onClick={() => open(item.id)}><strong>{item.name}</strong><small>{item.type}{item.hasSource === false ? " · 待补全依据" : ""}</small></button>)}</div>
          {!indexBusy && !indexError && !entries.length && <p className="ds-empty">暂无已登记的知识条目。{query && <button disabled={researchBusy} onClick={() => void onResearch(query)}>让小墨研究“{query}”</button>}</p>}
          <NumberedPagination total={total} pageSize={pageSize} offset={offset} busy={indexBusy} onChange={setOffset} label="知识词条分页" unit="条"/>
        </>}
      </div>
      {selected && <aside ref={panel} tabIndex={-1} className="ds-wiki-reader" role="complementary" aria-label="知识词条详情">
        <header><div>{trail.length > 1 && <button aria-label="返回上一词条" onClick={() => setTrail(value => value.slice(0, -1))}><ArrowLeft size={16}/></button>}<strong>{detail?.name ?? "知识词条"}</strong></div><button aria-label="关闭知识词条详情" onClick={close}><X size={18}/></button></header>
        <article ref={body} className="ds-wiki-reader-body">
          {detailBusy && <p role="status">正在加载词条详情…</p>}
          {detailError && <p role="alert" className="ds-error">{detailError} <button onClick={() => setRetry(value => value + 1)}>重新加载词条</button></p>}
          {detail && <>
            <div className="ds-wiki-entry-meta"><span className="ds-tag">{detail.type}</span>{detail.revision && <small>v{detail.revision}</small>}<button disabled={!detail.sources.length} onClick={() => { setFocus(detail.id); setMode("graph"); }}>展开邻居</button></div>
            <h2>{detail.name}</h2>
            {!!detail.aliases?.length && <p className="ds-muted">别名：{detail.aliases.join("、")}</p>}
            {detail.summary ? <CopilotMarkdown text={detail.summary}/> : <p className="ds-muted">暂无有原文依据的简介，可让小墨搜索并核实补全。</p>}
            <button disabled={researchBusy} onClick={() => void onResearch(detail.name)}>让小墨研究补全</button>
            <h3>关联知识 <small>{detail.relations.length}</small></h3>
            {!detail.relations.length && <p className="ds-muted">暂无已核验的关联关系。</p>}
            {detail.relations.map((relation, i) => <section className="ds-wiki-relation" key={i}><button onClick={() => open(relation.fromId === detail.id ? relation.toId : relation.fromId)}>{relation.fromId === detail.id ? relation.toName : relation.fromName}<ArrowUpRight size={14}/></button><p>{relation.fromName} → {relation.predicate} → {relation.toName}</p>{relation.explanation && <p>{relation.explanation}</p>}{relation.relationType && <small>关系性质：{relationLabels[relation.relationType] ?? relation.relationType}</small>}{!!relation.alternatives?.length && <p>其他可能的解释：{relation.alternatives.join("；")}</p>}<details><summary>查看关系依据</summary>{sources((relation.evidence ?? []).map(source => ({...source, quotes:[source.quote]})))}</details></section>)}
            <h3>原文依据 <small>{detail.sources.length}</small></h3>
            {detail.sources.length ? sources(detail.sources) : <p className="ds-muted">暂无可核验的原文依据；资料可能已移除或引用已失效。</p>}
          </>}
        </article>
      </aside>}
    </div>
  </div>;
}
