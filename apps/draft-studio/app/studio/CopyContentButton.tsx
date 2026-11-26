"use client";
import { useEffect, useRef, useState } from "react";

export default function CopyContentButton({ text, label = "复制内容", html, icon = false }: { text: string; label?: string; html?: () => string | undefined; icon?: boolean }) {
  const [result, setResult] = useState<"idle" | "copied" | "plain" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      const markup = html?.();
      const clipboard = navigator.clipboard;
      if (markup && typeof ClipboardItem !== "undefined" && clipboard?.write) {
        await clipboard.write([new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "text/html": new Blob([markup], { type: "text/html" }) })]);
        setResult("copied");
      } else {
        await clipboard.writeText(text);
        setResult(html ? "plain" : "copied");
      }
      clearTimeout(timer.current); timer.current = setTimeout(() => setResult("idle"), 1800);
    } catch { setResult("error"); clearTimeout(timer.current); timer.current = setTimeout(() => setResult("idle"), 2500); }
  }
  const copied = result === "copied" || result === "plain", error = result === "error";
  const status = error ? "复制失败" : result === "plain" ? "已复制纯文本" : copied ? "已复制" : label;
  return <button type="button" onClick={() => void copy()} disabled={!text.trim()} aria-label={icon ? status : undefined} title={icon ? status : undefined} className={icon ? "ds-copy-icon" : undefined} aria-live="polite">{icon ? (copied ? <span aria-hidden="true">✓</span> : error ? <span aria-hidden="true">!</span> : <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>) : status}</button>;
}
