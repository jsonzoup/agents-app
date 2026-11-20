"use client";
import { useEffect, useRef, useState } from "react";
import { defaultOutputs, generationOutputs, outputHints, type GenerationSelection, type OutputKind } from "../../lib/studio/generation";
import { studioRequest } from "./api";

export default function GenerationDialog({ current = "article", initialOutputs, savedOutputs, projectId, existing = false, onClose, onSubmit }: { current?: string; initialOutputs?: OutputKind[]; savedOutputs?: OutputKind[]; projectId?: string; existing?: boolean; onClose: () => void; onSubmit: (value: GenerationSelection) => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null), submitting = useRef(false);
  const [outputs, setOutputs] = useState<GenerationSelection["outputs"]>(() => {
    if (initialOutputs) return initialOutputs;
    try {
      const saved: unknown = projectId && JSON.parse(window.localStorage.getItem(`draft-studio:generation:${projectId}`) ?? "null");
      if (Array.isArray(saved) && saved.every(kind => typeof kind === "string" && Object.hasOwn(generationOutputs, kind))) return [...new Set(saved)] as OutputKind[];
    } catch { /* Storage may be unavailable; use the last server selection. */ }
    return savedOutputs ?? defaultOutputs(current);
  }), [instruction, setInstruction] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [loadingDefaults, setLoadingDefaults] = useState(!initialOutputs), [savingDefaults, setSavingDefaults] = useState(false), [defaultsNotice, setDefaultsNotice] = useState("");
  useEffect(() => {
    if (initialOutputs) return;
    let active = true;
    studioRequest<{ outputs: OutputKind[] | null }>("/generation-defaults").then(value => {
      if (active && Array.isArray(value.outputs) && value.outputs.length && value.outputs.every(kind => Object.hasOwn(generationOutputs, kind))) setOutputs(value.outputs);
    }).catch(() => { if (active) setDefaultsNotice("无法读取默认选项，已使用作品上次的选择。 "); }).finally(() => { if (active) setLoadingDefaults(false); });
    return () => { active = false; };
  }, []);
  function remember(next: OutputKind[]) {
    setOutputs(next);
    if (projectId) try { window.localStorage.setItem(`draft-studio:generation:${projectId}`, JSON.stringify(next)); } catch { /* Generation remains usable without browser storage. */ }
  }
  useEffect(() => { const focus = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow; document.body.style.overflow = "hidden"; dialog.current?.showModal(); return () => { document.body.style.overflow = overflow; focus?.focus(); }; }, []);
  return <dialog ref={dialog} className="ds-generation-dialog" aria-label={existing ? "重新生成作品" : "选择生成内容"} onCancel={event => { event.preventDefault(); if (!submitting.current) onClose(); }}>
    <header className="ds-heading"><div><h2>{existing ? "生成／重新生成" : "让小墨开始创作"}</h2><p className="ds-muted">选择要生成的内容，完成后可在作品详情中切换渠道预览。</p></div><button disabled={busy} onClick={onClose} aria-label="关闭生成设置">关闭</button></header>
    <form onSubmit={async event => {
      event.preventDefault();
      if (submitting.current || !outputs.length) return;
      submitting.current = true; setBusy(true); setError("");
      try { await onSubmit({ channels: ["article"], outputs, instruction }); remember(outputs); }
      catch (cause) { setError((cause as Error).message); }
      finally { submitting.current = false; setBusy(false); }
    }}>
      <fieldset disabled={busy || loadingDefaults || savingDefaults}><legend>本轮生成内容 · 可多选</legend><div className="ds-generation-options ds-output-options">{Object.entries(generationOutputs).map(([value, label]) => {
        const kind = value as OutputKind;
        return <label key={kind}><input type="checkbox" aria-label={label} checked={outputs.includes(kind)} onChange={event => remember(event.target.checked ? [...outputs, kind] : outputs.filter(item => item !== kind))}/><span>{label}<small>{outputHints[kind]}</small></span></label>;
      })}</div></fieldset>
      <div className="ds-actions"><button type="button" disabled={busy || loadingDefaults || savingDefaults || !outputs.length} onClick={async () => {
        setSavingDefaults(true); setDefaultsNotice("");
        try { await studioRequest("/generation-defaults", { method: "PUT", body: JSON.stringify({ outputs }) }); setDefaultsNotice("已保存为所有作品的默认选项。"); }
        catch (cause) { setDefaultsNotice(`保存默认选项失败：${(cause as Error).message}`); }
        finally { setSavingDefaults(false); }
      }}>{savingDefaults ? "正在保存…" : "将当前选择保存为默认"}</button><span role="status">{loadingDefaults ? "正在读取默认选项…" : defaultsNotice}</span></div>
      <label className="ds-generation-instruction">补充要求（可选）<textarea disabled={busy} rows={3} maxLength={4000} value={instruction} onChange={event => setInstruction(event.target.value)} placeholder="例如：正文保持不变，重新生成两张解释机制的配图。"/></label>
      <p className="ds-muted">已有正文、简报和证据会复用。视频所需的封面、分镜与语音作为必要依赖制作；未勾选内容不主动重做。图片、语音和视频可能产生模型费用。</p>
      {error && <p className="ds-error" role="alert">{error}</p>}
      <footer className="ds-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button><button className="ds-primary" disabled={busy || loadingDefaults || savingDefaults || !outputs.length}>{busy ? "正在提交…" : "交给小墨生成"}</button></footer>
    </form>
  </dialog>;
}
