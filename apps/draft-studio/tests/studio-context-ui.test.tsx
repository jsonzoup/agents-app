import { test, expect } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
import { useConversationContext } from "../app/studio/useConversationContext";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const { renderHook, waitFor, act, cleanup } = await import("@testing-library/react");
const reading = (sessionId: string, revision: number, tokens = revision * 100) => ({ sessionId, revision, pressure: { projectedTokens: tokens, contextWindow: 10000 }, compacting: false });

test("context events and focus refresh immediately, failures preserve readings and older revisions cannot replace them", async () => {
  const original = globalThis.fetch;
  let revision = 1, failure = false, count = 0;
  globalThis.fetch = (async () => { count++; if (failure) throw Error("offline"); return Response.json(reading("a", revision)); }) as unknown as typeof fetch;
  const view = renderHook(({ seq }) => useConversationContext("/a", seq), { initialProps: { seq: 1 } });
  try {
    await waitFor(() => expect(view.result.current.snapshot?.revision).toBe(1));
    revision = 3; view.rerender({ seq: 2 });
    await waitFor(() => expect(view.result.current.snapshot?.revision).toBe(3));
    revision = 2; await act(() => view.result.current.refresh());
    expect(view.result.current.snapshot?.revision).toBe(3);
    failure = true; await act(() => view.result.current.refresh());
    expect(view.result.current.error).toContain("正在重试"); expect(view.result.current.snapshot?.revision).toBe(3);
    failure = false; revision = 4; act(() => { dom.window.dispatchEvent(new dom.window.Event("focus")); });
    await waitFor(() => expect(view.result.current.snapshot?.revision).toBe(4));
    expect(view.result.current.error).toBe(""); expect(count).toBeGreaterThanOrEqual(5);
  } finally { view.unmount(); cleanup(); globalThis.fetch = original; }
});

test("overlapping refreshes serialize and late responses from a previous conversation cannot leak", async () => {
  const original = globalThis.fetch;
  const pending: { url: string; resolve: (response: Response) => void }[] = [];
  globalThis.fetch = ((url: string) => new Promise<Response>(resolve => pending.push({ url, resolve }))) as typeof fetch;
  const view = renderHook(({ base, seq }) => useConversationContext(base, seq), { initialProps: { base: "/a", seq: 1 } });
  try {
    expect(pending).toHaveLength(1);
    view.rerender({ base: "/a", seq: 2 }); expect(pending).toHaveLength(1);
    await act(async () => { pending[0].resolve(Response.json(reading("a", 1))); });
    expect(pending).toHaveLength(2); expect(view.result.current.snapshot?.revision).toBe(1);
    view.rerender({ base: "/b", seq: 3 });
    expect(view.result.current.snapshot).toBeUndefined(); expect(pending[2].url).toBe("/api/studio/b/context");
    await act(async () => { pending[2].resolve(Response.json(reading("b", 5))); });
    await act(async () => { pending[1].resolve(Response.json(reading("a", 99))); });
    expect(view.result.current.snapshot?.sessionId).toBe("b"); expect(view.result.current.snapshot?.revision).toBe(5);
    // A queued refresh remains single-flight and is safe to finish on unmount.
    await act(async () => { for (const request of pending.slice(3)) request.resolve(Response.json(reading("b", 6))); });
  } finally { view.unmount(); cleanup(); globalThis.fetch = original; }
});
