"use client";
import StageArtifacts from "./StageArtifacts";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowRight, MessageSquare, Plus, Search, X } from "lucide-react";
import Shell from "./Shell";
import Conversation from "./Conversation";
import { studioRequest, post } from "./api";
import ResearchSchedule from "./ResearchSchedule";
import KnowledgeWorkspace from "./KnowledgeWorkspace";
import HotspotSchedules from "./HotspotSchedules";
import KnowledgeBuildTask from "./KnowledgeBuildTask";
import { WorkbenchOverview } from "./Analytics";
import DeleteAction from "./DeleteAction";
import ResearchStatus from "./ResearchStatus";
import TopicDrawer from "./TopicDrawer";
import TopicArticleAction, { type TopicArticle } from "./TopicArticleAction";
import GenerationDialog from "./GenerationDialog";
import type { GenerationSelection } from "../../lib/studio/generation";
type Row = { executionStatus?: string; id: string; revision: number; createdAt: string; updatedAt: string; data: Record<string, unknown>; href?: string; type?: string; category?: string; latest?: string; articles?: TopicArticle[]; result?: { href: string; label: string } };
type Task = { id: string; ownerId: string; title: string; ownerType: "project" | "research"; category?: string; status: string; href: string; latest?: string };
const statusLabel = (status: unknown) => ({ queued: "等待执行", running: "正在进行", waiting: "等待结果", cancelling: "正在停止", accepted: "已入池", draft: "创作中", delivered: "已交付", failed: "未完成", interrupted: "执行中断", needs_review: "待审校" }[String(status)] ?? String(status));
function Pagination({ offset, total, onChange }: { offset: number; total: number; onChange: (value: number) => void }) {
  return <div className="ds-actions" style={{ marginTop: 18 }}><button disabled={!offset} onClick={() => onChange(Math.max(0, offset - 30))}>上一页</button><small>{total} 条记录 · 第 {Math.floor(offset / 30) + 1} 页</small><button disabled={offset + 30 >= total} onClick={() => onChange(offset + 30)}>下一页</button></div>;
}
function useList(endpoint: string) {
  const [generation, setGeneration] = useState(0);
  const [loadedEndpoint, setLoadedEndpoint] = useState("");
  const [rows, setRows] = useState<Row[]>([]), [total, setTotal] = useState(0), [error, setError] = useState("");
  useEffect(() => { let active = true; const load = () => studioRequest<{ items: Row[]; total?: number }>(endpoint).then(result => { if (active) { setRows(result.items); setTotal(result.total ?? result.items.length); setLoadedEndpoint(endpoint); setError(""); } }).catch(error => { if (active) setError(error.message); }); void load(); const timer = setInterval(() => void load(), 5000); return () => { active = false; clearInterval(timer); }; }, [endpoint, generation]);
  return { rows, total, error, loaded: loadedEndpoint === endpoint, refresh: () => setGeneration(old => old + 1) };
}
export function HomePage() { return <Workbench initialSection="work"/>; }
function Workbench({ initialSection }: { initialSection: "work" | "research" | "overview" }) {
  const router = useRouter(), [error, setError] = useState(""), [category, setCategory] = useState(""), [q, setQ] = useState(""), [offset, setOffset] = useState(0);
  const [section, setSection] = useState<"work" | "research" | "overview">(initialSection);
  const [work, setWork] = useState<{type: "project" | "research"; id: string; title: string}>();
  const [tasks, setTasks] = useState<Task[]>([]), [taskTotal, setTaskTotal] = useState(0), [taskOffset, setTaskOffset] = useState(0);
  const { rows, total, error: loadingError, loaded } = useList(`/activities?${new URLSearchParams({ category, q, offset: String(offset) })}`);
  const categories = [["", "全部"], ["topic", "选题研究"], ["hotspot", "热点嗅探"], ["knowledge", "知识研究与构建"], ["source", "知识源"], ["project", "创作"], ["maintenance", "技能维护"]] as const;
  useEffect(() => { const params = new URLSearchParams(window.location.search), id = params.get("workId"); if (id) setWork({type: params.get("workType") === "project" ? "project" : "research", id, title: "工作记录"}); if (window.location.hash === "#autonomous-research") setSection("research"); }, []);
  useEffect(() => { let active = true; const load = () => studioRequest<{ items: Task[]; total: number }>(`/tasks?limit=6&offset=${taskOffset}`).then(value => { if (active) { setTasks(value.items); setTaskTotal(value.total); } }).catch(error => { if (active) setError(error.message); }); void load(); const timer = setInterval(() => void load(), 3000); return () => { active = false; clearInterval(timer); }; }, [taskOffset]);
  async function create() { try { const result = await post<{ project: Row }>("/projects", { title: "新的创作", channel: "article", idempotencyKey: crypto.randomUUID() }); router.push(`/projects/${result.project.id}`); } catch (error) { setError((error as Error).message); } }
  return <Shell><div className="ds-page ds-workbench">
    <header className="ds-workbench-header"><div><span className="ds-eyebrow">研究 · 发现 · 表达</span><h1>小墨工作台</h1><p className="ds-muted">查看小墨的工作，安排研究和持续探索。</p></div><button className="ds-primary" onClick={() => void create()}><Plus size={16}/>新建作品</button></header>
    <nav className="ds-workbench-nav" aria-label="工作台分区">{([["work","工作记录"],["research","探索研究"],["overview","数据概览"]] as const).map(([value,label]) => <button key={value} type="button" aria-current={section === value ? "page" : undefined} onClick={() => setSection(value)}>{label}</button>)}</nav>
    {section === "research" && <section id="autonomous-research" className="ds-workbench-section"><div className="ds-section-title"><h2>探索研究</h2><p className="ds-muted">创建即时研究，或管理持续探索任务。</p></div><ImmediateResearch/><ResearchSchedule onRun={id => setWork({type: "research", id, title: "选题研究"})}/><HotspotSchedules onRun={id => setWork({type: "research", id, title: "热点嗅探"})}/><KnowledgeBuildTask/></section>}
    {section === "overview" && <section className="ds-workbench-section" aria-label="数据概览"><div className="ds-section-title"><h2>数据概览</h2><p className="ds-muted">查看创作与知识积累的整体情况。</p></div><WorkbenchOverview/></section>}
    {section === "work" && <div className="ds-workbench-section">
      <section aria-label="正在进行的任务"><div className="ds-section-title"><h2>正在进行 <small>{taskTotal || ""}</small></h2><p className="ds-muted">已受理的工作离开页面后仍会继续。</p></div>{!tasks.length ? <p className="ds-work-empty">当前没有进行中的工作。</p> : tasks.map(task => <button type="button" key={task.id} onClick={() => setWork({type: task.ownerType, id: task.ownerId, title: task.title})} className="ds-row ds-work-row"><div><h3>{task.title}</h3><small>{task.category ?? (task.ownerType === "research" ? "研究" : "创作")}{task.latest ? ` · ${task.latest}` : ""}</small></div><span className="ds-tag">{statusLabel(task.status)}</span></button>)}{taskTotal > 6 && <div className="ds-actions"><button disabled={!taskOffset} onClick={() => setTaskOffset(old => Math.max(0, old - 6))}>上一组任务</button><button disabled={taskOffset + 6 >= taskTotal} onClick={() => setTaskOffset(old => old + 6)}>下一组任务</button></div>}</section>
      <section className="ds-work-history" aria-labelledby="work-history-title"><div className="ds-section-title"><h2 id="work-history-title">小墨的工作记录</h2><p className="ds-muted">按工作类型查看过程和结果。</p></div>
      <div className="ds-work-categories" role="tablist" aria-label="工作记录类型">{categories.map(([value,label]) => <button type="button" role="tab" key={value} id={`work-tab-${value || "all"}`} aria-controls="work-records" aria-selected={category === value} tabIndex={category === value ? 0 : -1} onClick={() => { setCategory(value); setOffset(0); }} onKeyDown={event => { const index = categories.findIndex(item => item[0] === category); const next = event.key === "ArrowRight" ? (index + 1) % categories.length : event.key === "ArrowLeft" ? (index + categories.length - 1) % categories.length : event.key === "Home" ? 0 : event.key === "End" ? categories.length - 1 : -1; if (next >= 0) { event.preventDefault(); setCategory(categories[next][0]); setOffset(0); document.getElementById(`work-tab-${categories[next][0] || "all"}`)?.focus(); } }}>{label}</button>)}</div>
      <div id="work-records" role="tabpanel" aria-labelledby={`work-tab-${category || "all"}`}><div className="ds-search"><input aria-label="搜索工作记录" placeholder="搜索工作标题" value={q} onChange={event => { setQ(event.target.value); setOffset(0); }}/></div>{(error || loadingError) && <p className="ds-error" role="alert">{error || loadingError}</p>}{!loaded ? <p className="ds-work-empty" role="status">正在读取工作记录…</p> : !rows.length && <div className="ds-empty">这个分类下暂无工作记录。</div>}{loaded && rows.map(row => <article className="ds-row ds-work-record" key={`${row.type}:${row.id}`}><button type="button" onClick={() => setWork({type: row.type as "project" | "research", id: row.id, title: String(row.data.title)})} className="ds-work-record-main"><div><h3>{String(row.data.title)}</h3><small>{row.category ?? (row.type === "research" ? "研究" : "创作")} · {new Date(row.updatedAt).toLocaleString("zh-CN")}</small>{row.latest && <p className="ds-record-preview">{row.latest}</p>}</div><span>{row.type === "research" ? <ResearchStatus status={row.data.status} executionStatus={row.executionStatus} stopReason={row.data.stopReason}/> : <span className="ds-tag">{statusLabel(row.data.status)}</span>}</span></button>{row.result && <Link href={row.result.href} className="ds-result-link">{row.result.label} <ArrowRight size={14}/></Link>}</article>)}<Pagination offset={offset} total={total} onChange={setOffset}/></div></section>
    </div>}
    {work && <div className="ds-source-conversation" role="dialog" aria-label={`小墨的工作：${work.title}`}><button className="ds-source-close" onClick={() => setWork(undefined)}>关闭</button><Conversation key={`${work.type}:${work.id}`} ownerType={work.type} ownerId={work.id}/></div>}
  </div></Shell>;
}
export function ResearchPage() { return <Workbench initialSection="research"/>; }
function ImmediateResearch() {
  const [kind, setKind] = useState<"topic" | "knowledge" | "hotspot">("topic");
  const [topicLimit, setTopicLimit] = useState(6);
  const [question, setQuestion] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [runId, setRunId] = useState("");
  return <><form className="ds-card ds-form" onSubmit={async event => { event.preventDefault(); setBusy(true); try { const key = crypto.randomUUID(); const result = kind === "hotspot" ? await post<{ run: Row }>("/hotspots/run", { idempotencyKey: key }) : kind === "knowledge" ? await post<{ run: Row }>("/knowledge/entities/research", { name: question.trim(), idempotencyKey: key }) : await post<{ run: Row }>("/research", { question, budget: { documents: 60, questions: 8, searchesPerQuestion: 6, readsPerQuestion: 8, topics: topicLimit, concurrency: 2, supplementalReserve: 12 }, idempotencyKey: crypto.randomUUID() }); setRunId(result.run.id); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); } }}><label>研究类型<select value={kind} onChange={event => setKind(event.target.value as "topic" | "knowledge" | "hotspot")}><option value="topic">选题研究</option><option value="hotspot">热点嗅探</option><option value="knowledge">知识条目研究</option></select></label>{kind !== "hotspot" && <label>{kind === "knowledge" ? "要研究的实体名称" : "即时选题研究"}<textarea rows={3} maxLength={kind === "knowledge" ? 200 : 4000} value={question} onChange={event => setQuestion(event.target.value)} placeholder={kind === "knowledge" ? "例如：DeepSeek" : "留空使用默认选题方向"}/></label>}{kind === "topic" && <label>本轮选题上限<input type="number" min={1} max={60} required value={topicLimit} onChange={event => setTopicLimit(Number(event.target.value))}/></label>}<button className="ds-primary" disabled={busy || (kind === "topic" && Boolean(question.trim() && question.trim().length < 5)) || (kind === "knowledge" && !question.trim())}>{busy ? "正在受理…" : "立即开始"}</button>{error && <p role="alert" className="ds-error">{error}</p>}</form>{runId && <div className="ds-source-conversation" role="dialog" aria-label="小墨的研究工作"><button className="ds-source-close" onClick={() => setRunId("")}>关闭</button><Conversation key={runId} ownerType="research" ownerId={runId}/></div>}</>;
}
export function ProjectsPage() {
  const [workId, setWorkId] = useState("");
  const [q, setQ] = useState(""), [offset, setOffset] = useState(0), [error, setError] = useState(""), router = useRouter(); const { rows, total, error: loadingError, refresh, loaded } = useList(`/projects?q=${encodeURIComponent(q)}&offset=${offset}`);
  useEffect(() => { if (loaded && offset && total <= offset) setOffset(Math.max(0, Math.floor((total - 1) / 30) * 30)); }, [total, offset, loaded]);
  return <Shell><div className="ds-page"><div className="ds-heading"><div><h1>作品</h1><p className="ds-muted">从一个问题到文章和视频，保留每次创作的来龙去脉。</p></div><button className="ds-primary" onClick={async () => { try { const result = await post<{ project: Row }>("/projects", { title: "新的创作", channel: "article", idempotencyKey: crypto.randomUUID() }); router.push(`/projects/${result.project.id}`); } catch (error) { setError((error as Error).message); } }}><Plus size={16}/>新建作品</button></div><div className="ds-search"><input value={q} onChange={event => { setQ(event.target.value); setOffset(0); }} placeholder="搜索作品" aria-label="搜索作品"/></div>{(error || loadingError) && <p role="alert" className="ds-error">{error || loadingError}</p>}{!rows.length && <div className="ds-empty">还没有作品。创建后就能和小墨开始对话。</div>}{rows.map(row => <article key={row.id} className="ds-row ds-list-row"><Link className="ds-row-main" href={`/projects/${row.id}`}><div><h3>{String(row.data.title)}</h3><small>{new Date(row.updatedAt).toLocaleString("zh-CN")}</small></div><span className="ds-tag">{statusLabel(row.data.status)}</span></Link><button type="button" aria-label={`查看小墨对“${row.data.title}”的工作`} title="查看小墨的工作" onClick={() => setWorkId(row.id)}><MessageSquare size={16}/></button><DeleteAction endpoint={`/projects/${encodeURIComponent(row.id)}`} revision={row.revision} title={String(row.data.title)} description="关联创作任务会停止，作品将从列表移除。共用知识资料保留。" onDeleted={refresh} onRefresh={refresh}/></article>)}<Pagination offset={offset} total={total} onChange={setOffset}/>{workId && <div className="ds-source-conversation" role="dialog" aria-label="小墨的创作过程"><button className="ds-source-close" onClick={() => setWorkId("")}>关闭</button><Conversation key={workId} ownerType="project" ownerId={workId}/></div>}</div></Shell>;
}
export function TopicsPage() {
  const params = useSearchParams(), router = useRouter();
  const runId = params.get("researchRunId") ?? "", selectedId = params.get("topicId") ?? "";
  const q = params.get("q") ?? "", status = params.get("status") ?? "", from = params.get("from") ?? "", to = params.get("to") ?? "", lens = params.get("lens") ?? "", subject = params.get("subject") ?? "";
  const offset = Math.max(0, Number(params.get("offset")) || 0), open = params.get("panel") === "xiaomo";
  const [target, setTarget] = useState<Row>(), [error, setError] = useState(""), [records, setRecords] = useState<{ run: Row }[]>([]);
  const detailId = params.get("detailId") ?? "";
  const [generationTopic, setGenerationTopic] = useState<Row>();
  useEffect(() => {
    if (!runId || params.get("results") === "1") return;
    if (!selectedId && (q || status || from || to || lens || subject || offset || !open)) navigate({ q: null, status: null, from: null, to: null, lens: null, subject: null, offset: null, panel: "xiaomo" });
  }, [runId]);
  const requestedRecord = params.get("recordRunId") ?? "";
  const selectedRun = selectedId ? records.some(record => record.run?.id === requestedRecord) ? requestedRecord : String(target?.data.researchRunId ?? "") : runId;
  const { rows, total, error: loadError, refresh, loaded } = useList(`/topics?${new URLSearchParams({ q, status, from, to: to ? `${to}T23:59:59.999Z` : "", lens, subject, offset: String(offset), researchRunId: runId })}`);
  function navigate(values: Record<string, string | null>, resetPage = false) {
    const query = new URLSearchParams(params);
    if (resetPage) query.delete("offset");
    for (const [name, value] of Object.entries(values)) { if (value) query.set(name, value); else query.delete(name); }
    router.replace(`/topics?${query}`, { scroll: false });
  }
  useEffect(() => {
    let active = true; setTarget(undefined); setError(""); setRecords([]);
    if (selectedId) void studioRequest<{ topic: Row; articles: TopicArticle[] }>(`/topics/${encodeURIComponent(selectedId)}/details`).then(value => { if (active) setTarget({ ...value.topic, articles: value.articles }); }).catch(error => { if (active) setError(error.message); });
    if (selectedId) void studioRequest<{ items: { run: Row }[] }>(`/topics/${encodeURIComponent(selectedId)}/research-records`).then(value => { if (active) setRecords(value.items); }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [selectedId]);
  useEffect(() => {
    if (!selectedId || runId) return;
    let active = true;
    void studioRequest<{ offset: number }>(`/topics/${encodeURIComponent(selectedId)}/location`).then(location => {
      if (!active) return;
      const query = new URLSearchParams(window.location.search);
      if (query.get("topicId") !== selectedId || query.get("located") === selectedId) return;
      for (const key of ["q", "status", "from", "to", "lens", "subject", "researchRunId"]) query.delete(key);
      query.set("offset", String(location.offset)); query.set("located", selectedId);
      router.replace(`/topics?${query}`, { scroll: false });
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [selectedId, runId, router]);
  async function makeProject(row: Row) { setGenerationTopic(row); navigate({ detailId: null }); }
  async function createWithSelection(selection: GenerationSelection) {
      if (!generationTopic) return;
      const result = await post<{ project: Row }>("/projects", { title: generationTopic.data.title, topicId: generationTopic.id, channel: "article", idempotencyKey: crypto.randomUUID(), generation: selection });
      setGenerationTopic(undefined);
      router.push(`/projects/${result.project.id}`);
  }
  useEffect(() => { if (loaded && offset && total <= offset) navigate({ offset: String(Math.max(0, Math.floor((total - 1) / 30) * 30)) }); }, [total, offset, loaded]);
  const deleteTopic = (id: string) => {
    if (detailId === id) navigate({ detailId: null });
    if (selectedId === id) { setTarget(undefined); setRecords([]); navigate({ topicId: null, recordRunId: null, located: null, panel: null }); }
    refresh();
  };
  const render = (row: Row) => <article key={row.id} className="ds-card ds-topic-card" data-topic-id={row.id} onClick={event => { if (!(event.target as HTMLElement).closest("button,a,input,select,textarea,dialog,details")) navigate({ detailId: row.id }); }}>
    <div className="ds-heading"><h3><button className="ds-topic-title" aria-label={`查看选题详情：${row.data.title}`} onClick={() => navigate({ detailId: row.id })}>{String(row.data.title)}</button></h3><button aria-label={`查看“${row.data.title}”的研究过程`} title="查看小墨研究过程" aria-pressed={selectedId === row.id && open} onClick={() => { setTarget(row); navigate({ researchRunId: null, topicId: row.id, recordRunId: null, panel: "xiaomo", located: null }); }}><MessageSquare size={16}/></button></div>
    <p className="ds-muted">{String(row.data.thesis)}</p>{row.createdAt && !Number.isNaN(Date.parse(row.createdAt)) && <p className="ds-topic-date"><time dateTime={row.createdAt}>入池于 {new Date(row.createdAt).toLocaleString("zh-CN")}</time></p>}<div className="ds-actions"><TopicArticleAction articles={row.articles ?? []} onCreate={() => void makeProject(row)}/><span className="ds-tag">{({unused:"未采纳",creating:"已采纳待成文",written:"已有正文",delivered:"已交付"} as Record<string,string>)[String((row as Row & {adoption?:string}).adoption ?? "unused")]}</span><DeleteAction endpoint={`/topics/${encodeURIComponent(row.id)}`} revision={row.revision} title={String(row.data.title)} description="从选题池移除；已有作品、研究记录和原文资料保留。" onDeleted={() => deleteTopic(row.id)} onRefresh={refresh}/></div>
  </article>;
  return <Shell><div className={`ds-topics-layout${open && selectedRun ? " ds-topics-chat-open" : ""}`}>
    <div className="ds-page">
    <div className="ds-heading"><div><h1>选题池</h1><p className="ds-muted">保留有依据、值得解释、与人相关的问题。</p></div><div className="ds-actions ds-topic-heading-actions"><Link href="/research" className="ds-link-button"><Plus size={16}/>探索</Link></div></div>
    <div className="ds-search"><input placeholder="搜索标题、问题或论点" aria-label="搜索选题" value={q} onChange={event => navigate({ q: event.target.value }, true)}/><select value={status} aria-label="选题状态" onChange={event => navigate({ status: event.target.value }, true)}><option value="">全部状态</option><option value="accepted">已入池</option><option value="adopted">已采纳（全部）</option><option value="unused">未采纳</option><option value="creating">已采纳待成文</option><option value="written">已有正文</option><option value="delivered">已交付</option></select><input type="date" aria-label="开始日期" value={from} onChange={event => navigate({ from: event.target.value }, true)}/><input type="date" aria-label="结束日期" value={to} onChange={event => navigate({ to: event.target.value }, true)}/></div>
    <div className="ds-search"><input aria-label="主题分类" placeholder="主题分类，例如：工程/部署成本" value={subject} onChange={event => navigate({ subject: event.target.value }, true)}/><select aria-label="观察方向" value={lens} onChange={event => navigate({ lens: event.target.value }, true)}><option value="">全部观察方向</option>{Object.entries({ researcher: "研究与技术", product: "产品应用", investor: "投资与商业", developer: "开发实践", ceo: "企业经营", educator: "教育与传播", enthusiast: "爱好与体验" }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>{records.length > 1 && <select aria-label="关联研究记录" value={selectedRun} onChange={event => navigate({ recordRunId: event.target.value, panel: "xiaomo" })}>{records.filter(record => record.run).map(record => <option key={record.run.id} value={record.run.id}>{String(record.run.data.title)} · {new Date(record.run.createdAt).toLocaleDateString("zh-CN")}</option>)}</select>}</div>
    {(error || loadError) && <p role="alert" className="ds-error">{error || loadError}</p>}
    {target && !rows.some(row => row.id === target.id) && <section><p className="ds-muted">从记录定位的选题不在当前筛选或页码中，已单独展示。</p>{render(target)}</section>}
    {rows.map(render)}{!rows.length && <div className="ds-empty">{runId && params.get("results") === "1" ? "本轮尚未产出选题；研究可能仍在进行或没有通过价值审校。" : "当前条件下没有选题。指定研究尚未产出选题时，仍可查看小墨的工作过程。"}</div>}
    <div className="ds-actions"><button disabled={!offset} onClick={() => navigate({ offset: String(Math.max(0, offset - 30)) })}>上一页</button><small>{total} 个选题 · 第 {Math.floor(offset / 30) + 1} 页</small><button disabled={offset + 30 >= total} onClick={() => navigate({ offset: String(offset + 30) })}>下一页</button></div>
  </div>{open && selectedRun && <aside className="ds-chat-panel"><button aria-label="关闭研究记录" className="ds-topic-chat-close" onClick={() => navigate({ panel: null })}><X size={14}/></button><details><summary>阶段成果与检查记录</summary><StageArtifacts ownerType="research" ownerId={selectedRun}/></details><Conversation key={selectedRun} ownerType="research" ownerId={selectedRun}/></aside>}</div>{generationTopic && <GenerationDialog onClose={() => setGenerationTopic(undefined)} onSubmit={createWithSelection}/>}{detailId && <TopicDrawer key={detailId} id={detailId} onClose={() => navigate({ detailId: null })} onCreate={makeProject} onResearch={row => { setTarget(row); navigate({ detailId: null, researchRunId: null, topicId: row.id, recordRunId: null, panel: "xiaomo", located: null }); }}/>}</Shell>;
}
export function KnowledgePage() {
  return <Shell><div className="ds-page"><div className="ds-heading"><div><h1>知识库</h1><p className="ds-muted">从原文积累知识，沿着问题发现联系。</p></div></div><KnowledgeWorkspace/></div></Shell>;
}

