"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronRight, FileText, Folder, MessageSquare, Plus, Save, X } from "lucide-react";
import { post, studioRequest } from "./api";
import Conversation from "./Conversation";
import type { Persona, SkillInfo, CapabilityArea } from "../../lib/studio/persona";

type Catalog = { profile: { revision: number; data: Persona }; skills: SkillInfo[]; tools: { name: string; description: string; area: CapabilityArea }[]; areas: { id: CapabilityArea; label: string }[]; skillsPath: string };
type FileValue = { name: string; path: string; content: string; hash: string | null };
type History = { id: string; updatedAt: string; skillName?: string; file?: string };
type Tree = { files: SkillInfo["files"]; selected: string; onSelect: (file: SkillInfo["files"][number]) => void; prefix?: string };
function FileTree({ files, selected, onSelect, prefix = "" }: Tree) {
  const children = [...new Set(files.filter(file => file.path.startsWith(prefix)).map(file => file.path.slice(prefix.length).split("/")[0]))].sort((a, b) => a.localeCompare(b));
  return <ul className="ds-skill-tree">{children.map(name => {
    const relative = prefix + name, file = files.find(file => file.path === relative);
    return <li key={relative}>{file ? <button type="button" aria-current={selected === relative ? "true" : undefined} onClick={() => onSelect(file)} title={`${relative} · ${file.bytes} 字节`}><FileText size={14}/><span>{name}</span>{!file.editable && <small>只读</small>}</button> : <details open={selected.startsWith(relative + "/")}><summary><Folder size={14}/>{name}</summary><FileTree files={files} selected={selected} onSelect={onSelect} prefix={relative + "/"}/></details>}</li>;
  })}</ul>;
}
function SkillDialog({ title, busy, onClose, returnFocus, children }: { title: string; busy: boolean; onClose: () => void; returnFocus: HTMLElement | null; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = returnFocus, overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden"; dialog.current?.showModal();
    return () => { document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus(); };
  }, []);
  return <dialog ref={dialog} className="ds-skill-modal" aria-label={title} aria-modal="true" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>{children}</dialog>;
}
export default function PersonaSettings() {
  const [catalog, setCatalog] = useState<Catalog>(), [profile, setProfile] = useState<Persona>(), [area, setArea] = useState<CapabilityArea>("common");
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [saving, setSaving] = useState(false), [loadingFile, setLoadingFile] = useState(false);
  const [skill, setSkill] = useState(""), [file, setFile] = useState<FileValue>(), [text, setText] = useState(""), [externalChange, setExternalChange] = useState(false);
  const [skillPanelOpen, setSkillPanelOpen] = useState(false);
  const [newSkill, setNewSkill] = useState(false), [newName, setNewName] = useState(""), [description, setDescription] = useState(""), [body, setBody] = useState("");
  const [resource, setResource] = useState(""), [run, setRun] = useState(""), [chatOpen, setChatOpen] = useState(false), [history, setHistory] = useState<History[]>([]);
  const requestSeq = useRef(0), mounted = useRef(true), fileState = useRef({ skill, file, text }), returnFocus = useRef<HTMLElement | null>(null);
  fileState.current = { skill, file, text };
  const dirty = Boolean(file && text !== file.content), profileDirty = Boolean(profile && catalog && JSON.stringify(profile) !== JSON.stringify(catalog.profile.data));
  const selectedSkill = catalog?.skills.find(item => item.name === skill);
  function updateQuery(values: Record<string, string>) { const params = new URLSearchParams(location.search); for (const [key, value] of Object.entries(values)) { if (value) params.set(key, value); else params.delete(key); } window.history.replaceState(null, "", `${location.pathname}?${params}`); }
  async function loadCatalog() { const next = await studioRequest<Catalog>("/assistant"); if (mounted.current) setCatalog(old => old ? { ...next, profile: old.profile } : next); return next; }
  async function openFile(name: string, path: string, force = false) {
    if (!force && fileState.current.file && fileState.current.text !== fileState.current.file.content && !window.confirm("当前文件有未保存内容，放弃这些修改并打开其他文件？")) return;
    if (!newSkill && !skillPanelOpen) returnFocus.current = document.activeElement as HTMLElement | null;
    const seq = ++requestSeq.current; setSkillPanelOpen(true); setMobilePane("content"); setNewSkill(false); if (name !== fileState.current.skill) { setSkill(name); setFile(undefined); setText(""); } setLoadingFile(true); setError("");
    try { const next = await studioRequest<FileValue>(`/assistant/skills/${encodeURIComponent(name)}?path=${encodeURIComponent(path)}`); if (!mounted.current || seq !== requestSeq.current) return; setSkill(name); setFile(next); setText(next.content); setExternalChange(false); updateQuery({ skill: name, file: path }); }
    catch (error) { if (seq === requestSeq.current) setError((error as Error).message); }
    finally { if (seq === requestSeq.current) setLoadingFile(false); }
  }
  useEffect(() => {
    mounted.current = true;
    const params = new URLSearchParams(location.search);
    void loadCatalog().then(next => { if (!mounted.current) return; setProfile(next.profile.data); const name = params.get("skill"); if (name && next.skills.some(item => item.name === name)) void openFile(name, params.get("file") || "SKILL.md", true); }).catch(error => setError(error.message));
    void studioRequest<{ items: History[] }>("/assistant/conversations").then(value => { if (mounted.current) { setHistory(value.items); const id = params.get("skillChat"); if (id && value.items.some(item => item.id === id)) { setRun(id); setChatOpen(true); } } }).catch(error => setError(error.message));
    return () => { mounted.current = false; requestSeq.current++; };
  }, []);
  useEffect(() => {
    if ((!chatOpen && !newSkill && !skillPanelOpen) || !run) return;
    let active = true, busy = false;
    const check = async () => {
      if (busy) return; busy = true;
      try {
        const next = await studioRequest<Catalog>("/assistant"); if (!active) return; setCatalog(old => old ? { ...next, profile: old.profile } : next);
        const state = fileState.current;
        if (state.file?.hash) {
          const remote = await studioRequest<FileValue>(`/assistant/skills/${encodeURIComponent(state.file.name)}?path=${encodeURIComponent(state.file.path)}`);
          if (!active || fileState.current.file?.name !== state.file.name || fileState.current.file?.path !== state.file.path) return;
          if (remote.hash !== state.file.hash) setExternalChange(true);
        }
      } catch (error) { if (active) setError((error as Error).message); } finally { busy = false; }
    };
    const timer = setInterval(() => void check(), 4000); return () => { active = false; clearInterval(timer); };
  }, [chatOpen, run, newSkill, skillPanelOpen]);
  useEffect(() => { const protect = (event: BeforeUnloadEvent) => { if (dirty || profileDirty || newSkill && Boolean(newName || description || body)) event.preventDefault(); }; window.addEventListener("beforeunload", protect); return () => window.removeEventListener("beforeunload", protect); }, [dirty, profileDirty, newSkill, newName, description, body]);
  async function action(work: () => Promise<void>) { if (saving) return; setSaving(true); setError(""); setNotice(""); try { await work(); } catch (error) { setError((error as Error).message); } finally { setSaving(false); } }
  function toggle(kind: "skills" | "tools", name: string, enabled: boolean) { setProfile(old => old ? { ...old, areas: { ...old.areas, [area]: { ...old.areas[area], [kind]: enabled ? [...new Set([...old.areas[area][kind], name])] : old.areas[area][kind].filter(value => value !== name) } } } : old); }
  async function startChat() {
    setMobilePane("assistant");
    if (run) { setChatOpen(true); updateQuery({ skillChat: run }); return; }
    await action(async () => { const next = await post<{ conversation: { ownerId: string } }>("/assistant/conversations", { ...(skill ? { name: skill, path: file?.hash ? file.path : "SKILL.md" } : {}) }); setRun(next.conversation.ownerId); setChatOpen(true); updateQuery({ skillChat: next.conversation.ownerId }); setHistory((await studioRequest<{ items: History[] }>("/assistant/conversations")).items); });
  }
  const modalOpen = newSkill || skillPanelOpen;
  const [mobilePane, setMobilePane] = useState("content");
  function closeSkillPanel() {
    if (saving) return;
    if ((dirty || newSkill && Boolean(newName || description || body)) && !window.confirm("有未保存的内容，放弃修改并关闭？")) return;
    ++requestSeq.current; setSkillPanelOpen(false); setNewSkill(false); setNewName(""); setDescription(""); setBody(""); setSkill(""); setFile(undefined); setText(""); setLoadingFile(false); setResource(""); setError(""); updateQuery({ skill: "", file: "" });
  }
  const createForm = <form className="ds-form ds-persona-create" onSubmit={event => { event.preventDefault(); void action(async () => { const created = await post<FileValue>("/assistant/skills", { name: newName, description, content: body || undefined }); await loadCatalog(); toggle("skills", created.name, true); setNewSkill(false); setNewName(""); setDescription(""); setBody(""); await openFile(created.name, "SKILL.md"); setNotice("技能已创建，并在当前区域勾选。保存人设后用于新会话。"); }); }}><h4>新建到 Home/skills</h4><label>技能目录名<input autoFocus required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={63} placeholder="my-creative-skill" value={newName} onChange={event => setNewName(event.target.value)}/></label><label>用途与适用时机<input required maxLength={1000} value={description} onChange={event => setDescription(event.target.value)}/></label><label>技能正文<textarea value={body} maxLength={60000} onChange={event => setBody(event.target.value)}/></label><button disabled={saving} className="ds-primary">创建技能</button></form>;
  const editor = selectedSkill ? <section className="ds-card ds-persona-editor" aria-label="技能文件编辑"><div className="ds-persona-heading"><div><h3>{skill}</h3><small className="ds-skill-location">{catalog?.skillsPath}/{skill}</small></div></div>
      <div className="ds-skill-browser"><nav aria-label="技能文件树"><FileTree files={selectedSkill!.files} selected={file?.path ?? ""} onSelect={item => { if (item.editable) void openFile(skill, item.path); else setNotice(`${item.path} · ${item.bytes} 字节，此资源以原文件保存，暂不支持在线编辑。`); }}/><form onSubmit={event => { event.preventDefault(); if (dirty && !window.confirm("放弃当前文件修改并新建资源？")) return; if (selectedSkill!.files.some(item => item.path === resource)) { setError("文件已存在，请从文件树打开。"); return; } ++requestSeq.current; setLoadingFile(false); setMobilePane("content"); setFile({ name: skill, path: resource, content: "", hash: null }); setText(""); setExternalChange(false); }}><label>新资源路径<input aria-label="新资源路径" placeholder="references/example.md" value={resource} onChange={event => setResource(event.target.value)}/></label><button type="submit" disabled={!resource.trim()}>新建文件</button></form></nav><div className="ds-skill-content">{loadingFile ? <p role="status">正在打开文件…</p> : file && <><div className="ds-persona-heading"><code>{file.path}</code><small>{dirty ? "未保存" : file.hash ? "已保存" : "新文件"}</small></div>{externalChange && <p role="status" className="ds-persona-conflict">文件已被更新，当前编辑内容仍保留。<button type="button" onClick={() => void openFile(file.name, file.path)}>载入最新文件</button></p>}<label className="ds-sr-only" htmlFor="skill-content">技能文件内容</label><textarea id="skill-content" spellCheck={false} value={text} onChange={event => setText(event.target.value)}/><div className="ds-persona-footer"><small>文本文件支持 UTF-8，单个文件不超过 1MB。修改保留版本记录。</small><button type="button" disabled={saving || (!dirty && file.hash !== null)} className="ds-primary" onClick={() => void action(async () => { const saved = await studioRequest<FileValue>(`/assistant/skills/${encodeURIComponent(file.name)}`, { method: "PUT", body: JSON.stringify({ path: file.path, content: text, expectedHash: file.hash }) }); setFile(saved); setText(saved.content); setExternalChange(false); await loadCatalog(); setNotice("技能文件已保存。新会话将加载新内容。"); })}><Save size={15}/> 保存文件</button></div></>}</div></div>
    </section> : null;
  const chatPanel = <aside className="ds-persona-chat" aria-label="小墨技能维护"><div className="ds-persona-heading"><h3>小墨</h3>{!modalOpen && <button type="button" aria-label="收起小墨" onClick={() => { setChatOpen(false); updateQuery({ skillChat: "" }); }}><X size={17}/></button>}</div><p className="ds-muted">可让小墨阅读、修改或新建技能。保存后需勾选所属能力并保存人设，供新会话使用。</p><div className="ds-persona-history"><label>维护记录<select aria-label="技能维护记录" value={run} onChange={event => { setRun(event.target.value); updateQuery({ skillChat: event.target.value }); }}>{history.map(item => <option key={item.id} value={item.id}>{item.skillName ?? "全部技能"} · {new Date(item.updatedAt).toLocaleString()}</option>)}</select></label><button type="button" disabled={saving} onClick={() => { void action(async () => { const next = await post<{ conversation: { ownerId: string } }>("/assistant/conversations", { ...(skill ? { name: skill, path: file?.hash ? file.path : "SKILL.md" } : {}) }); setRun(next.conversation.ownerId); updateQuery({ skillChat: next.conversation.ownerId }); setHistory((await studioRequest<{ items: History[] }>("/assistant/conversations")).items); }); }}>新对话</button></div>{run ? <Conversation key={run} ownerType="research" ownerId={run} initialText={skill ? `请阅读 ${skill} 的 ${file?.path ?? "SKILL.md"}，` : ""}/> : <div className="ds-skill-chat-empty"><MessageSquare size={28}/><h3>一起完善这个技能</h3><p>让小墨阅读文件、补充规则或调整表达，保存前会检查文件版本。</p><button type="button" disabled={saving} onClick={() => void startChat()}>开始技能对话</button></div>}</aside>;
  if (!catalog || !profile) return <div className="ds-card">{error ? <p role="alert" className="ds-error">{error}</p> : <p role="status">正在读取小墨的真实能力…</p>}</div>;
  return <div className={`ds-persona-layout ${chatOpen && !modalOpen ? "with-chat" : ""}`}><fieldset className="ds-persona-main" disabled={saving} inert={modalOpen} aria-hidden={modalOpen || undefined}>
    <div className="ds-persona-heading"><div><h2>小墨的人设</h2><p className="ds-muted">设定创作伙伴的工作方式，管理它真正使用的技能与工具。</p></div><button type="button" disabled={saving} onClick={() => void startChat()}><MessageSquare size={16}/> 让小墨改技能</button></div>
    {!modalOpen && error && <p role="alert" className="ds-error">{error}</p>}{!modalOpen && notice && <p role="status" className="ds-persona-notice">{notice}</p>}
    <section className="ds-card ds-form"><div className="ds-persona-heading"><label htmlFor="xiaomo-system">人设 · System Prompt</label><small>配置版本 {catalog.profile.revision}</small></div><textarea id="xiaomo-system" className="ds-persona-prompt" value={profile.systemPrompt} maxLength={30000} onChange={event => setProfile({ ...profile, systemPrompt: event.target.value })}/><small>人设与勾选项在新会话启动时生效。进行中的文章和研究保留原配置与技能快照；质量校验、数据范围与服务端权限约束始终有效。</small></section>
    <section className="ds-card"><div className="ds-persona-heading"><h3>能力区域</h3><button type="button" onClick={event => { returnFocus.current = event.currentTarget; setNewSkill(true); setMobilePane("content"); setError(""); setNotice(""); }}><Plus size={15}/> 新建技能</button></div><p className="ds-muted">每项任务同时使用通用能力和相关工作区域。技能可在多个区域启用；工具仍受任务本身的权限范围约束。</p>
      <div className="ds-persona-areas" role="tablist" aria-label="小墨能力区域">{catalog.areas.map(item => <button type="button" role="tab" aria-selected={area === item.id} key={item.id} onClick={() => setArea(item.id)}>{item.label}<small>{profile.areas[item.id].skills.length} 技能 · {profile.areas[item.id].tools.length} 工具</small></button>)}</div>

      <div className="ds-persona-capabilities" role="tabpanel" aria-label={catalog.areas.find(item => item.id === area)?.label}><div><h4>技能 <small>{profile.areas[area].skills.length} 已启用</small></h4>{catalog.skills.map(item => <div key={item.name} className={`ds-persona-capability ${profile.areas[area].skills.includes(item.name) ? "enabled" : ""}`}><label><input type="checkbox" aria-label={`启用技能 ${item.name}`} checked={profile.areas[area].skills.includes(item.name)} disabled={Boolean(item.error) && !profile.areas[area].skills.includes(item.name)} onChange={event => toggle("skills", item.name, event.target.checked)}/><span><strong>{item.name}</strong><small>{item.error ?? item.description}</small></span></label><button type="button" title={`查看 ${item.name}`} aria-label={`查看技能 ${item.name}`} onClick={() => void openFile(item.name, "SKILL.md")}><ChevronRight size={17}/></button></div>)}</div><div><h4>工具 <small>{profile.areas[area].tools.length} 已启用</small></h4>{catalog.tools.filter(item => item.area === area || profile.areas[area].tools.includes(item.name)).map(item => <label key={item.name} className="ds-persona-tool"><input type="checkbox" aria-label={`启用工具 ${item.name}`} checked={profile.areas[area].tools.includes(item.name)} onChange={event => toggle("tools", item.name, event.target.checked)}/><span><strong>{item.name}</strong><small>{item.description}</small></span></label>)}</div></div>
      <div className="ds-persona-footer"><small>{profileDirty ? "人设与勾选项尚未保存" : "当前配置已同步"}</small><button className="ds-primary" type="button" disabled={saving || !profileDirty} onClick={() => void action(async () => { const saved = await studioRequest<Catalog["profile"]>("/assistant", { method: "PUT", body: JSON.stringify({ value: profile, expectedRevision: catalog.profile.revision }) }); setCatalog(old => old ? { ...old, profile: saved } : old); setProfile(saved.data); setNotice("人设与能力已保存，将用于新会话。"); })}><Save size={15}/> 保存人设与能力</button></div>
    </section>
    <small className="ds-skill-location">技能统一保存在 {catalog.skillsPath}，随 Home 完整备份迁移。</small>
  </fieldset>{!modalOpen && chatOpen && chatPanel}
    {modalOpen && <SkillDialog title={newSkill ? "新建技能" : "技能文件编辑"} busy={saving} onClose={closeSkillPanel} returnFocus={returnFocus.current}>
      <header className="ds-skill-modal-header"><div><small>小墨 · 技能工作区</small><h2>{newSkill ? "新建技能" : skill}</h2></div><div className="ds-actions">{!newSkill && <button type="button" disabled={saving} onClick={() => void startChat()}><MessageSquare size={16}/> 让小墨改技能</button>}<button type="button" disabled={saving} aria-label={newSkill ? "关闭新建技能" : "关闭技能文件"} onClick={closeSkillPanel}><X size={20}/><span>关闭</span></button></div></header>
      <nav className="ds-skill-mobile-tabs" aria-label="技能工作区面板">{[["files", "文件目录"], ["content", "内容编辑"], ["assistant", "小墨"]].map(([value, label]) => <button type="button" key={value} aria-pressed={mobilePane === value} onClick={() => setMobilePane(value)}>{label}</button>)}</nav>
      <div className="ds-skill-modal-body" data-pane={mobilePane}><fieldset className="ds-skill-modal-main" disabled={saving}>
        {error && <p role="alert" className="ds-error">{error}</p>}{notice && <p role="status" className="ds-persona-notice">{notice}</p>}
        {newSkill ? <section className="ds-skill-browser ds-skill-create-browser"><nav aria-label="技能文件树"><small>新技能</small><ul className="ds-skill-tree"><li><span className="ds-skill-new-entry"><FileText size={14}/> SKILL.md</span></li></ul><p className="ds-muted">创建后可添加更多资源文件。</p></nav><div className="ds-skill-content">{createForm}</div></section> : selectedSkill ? editor : <p role="status">正在读取技能…</p>}
      </fieldset>{chatPanel}</div>
    </SkillDialog>}</div>;
}
