import { test, expect, mock } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/topics?researchRunId=old-run&panel=xiaomo" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle", "history", "location"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
Object.defineProperty(dom.window, "innerWidth", { value: 1440, configurable: true });
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let redraw = () => {};
const router = { replace(url: string) { history.replaceState(null, "", url); redraw(); }, push() {} };
mock.module("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(location.search) }));
mock.module("next/link", () => ({ default: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a> }));
mock.module("../app/studio/Shell", () => ({ default: ({ children }: any) => <main className="ds-shell">{children}</main> }));
mock.module("../app/studio/Conversation", () => ({ default: ({ ownerId }: any) => <div aria-label="研究会话">{ownerId}</div> }));
mock.module("../app/studio/Analytics", () => ({ WorkbenchOverview: () => null }));
mock.module("../app/studio/KnowledgeWorkspace", () => ({ default: () => null }));
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { TopicsPage } = await import("../app/studio/Pages");
const { default: ResearchStatus } = await import("../app/studio/ResearchStatus");
test("research badges distinguish an evidence gap from actual background execution", () => {
  const view = render(<ResearchStatus status="needs_research" executionStatus="idle"/>);
  try {
    expect(view.getByText("证据不足 · 待补研 · 当前未运行")).toBeDefined();
    view.rerender(<ResearchStatus status="needs_research" executionStatus="running"/>);
    expect(view.getByText("证据不足 · 待补研 · 后台运行中")).toBeDefined();
    view.rerender(<ResearchStatus status="queued" executionStatus="idle"/>);
    expect(view.getByText("尚未收尾 · 当前未运行")).toBeDefined();
  } finally { cleanup(); }
});
const run = (id: string, title: string, topicCount = 0) => ({ id, topicCount, createdAt: "2026-11-01", data: { title, status: "completed" } });

test("topic pool keeps global research history out while retaining a linked run", async () => {
  const oldFetch = globalThis.fetch, requests: string[] = [];
  history.replaceState(null, "", "/topics?researchRunId=old-run&panel=xiaomo");
  globalThis.fetch = (async (url: string) => { requests.push(url); return Response.json({ items: [], total: 0 }); }) as typeof fetch;
  const view = render(<TopicsPage/>);
  try {
    await waitFor(() => expect(view.getByLabelText("研究会话").textContent).toBe("old-run"));
    expect(view.queryByRole("navigation", { name: "研究记录列表" })).toBeNull();
    expect(view.queryByRole("button", { name: "研究记录" })).toBeNull();
    expect(requests.some(url => url.includes("research-history"))).toBe(false);
    fireEvent.click(view.getByRole("button", { name: "关闭研究记录" }));
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});

test("topic cards display their actual creation time", async () => {
  const oldFetch = globalThis.fetch;
  history.replaceState(null, "", "/topics");
  globalThis.fetch = (async (url: string) => new URL(url, "http://localhost").pathname.endsWith("/topics")
    ? Response.json({ items: [{ id: "dated", revision: 1, createdAt: "2026-11-08T01:30:00.000Z", data: { title: "一个有时间的选题", thesis: "真实变化" } }], total: 1 })
    : Response.json({ items: [], total: 0 })) as typeof fetch;
  const view = render(<TopicsPage/>);
  try {
    await waitFor(() => expect(view.getByText("一个有时间的选题")).toBeDefined());
    const time = view.container.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe("2026-11-08T01:30:00.000Z");
    expect(time?.textContent).toContain("入池于");
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});

test("a research result link shows only its topics without opening a work conversation", async () => {
  const oldFetch = globalThis.fetch, requests: string[] = [];
  history.replaceState(null, "", "/topics?researchRunId=empty-run&results=1");
  globalThis.fetch = (async (url: string) => { requests.push(url); return Response.json({ items: [], total: 0 }); }) as typeof fetch;
  const view = render(<TopicsPage/>);
  try {
    await waitFor(() => expect(view.getByText(/本轮尚未产出选题/)).toBeDefined());
    expect(view.queryByLabelText("研究会话")).toBeNull();
    expect(requests.some(url => url.includes("researchRunId=empty-run"))).toBe(true);
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});

test("topic list opens the existing article instead of offering another creation", async () => {
  const oldFetch = globalThis.fetch;
  history.replaceState(null, "", "/topics");
  globalThis.fetch = (async (url: string) => new URL(url, "http://localhost").pathname.endsWith("/topics")
    ? Response.json({ items: [{ id: "written", revision: 1, createdAt: "2026-11-08T01:30:00Z", adoption: "written", data: { title: "已写选题", thesis: "已有正文" }, articles: [{ id: "article", title: "已写文章", updatedAt: "2026-11-08" }] }], total: 1 })
    : Response.json({ items: [], total: 0 })) as typeof fetch;
  const view = render(<TopicsPage/>);
  try {
    await waitFor(() => expect(view.getByRole("link", { name: "查看文章" }).getAttribute("href")).toBe("/projects/article"));
    expect(view.queryByRole("button", { name: /从这个选题开始/ })).toBeNull();
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});

test("starting from a topic asks for outputs before creating and sends the selection", async () => {
  const oldFetch = globalThis.fetch, writes: any[] = [];
  history.replaceState(null, "", "/topics");
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/session")) return Response.json({ token: "test" });
    if (url.endsWith("/generation-defaults")) return Response.json({ outputs: ["title", "text"] });
    if (url.endsWith("/projects/start")) { writes.push(JSON.parse(String(init?.body))); return Response.json({ project: { id: "created" } }); }
    if (new URL(url, "http://localhost").pathname.endsWith("/topics")) return Response.json({ items: [{ id: "topic", revision: 1, createdAt: "2026-11-08", data: { title: "待创作选题", thesis: "依据" } }], total: 1 });
    return Response.json({ items: [], total: 0 });
  }) as typeof fetch;
  const view = render(<TopicsPage/>);
  try {
    await waitFor(() => expect(view.getByRole("button", { name: "从这个选题开始" })).toBeDefined());
    fireEvent.click(view.getByRole("button", { name: "从这个选题开始" }));
    await waitFor(() => expect((view.getByRole("checkbox", { name: "标题" }) as HTMLInputElement).checked).toBe(true));
    expect(writes).toHaveLength(0);
    fireEvent.click(view.getByRole("checkbox", { name: "横版视频与封面" }));
    fireEvent.click(view.getByRole("button", { name: "交给小墨生成" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].topicId).toBe("topic");
    expect(writes[0].generation.outputs).toEqual(["title", "text", "video_landscape"]);
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});
