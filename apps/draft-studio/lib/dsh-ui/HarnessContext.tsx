"use client";
import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPosition, useDismissOnOutsidePointer } from "@deepseek-ai/dsh-client-ui-primitives";
import { contextOccupancy } from "./vendor/packages/client/ui-conversation/src/client/context-occupancy.js";
import css from "./HarnessContext.module.css";

export type ContextPressure = { projectedTokens?: number; pressureTokens?: number; contextWindow?: number };

/** Placement/action adapter for DSH's ContextMeter, which has no compact-action seat.
 * Reuses its occupancy calculation and popover primitives. Source (MIT):
 * vendor/packages/client/ui-conversation/src/client/skeleton/ContextMeter.js.
 */
export default function HarnessContext({ pressure, onCompact, running = false, compacting = false, refreshError = "" }: { pressure?: ContextPressure; onCompact: () => Promise<void>; running?: boolean; compacting?: boolean; refreshError?: string }) {
  const measured = pressure && Number.isFinite(pressure.projectedTokens ?? pressure.pressureTokens) && Number(pressure.contextWindow) > 0;
  const context = measured ? contextOccupancy(pressure) : null;
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const rootRef = useRef<HTMLSpanElement>(null), panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const position = useAnchoredPosition({ open, anchorRef: rootRef, panelRef, side: "top", gap: 10, margin: 12 });
  useDismissOnOutsidePointer(rootRef, open, setOpen, panelRef);
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); rootRef.current?.querySelector("button")?.focus(); } };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open]);
  async function compact() {
    setBusy(true); setError("");
    try { await onCompact(); setOpen(false); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }
  const reading = context ? `${context.percent}%` : "";
  const circumference = 2 * Math.PI * 13;
  return <span ref={rootRef} className={css.root}>
    <button type="button" className={css.trigger} aria-label={context ? `上下文占用 ${reading}` : "上下文占用未知"} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} title="上下文占用与压缩" onClick={() => setOpen(value => !value)}>
      <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><circle className={css.track} cx="16" cy="16" r="13"/><circle className={css.fill} cx="16" cy="16" r="13" strokeDasharray={`${circumference * (context?.percent ?? 0) / 100} ${circumference}`} transform="rotate(-90 16 16)"/></svg>
      <span>{reading}</span>
    </button>
    {open && createPortal(<div ref={panelRef} id={id} className={css.panel} style={position ?? { visibility: "hidden", top: 0, left: 0 }} role="dialog" aria-label="上下文占用与压缩">
      <div className={css.heading}><strong>上下文占用</strong><b>{context ? reading : "未知"}</b></div>
      <div className={css.bar}><span style={{ width: `${context?.percent ?? 0}%` }}/></div>
      <dl><div><dt>预计下次请求</dt><dd>{context ? `~${context.usedTokens.toLocaleString("zh-CN")} tokens` : "尚未获得度量"}</dd></div><div><dt>上下文工作窗口</dt><dd>{context ? `${context.contextWindow.toLocaleString("zh-CN")} tokens` : "未知"}</dd></div></dl>
      <p>{compacting ? "正在压缩，完成后自动更新。" : "上下文占用达到85%时自动压缩；为输出预留空间时可能提前触发。压缩后保留目标、约束和工作进度，原始记录仍可查看。"}</p>
      {refreshError && <p role="status">{refreshError}</p>}
      <button type="button" className={css.compact} disabled={busy || running || compacting} onClick={() => void compact()}>{busy || compacting ? "正在压缩上下文…" : running ? "任务结束后可压缩" : "压缩当前上下文"}</button>
      {error && <p role="alert">{error}</p>}
    </div>, document.body)}
  </span>;
}
