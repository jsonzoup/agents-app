"use client";
import { useEffect, useRef, useState } from "react";

export default function CopyContentButton({ text, label = "复制内容", html }: { text: string; label?: string; html?: () => string | undefined }) {
  const [copied, setCopied] = useState(false), [error, setError] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      const markup = html?.();
      if (markup && typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }), "text/html": new Blob([markup], { type: "text/html" }) })]);
      } else await navigator.clipboard.writeText(text);
      setCopied(true); setError(false); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 1800);
    } catch { setError(true); clearTimeout(timer.current); timer.current = setTimeout(() => setError(false), 2500); }
  }
  return <button type="button" onClick={() => void copy()} disabled={!text.trim()} aria-live="polite">{error ? "复制失败" : copied ? "已复制" : label}</button>;
}
