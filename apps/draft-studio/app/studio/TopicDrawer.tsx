"use client";
import { Fields } from "./ProjectMaterials";
import { useEffect, useRef, useState } from "react";
import { MessageSquare, X } from "lucide-react";
import { studioRequest } from "./api";
import TopicArticleAction, { type TopicArticle } from "./TopicArticleAction";

type Row = { id: string; revision: number; createdAt: string; updatedAt: string; data: Record<string, any> };
type Evidence = { documentId: string; documentVersion: number; paragraphId: string; quote: string; page?: number; title: string; url: string; publisher: string; publishedAt?: string; paragraph?: { text: string } };
type Detail = { topic: Row; brief?: Row; articles?: TopicArticle[]; evidence?: { supports: Evidence[]; refutes: Evidence[]; searchRecords?: unknown[]; readingRecords?: unknown[] } };
const methods: Record<string, string> = { change: "追踪变化", contradiction: "发现矛盾", mechanism: "解释机制", distribution: "比较差异", ignored: "寻找被忽略的问题", reverse_evidence: "寻找反证" };
const lenses: Record<string, string> = { researcher: "研究与技术", product: "产品应用", investor: "投资与商业", developer: "开发实践", ceo: "企业经营", educator: "教育与传播", enthusiast: "爱好与体验" };
const list = (value: unknown): any[] => Array.isArray(value) ? value : [];
function Lines({ title, values }: { title: string; values: unknown }) {
  const entries = list(values).filter(value => typeof value === "string" && value.trim());
  return entries.length ? <section><h3>{title}</h3><ul>{entries.map((value, index) => <li key={index}>{value}</li>)}</ul></section> : null;
}
function Citations({ title, refs }: { title: string; refs: Evidence[] }) {
  return <section><h3>{title}<small> {refs.length} 条</small></h3>{refs.length ? refs.map((ref, index) => <article className="ds-topic-citation" key={`${ref.documentId}:${ref.paragraphId}:${index}`}><a href={/^https?:\/\//i.test(ref.url) ? ref.url : undefined} target="_blank" rel="noopener noreferrer">{ref.title || "原始资料"} ↗</a><small>{ref.publisher}{ref.publishedAt ? ` · ${new Date(ref.publishedAt).toLocaleDateString("zh-CN")}` : ""} · 原文版本 {ref.documentVersion}{ref.page ? ` · 第 ${ref.page} 页` : ""}</small><blockquote>{ref.quote}</blockquote><small>段落：{ref.paragraphId}</small>{ref.paragraph?.text && ref.paragraph.text !== ref.quote && <details><summary>查看引用所在段落</summary><p>{ref.paragraph.text}</p></details>}</article>) : <p className="ds-muted">未保存{title}，不代表已经排除相反结论。</p>}</section>;
}
export default function TopicDrawer({ id, onClose, onCreate, onResearch }: { id: string; onClose: () => void; onCreate: (row: Row) => Promise<void>; onResearch: (row: Row) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<Detail>(), [error, setError] = useState(""), [creating, setCreating] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const focus = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden"; dialog.current?.showModal();
    return () => { document.body.style.overflow = overflow; focus?.focus(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController(); setDetail(undefined); setError("");
    void studioRequest<Detail>(`/topics/${encodeURIComponent(id)}/details`, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setDetail(value); }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [id, attempt]);
  const brief = detail?.brief?.data, topic = detail?.topic;
  return <dialog ref={dialog} className="ds-topic-drawer" aria-label="选题详情" onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === dialog.current) { const rect = dialog.current.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose(); } }}>
    <header><div><small>研究成果 · 选题详情</small><h2>{topic ? String(topic.data.title) : "选题详情"}</h2></div><button type="button" aria-label="关闭选题详情" onClick={onClose}><X size={19}/></button></header>
    <div className="ds-topic-drawer-content">
      {!detail && !error && <p role="status" className="ds-muted">正在读取简报与原文证据…</p>}
      {error && <div role="alert" className="ds-error"><p>{error}</p>{!detail && <button onClick={() => setAttempt(value => value + 1)}>重新加载</button>}</div>}
      {topic && <><div className="ds-topic-detail-meta"><span className="ds-tag">{topic.data.status === "accepted" ? "已入池" : String(topic.data.status ?? "未记录状态")}</span><small>{new Date(topic.createdAt).toLocaleString("zh-CN")}{detail.brief ? ` · 简报版本 ${detail.brief.revision}` : ""}</small></div>
        {!brief && <p className="ds-muted">这条选题没有保存研究简报，以下仅展示已有信息。</p>}
        {[["研究问题", brief?.question], ["核心观点与结论", brief?.thesis ?? topic.data.thesis], ["背后的机制", brief?.mechanism], ["与读者的关系", brief?.readerSituation], ["读者能获得什么", brief?.readerValue], ["关联理由", brief?.connectionReason], ["入池判断", brief?.decisionReason]].map(([title, value]) => typeof value === "string" && value.trim() ? <section key={title}><h3>{title}</h3><p>{value}</p></section> : null)}
        {(brief?.method || list(brief?.lenses ?? topic.data.lenses).length || list(topic.data.topics).length) && <section><h3>研究方法与方向</h3><div className="ds-topic-detail-tags">{brief?.method && <span className="ds-tag">{methods[brief.method] ?? brief.method}</span>}{list(brief?.lenses ?? topic.data.lenses).map(value => <span className="ds-tag" key={value}>{lenses[value] ?? value}</span>)}{list(topic.data.topics).map(value => <span className="ds-tag" key={value}>{value}</span>)}</div></section>}
        {brief?.editorial&&<section><h3>研究判断与创作交接</h3><Fields value={brief.editorial}/></section>}<Lines title="其他可能的解释" values={brief?.alternatives}/><Lines title="结论边界" values={brief?.bounds}/><Lines title="仍待补充的信息" values={brief?.gaps}/>
        {list(brief?.titles).length > 0 && <section><h3>备选标题与理由</h3><ol>{list(brief?.titles).map((item, index) => <li key={index}><strong>{item.text}</strong><p className="ds-muted">{item.reason}</p></li>)}</ol></section>}
        {detail.evidence && <><Citations title="支持证据" refs={detail.evidence.supports}/><Citations title="反证与不同观点" refs={detail.evidence.refutes}/></>}
        {list(brief?.searchHistory).length > 0 && <details className="ds-topic-search-history"><summary>搜索线索与核实记录（{list(brief?.searchHistory).length}）</summary>{list(brief?.searchHistory).map((item, index) => <section key={index}><strong>{item.query}</strong><p>{item.reason}</p>{list(item.urls).map((url, i) => <p key={i}><a href={/^https?:\/\//i.test(url) ? url : undefined} target="_blank" rel="noopener noreferrer">{url}</a></p>)}</section>)}</details>}
      </>}
    </div>
    {topic && <footer><button onClick={() => onResearch(topic)}><MessageSquare size={15}/>查看小墨的工作</button><TopicArticleAction articles={detail?.articles ?? []} creating={creating} onCreate={() => { void (async () => { setCreating(true); setError(""); try { await onCreate(topic); } catch (cause) { setError((cause as Error).message); } finally { setCreating(false); } })(); }}/></footer>}
  </dialog>;
}
