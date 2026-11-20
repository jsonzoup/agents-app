"use client";
import { EditorialFeedback, AuthorVoice } from "./Editorial";
import SummaryEditor from "./SummaryEditor";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Shell from "./Shell";
import Conversation from "./Conversation";
import { post, studioRequest } from "./api";
import { AssetPanel, EvidencePanel, SectionPanel, type Section } from "./ProjectMaterials";
import ContentCatalog from "./ContentCatalog";
import ChannelPreview from "./ChannelPreview";
import QualityPanel from "./QualityPanel";
import StageArtifacts from "./StageArtifacts";
import GenerationDialog from "./GenerationDialog";
import CopyContentButton from "./CopyContentButton";
import ExportAssetsButton from "./ExportAssetsButton";
import { NewProjectDialog } from "./NewProject";
import { splitTopics, type GenerationSelection, type OutputKind } from "../../lib/studio/generation";
import ProjectSeries from "./ProjectSeries";
import type { ProjectSeries as SeriesIdentity } from "../../lib/studio/project-series";
type ProjectData = { id: string; revision: number; data: { title: string; shortTitle?: string; shortBody?: string; summary?: string; topics?: string[]; body: string; status: string; channel: string; briefId?: string; contentHash: string } };
export default function Project({ id }: { id: string }) {
  return <ProjectWorkspace key={id} id={id}/>;
}
function ProjectWorkspace({ id }: { id: string }) {
  const router = useRouter();
  const [qualityScore,setQualityScore] = useState<{total:number;status:string;current?:boolean}|null>(null);
  const [series, setSeries] = useState<SeriesIdentity | null>(null);
  const [deleting, setDeleting] = useState(false), [newProjectOpen, setNewProjectOpen] = useState(false);
  async function removeProject() {
    if (!project || saving.current || dirty.current || deletingNow.current) { setNotice("请先保存当前编辑，再删除作品。"); return; }
    if (!window.confirm("删除这个作品及其任务？正在执行的创作会停止。历史文件保留用于恢复，不会删除共享知识和选题。")) return;
    deletingNow.current = true; setDeleting(true);
    try { await studioRequest(`/projects/${id}`, { method: "DELETE", body: JSON.stringify({ expectedRevision: revision.current }) }); dirty.current = false; identity.current = undefined; router.push("/projects"); }
    catch (error) { setError((error as Error).message); deletingNow.current = false; setDeleting(false); }
  }
  const [project, setProject] = useState<ProjectData>(), [title, setTitle] = useState(""), [shortTitle, setShortTitle] = useState(""), [shortBody, setShortBody] = useState(""), [summary, setSummary] = useState(""), [topics, setTopics] = useState(""), [body, setBody] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState(""), [tab, setTab] = useState("创作内容"), [panel, setPanel] = useState("work"), [width, setWidth] = useState(400), [sections, setSections] = useState<Section[]>([]), [conflict, setConflict] = useState<ProjectData>();
  const [savedGeneration, setSavedGeneration] = useState<OutputKind[]>();
  const [generationOpen, setGenerationOpen] = useState(false), [generationKinds, setGenerationKinds] = useState<OutputKind[]>();
  const dirty = useRef(false), revision = useRef(0), draft = useRef<{title: string; shortTitle: string; shortBody: string; summary: string; topics: string[]; body: string}>({ title: "", shortTitle: "", shortBody: "", summary: "", topics: [], body: "" }), saving = useRef(false), container = useRef<HTMLDivElement>(null), identity = useRef<string | undefined>(id);
  const deletingNow = useRef(false), conflictNow = useRef<ProjectData | undefined>(undefined);
  conflictNow.current = conflict;
  // Guard callbacks from a previous route even before effect cleanup runs.
  identity.current = id;
  useEffect(() => {
    identity.current = id;
    dirty.current = false; revision.current = 0; draft.current = { title: "", shortTitle: "", shortBody: "", summary: "", topics: [], body: "" }; setProject(undefined); setSeries(null); setTitle(""); setShortTitle(""); setShortBody(""); setSummary(""); setTopics(""); setBody(""); setNotice(""); setError(""); setSections([]); setConflict(undefined);
    let active = true, loading = false; const load = async () => { if (loading) return; loading = true; try { const result = await studioRequest<{ project: ProjectData; sections: Section[]; qualityScore?: {total:number;status:string;current?:boolean}|null; generationSelection?: GenerationSelection; series?: SeriesIdentity | null }>(`/projects/${id}`); if (!active || saving.current || deletingNow.current || result.project.revision < revision.current) return; if (dirty.current && revision.current && revision.current !== result.project.revision) { setConflict(result.project); setNotice("作品有新的后台版本。你的编辑仍保留，请比较后保存。"); return; } if (!dirty.current) { setProject(result.project); setTitle(result.project.data.title); setShortTitle(result.project.data.shortTitle ?? ""); setShortBody(result.project.data.shortBody ?? ""); setSummary(result.project.data.summary ?? ""); setBody(result.project.data.body); setTopics((result.project.data.topics ?? []).join(" ")); draft.current = { title: result.project.data.title, shortTitle: result.project.data.shortTitle ?? "", shortBody: result.project.data.shortBody ?? "", summary: result.project.data.summary ?? "", topics: result.project.data.topics ?? [], body: result.project.data.body }; revision.current = result.project.revision; } setSeries(result.series ?? null); setQualityScore(result.qualityScore ?? null); setSections(result.sections); setSavedGeneration(result.generationSelection?.outputs); } catch (error) { if (active) setError((error as Error).message); } finally { loading = false; } };
    void load(); const timer = setInterval(() => void load(), 3000); return () => { active = false; identity.current = undefined; clearInterval(timer); };
  }, [id]);
  async function save() {
    if (!project || !dirty.current || saving.current || conflictNow.current || deletingNow.current) return;
    if (Array.from(draft.current.shortBody).length >= 1000) { setError("短正文须少于1000字，建议约900字；完整正文不受此限制。"); return; }
    const count = Array.from(draft.current.summary).length;
    if (count && (count < 90 || count > 100)) { setError("\u6458\u8981\u987b\u4e3a90\uff5e100\u5b57"); return; }
    saving.current = true;
    try {
      // A debounce firing during an outstanding save must not strand later edits.
      while (dirty.current && identity.current === id) {
        const snapshot = { ...draft.current };
        const result = await studioRequest<ProjectData>(`/projects/${id}`, { method: "PATCH", body: JSON.stringify({ ...snapshot, expectedRevision: revision.current }) });
        if (identity.current !== id) return;
        revision.current = result.revision; setProject(result);
        if (snapshot.title === draft.current.title && snapshot.shortTitle === draft.current.shortTitle && snapshot.body === draft.current.body && snapshot.shortBody === draft.current.shortBody && snapshot.summary === draft.current.summary && JSON.stringify(snapshot.topics) === JSON.stringify(draft.current.topics)) dirty.current = false;
      }
      if (identity.current === id) { setNotice("已保存"); setError(""); }
    } catch (error) { if (identity.current === id) setError((error as Error).message); }
    finally { saving.current = false; }
  }
  useEffect(() => { if (!dirty.current) return; const timer = setTimeout(() => void save(), 1400); return () => clearTimeout(timer); }, [title, shortTitle, shortBody, summary, topics, body]);
  useEffect(() => { const leave = (event: BeforeUnloadEvent) => { if (dirty.current) { event.preventDefault(); event.returnValue = ""; } }; window.addEventListener("beforeunload", leave); return () => window.removeEventListener("beforeunload", leave); }, []);
  function resize(event: React.PointerEvent) { const target = event.currentTarget; target.setPointerCapture(event.pointerId); const move = (next: PointerEvent) => setWidth(Math.min(650, Math.max(320, (container.current?.getBoundingClientRect().right ?? innerWidth) - next.clientX))); const stop = () => { target.removeEventListener("pointermove", move as EventListener); target.removeEventListener("pointerup", stop); }; target.addEventListener("pointermove", move as EventListener); target.addEventListener("pointerup", stop, { once: true }); }
  async function generate(selection: GenerationSelection) {
    if (!project || deletingNow.current) throw new Error("作品暂不可生成。");
    await save();
    if (identity.current !== id || dirty.current || conflictNow.current || saving.current) throw new Error("请先保存并处理版本冲突，再开始生成。");
    await post(`/projects/${id}/generate`, { selection, expectedRevision: revision.current, idempotencyKey: crypto.randomUUID() });
    setSavedGeneration(selection.outputs); setGenerationOpen(false); setPanel("chat"); setNotice("已交给小墨，进度会自动保存。");
  }
  return <Shell><div ref={container} className="ds-workspace" data-panel={panel} style={{ "--chat-width": `${width}px` } as React.CSSProperties}><div className="ds-mobile-tabs"><button aria-pressed={panel === "work"} onClick={() => setPanel("work")}>作品</button><button aria-pressed={panel === "chat"} onClick={() => setPanel("chat")}>小墨</button></div><section className="ds-editor"><header><Link href="/projects">← 作品</Link><div className="ds-actions"><button onClick={() => setNewProjectOpen(true)}>新建作品</button><span className="ds-project-status ds-tag" role="status">{notice || (project ? ({ draft: "草稿", queued: "等待创作", running: "创作中", needs_review: "待审校", delivered: "已交付", failed: "未完成", interrupted: "已中断" } as Record<string, string>)[project.data.status] ?? "创作中" : "正在载入…")}</span><span className="ds-tag">{dirty.current ? "评分待更新" : qualityScore ? `${qualityScore.current === false ? "历史审校" : "审校"} ${qualityScore.total} 分${qualityScore.status === "passed" ? "" : " · 未通过"}` : "暂无评分"}</span><ExportAssetsButton projectId={id} disabled={!project || deleting}/><button className="ds-primary" disabled={!project || deleting || Boolean(conflict)} onClick={() => { setGenerationKinds(undefined); setGenerationOpen(true); }}>{project?.data.body ? "生成／重新生成" : "生成内容"}</button><button disabled={!project || deleting || saving.current || dirty.current} onClick={() => void removeProject()}>{deleting ? "正在删除…" : "删除作品"}</button><button disabled={!project || deleting || Boolean(conflict)} onClick={() => void save()}>保存</button></div></header><ProjectSeries series={series}/>{error && <p className="ds-error" role="alert">{error}</p>}{conflict && <section className="ds-card" aria-label="比较更新版本"><h3>作品有新的版本</h3><p>下方编辑区保留你的内容。比较后可以采用后台版本，或继续整理你的合并版本。</p><details><summary>查看后台版本 · {conflict.data.title}</summary><p style={{ whiteSpace: "pre-wrap" }}>{conflict.data.body}</p></details><div className="ds-actions"><button onClick={() => { setTitle(conflict.data.title); setShortTitle(conflict.data.shortTitle ?? ""); setShortBody(conflict.data.shortBody ?? ""); setSummary(conflict.data.summary ?? ""); setBody(conflict.data.body); setTopics((conflict.data.topics ?? []).join(" ")); draft.current = { title: conflict.data.title, shortTitle: conflict.data.shortTitle ?? "", shortBody: conflict.data.shortBody ?? "", summary: conflict.data.summary ?? "", topics: conflict.data.topics ?? [], body: conflict.data.body }; revision.current = conflict.revision; dirty.current = false; setProject(conflict); setConflict(undefined); setNotice("已采用后台版本"); setError(""); }}>采用后台版本</button><button onClick={() => { revision.current = conflict.revision; setProject(conflict); setConflict(undefined); setNotice("已保留你的编辑，确认合并后点击保存。"); setError(""); }}>保留我的编辑继续整理</button></div></section>}<div className="ds-tabs">{["创作内容", "文章", "渠道预览", "简报", "证据", "图文素材", "视频素材", "审校与交付", "阶段成果", "效果反馈", "作者表达"].map(name => <button aria-pressed={tab === name} key={name} onClick={() => setTab(name)}>{name}</button>)}</div>{tab === "阶段成果" ? <StageArtifacts ownerType="project" ownerId={id}/> : tab === "创作内容" ? <ContentCatalog projectId={id} revision={project?.revision ?? 0} title={title} shortTitle={shortTitle} shortBody={shortBody} summary={summary} body={body} topics={splitTopics(topics)} onGenerate={kind => { setGenerationKinds([kind]); setGenerationOpen(true); }} onEdit={() => setTab("文章")} onPreview={() => setTab("渠道预览")}/> : tab === "文章" ? <><div className="ds-field-heading"><label htmlFor="ds-article-title">标题</label><CopyContentButton text={title} label="复制标题" icon/></div><textarea id="ds-article-title" disabled={!project || deleting} className="ds-title" aria-label="文章标题" value={title} rows={2} onChange={event => { setTitle(event.target.value); draft.current.title = event.target.value; dirty.current = true; }}/><div className="ds-short-title"><div className="ds-field-heading"><label htmlFor="ds-short-title">短标题</label><CopyContentButton text={shortTitle} label="复制短标题" icon/></div><input id="ds-short-title" aria-label="短标题" value={shortTitle} maxLength={100} disabled={!project || deleting} placeholder="用于封面和分享" onChange={event => { setShortTitle(event.target.value); draft.current.shortTitle = event.target.value; dirty.current = true; }}/></div><div className="ds-short-title"><div className="ds-field-heading"><label htmlFor="ds-topics">话题</label><CopyContentButton text={topics} label="复制话题" icon/></div><input id="ds-topics" aria-label="发布话题" value={topics} disabled={!project || deleting} placeholder="#AI #DeepSeek" onChange={event => { setTopics(event.target.value); draft.current.topics = splitTopics(event.target.value); dirty.current = true; }}/><small>用空格或逗号分隔，最多10个，每个30字。</small></div><SummaryEditor value={summary} disabled={!project || deleting} onChange={value=>{setSummary(value);draft.current.summary=value;dirty.current=true;}}/><div className="ds-short-title"><div className="ds-field-heading"><label htmlFor="ds-short-body">短正文（小红书）</label><CopyContentButton text={shortBody} label="复制短正文" icon/></div><textarea id="ds-short-body" aria-label="短正文" value={shortBody} rows={12} disabled={!project || deleting} placeholder="约900字，少于1000字；小红书预览使用此内容" onChange={event => { setShortBody(event.target.value); draft.current.shortBody = event.target.value; dirty.current = true; }}/><small role={Array.from(shortBody).length >= 1000 ? "alert" : undefined}>{Array.from(shortBody).length} / 999 字（含标点、空格和换行），建议约900字</small></div><div className="ds-field-heading"><label htmlFor="ds-long-body">长正文</label><CopyContentButton text={body} label="复制长正文" icon/></div><textarea id="ds-long-body" disabled={!project || deleting} className="ds-body" aria-label="文章正文" value={body} placeholder="这里是你的作品。可以自己写，也可以让右侧的小墨开始。" onChange={event => { setBody(event.target.value); draft.current.body = event.target.value; dirty.current = true; }}/></> : tab === "渠道预览" ? <ChannelPreview projectId={id} revision={project?.revision ?? 0} title={title} shortTitle={shortTitle} shortBody={shortBody} body={body} topics={splitTopics(topics)}/> : tab === "效果反馈" ? <EditorialFeedback key={id} projectId={id} revision={project?.revision??0}/> : tab === "作者表达" ? <AuthorVoice/> : tab === "审校与交付" ? <QualityPanel key={id} projectId={id} revision={project?.revision ?? 0}/> : tab === "证据" ? <EvidencePanel projectId={id} revision={project?.revision ?? 0}/> : tab === "图文素材" ? <><AssetPanel key={id} projectId={id}/><details><summary>视觉设计说明</summary><SectionPanel sections={sections} kinds={["visual_spec"]}/></details></> : tab === "视频素材" ? <><AssetPanel key={`${id}:video`} projectId={id} video/><details><summary>口播、分镜与场景工程</summary><SectionPanel sections={sections} kinds={["video_script", "scene"]}/></details></> : <SectionPanel sections={sections} kinds={["creative_brief"]}/>}</section><aside className="ds-chat-panel"><div className="ds-resize" role="separator" aria-label="调整小墨侧栏宽度" aria-orientation="vertical" tabIndex={0} onPointerDown={resize} onKeyDown={event => { if (event.key === "ArrowLeft") setWidth(old => Math.min(650, old + 20)); if (event.key === "ArrowRight") setWidth(old => Math.max(320, old - 20)); }}/><Conversation key={id} ownerType="project" ownerId={id}/></aside></div>{newProjectOpen && <NewProjectDialog onClose={() => setNewProjectOpen(false)}/>}{generationOpen && <GenerationDialog projectId={id} savedOutputs={savedGeneration} initialOutputs={generationKinds} current={project?.data.channel} existing={Boolean(body)} onClose={() => setGenerationOpen(false)} onSubmit={generate}/>}</Shell>;
}
