"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { studioRequest, post } from "./api";
type Schedule = { id: string; revision: number; data: { type?: "topic" | "knowledge"; enabled: boolean; question: string; mode?: "interval" | "daily"; intervalHours?: number; times?: string[]; timeZone?: string; nextAt: string; lastRunId?: string; budget: { topics: number } } };
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
export default function ResearchSchedule({ onRun }: { onRun?: (id: string) => void }) {
  const [items, setItems] = useState<Schedule[]>([]), [error, setError] = useState(""), [adding, setAdding] = useState(false);
  const load = async () => { const list = await studioRequest<{ items: Schedule[] }>("/research-schedules?limit=100"); setItems(list.items); };
  useEffect(() => { void load().catch(error => setError(error.message)); }, []);
  return <section><div className="ds-heading"><div><h2>持续探索</h2><p className="ds-muted">默认选题池任务关注 AI 全局变化，也可以新增独立方向。关闭停止后续轮次，已有研究继续保留。</p></div><button onClick={() => setAdding(true)}>新增研究方向</button></div>
    {error && <p role="alert" className="ds-error">{error}</p>}
    {items.map(item => <ScheduleCard key={`${item.id}:${item.revision}`} current={item} onSaved={load} onRun={onRun}/>)}
    {adding && <ScheduleCard onRun={onRun} onSaved={async () => { setAdding(false); await load(); }} onClose={() => setAdding(false)}/>}
  </section>;
}
function ScheduleCard({ current, onSaved, onClose, onRun }: { current?: Schedule; onSaved: () => Promise<void>; onClose?: () => void; onRun?: (id: string) => void }) {
  const [type, setType] = useState<"topic" | "knowledge">(current?.data.type ?? "topic");
  const [question, setQuestion] = useState(current?.data.question ?? ""), [hours, setHours] = useState(current?.data.intervalHours ?? 24), [topics, setTopics] = useState(current?.data.budget?.topics ?? 6), [enabled, setEnabled] = useState(current?.data.enabled ?? true), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [id] = useState(() => current?.id ?? crypto.randomUUID()), router = useRouter();
  const [mode, setMode] = useState<"interval" | "daily">(current ? current.data.mode ?? "interval" : "daily");
  const [times, setTimes] = useState(current?.data.times ?? ["09:00"]), [timeZone, setTimeZone] = useState(current?.data.timeZone ?? localZone());
  async function save(nextEnabled = enabled) {
    return studioRequest<Schedule>(`/research-schedules/${id}`, { method: "PUT", body: JSON.stringify({ expectedRevision: current?.revision ?? 0, value: { type, enabled: nextEnabled, question, ...(mode === "daily" ? { mode, times, timeZone } : { mode, intervalHours: hours }), budget: { documents: 60, questions: 8, searchesPerQuestion: 6, readsPerQuestion: 8, concurrency: 2, supplementalReserve: 12, ...current?.data.budget, topics } } }) });
  }
  async function act(action: () => Promise<void>) { setBusy(true); setError(""); try { await action(); } catch (error) { setError((error as Error).message); } finally { setBusy(false); } }
  return <details className="ds-card" open={!current}><summary>{id === "default" ? "默认选题池 · AI 全局探索" : current?.data.question.slice(0, 50) || "新增研究方向"} · {type === "knowledge" ? "知识条目" : "选题"} · {enabled ? "已开启" : "已关闭"} · {mode === "daily" ? `每天 ${times.filter(Boolean).join("、")}（${timeZone}）` : `每 ${hours} 小时`}</summary>
    <form className="ds-form" style={{ marginTop: 16 }} onSubmit={event => { event.preventDefault(); void act(async () => { await save(); await onSaved(); }); }}>
      <label>研究类型<select value={type} disabled={id === "default"} onChange={event => setType(event.target.value as "topic" | "knowledge")}><option value="topic">选题研究</option><option value="knowledge">知识条目研究</option></select></label><label>{type === "knowledge" ? "要研究和补全的实体名称" : "研究方向（可选）"}<textarea rows={3} value={question} onChange={event => setQuestion(event.target.value)} maxLength={type === "knowledge" ? 200 : 4000} placeholder="留空沿用默认选题池：基于公开知识源探索 AI 变化，筛选普通人能理解、有价值、有共鸣的选题。"/></label>
      <div className="ds-actions"><label>执行方式<select value={mode} onChange={event => setMode(event.target.value as "interval" | "daily")}><option value="daily">每天固定时间</option><option value="interval">按时间间隔</option></select></label>
        {mode === "interval" && <label>间隔（小时）<input type="number" min={1} max={8760} required value={hours} onChange={event => setHours(Number(event.target.value))}/></label>}
        {type === "topic" && <label>每轮选题上限<input type="number" min={1} max={60} required value={topics} onChange={event => setTopics(Number(event.target.value))}/></label>}</div>
      {mode === "daily" && <fieldset className="ds-schedule-times"><legend>每天执行时间</legend><div className="ds-schedule-time-list">{times.map((time, index) => <div className="ds-schedule-time" key={index}><label>时间 {index + 1}<input type="time" step={60} required value={time} onChange={event => setTimes(old => old.map((value, i) => i === index ? event.target.value : value))}/></label><button type="button" aria-label={`删除时间 ${index + 1}`} disabled={times.length === 1} onClick={() => setTimes(old => old.filter((_, i) => i !== index))}>删除</button></div>)}</div><button type="button" disabled={times.length >= 24} onClick={() => setTimes(old => [...old, ""])}>添加时间点</button><label>执行时区<input value={timeZone} required maxLength={100} list={`zones-${id}`} onChange={event => setTimeZone(event.target.value)} placeholder="Asia/Shanghai"/><datalist id={`zones-${id}`}>{[...new Set([localZone(), "Asia/Shanghai", "Asia/Hong_Kong", "Asia/Tokyo", "America/New_York", "America/Los_Angeles", "Europe/London", "UTC"])].map(zone => <option key={zone} value={zone}/>)}</datalist></label><small>按此时区每天执行，可设置多个时间点；重复时间自动合并。夏令时跳过不存在的时间，重复时刻只执行一次。</small></fieldset>}
      <label><span><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)}/> 自动持续探索</span></label>
      <small>{type === "topic" ? `最多 ${topics} 个合格选题，不凑数量。每轮最多阅读 60 篇正文、探索 8 个问题。` : "每轮研究指定实体的简介和关联证据，不生成选题。"}服务运行时调度，约每 30 秒检查一次；停机错过的时间合并为一次，上一轮仍在运行时不会重复启动。研究可能产生模型和搜索费用。</small>
      {current?.data.enabled && <small>已保存计划的下次探索：{new Date(current.data.nextAt).toLocaleString("zh-CN", { timeZone: current.data.timeZone ?? localZone() })}（{current.data.timeZone ?? localZone()}）</small>}
      {current?.data.lastRunId && <button type="button" onClick={() => onRun ? onRun(current.data.lastRunId!) : router.push(`/studio`)}>查看最近一轮研究</button>}
      {error && <p role="alert" className="ds-error">{error}</p>}
      <div className="ds-actions"><button className="ds-primary" disabled={busy || (type === "knowledge" && !question.trim())}>{busy ? "正在处理…" : "保存方向"}</button>
        {current && <button type="button" disabled={busy} onClick={() => void act(async () => { await save(!current.data.enabled); await onSaved(); })}>{current.data.enabled ? "关闭自动探索" : "开启自动探索"}</button>}
        {current && <button type="button" disabled={busy} onClick={() => void act(async () => { const result = await post<{ run: { id: string } }>(`/research-schedules/${id}/run`, { idempotencyKey: crypto.randomUUID() }); if (onRun) onRun(result.run.id); else router.push(`/studio`); })}>立即研究已保存方向</button>}
        {onClose && <button type="button" onClick={onClose}>收起</button>}
      </div>
    </form>
  </details>;
}

