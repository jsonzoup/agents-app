"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { studioRequest } from "./api";
import type { ContextPressure } from "../../lib/dsh-ui/HarnessContext";

export type ConversationContext = { sessionId: string; revision: number; pressure: ContextPressure; compacting: boolean };

/** Serialized lightweight snapshots: live events invalidate the reading, polling
 * repairs disconnects, and the session revision fences late HTTP responses. */
export function useConversationContext(base: string, latestEvent: number) {
  const [snapshot, setSnapshot] = useState<ConversationContext>();
  const [error, setError] = useState("");
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const refresh = useCallback(() => refreshRef.current(), []);
  useEffect(() => {
    let stopped = false, pending: Promise<void> | undefined, again = false;
    const controller = new AbortController();
    setSnapshot(undefined); setError("");
    const load = (): Promise<void> => {
      if (stopped) return Promise.resolve();
      if (pending) { again = true; return pending; }
      pending = studioRequest<ConversationContext>(`${base.split("?")[0]}/context${base.includes("?")?"?"+base.split("?")[1]:""}`, { signal: controller.signal, cache: "no-store" })
        .then(value => {
          if (!value || typeof value.sessionId !== "string" || !Number.isFinite(value.revision) || !value.pressure) throw new Error("上下文读数无效。");
          if (!stopped) { setSnapshot(old => old && old.sessionId === value.sessionId && old.revision > value.revision ? old : value); setError(""); }
        })
        .catch(() => { if (!stopped) setError("上下文信息暂未更新，正在重试。"); })
        .finally(() => { pending = undefined; if (again && !stopped) { again = false; void load(); } });
      return pending;
    };
    refreshRef.current = load;
    void load();
    const poll = setInterval(() => void load(), 5000);
    const focus = () => void load(); window.addEventListener("focus", focus);
    return () => { stopped = true; controller.abort(); clearInterval(poll); window.removeEventListener("focus", focus); };
  }, [base]);
  useEffect(() => { void refresh(); }, [latestEvent, refresh]);
  return { snapshot, error, refresh };
}
