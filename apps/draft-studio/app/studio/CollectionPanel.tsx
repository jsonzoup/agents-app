"use client";
import { useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { post, studioRequest } from "./api";
import type { CollectionSettings, CollectionProgress } from "../../lib/studio/collection";
import type { RecordEntry, StudioJob } from "../../lib/studio/repository";

type SettingsRecord = RecordEntry<CollectionSettings & { nextAt: string; lastAt?: string; lastJobId?: string; title: string }>;
type Status = { settings: SettingsRecord; jobs: RecordEntry<StudioJob>[] };
type Feed = { id: string; data: { title: string; enabled: boolean; status: string } };
const activeStates = ["queued", "running", "waiting", "cancelling"];
const stateNames: Record<string, string> = { queued: "排队中", running: "采集中", waiting: "等待中", cancelling: "正在停止", succeeded: "已结束", failed: "失败", cancelled: "已停止", interrupted: "已中断", pending: "等待处理", discovering: "发现文章", reading: "读取正文", completed: "已处理", skipped: "已跳过", archived: "已归档", duplicate: "已收录" };
export default function CollectionPanel({ onCollected }: { onCollected?: () => void }) {
  const [status, setStatus] = useState<Status>(), [feeds, setFeeds] = useState<Feed[]>([]), [draft, setDraft] = useState<CollectionSettings>();
  const [editing, setEditing] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [editRevision, setEditRevision] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  useEffect(() => {
    let active = true, signature = "";
    const refresh = async () => {
      try {
        const value = await studioRequest<Status>("/collection");
        if (!active) return;
        setStatus(value);
        const next = JSON.stringify(value.jobs.map(job => [job.id, job.revision]));
        if (signature && next !== signature) onCollected?.();
        signature = next;
      } catch (error) { if (active) setError((error as Error).message); }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 3000);
    return () => { active = false; clearInterval(timer); };
  }, [onCollected]);
  const activeJob = status?.jobs.find(job => activeStates.includes(job.data.state));
  const latest = activeJob ?? status?.jobs[0];
  const progress = latest?.data.checkpoint as CollectionProgress | undefined;
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(""); setNotice(""); try { await action(); setStatus(await studioRequest("/collection")); } catch (error) { setError((error as Error).message); } finally { setBusy(false); } };
  const edit = () => void run(async () => {
    const current = await studioRequest<Status>("/collection"); setStatus(current);
    const { title: _title, nextAt: _next, lastAt: _last, lastJobId: _job, ...value } = current.settings.data;
    setDraft(value); setEditRevision(current.settings.revision); setFeeds((await studioRequest<{ items: Feed[] }>("/source-feeds?limit=100")).items); setEditing(true);
  });
  return <section className="ds-card ds-collection-panel" aria-label="知识库自动采集">
    <h3><button className="ds-collection-toggle" type="button" aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(value => !value)}><span>自动采集</span><small>{activeJob ? `${stateNames[activeJob.data.state]} · 新增 ${progress?.archived ?? 0} 篇` : status ? status.settings.data.enabled ? "自动采集已开启" : "自动采集未开启" : "正在读取…"}</small><ChevronDown size={18} aria-hidden="true"/></button></h3>
    <div id={contentId} hidden={!expanded}>
    <div className="ds-heading"><p className="ds-muted">按各站已验证规则抓取公开正文，去重归档。<a href="/knowledge?view=sources">管理知识源与抓取规则 ↗</a></p><div className="ds-actions"><button disabled={busy || !status} onClick={edit}>采集设置</button><button className="ds-primary" disabled={busy || Boolean(activeJob) || !status} onClick={() => void run(async () => { await post("/collection/run", { idempotencyKey: crypto.randomUUID() }); setNotice("已开始采集，离开页面后仍继续执行。"); })}>立即抓取</button>{activeJob && <button disabled={busy || activeJob.data.state === "cancelling"} onClick={() => void run(async () => { await post(`/jobs/${activeJob.id}/cancel`, {}); })}>停止抓取</button>}</div></div>
    {status && <p className="ds-muted">{status.settings.data.enabled ? <>自动采集已开启 · 下次 {new Date(status.settings.data.nextAt).toLocaleString("zh-CN")}</> : "自动采集未开启，可设置时间或立即执行"} · 每站最多 {status.settings.data.perSource} 篇 · 每轮最多 {status.settings.data.totalLimit} 次正文读取</p>}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert" className="ds-error">{error}</p>}
    {editing && draft && status && <form className="ds-collection-settings" onSubmit={event => { event.preventDefault(); void run(async () => { await studioRequest("/collection", { method: "PUT", body: JSON.stringify({ value: draft, expectedRevision: editRevision }) }); setEditing(false); setNotice("采集规则已保存，正在进行的任务继续使用启动时的规则。"); }); }}>
      <label><input type="checkbox" checked={draft.enabled} onChange={event => setDraft({ ...draft, enabled: event.target.checked })}/> 开启自动采集</label>
      <div className="ds-collection-fields"><label>执行方式<select value={draft.mode} onChange={event => {
        const { mode: _mode, ...rest } = draft;
        const { times: _times, timeZone: _zone, intervalHours: _hours, ...common } = rest as typeof rest & { times?: string[]; timeZone?: string; intervalHours?: number };
        setDraft(event.target.value === "daily" ? { ...common, mode: "daily", times: ["08:00"], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } : { ...common, mode: "interval", intervalHours: 24 });
      }}><option value="daily">每天指定时间</option><option value="interval">按时间间隔</option></select></label>
      {draft.mode === "daily" ? <><label>每天执行时间（可多个）<input required aria-label="每天采集时间" value={draft.times.join(", ")} onChange={event => setDraft({ ...draft, times: event.target.value.split(/[,，]/).map(value => value.trim()) })} placeholder="08:00, 18:30"/></label><label>时区<input required value={draft.timeZone} onChange={event => setDraft({ ...draft, timeZone: event.target.value })}/></label></> : <label>间隔（小时）<input required type="number" min="1" max="8760" value={draft.intervalHours} onChange={event => setDraft({ ...draft, intervalHours: Number(event.target.value) })}/></label>}
      <label>默认每站上限<input required type="number" min="1" max="50" value={draft.perSource} onChange={event => setDraft({ ...draft, perSource: Number(event.target.value) })}/></label><label>每轮正文读取上限<input required type="number" min="1" max="200" value={draft.totalLimit} onChange={event => setDraft({ ...draft, totalLimit: Number(event.target.value) })}/></label><label>已收录文章复查间隔（天）<input required type="number" min="1" max="365" value={draft.refreshDays} onChange={event => setDraft({ ...draft, refreshDays: Number(event.target.value) })}/></label></div>
      <label><input type="checkbox" checked={!draft.sourceIds.length} onChange={event => {
        const selected = event.target.checked ? [] : feeds.filter(feed => feed.data.enabled).map(feed => feed.id);
        if (!event.target.checked && !selected.length) { setError("当前没有已启用知识源，请先在知识源设置中验证并启用。"); return; }
        setDraft({ ...draft, sourceIds: selected });
      }}/> 所有已启用知识源（自动包含以后启用的知识源）</label>
      <details><summary>选择参与知识源与各站上限</summary><div className="ds-collection-feed-list">{feeds.map(feed => <div key={feed.id}><label><input type="checkbox" checked={!draft.sourceIds.length || draft.sourceIds.includes(feed.id)} onChange={event => {
        const selected = draft.sourceIds.length ? draft.sourceIds : feeds.map(item => item.id);
        const next = event.target.checked ? [...selected, feed.id] : selected.filter(id => id !== feed.id);
        if (!next.length) { setError("至少选择一个知识源，或使用所有已启用知识源。"); return; }
        setDraft({ ...draft, sourceIds: [...new Set(next)] });
      }}/>{feed.data.title}{!feed.data.enabled && <small> · 未启用，执行时跳过</small>}</label><input aria-label={`${feed.data.title} 每次上限`} type="number" min="1" max="50" placeholder={String(draft.perSource)} value={draft.sourceLimits[feed.id] ?? ""} onChange={event => { const next = { ...draft.sourceLimits }; if (event.target.value) next[feed.id] = Number(event.target.value); else delete next[feed.id]; setDraft({ ...draft, sourceLimits: next }); }}/></div>)}</div></details>
      <p className="ds-muted">按来源提供的新到旧顺序读取；失败也计入预算。法律条款、关于我们、摘要和付费预览不会归档。</p><div className="ds-actions"><button className="ds-primary" disabled={busy}>保存采集设置</button><button type="button" onClick={() => setEditing(false)}>取消</button></div>
    </form>}
    {latest && <div className="ds-collection-progress" aria-live="polite"><p><strong>{stateNames[latest.data.state] ?? latest.data.state}</strong> · {new Date(latest.createdAt).toLocaleString("zh-CN")} · 已处理 {progress?.sources.filter(source => ["completed", "failed", "skipped"].includes(source.status)).length ?? 0}/{progress?.sources.length ?? 0} 个知识源 · 新增 {progress?.archived ?? 0} 篇 · 重复 {progress?.duplicates ?? 0} 篇 · 失败 {progress?.failed ?? 0} 篇</p>{progress && <progress aria-label="知识源采集进度" max={Math.max(1, progress.sources.length)} value={progress.sources.filter(source => ["completed", "failed", "skipped"].includes(source.status)).length}/>}{latest.data.error && <p className="ds-error">{latest.data.error}</p>}
      <div className="ds-collection-source-progress">{progress?.sources.map(source => <details key={source.id} open={["discovering", "reading"].includes(source.status)}><summary><strong>{source.title}</strong><span>{stateNames[source.status]} · 发现 {source.discovered} · 处理 {source.articles.length}</span></summary>{source.reason && <p>{source.reason}</p>}{source.currentUrl && <p>正在读取：{source.currentUrl}</p>}{source.articles.map(article => <p key={article.url}><span>{stateNames[article.status]}</span> · <a href={article.url} target="_blank" rel="noreferrer">{article.title || article.url}</a>{article.reason && <small> · {article.reason}</small>}</p>)}</details>)}</div>
    </div>}
    {Boolean(status && status.jobs.length > 1) && <details><summary>最近采集记录</summary>{status?.jobs.slice(1).map(job => { const value = job.data.checkpoint as CollectionProgress | undefined; return <p key={job.id}>{new Date(job.createdAt).toLocaleString("zh-CN")} · {stateNames[job.data.state]} · 新增 {value?.archived ?? 0} · 重复 {value?.duplicates ?? 0} · 失败 {value?.failed ?? 0}</p>; })}</details>}
    </div>
  </section>;
}
