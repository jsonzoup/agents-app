"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Shell from "./Shell";
import { post, studioRequest } from "./api";
import { defaultOutputs, generationOutputs, outputHints, type OutputKind } from "../../lib/studio/generation";

export function NewProjectForm({ onCancel, confirmLabel = "发送给小墨" }: { onCancel?: () => void; confirmLabel?: string } = {}) {
  const router = useRouter(), key = useRef<string | undefined>(undefined), sending = useRef(false), attempted = useRef("");
  const [outputs, setOutputs] = useState<OutputKind[]>(() => defaultOutputs());
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [loadingDefaults, setLoadingDefaults] = useState(true), [defaultsError, setDefaultsError] = useState("");
  useEffect(() => {
    let active = true;
    studioRequest<{ outputs: OutputKind[] | null }>("/generation-defaults").then(value => {
      if (!active) return;
      if (Array.isArray(value.outputs) && value.outputs.length && value.outputs.every(kind => typeof kind === "string" && Object.hasOwn(generationOutputs, kind))) setOutputs([...new Set(value.outputs)]);
    }).catch(() => { if (active) setDefaultsError("无法读取已保存的默认选项，当前使用系统默认值，请确认后再生成。"); }).finally(() => { if (active) setLoadingDefaults(false); });
    return () => { active = false; };
  }, []);
  return <form className="ds-card ds-form ds-new-project-form" onSubmit={async event => {
    event.preventDefault(); const message = text.trim(); if (!message || !outputs.length || loadingDefaults || sending.current) return;
    sending.current = true; setBusy(true); setError(""); const fingerprint = JSON.stringify([message, outputs]); if (attempted.current !== fingerprint) { key.current = undefined; attempted.current = fingerprint; } key.current ??= crypto.randomUUID();
    try { const result = await post<{ project: { id: string } }>("/projects/start", { text: message, idempotencyKey: key.current, generation: { channels: ["article"], outputs, instruction: "" } }); router.replace(`/projects/${encodeURIComponent(result.project.id)}`); }
    catch (cause) { setError((cause as Error).message); sending.current = false; setBusy(false); }
  }}><h2>新建作品</h2><label htmlFor="new-project-message">把您的创作想法告诉小墨吧</label><textarea id="new-project-message" value={text} onChange={event => { setText(event.target.value); }} placeholder="例如：帮我研究 AI 数据中心的电力成本，写一篇文章" rows={2} maxLength={32000} disabled={busy}/><fieldset disabled={busy || loadingDefaults} className="ds-new-project-outputs"><legend>生成哪些内容</legend><div className="ds-generation-options ds-output-options">{Object.entries(generationOutputs).map(([value, label]) => { const kind = value as OutputKind; return <label key={kind}><input type="checkbox" aria-label={label} checked={outputs.includes(kind)} onChange={event => setOutputs(old => event.target.checked ? [...old, kind] : old.filter(item => item !== kind))}/><span>{label}<small>{outputHints[kind]}</small></span></label>; })}</div></fieldset><p className="ds-muted">{loadingDefaults ? "正在读取默认选项…" : defaultsError || "图片、语音和视频可能产生模型费用。"}</p>{error && <p className="ds-error" role="alert">{error}</p>}<div className="ds-actions"><button type="submit" className="ds-primary" disabled={busy || loadingDefaults || !text.trim() || !outputs.length}>{busy ? "正在开始…" : confirmLabel}</button>{onCancel && <button type="button" disabled={busy} onClick={onCancel}>取消</button>}</div></form>;
}

export default function NewProject() { return <Shell><div className="ds-page"><Link href="/projects" className="ds-inline-link">← 返回作品</Link><div className="ds-new-project"><h1>开始新的创作</h1><NewProjectForm/></div></div></Shell>; }

export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="ds-new-project-dialog" aria-label="新建作品" onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose(); } }}><NewProjectForm onCancel={onClose} confirmLabel="确认创建"/></dialog>;
}
