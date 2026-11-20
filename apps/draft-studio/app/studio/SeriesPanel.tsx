"use client";
import Link from "next/link";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import type { ContentSeries, SeriesEpisode, SeriesInput, SeriesPlan, SeriesChapter } from "../../lib/studio/series";
import { defaultOutputs, generationOutputs, outputHints, type OutputKind } from "../../lib/studio/generation";
import { post, studioRequest } from "./api";
const DocumentReader = lazy(() => import("./DocumentReader"));
const Conversation = lazy(() => import("./Conversation"));

type Row<T> = { id: string; revision: number; data: T };
type SeriesRow = Row<ContentSeries> & { currentEpisode?: Row<SeriesEpisode> | null; plan?: Row<SeriesPlan> | null; schedulerError?: { message: string } };
const labels = { running: "正在研究与创作", failed: "本期未完成", completed: "已完成" };
export default function SeriesPanel() {
  const [items, setItems] = useState<SeriesRow[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0);
  const [adding, setAdding] = useState(false), [error, setError] = useState("");
  const load = async () => { const result = await studioRequest<{ items: SeriesRow[]; total: number }>(`/series?limit=10&offset=${offset}`); setItems(result.items); setTotal(result.total); };
  useEffect(() => {
    let active = true;
    const refresh = async () => { try { const value = await studioRequest<{ items: SeriesRow[]; total: number }>(`/series?limit=10&offset=${offset}`); if (active) { setItems(value.items); setTotal(value.total); setError(""); } } catch (cause) { if (active) setError((cause as Error).message); } };
    void refresh(); const timer = setInterval(() => void refresh(), 5000); return () => { active = false; clearInterval(timer); };
  }, [offset]);
  return <section aria-label="系列内容"><div className="ds-heading"><div><h2>系列内容</h2><p className="ds-muted">按大纲逐期推进，或围绕主题每日探索。每期独立研究和创作，自动继承目标与历史。</p></div><button onClick={() => setAdding(true)}>新建系列</button></div>
    {error && <p className="ds-error" role="alert">{error}</p>}
    {adding && <SeriesEditor onClose={() => setAdding(false)} onSaved={async () => { setAdding(false); await load(); }}/>}
    {!items.length && !adding && <p className="ds-work-empty">还没有系列。可以从“AI 为什么能读懂一句话”或“每天了解 AI 一点点”开始。</p>}
    {items.map(item => <SeriesCard key={item.id} item={item} onSaved={load}/>)}
    {total > 10 && <div className="ds-actions"><button disabled={!offset} onClick={() => setOffset(value => Math.max(0, value - 10))}>上一页系列</button><small>{total} 个系列</small><button disabled={offset + 10 >= total} onClick={() => setOffset(value => value + 10)}>下一页系列</button></div>}
  </section>;
}
function SeriesCard({ item, onSaved }: { item: SeriesRow; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false), [history, setHistory] = useState(false), [outlineOpen, setOutlineOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const key = useRef<string | null>(null), nextKey = useRef<{ sequence: number; key: string } | null>(null), value = item.data, current = item.currentEpisode;
  const awaitingPlan = value.mode === "outline" && !!value.outlineStatus && value.outlineStatus !== "approved";
  const finished = value.mode === "outline" && !awaitingPlan && value.outline.length > 0 && value.currentIndex >= value.outline.length;
  const nextSequence = current ? current.data.sequence + 1 : value.currentIndex + 1;
  const nextExists = value.mode !== "outline" || nextSequence <= value.outline.length;
  const nextBlocked = awaitingPlan ? "请先确认系列大纲。" : finished || !nextExists ? "已到系列最后一期，可调整后续大纲。" : current ? `先完成第 ${current.data.sequence} 期，再生成第 ${nextSequence} 期。` : "";
  const act = async (action: () => Promise<unknown>) => { if (busy) return; setBusy(true); setError(""); try { await action(); await onSaved(); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); } };
  return <article className="ds-series-card"><div className="ds-heading"><div><h3>{value.title}</h3><p>{value.goal}</p><small>{value.mode === "outline" ? `已完成 ${value.currentIndex} / ${value.outline.length} 期` : `已完成 ${value.currentIndex} 期`} · {awaitingPlan ? "大纲确认后开始执行" : finished ? "大纲已完成" : value.enabled ? "自动日更已开启" : "自动日更已暂停"}</small></div></div>
    <p className="ds-muted">每期生成：{value.generation.outputs.map(kind => generationOutputs[kind]).join("、")}</p>
    {current ? <p><span className="ds-tag">{labels[current.data.status]}</span> 第 {current.data.sequence} 期 · {current.data.chapter} <Link href={`/projects/${encodeURIComponent(current.data.projectId)}`}>打开本期作品与会话</Link></p> : !finished && !awaitingPlan && <p>下一期：{value.mode === "outline" ? value.outline[value.currentIndex] : "检索历史后选择新的主题问题"}</p>}
    {current?.data.failureReason && <p className="ds-error">{current.data.failureReason.replace(/[。.!！\s]+$/u, "")}。进度保留在本期，自动日更等待本期完成。</p>}
    {value.enabled && !current && !finished && !awaitingPlan && <small>下次执行：{new Date(value.nextAt).toLocaleString("zh-CN", { timeZone: value.timeZone })}（{value.timeZone}）</small>}
    {!current && item.schedulerError?.message && <p className="ds-error">调度异常：{item.schedulerError.message}</p>}
    {error && <p className="ds-error" role="alert">{error}</p>}
    <div className="ds-actions"><button disabled={busy} onClick={() => setEditing(value => !value)}>设置系列</button><button disabled={busy} onClick={() => void act(async () => { const { title, goal, audience, mode, outlinePrompt, references, readerFeedback, time, timeZone, generation } = value; const input = { title, goal, audience, mode, outlinePrompt, references, readerFeedback, time, timeZone, generation }; await studioRequest(`/series/${item.id}`, { method: "PUT", body: JSON.stringify({ expectedRevision: item.revision, value: { ...input, enabled: !value.enabled } }) }); })}>{value.enabled ? "暂停自动日更" : "开启自动日更"}</button>
      {current?.data.status === "failed" && <button disabled={busy} onClick={() => void act(async () => { key.current ??= crypto.randomUUID(); await post(`/series/${item.id}/run`, { idempotencyKey: key.current, retry: true }); key.current = null; })}>继续完成本期</button>}
      <button disabled={busy || !!nextBlocked} title={nextBlocked || `新建第 ${nextSequence} 期作品，按本系列设置生成。`} onClick={() => void act(async () => {
        if (nextKey.current?.sequence !== nextSequence) nextKey.current = { sequence: nextSequence, key: crypto.randomUUID() };
        await post(`/series/${item.id}/next`, { idempotencyKey: nextKey.current.key, expectedSequence: nextSequence }); nextKey.current = null;
      })}>{finished || !nextExists ? "系列已到最后一期" : value.currentIndex === 0 && !current ? "生成第 1 期" : `生成下一期（第 ${nextSequence} 期）`}</button>
      {value.mode === "outline" && <button onClick={() => setOutlineOpen(true)}>{value.outlineStatus === "review" ? "审核大纲" : "查看大纲与进度"}</button>}
      <button onClick={() => setHistory(true)}>查看系列历史</button></div>
    {current && <p className="ds-muted">“继续完成本期”会在原文章中补齐未完成内容，复用已有研究和素材；“生成下一期”会新建下一篇作品。</p>}
    {nextBlocked && <p className="ds-muted">{nextBlocked}</p>}
    {outlineOpen && <OutlineDrawer item={item} onSaved={onSaved} onClose={() => setOutlineOpen(false)}/>}
    {editing && <SeriesEditor item={item} onClose={() => setEditing(false)} onSaved={async () => { setEditing(false); await onSaved(); }}/>}
    {history && <SeriesDrawer title={value.title} label="系列历史" description="按期查看创作记录，进入文章查看内容或继续创作。" onClose={() => setHistory(false)}><SeriesHistory id={item.id} revision={item.revision}/></SeriesDrawer>}
  </article>;
}
const chapterLabels: Record<string, string> = { pending: "尚未开始", queued: "排队中", running: "正在研究与创作", waiting: "等待中", unknown: "状态待确认", unreported: "待确认完成情况", incomplete: "本期未完成", failed: "本期未完成", completed: "已完成" };
function SeriesDrawer({ title, label, description, onClose, children }: { title: string; label: string; description: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const focus = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden"; dialog.current?.showModal();
    return () => { document.body.style.overflow = overflow; focus?.focus(); };
  }, []);
  return <dialog ref={dialog} className="ds-topic-drawer ds-series-drawer" aria-label={label} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => {
    if (event.target !== dialog.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
  }}>
    <header><div><small>{label}</small><h2>{title}</h2></div><button type="button" aria-label={label === "系列大纲与创作进度" ? "关闭系列大纲" : `关闭${label}`} onClick={onClose}>关闭</button></header>
    <div className="ds-topic-drawer-content"><p className="ds-muted">{description}</p>{children}</div>
  </dialog>;
}
function OutlineDrawer({ item, onSaved, onClose }: { item: SeriesRow; onSaved: () => Promise<void>; onClose: () => void }) {
  return <SeriesDrawer title={item.data.title} label="系列大纲与创作进度" description={item.data.goal} onClose={onClose}><OutlineReview key={item.id + ":" + item.plan?.revision} item={item} onSaved={onSaved}/></SeriesDrawer>;
}
function OutlineReview({ item, onSaved }: { item: SeriesRow; onSaved: () => Promise<void> }) {
  const plan = item.plan, value = item.data;
  const [original, setOriginal] = useState<{ id: string; version: number }>();
  const [chapters, setChapters] = useState(value.outline), [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [chatOpen, setChatOpen] = useState(false);
  const [progress, setProgress] = useState<SeriesChapter[]>(), [progressError, setProgressError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try { const result = await studioRequest<{ items: SeriesChapter[] }>(`/series/${encodeURIComponent(item.id)}/chapters`); if (active) { setProgress(result.items); setProgressError(""); } }
      catch (cause) { if (active) setProgressError((cause as Error).message); }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 5000);
    return () => { active = false; clearInterval(timer); };
  }, [item.id, item.revision, reload]);
  const locked = value.currentIndex + (value.currentEpisodeId ? 1 : 0), reviewing = value.outlineStatus === "review" && plan?.data.status === "review", planning = value.outlineStatus === "planning";
  const act = async (action: () => Promise<unknown>) => { setBusy(true); setError(""); try { await action(); await onSaved(); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); } };
  return <section className="ds-series-history" aria-label="系列大纲审核">
    {original && <Suspense fallback={<p>正在读取原文…</p>}><DocumentReader key={original.id + ":" + original.version} id={original.id} latest={original.version} onClose={() => setOriginal(undefined)}/></Suspense>}
    <h4>{planning ? "AI 正在研究大纲" : reviewing ? "大纲待审核" : value.outlineStatus === "failed" ? "大纲研究未完成" : "系列大纲"}</h4>
    {planning && <p>正在查阅资料并规划章节，确认前不会生成期次内容。</p>}
    {plan && <button onClick={() => setChatOpen(true)}>查看大纲研究与会话</button>}
    {plan && chatOpen && <div className="ds-source-conversation" role="dialog" aria-label="大纲研究会话"><button className="ds-source-close" onClick={() => setChatOpen(false)}>关闭</button><Suspense fallback={<p>正在加载研究会话…</p>}><Conversation ownerType="research" ownerId={plan.data.researchId}/></Suspense></div>}
    {plan?.data.failureReason && <p className="ds-error">{plan.data.failureReason}</p>}
    {plan?.data.rationale && <details><summary>规划依据与资料来源</summary><p style={{ whiteSpace: "pre-wrap" }}>{plan.data.rationale}</p></details>}
    {plan?.data.researchTrail && <p className="ds-muted">实际研究回执：互联网搜索 {plan.data.researchTrail.searches} · 原文阅读 {plan.data.researchTrail.sourceReads} · 知识库检索 {plan.data.researchTrail.knowledgeSearches} · Wiki 阅读 {plan.data.researchTrail.wikiReads}。次数不代表完整精读或资料权威性。</p>}
    {!!plan?.data.materials?.length && <details><summary>公开来源与归档版本</summary>{plan.data.materials.map(material => <div key={material.id}><strong>{material.id} · {material.purpose}</strong>{material.sources.map((source, i) => <p key={i}>{source.url && /^https?:\/\//.test(source.url) ? <a href={source.url} target="_blank" rel="noreferrer">{source.title || source.url} ↗</a> : source.title || "来源信息待补"} · {source.publisher} · 版本 {source.version}{source.page ? ` · 第 ${source.page} 页` : ""} · {!source.available ? "原文当前不可用，须补研" : "摘录已核验"}</p>)}</div>)}</details>}
    {plan?.data.learning && <details><summary>系列参考资料 · {plan.data.learning.materials.length} 项</summary><p className="ds-muted">原文摘录已核验，不表示整章或整本书已精读。每期写作仍需回查相关原文。</p>{plan.data.learning.materials.map(material => <div key={material.id} className="ds-series-chapter"><strong>{material.id} · {({ textbook: "教材", paper: "论文", official: "官方资料", case: "案例", wiki: "Wiki" })[material.kind]}</strong><p>{material.purpose}</p><p>{material.location}</p>{material.evidence.map((ref, i) => <blockquote key={i}><p>{ref.quote}</p><button onClick={() => setOriginal({ id: ref.documentId, version: ref.documentVersion })}>原文 · 版本 {ref.documentVersion}{ref.page ? ` · 第 ${ref.page} 页` : ""}</button></blockquote>)}</div>)}</details>}
    {!!plan?.data.learning?.gaps.length && <div role="status"><strong>待补资料与规划缺口</strong><ul>{plan.data.learning.gaps.map((gap, i) => <li key={i}>{gap}</li>)}</ul></div>}
    {progressError && <p className="ds-error" role="alert">读取创作进度失败：{progressError} <button onClick={() => setReload(value => value + 1)}>重试读取进度</button></p>}
    <ol className="ds-series-chapters">{chapters.map((chapter, index) => {
      const episode = progress?.find(entry => entry.sequence === index + 1);
      const detail = plan?.data.learning?.episodes.find(entry => entry.chapter === chapter);
      const status = episode ? chapterLabels[episode.status] ?? "状态待确认" : progress ? "尚未开始" : "正在读取状态…";
      return <li key={index} className="ds-series-chapter"><div className="ds-series-chapter-meta"><small>第 {index + 1} 期</small><span className="ds-tag" data-status={episode?.status ?? "pending"}>{status}</span></div>
        {reviewing ? <label className="ds-series-chapter-editor"><span>章节名称</span><textarea aria-label={"第 " + (index + 1) + " 期章节"} rows={Math.max(2, Math.ceil(chapter.length / 26))} maxLength={1000} disabled={busy || index < locked} value={chapter} onChange={event => setChapters(previous => previous.map((text, i) => i === index ? event.target.value : text))}/></label> : <h3>{chapter}</h3>}
        {detail && <details><summary>本期问题、资料与承接</summary><p><strong>核心问题：</strong>{detail.question}</p><p><strong>读完的收获：</strong>{detail.outcome}</p><p><strong>前置理解：</strong>{detail.prerequisites.join("；") || "无需前置期次"}</p><p><strong>新增概念：</strong>{detail.concepts.join("、")}</p><p><strong>例子与实践：</strong>{detail.example}</p><p><strong>深入理解：</strong>{detail.depth}</p><p><strong>范围边界：</strong>{detail.boundaries.join("；")}</p><p><strong>阅读材料：</strong>{detail.materialIds.join("、") || "创作时补充核实"}</p><p><strong>前后承接：</strong>{detail.bridge}</p>{detail.visuals.map((visual, i) => <p key={i}><strong>图解：</strong>{visual.question} · {visual.caption}</p>)}</details>}
        {detail && index < locked && <small className="ds-muted">已开始作品沿用原冻结上下文；此处补充的规划资料不表示文章或插图已重新生成。</small>}
        {plan?.data.learning && !detail && <p className="ds-muted">本期细化策划将在创作前补研；更改章节名称后需让 AI 同步调整策划。</p>}
        {episode?.articleTitle && <p className="ds-muted">作品：{episode.articleTitle}</p>}
        {episode?.failureReason && <p className="ds-error">{episode.failureReason}</p>}
        <div className="ds-actions">{episode?.projectId && <Link className="ds-series-article-link" href={"/projects/" + encodeURIComponent(episode.projectId)} aria-label={"进入文章 · 第 " + (index + 1) + " 期"}>进入文章</Link>}
        {reviewing && index >= locked && <button type="button" disabled={busy} onClick={() => setChapters(previous => previous.filter((_, i) => i !== index))}>删除此章</button>}</div>
      </li>;
    })}</ol>
    {!chapters.length && <p className="ds-muted">{planning ? "大纲生成后，章节和创作进度会显示在这里。" : "暂无大纲章节。"}</p>}
    {reviewing && <button disabled={busy} onClick={() => setChapters(previous => [...previous, ""])}>添加章节</button>}
    {!planning && <><label>让 AI 调整大纲（选填）<textarea maxLength={4000} rows={3} disabled={busy} value={feedback} onChange={event => setFeedback(event.target.value)} placeholder="例如：减少数学推导，增加实践案例；也可以留空重新规划。"/></label><div className="ds-actions">
      <button disabled={busy} onClick={() => void act(() => post("/series/" + item.id + "/outline", { expectedRevision: item.revision, feedback, ...(JSON.stringify(chapters) !== JSON.stringify(value.outline) ? { proposedOutline: chapters } : {}), idempotencyKey: crypto.randomUUID() }))}>{value.outlineStatus === "failed" ? "重新研究大纲" : "让 AI 重新研究和调整"}</button>
      {reviewing && <button className="ds-primary" disabled={busy || !chapters.length || chapters.some(chapter => !chapter.trim())} onClick={() => void act(() => post("/series/" + item.id + "/outline/approve", { expectedRevision: item.revision, planRevision: plan.revision, outline: chapters }))}>确认大纲，开始系列任务</button>}
    </div></>}
    {reviewing && plan?.data.learning && <p className="ds-muted">更名、新增或删除依赖章节后，点击“让 AI 重新研究和调整”同步资料与每期策划，再确认大纲。</p>}
    {reviewing && <p className="ds-muted">确认后按设置的每日时间执行；也可以立即生成下一期。未开启自动日更时需手动启动。</p>}
    {error && <p role="alert" className="ds-error">{error}</p>}
  </section>;
}
function SeriesEditor({ item, onClose, onSaved }: { item?: SeriesRow; onClose: () => void; onSaved: () => Promise<void> }) {
  const [id] = useState(() => item?.id ?? crypto.randomUUID()), [revision] = useState(item?.revision ?? 0);
  const [title, setTitle] = useState(item?.data.title ?? ""), [goal, setGoal] = useState(item?.data.goal ?? ""), [audience, setAudience] = useState(item?.data.audience ?? "");
  const [mode, setMode] = useState<SeriesInput["mode"]>(item?.data.mode ?? "outline"), [outlinePrompt, setOutlinePrompt] = useState(item?.data.outlinePrompt ?? "");
  const [references, setReferences] = useState(item?.data.references ?? ""), [readerFeedback, setReaderFeedback] = useState(item?.data.readerFeedback ?? "");
  const [time, setTime] = useState(item?.data.time ?? "09:00"), [timeZone, setTimeZone] = useState(item?.data.timeZone ?? "Asia/Shanghai"), [enabled, setEnabled] = useState(item?.data.enabled ?? false);
  const [outputs, setOutputs] = useState<OutputKind[]>(item?.data.generation.outputs ?? defaultOutputs()), [instruction, setInstruction] = useState(item?.data.generation.instruction ?? "");
  const [loading, setLoading] = useState(!item), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const submitting = useRef(false);
  useEffect(() => { if (item) return; let active = true; studioRequest<{ outputs: OutputKind[] | null }>("/generation-defaults").then(value => { if (active && value.outputs?.length) setOutputs(value.outputs); }).catch(() => { if (active) setNotice("未能读取全局默认选项，请核对本系列生成内容。 "); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, []);
  return <form className="ds-form ds-series-editor" aria-label={item ? "设置系列" : "新建系列"} onSubmit={async event => {
    event.preventDefault(); if (submitting.current || loading || !outputs.length) return; submitting.current = true; setBusy(true); setError("");
    try { await studioRequest(`/series/${id}`, { method: "PUT", body: JSON.stringify({ expectedRevision: revision, value: { title, goal, audience, mode, outlinePrompt, references, readerFeedback, time, timeZone, enabled, generation: { channels: ["article"], outputs, instruction } } }) }); await onSaved(); }
    catch (cause) { setError((cause as Error).message); } finally { submitting.current = false; setBusy(false); }
  }}><fieldset disabled={busy}><legend>{item ? "设置系列" : "新建系列"}</legend>
    <label>系列名称<input required maxLength={200} value={title} onChange={event => setTitle(event.target.value)} placeholder="例如：AI 为什么能读懂一句话"/></label>
    <label>系列目标<textarea required minLength={5} maxLength={4000} rows={3} value={goal} onChange={event => setGoal(event.target.value)} placeholder="读者现在有哪些疑问，希望看完后多理解什么；哪些范围不涉及"/></label>
    <label>目标读者<input maxLength={1000} value={audience} onChange={event => setAudience(event.target.value)} placeholder="例如：用过 AI 聊天，想理解它如何回答问题，但不了解模型原理"/></label>
    <p className="ds-muted">AI 会从读者已有的认知与真实疑问出发，安排容易进入、值得继续读的内容，逐步建立理解。</p>
    <label>参考材料（选填）<textarea maxLength={6000} rows={3} value={references} onChange={event => setReferences(event.target.value)} placeholder="教材、论文、官方文档的名称或公开链接；留空由 AI 查找与维护。"/></label>
    <label>读者反馈与后续调整（选填）<textarea maxLength={4000} rows={3} value={readerFeedback} onChange={event => setReaderFeedback(event.target.value)} placeholder="例如：上期的向量概念仍难理解，希望下期增加可复算的例子。大纲模式会重新研究并等待审核。"/></label>
    <label><span><input type="checkbox" checked={mode === "outline"} onChange={event => setMode(event.target.checked ? "outline" : "ongoing")}/> 由 AI 生成系列大纲</span></label>
    {mode === "outline" ? <><label>大纲基本要求（选填）<textarea maxLength={4000} rows={3} value={outlinePrompt} onChange={event => setOutlinePrompt(event.target.value)} placeholder="可留空。例如：从读者熟悉的 AI 使用体验切入，每期解开一个疑问，约 20 期。"/></label><p className="ds-muted">建立任务后，AI 先研究大纲；你可以审核、调整，确认后才会开始逐期创作。</p></> : <p className="ds-muted">每天围绕主题研究新问题，检索历史避免重复，不需要系列大纲。</p>}
    <label>每日生成时间<input type="time" required value={time} onChange={event => setTime(event.target.value)}/></label>
    <label>执行时区<input required maxLength={100} value={timeZone} onChange={event => setTimeZone(event.target.value)} placeholder="Asia/Shanghai"/></label>
    <label><span><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)}/> 开启自动日更（大纲模式需先确认大纲）</span></label>
    <p className="ds-muted">本地服务运行时执行，电脑休眠或服务关闭期间不运行；恢复后合并补跑一次。自动每天最多新开一期，失败需继续当前期。研究和所选媒体会使用已配置的服务并可能产生费用。</p>
    <fieldset disabled={loading}><legend>每期生成内容 · 此系列独立保存</legend><div className="ds-generation-options ds-output-options">{Object.entries(generationOutputs).map(([kind, label]) => <label key={kind}><input type="checkbox" aria-label={label} checked={outputs.includes(kind as OutputKind)} onChange={event => setOutputs(previous => event.target.checked ? [...previous, kind as OutputKind] : previous.filter(value => value !== kind))}/><span>{label}<small>{outputHints[kind as OutputKind]}</small></span></label>)}</div></fieldset>
    {notice && <p role="status">{notice}</p>}
    <label>每期补充创作要求<textarea maxLength={4000} rows={3} value={instruction} onChange={event => setInstruction(event.target.value)}/></label>
    {item?.currentEpisode && <small>当前期沿用开始时的设置；本次更改用于后续期次。</small>}
    {error && <p className="ds-error" role="alert">{error}</p>}
    <div className="ds-actions"><button className="ds-primary" disabled={loading || !outputs.length}>{busy ? "正在保存…" : loading ? "正在读取默认选项…" : !item && mode === "outline" ? "建立任务并研究大纲" : "保存系列"}</button><button type="button" onClick={onClose}>取消</button></div>
  </fieldset></form>;
}
function SeriesHistory({ id, revision }: { id: string; revision: number }) {
  const [items, setItems] = useState<Row<SeriesEpisode>[]>([]), [offset, setOffset] = useState(0), [total, setTotal] = useState(0), [query, setQuery] = useState(""), [error, setError] = useState("");
  const [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError("");
    studioRequest<{ items: Row<SeriesEpisode>[]; total: number }>(`/series/${encodeURIComponent(id)}/episodes?${new URLSearchParams({ offset: String(offset), q: query, limit: "20" })}`, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) { setItems(value.items); setTotal(value.total); }
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id, revision, offset, query, reload]);
  return <section className="ds-series-history" aria-label="系列历史记录">
    <label className="ds-series-history-search">检索系列历史<input value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }} placeholder="章节、标题或已保存摘要"/></label>
    {error && <p className="ds-error" role="alert">{error} <button onClick={() => setReload(value => value + 1)}>重新加载历史</button></p>}
    {loading && <p className="ds-muted" role="status">正在读取系列历史…</p>}
    {!loading && !error && <>{!items.length ? <p className="ds-muted">{query ? "没有找到匹配的期次。" : "暂无期次记录。"}</p> : <p className="ds-muted">共 {total} 期记录</p>}
      <ol className="ds-series-chapters">{items.map(item => <li className="ds-series-chapter" key={item.id}>
        <div className="ds-series-chapter-meta"><small>第 {item.data.sequence} 期</small><span className="ds-tag" data-status={item.data.status}>{labels[item.data.status]}</span></div>
        <h3><Link href={`/projects/${encodeURIComponent(item.data.projectId)}`}>{item.data.title}</Link></h3>
        {item.data.failureReason && <p className="ds-error">{item.data.failureReason}</p>}
        {item.data.summary && <details><summary>查看内容摘要</summary><p>{item.data.summary}</p></details>}
        {item.data.memory && <details><summary>本期知识记忆</summary>{item.data.memory.entries.map((entry, i) => <p key={i}><strong>{entry.name}：</strong>{entry.description}<br/><small>正文依据：{entry.quote}</small></p>)}</details>}
        <div className="ds-actions"><Link className="ds-series-article-link" href={`/projects/${encodeURIComponent(item.data.projectId)}`} aria-label={`进入文章 · 第 ${item.data.sequence} 期`}>进入文章</Link></div>
      </li>)}</ol>
      {total > 20 && <div className="ds-actions"><button disabled={!offset} onClick={() => setOffset(value => Math.max(0, value - 20))}>上一页期次</button><small>第 {Math.floor(offset / 20) + 1} / {Math.ceil(total / 20)} 页</small><button disabled={offset + 20 >= total} onClick={() => setOffset(value => value + 20)}>下一页期次</button></div>}
    </>}
  </section>;
}
