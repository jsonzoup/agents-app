"use client";
import { useEffect, useState } from "react";
import { post, studioRequest } from "./api";
import SourceStatus from "./SourceStatus";
type Validation = { id: string; data: { state: string; error?: string; checkpoint?: { total: number; completed: { status: string }[] } } };
export default function SourceManager({ onChange }: { onChange: () => void | Promise<void> }) {
  const [title, setTitle] = useState(""), [url, setUrl] = useState(""), [feedUrl, setFeedUrl] = useState(""), [validation, setValidation] = useState<Validation>();
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [recognition, setRecognition] = useState<{ counts: { status: string; n: number }[] }>({ counts: [] });
  useEffect(() => {
    let active = true;
    const refresh = () => studioRequest<typeof recognition>("/source-recognition").then(value => { if (active) setRecognition(value); }).catch(error => { if (active) setError(error.message); });
    void refresh(); const timer = setInterval(() => void refresh(), 5000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  const recognizing = recognition.counts.some(item => ["queued", "running", "waiting", "cancelling"].includes(item.status) && item.n > 0);
  useEffect(() => {
    let active = true;
    const refresh = () => studioRequest<{ items: Validation[] }>("/source-validation").then(async value => { if (active) { setValidation(value.items[0]); await onChange(); } }).catch(error => { if (active) setError(error.message); });
    void refresh(); const timer = setInterval(() => void refresh(), 5000);
    return () => { active = false; clearInterval(timer); };
  }, [onChange]);
  const active = validation && ["queued", "running", "waiting", "cancelling"].includes(validation.data.state);
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(""); try { await action(); await onChange(); } catch (error) { setError((error as Error).message); } finally { setBusy(false); } };
  return <>{error && <p className="ds-error" role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}<div className="ds-card"><h3>让小墨建立知识源规则</h3><p className="ds-muted">分析每个栏目，试抓免费公开正文，保存通过检查的规则。最多同时识别两个；失败保留旧规则和原因。</p><div className="ds-actions"><button className="ds-primary" disabled={busy || recognizing} onClick={() => void run(async () => { const result = await post<{ items: unknown[] }>("/source-recognition", { idempotencyKey: crypto.randomUUID() }); setNotice(`已受理 ${result.items.length} 个知识源，小墨会逐个识别。`); setRecognition(await studioRequest("/source-recognition")); })}>全部智能识别</button>{recognizing && <button disabled={busy} onClick={() => void run(async () => { await post("/source-recognition/cancel", {}); setRecognition(await studioRequest("/source-recognition")); setNotice("已请求停止全部识别，原规则与过程保留。"); })}>停止全部识别</button>}</div>{Boolean(recognition.counts.length) && <div role="status"><p className="ds-source-statuses">识别任务：{recognition.counts.map(item => <SourceStatus key={item.status} status={item.status} count={item.n}/>)}</p><small className="ds-muted">具体是否激活请查看各知识源结论。</small></div>}</div><details className="ds-source-add"><summary>添加公开知识源</summary><form className="ds-form" onSubmit={event => { event.preventDefault(); void run(async () => { await post("/source-feeds", { title: title.trim(), url: url.trim(), type: feedUrl.trim() ? "rss" : "web", ...(feedUrl.trim() ? { feedUrl: feedUrl.trim() } : {}) }); setTitle(""); setUrl(""); setFeedUrl(""); setNotice("已添加。正文验证通过后才能启用。"); }); }}><label>名称<input required maxLength={200} value={title} onChange={event => setTitle(event.target.value)}/></label><label>网站或栏目地址<input required type="url" value={url} onChange={event => setUrl(event.target.value)}/></label><label>RSS / Atom 地址（可选）<input type="url" value={feedUrl} onChange={event => setFeedUrl(event.target.value)}/></label><div><button disabled={busy}>添加知识源</button></div></form></details><button className="ds-primary" disabled={busy || Boolean(active)} onClick={() => void run(async () => { setValidation(await post("/source-validation", { idempotencyKey: crypto.randomUUID() })); })}>验证全部并启用可用知识源</button>{validation && <div className="ds-knowledge-notice" role="status"><div className="ds-source-statuses"><strong>知识源验证</strong><SourceStatus status={validation.data.state} label={active ? "进行中" : validation.data.state === "succeeded" ? "已完成" : undefined}/></div><p>已检查 {validation.data.checkpoint?.completed.length ?? 0} / {validation.data.checkpoint?.total ?? 0} · 正文通过 {validation.data.checkpoint?.completed.filter(item => item.status === "verified").length ?? 0}</p>{validation.data.error && <p>{validation.data.error}</p>}{active && <button disabled={busy} onClick={() => void run(async () => { setValidation(await post(`/jobs/${validation.id}/cancel`, {})); })}>停止验证</button>}</div>}</>;
}
