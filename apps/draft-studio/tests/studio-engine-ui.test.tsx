import { test, expect } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/settings" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const { render, waitFor, cleanup } = await import("@testing-library/react");
const { default: EngineSettings } = await import("../app/studio/EngineSettings");
test("engine settings shows real automatic sync and startup state", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ config: { mode: "builtin", enabled: true, baseUrl: "", tenantId: "", knowledgeBaseIds: [], apiKeyConfigured: false }, automation: { enabled: true }, runtime: { status: "starting", stage: "正在自动启动", detail: "准备本机知识库" }, readiness: { code: "engine_starting", label: "知识引擎正在准备", detail: "准备完成后自动同步", action: "none" }, jobs: { items: [] } })) as unknown as typeof fetch;
  const view = render(<EngineSettings/>);
  try {
    await waitFor(() => expect(view.getByRole("checkbox", { name: "启用知识引擎" })).toBeDefined());
    expect((view.getByRole("checkbox", { name: "启用知识引擎" }) as HTMLInputElement).checked).toBe(true);
    expect(view.getByRole("status").textContent).toContain("自动启动与资料同步已开启");
    expect(view.getByText("知识引擎正在准备")).toBeDefined();
  } finally { cleanup(); globalThis.fetch = previous; }
});
