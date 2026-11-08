"use client";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { studioRequest } from "./api";

/** Kept outside row links/read buttons so deletion never navigates. */
export default function DeleteAction({ endpoint, revision, title, description, onDeleted, onRefresh }: {
  endpoint: string; revision: number; title: string; description: string;
  onDeleted: () => void | Promise<void>; onRefresh?: () => void;
}) {
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function remove() {
    setBusy(true); setError("");
    try {
      await studioRequest(endpoint, { method: "DELETE", body: JSON.stringify({ expectedRevision: revision }) });
    } catch (error) { setError((error as Error).message); setBusy(false); onRefresh?.(); return; }
    try { await onDeleted(); } catch { setError("已删除，但列表刷新失败，请刷新页面。"); }
    setBusy(false); setConfirming(false);
  }
  return <div className="ds-delete-action" onClick={event => event.stopPropagation()}>
    {!confirming ? <button type="button" className="ds-delete-button" aria-label={`删除“${title}”`} title="删除" onClick={() => { setConfirming(true); setError(""); }}><Trash2 size={15}/><span>删除</span></button>
      : <div className="ds-delete-confirm" role="group" aria-label={`确认删除“${title}”`}><p>删除“{title}”？</p><small>{description}</small><div className="ds-actions"><button type="button" disabled={busy} onClick={() => { setConfirming(false); setError(""); }}>取消</button><button type="button" className="ds-delete-button" disabled={busy} onClick={() => void remove()}>{busy ? "正在删除…" : "确认删除"}</button></div></div>}
    {error && <p className="ds-error" role="alert">{error}</p>}
  </div>;
}
