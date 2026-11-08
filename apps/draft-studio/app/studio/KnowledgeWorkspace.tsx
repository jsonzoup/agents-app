"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, Search, Network, Library, ArrowUpRight, Globe, Radar, X } from "lucide-react";
import KnowledgeExplorer from "./KnowledgeExplorer";
import KnowledgeGraphExplorer from "../KnowledgeGraphExplorer";
import DocumentReader from "./DocumentReader";
import DeleteAction from "./DeleteAction";
import NumberedPagination from "./NumberedPagination";
import CollectionPanel from "./CollectionPanel";
import HotspotPanel from "./HotspotPanel";
import Conversation from "./Conversation";
import SourceSettings from "./SourceSettings";
import { studioRequest, post } from "./api";
import type { KnowledgeGraphResult, KnowledgeSourceHit } from "../../lib/types";

const tabs = [{ id: "documents", title: "资料库", icon: Library }, { id: "sources", title: "知识源", icon: Globe }, { id: "hotspots", title: "热点嗅探", icon: Radar }, { id: "search", title: "检索探索", icon: Search }, { id: "wiki", title: "知识词条", icon: BookOpen }, { id: "graph", title: "知识图谱", icon: Network }] as const;
type Tab = typeof tabs[number]["id"];
type Doc = { id: string; revision: number; updatedAt: string; data: { title: string; url: string; latest: number } };
const pageSize = 30;
export default function KnowledgeWorkspace() {
  const [tab, setTab] = useState<Tab>("documents"), [q, setQ] = useState(""), [query, setQuery] = useState(""), [offset, setOffset] = useState(0);
  const [docs, setDocs] = useState<Doc[]>([]), [total, setTotal] = useState(0), [graph, setGraph] = useState<KnowledgeGraphResult>(), [entity, setEntity] = useState("");
  const [libraryTotal, setLibraryTotal] = useState<number>();
  const [original, setOriginal] = useState<{ id: string; version: number }>(), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [generation, setGeneration] = useState(0), [workId, setWorkId] = useState("");
  const refreshDocuments = useCallback(() => setGeneration(old => old + 1), []);
  const [legacy, setLegacy] = useState(false);
  const wikiDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { const sync = () => { const params = new URLSearchParams(location.search), view = params.get("view"), requestedQuery = params.get("q") ?? ""; setQ(requestedQuery); setQuery(requestedQuery); setTab(tabs.some(item => item.id === view) ? view as Tab : "documents"); }; sync(); window.addEventListener("popstate", sync); return () => window.removeEventListener("popstate", sync); }, []);
  useEffect(() => {
    if (tab === "search" || tab === "hotspots" || tab === "sources") return;
    let active = true; setBusy(true); setError(""); setGraph(undefined);
    const request = tab === "documents"
      ? Promise.all([
        studioRequest<{ items: Doc[]; total: number }>(`/documents?${new URLSearchParams({ q: query, offset: String(offset), limit: String(pageSize) })}`),
        query ? studioRequest<{ total: number }>("/documents?limit=1") : Promise.resolve(undefined),
      ]).then(([value, all]) => { if (active) { setDocs(value.items); setTotal(value.total); setLibraryTotal(all?.total ?? value.total); if (offset && value.total <= offset) setOffset(Math.max(0, Math.floor((value.total - 1) / pageSize) * pageSize)); } })
      : studioRequest<KnowledgeGraphResult>(`/knowledge/${legacy ? "legacy-graph" : "graph"}?q=${encodeURIComponent(query)}`).then(value => { if (active) { setGraph(value); setEntity(""); } });
    void request.catch(error => { if (active) setError(error.message); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [tab, query, offset, legacy, generation]);
  const openSource = (source: KnowledgeSourceHit) => { if (legacy) { window.open(source.url, "_blank", "noopener,noreferrer"); return; } const split = source.id.lastIndexOf(":"); const version = Number(source.id.slice(split + 1)); if (split > 0 && Number.isInteger(version) && version > 0) setOriginal({ id: source.id.slice(0, split), version }); };
  const researchEntity = async (name: string) => {
    setBusy(true); setError("");
    try {
      const result = await post<{ run: { id: string } }>("/knowledge/entities/research", { name, idempotencyKey: crypto.randomUUID() });
      setWorkId(result.run.id); setBusy(false);
    } catch (error) { setError((error as Error).message); setBusy(false); }
  };
  const selected = graph?.entities.find(item => item.id === entity);
  useEffect(() => { const dialog = wikiDialog.current; if (!dialog) return; if (selected && tab === "wiki" && !dialog.open) dialog.showModal(); else if ((!selected || tab !== "wiki") && dialog.open) dialog.close(); }, [selected, tab]);
  return <div className="ds-knowledge-layout"><nav className="ds-knowledge-tabs" aria-label="知识库视图">{tabs.map(({ id, title, icon: Icon }) => <button key={id} aria-current={tab === id ? "page" : undefined} onClick={() => { setTab(id); setQ(""); setQuery(""); setOffset(0); const params = new URLSearchParams(location.search); params.set("view", id); history.pushState(null, "", `/knowledge?${params}`); }}><Icon size={17}/>{title}</button>)}</nav><section className="ds-knowledge-content" aria-label={tabs.find(item => item.id === tab)?.title}>
    {tab === "sources" ? <><h2>知识源</h2><p className="ds-muted">管理知识的来源、抓取规则与小墨的识别工作。</p><SourceSettings/></> : tab === "hotspots" ? <HotspotPanel/> : tab === "search" ? <KnowledgeExplorer/> : <><div className="ds-heading"><div><h2>{tabs.find(item => item.id === tab)?.title}</h2>{tab === "documents" && <p className="ds-document-count" aria-live="polite">{libraryTotal === undefined ? "正在统计资料…" : <>已有 <strong>{libraryTotal.toLocaleString("zh-CN")}</strong> 篇资料{query && <span> · 匹配 {total.toLocaleString("zh-CN")} 篇</span>}</>}</p>}<p className="ds-muted">{tab === "documents" ? "公开原文与版本归档，点击卡片阅读全文。" : tab === "wiki" ? "从实体、别名和关系回到可追溯的原文。" : "查看资料间的连接。关系不代表因果。"}</p></div></div><form className="ds-search" onSubmit={event => { event.preventDefault(); setQuery(q.trim()); setOffset(0); }}><input aria-label={tab === "documents" ? "搜索资料" : "搜索知识词条"} placeholder={tab === "documents" ? "搜索已归档的文章与资料" : "搜索公司、人物、概念或别名"} value={q} onChange={event => setQ(event.target.value)}/><button disabled={busy}>搜索</button></form>{error && <p role="alert" className="ds-error">{error}</p>}{busy && <p role="status" className="ds-muted">正在读取…</p>}
    {(tab === "wiki" || tab === "graph") && <div className="ds-knowledge-notice"><label><input type="checkbox" checked={legacy} onChange={event => setLegacy(event.target.checked)}/> 查看历史知识图谱</label><p>{legacy ? "历史关系尚未按新标准核对原句，仅供浏览；不能直接当作已验证事实。" : "显示有版本化原文依据的新知识。历史资料可以通过上方开关查看。"}</p></div>}
    {tab === "documents" && <><CollectionPanel onCollected={refreshDocuments}/><div className="ds-document-grid">{docs.map(doc => <article className="ds-document-card" key={doc.id}><button className="ds-document-read" onClick={() => setOriginal({ id: doc.id, version: doc.data.latest })}><div className="ds-heading"><BookOpen size={20}/><span className="ds-tag">版本 {doc.data.latest}</span></div><h3>{doc.data.title}</h3><p>{doc.data.url}</p><footer><small>{new Date(doc.updatedAt).toLocaleDateString("zh-CN")}</small><span>阅读原文 <ArrowUpRight size={14}/></span></footer></button><DeleteAction endpoint={`/documents/${encodeURIComponent(doc.id)}`} revision={doc.revision} title={doc.data.title} description="从资料库、检索和图谱移除；已被作品引用的历史证据保留。" onDeleted={() => { if (original?.id === doc.id) setOriginal(undefined); setGeneration(old => old + 1); }} onRefresh={() => setGeneration(old => old + 1)}/></article>)}</div>{!busy && !docs.length && <p className="ds-empty">暂无匹配的资料。研究中归档的公开原文会出现在这里。</p>}<NumberedPagination total={total} pageSize={pageSize} offset={offset} busy={busy} onChange={setOffset}/></>}
    {tab === "graph" && graph && <><p className="ds-muted">{graph.counts.entities} 个实体 · {graph.counts.relations} 条关系 · {graph.counts.sources} 份原文</p><KnowledgeGraphExplorer entities={graph.entities} relations={graph.relations} query={query} selectedId={entity} onSelect={setEntity} onOpenSource={openSource}/>{!graph.entities.length && <p className="ds-empty">尚无实体关系。资料经过研究并登记有证据的关系后，会出现在图谱中。</p>}</>}
    {tab === "wiki" && graph && <div className="ds-wiki-cards" aria-label="知识词条列表">{graph.entities.map(item => <button type="button" className="ds-wiki-card" key={item.id} onClick={() => setEntity(item.id)}><strong>{item.name}</strong><small>{item.type} · {item.sourceCount} 份依据</small></button>)}{!graph.entities.length && <p className="ds-empty">暂无已登记的知识条目。原文归档和关系提取是两个步骤，不会用虚构关系填充。{query && <button disabled={busy || legacy} onClick={() => void researchEntity(query)}>让小墨研究“{query}”</button>}</p>}</div>}
    <dialog ref={wikiDialog} className="ds-wiki-drawer" aria-label="知识词条详情" onClose={() => setEntity("")} onCancel={() => setEntity("")} onClick={event => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setEntity(""); } }}>{selected && <><header><div><span className="ds-tag">{selected.type}</span><h2>{selected.name}</h2></div><button type="button" aria-label="关闭知识词条详情" onClick={() => setEntity("")}><X size={18}/></button></header><article className="ds-wiki-drawer-body"><p>{selected.summary || "暂无有原文依据的简介，可让小墨搜索并核实补全。"}</p><button disabled={busy || legacy} onClick={() => void researchEntity(selected.name)}>让小墨研究补全</button><h3>关联知识</h3>{graph?.relations.filter(relation => relation.fromId === selected.id || relation.toId === selected.id).map((relation, index) => { const other = relation.fromId === selected.id ? relation.toId : relation.fromId; return <div className="ds-row" key={index}><div><button onClick={() => { if (graph.entities.some(item => item.id === other)) setEntity(other); else { const name = relation.fromId === selected.id ? relation.toName : relation.fromName; setEntity(""); setQ(name); setQuery(name); } }}>{relation.fromName} → {relation.toName}</button><p>{relation.predicate} {relation.explanation}</p></div></div>; })}<h3>原文依据</h3>{selected.sources.map(source => <button className="ds-wiki-source" key={source.id} onClick={() => openSource(source)}><BookOpen size={16}/>{source.title}<ArrowUpRight size={14}/></button>)}</article></>}</dialog>
    </>}
  </section>{original && <DocumentReader key={`${original.id}:${original.version}`} id={original.id} latest={original.version} onClose={() => setOriginal(undefined)}/>}{workId && <div className="ds-source-conversation" role="dialog" aria-label="小墨的知识研究"><button className="ds-source-close" onClick={() => setWorkId("")}>关闭</button><Conversation key={workId} ownerType="research" ownerId={workId}/></div>}</div>;
}
