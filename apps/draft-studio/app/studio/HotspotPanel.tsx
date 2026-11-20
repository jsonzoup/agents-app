"use client";
import { useEffect, useState } from "react";
import { studioRequest, post } from "./api";
import HotspotWorkDrawer from "./HotspotWorkDrawer";
import { MessageSquare } from "lucide-react";
import DocumentReader from "./DocumentReader";
import type { HotspotSettings, HotTopic } from "../../lib/studio/hotspots";
import type { RecordEntry } from "../../lib/studio/repository";

type Article = RecordEntry<{ topicId: string; title: string; url: string; useful: boolean; reason: string; quote: string; duplicate: boolean; documentId?: string; documentVersion?: number }>;
type Run = { run: RecordEntry<{ status: string; summary?: string }>; research?: RecordEntry<{ status: string; summary?: string; finishedAt?: string }>; topics: HotTopic[]; articles: Article[]; board?: RecordEntry<{ errors: { board: string; reason: string }[]; scope: string }> };
type Status = { settings: RecordEntry<HotspotSettings>; runs: Run[]; contributions: { host: string; count: number }[] };
const time = (value: string) => new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
function SniffTimes({ times, timeZone, busy, save }: { times: string[]; timeZone: string; busy: boolean; save: (times: string[]) => Promise<void> }) {
  const [draft, setDraft] = useState(times);
  const valid = draft.every(value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value));
  const duplicate = new Set(draft).size !== draft.length;
  const changed = JSON.stringify(draft) !== JSON.stringify(times);
  return <form onSubmit={event => { event.preventDefault(); if (valid && !duplicate && changed && !busy) void save(draft); }}>
    <fieldset className="ds-schedule-times" disabled={busy}>
      <legend>每天嗅探时间（{timeZone}）</legend>
      <div className="ds-schedule-time-list">{draft.map((value, index) => <div className="ds-schedule-time" key={index}>
        <label>时间 {index + 1}<input aria-label={`嗅探时间 ${index + 1}`} type="time" required value={value} onChange={event => setDraft(draft.map((old, i) => i === index ? event.target.value : old))}/></label>
        <button type="button" aria-label={`删除嗅探时间 ${index + 1}`} disabled={draft.length === 1} onClick={() => setDraft(draft.filter((_, i) => i !== index))}>删除</button>
      </div>)}</div>
      {duplicate && <p role="alert" className="ds-error">时间点不能重复，请修改或删除重复项。</p>}
      <div className="ds-actions">
        <button type="button" disabled={draft.length >= 24} onClick={() => { const candidate = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`).find(value => !draft.includes(value)); if (candidate) setDraft([...draft, candidate]); }}>添加时间点</button>
        <button className="ds-primary" type="submit" disabled={!changed || !valid || duplicate}>保存时间</button>
        <button type="button" disabled={!changed} onClick={() => setDraft(times)}>取消修改</button>
      </div>
      <small className="ds-muted">每天可设置 1—24 个时间点，保存后生效。已有嗅探仍在执行时不会重复启动。</small>
    </fieldset>
  </form>;
}
export default function HotspotPanel({ embedded = false }: { embedded?: boolean }) {
  const [status, setStatus] = useState<Status>(), [selected, setSelected] = useState(""), [chat, setChat] = useState(false), [workOpen, setWorkOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [document, setDocument] = useState<{ id: string; version: number }>();
  useEffect(() => {
    const sync = () => { const params = new URLSearchParams(location.search), runId = params.get("runId") ?? "", panel = params.get("panel"); setSelected(runId); setChat(Boolean(runId) && panel !== "history" && panel !== "closed"); setWorkOpen(panel === "history" || Boolean(runId) && panel !== "closed"); };
    sync(); window.addEventListener("popstate", sync); return () => window.removeEventListener("popstate", sync);
  }, []);
  useEffect(() => {
    let active = true;
    const load = () => studioRequest<Status>(`/hotspots?runId=${encodeURIComponent(selected)}`).then(value => { if (active && value.settings && value.runs) { setStatus(value); setError(""); } }).catch(e => { if (active) setError(e.message); });
    void load(); const timer = setInterval(() => void load(), 5000); return () => { active = false; clearInterval(timer); };
  }, [selected]);
  const act = async (action: () => Promise<void>) => { setBusy(true); setError(""); try { await action(); setStatus(await studioRequest(`/hotspots?runId=${encodeURIComponent(new URLSearchParams(location.search).get("runId") ?? "")}`)); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  const current = selected ? status?.runs.find(run => run.run.id === selected) : status?.runs[0];
  const navigate = (id: string, panel: "history" | "xiaomo" | "closed") => { if (embedded) return; const p = new URLSearchParams(location.search); p.set("view", "hotspots"); if (id) p.set("runId", id); else p.delete("runId"); p.set("panel", panel); history.replaceState(null, "", `/knowledge?${p}`); };
  const pick = (id: string) => { setSelected(id); setChat(true); setWorkOpen(true); navigate(id, "xiaomo"); };
  const save = (changes: Partial<HotspotSettings>) => act(async () => { if (!status) return; const { enabled, times, promotionThreshold, direction, mode, intervalHours, timeZone } = status.settings.data; await studioRequest("/hotspots", { method: "PUT", body: JSON.stringify({ value: { enabled, times, mode: mode ?? "daily", intervalHours, timeZone: timeZone ?? "Asia/Shanghai", promotionThreshold, ...(direction ? { direction } : {}), ...changes }, expectedRevision: status.settings.revision }) }); });
  return <section aria-label="热点嗅探"><div className="ds-heading"><div><h2>热点嗅探</h2><p className="ds-muted">{status ? status.settings.data.mode === "interval" ? `每 ${status.settings.data.intervalHours} 小时` : `每天 ${(status.settings.data.times ?? []).join(" / ")}（${status.settings.data.timeZone || "Asia/Shanghai"}）` : "正在读取嗅探时间…"} · AI 热点 Top 5 · 每题最多 3 篇有用全文</p></div><div className="ds-actions"><button onClick={() => { setWorkOpen(true); setChat(false); navigate(selected, "history"); }} aria-haspopup="dialog"><MessageSquare size={16}/>查看小墨的工作</button><button className="ds-primary" disabled={busy || !status || status.runs.some(r => !r.research?.data.finishedAt && ["queued", "running"].includes(r.research?.data.status ?? ""))} onClick={() => void act(async () => { const target = await post<{ run: { id: string } }>("/hotspots/run", { idempotencyKey: crypto.randomUUID() }); pick(target.run.id); })}>立即嗅探</button></div></div>
    {error && <p role="alert" className="ds-error">{error}</p>}
    {status && <div className="ds-card"><label><input type="checkbox" checked={status.settings.data.enabled} disabled={busy} onChange={event => void save({ enabled: event.target.checked })}/> 开启自动热点嗅探</label><p className="ds-muted">{status.settings.data.enabled ? `下次 ${time(status.settings.data.nextAt)}` : "已暂停"} · 网站累计 {status.settings.data.promotionThreshold} 篇独立有效资料后，自动加入知识源候选并由小墨识别规则，通过后启用。</p><label>知识源贡献门槛 <input aria-label="知识源贡献门槛" type="number" min="3" max="100" defaultValue={status.settings.data.promotionThreshold} key={status.settings.revision} onBlur={e => { const n = Number(e.target.value); if (n !== status.settings.data.promotionThreshold && n >= 3 && n <= 100) void save({ promotionThreshold: n }); }}/></label></div>}
    {status && status.settings.data.mode !== "interval" && <SniffTimes key={JSON.stringify(status.settings.data.times)} times={status.settings.data.times ?? []} timeZone={status.settings.data.timeZone || "Asia/Shanghai"} busy={busy} save={times => save({ times })}/>}
    <div className="ds-hotspot-overview"><section className="ds-hotspot-summary" aria-labelledby="hotspot-summary-heading"><div className="ds-heading"><h3 id="hotspot-summary-heading">本轮结果与缺口</h3>{current && <small className="ds-muted">{time(current.run.createdAt)}</small>}</div>{current ? <><p className="ds-muted">{current.research?.data.finishedAt ? "本轮已结束" : "本轮尚未收尾"} · {current.topics.length} 个热点 · 已收录 {current.articles.filter(a => a.data.useful).length} 篇 · 未收录 {current.articles.filter(a => !a.data.useful).length} 篇</p><p className="ds-hotspot-summary-text">{current.research?.data.summary || current.run.data.summary || "本轮尚未保存总结，可在嗅探记录中查看当前进展。"}</p></> : <p className="ds-muted">{selected ? "正在定位所选嗅探；如记录已不存在，可从工作记录选择其他轮次。" : "开始嗅探后，这里会显示结果与仍需核实的信息。"}</p>}</section>
      <section className="ds-hotspot-contributions" aria-labelledby="hotspot-contribution-heading"><h3 id="hotspot-contribution-heading">网站知识贡献</h3><p className="ds-muted">累计独立有效资料 · 达到 {status?.settings.data.promotionThreshold ?? "—"} 篇后识别为知识源候选</p><div className="ds-hotspot-contribution-rows">{status?.contributions.map(item => <div key={item.host}><span>{item.host}</span><strong>{item.count} <small>篇</small></strong><progress aria-label={`${item.host} 的知识贡献`} max={Math.max(status.settings.data.promotionThreshold, item.count)} value={item.count}/></div>)}</div>{!status?.contributions.length && <p className="ds-muted">暂未收录独立有效资料，重复和未收录文章不计入贡献。</p>}</section></div>
    <div className="ds-hotspot-results">
      {!current && !selected && <p className="ds-empty">还没有嗅探记录，可以立即执行一次。</p>}
      {current && <>
        {current.board && <p className="ds-muted">{current.board.data.scope}</p>}{current.board?.data.errors.map(e => <p className="ds-muted" key={e.board}>{e.board}：{e.reason}</p>)}
        {current.topics.map((topic, index) => <article className="ds-card" key={topic.id}><small>TOP {index + 1} · {topic.keywords.join(" / ")}</small><h3>{topic.title}</h3><p>{topic.reason}</p>{current.articles.filter(a => a.data.topicId === topic.id).map(({ id, data: a }) => <div className="ds-hotspot-article" key={id}><strong>{a.useful ? a.duplicate ? "已收录·复用" : "已入库" : "未收录"}</strong> · <a href={a.url} target="_blank" rel="noreferrer">{a.title}</a><p className="ds-muted">{a.reason}</p>{a.documentId && <button onClick={() => setDocument({ id: a.documentId!, version: a.documentVersion! })}>阅读归档全文</button>}</div>)}</article>)}
      </>}
    </div>
    {workOpen && <HotspotWorkDrawer selected={selected} chat={chat} onSelect={pick} onClose={() => { setWorkOpen(false); setChat(false); navigate(selected, "closed"); }}/>}
    {document && <DocumentReader id={document.id} latest={document.version} onClose={() => setDocument(undefined)}/>}
  </section>;
}
