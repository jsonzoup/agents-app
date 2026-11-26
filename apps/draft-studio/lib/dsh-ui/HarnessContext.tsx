"use client";
import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPosition, useDismissOnOutsidePointer } from "@deepseek-ai/dsh-client-ui-primitives";
import { contextOccupancy } from "./vendor/packages/client/ui-conversation/src/client/context-occupancy.js";
import { automaticCompactionRatio } from "../studio/compaction-policy";
import css from "./HarnessContext.module.css";

export type ContextPressure = { projectedTokens?: number; pressureTokens?: number; contextWindow?: number };

/** Displays the measured context and the status of automatic compaction. */
export default function HarnessContext({ pressure, compacting = false, refreshError = "" }: { pressure?: ContextPressure; compacting?: boolean; refreshError?: string }) {
  const measured = pressure && Number.isFinite(pressure.projectedTokens ?? pressure.pressureTokens) && Number(pressure.contextWindow) > 0;
  const context = measured ? contextOccupancy(pressure) : null;
  const [open, setOpen] = useState(false);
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
  const reading = context ? `${Math.floor(context.usedTokens / context.contextWindow * 100)}%` : "";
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
      <p role={compacting ? "status" : undefined}>{compacting ? "正在自动压缩上下文，完成后更新占用。" : `上下文占用达到 ${automaticCompactionRatio * 100}% 时自动压缩。模型请求前和任务结束时都会检查，为输出预留空间时可能提前触发。`}</p>
      {refreshError && <p role="status">{refreshError}</p>}
    </div>, document.body)}
  </span>;
}
