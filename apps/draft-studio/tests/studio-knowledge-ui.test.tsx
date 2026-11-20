import { test, expect } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/knowledge" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle", "history", "location"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(dom.window.HTMLDialogElement.prototype as any).showModal = function () { this.open = true; };
(dom.window.HTMLDialogElement.prototype as any).close = function () { this.open = false; };
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: Workspace } = await import("../app/studio/KnowledgeWorkspace");
const { default: Pagination } = await import("../app/studio/NumberedPagination");
const { default: SourceManager } = await import("../app/studio/SourceManager");
const emptyGraph = { entities: [], relations: [], sources: [], counts: { entities: 0, relations: 0, sources: 1 }, normalization: { entityTypes: [], sourceCategories: [] } };
const collectionStatus = { settings: { revision: 1, data: { enabled: false, mode: "daily", times: ["08:00"], timeZone: "Asia/Shanghai", perSource: 3, totalLimit: 30, refreshDays: 7, sourceIds: [], sourceLimits: {}, nextAt: "2026-11-02T00:00:00Z" } }, jobs: [] };

test("knowledge source navigation mounts management, reloads deep links and follows browser history without fetching graph", async () => {
  const oldFetch = globalThis.fetch, requests: string[] = [];
  history.replaceState(null, "", "/knowledge?view=sources");
  globalThis.fetch = (async (url: string) => {
    requests.push(url);
    return Response.json(url.includes("/source-recognition") ? { items: [], counts: [] }
      : url.endsWith("/collection") ? collectionStatus : { items: [], total: 0 });
  }) as typeof fetch;
  const view = render(<Workspace/>);
  try {
    await waitFor(() => expect(view.getByRole("heading", { name: "知识源" })).toBeDefined());
    expect(view.getByRole("button", { name: "知识源" }).getAttribute("aria-current")).toBe("page");
    expect(view.getByRole("button", { name: "全部智能识别" })).toBeDefined();
    expect(requests.some(url => url.includes("/knowledge/graph"))).toBe(false);
    fireEvent.click(view.getByRole("button", { name: "资料库" }));
    fireEvent.click(await view.findByRole("button", { name: /自动采集/ }));
    await waitFor(() => expect(view.getByRole("link", { name: /管理知识源与抓取规则/ }).getAttribute("href")).toBe("/knowledge?view=sources"));
    history.replaceState(null, "", "/knowledge?view=sources");
    window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await waitFor(() => expect(view.getByRole("heading", { name: "知识源" })).toBeDefined());
    expect(view.queryByRole("button", { name: "立即抓取" })).toBeNull();
  } finally { cleanup(); globalThis.fetch = oldFetch; history.replaceState(null, "", "/knowledge"); }
});

test("numbered pagination covers middle pages, empty results and loading without invalid navigation", () => {
  const changes: number[] = [];
  const view = render(<Pagination total={600} pageSize={30} offset={270} onChange={offset => changes.push(offset)}/>);
  try {
    expect(view.getByLabelText("第 10 页").getAttribute("aria-current")).toBe("page");
    expect(view.getAllByText("…")).toHaveLength(2);
    fireEvent.click(view.getByLabelText("第 12 页")); expect(changes).toEqual([330]);
    view.rerender(<Pagination total={0} pageSize={30} offset={0} onChange={offset => changes.push(offset)}/>);
    expect(view.getByText("共 0 篇资料")).toBeDefined();
    expect(view.getAllByRole("button").every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    view.rerender(<Pagination total={600} pageSize={30} offset={270} busy onChange={offset => changes.push(offset)}/>);
    expect(view.getAllByRole("button").every(button => (button as HTMLButtonElement).disabled)).toBe(true);
  } finally { cleanup(); }
});

test("document total stays visible; numbered pages use ellipses and preserve search", async () => {
  const oldFetch = globalThis.fetch; const requests: URL[] = [];
  history.replaceState(null, "", "/knowledge");
  (globalThis as any).fetch = async (raw: string) => {
    if (raw.endsWith("/collection")) return Response.json(collectionStatus);
    const url = new URL(raw, location.origin); requests.push(url);
    const offset = Number(url.searchParams.get("offset") ?? 0), filtered = Boolean(url.searchParams.get("q"));
    return Response.json({ total: filtered ? 61 : 600, items: [{ id: `doc-${offset}`, revision: 1, updatedAt: "2026-01-01", data: { title: `资料 ${offset + 1}`, url: "https://example.com/original", latest: 1 } }] });
  };
  const view = render(<Workspace/>);
  try {
    await waitFor(() => expect(view.getByText("资料 1")).toBeDefined());
    expect(view.container.querySelector(".ds-document-count")!.textContent).toBe("已有 600 篇资料");
    expect(view.getByRole("navigation", { name: "资料分页" }).textContent).toContain("…");
    expect(view.getByLabelText("第 1 页").getAttribute("aria-current")).toBe("page");
    await waitFor(() => expect((view.getByLabelText("第 20 页") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(view.getByLabelText("第 20 页"));
    await waitFor(() => expect(view.getByText("资料 571")).toBeDefined());
    expect(view.getByLabelText("第 20 页").getAttribute("aria-current")).toBe("page");
    expect((view.getByRole("button", { name: "下一页" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(view.getByLabelText("搜索资料"), { target: { value: "AI" } });
    fireEvent.submit(view.getByLabelText("搜索资料").closest("form")!);
    await waitFor(() => expect(view.container.querySelector(".ds-document-count")!.textContent).toBe("已有 600 篇资料 · 匹配 61 篇"));
    await waitFor(() => expect((view.getByLabelText("第 3 页") as HTMLButtonElement).disabled).toBe(false));
    expect(view.queryByLabelText("第 20 页")).toBeNull();
    fireEvent.click(view.getByLabelText("第 3 页"));
    await waitFor(() => expect(view.getByText("资料 61")).toBeDefined());
    expect(requests.some(url => url.searchParams.get("q") === "AI" && url.searchParams.get("offset") === "60" && url.searchParams.get("limit") === "30")).toBe(true);
  } finally { cleanup(); globalThis.fetch = oldFetch; history.replaceState(null, "", "/knowledge"); }
});
test("knowledge separates four views, cards open right document dialog, Escape closes and restores focus", async () => {
  const oldFetch = globalThis.fetch;
  (globalThis as any).fetch = async (url: string) => {
    if (url.endsWith("/collection")) return Response.json(collectionStatus);
    const body = url.includes("/documents/doc-one?") ? { data: { title: "Archived original", url: "https://example.com/story", version: 1, fetchedAt: "2026-01-01", paragraphs: [{ id: "p1", text: "An exact, registered original paragraph." }] } }
      : url.includes("/documents?") ? { total: 1, items: [{ id: "doc-one", revision: 1, updatedAt: "2026-01-01", data: { title: "Original card", url: "https://example.com/story", latest: 1 } }] }
      : url.includes("/knowledge/graph") || url.includes("/knowledge/wiki/graph") ? emptyGraph : url.includes("/knowledge/engine") ? { readiness: { code: "ready", label: "Ready" } } : { items: [], total: 0 };
    return Response.json(body);
  };
  const view = render(<Workspace/>);
  try {
    await waitFor(() => expect(view.getByText("Original card")).toBeDefined());
    expect(view.container.querySelector(".ds-document-grid")).not.toBeNull();
    expect(view.queryByText("沿着问题检索与探索")).toBeNull();
    const card = view.getByRole("button", { name: /Original card.*阅读原文/ }); card.focus(); fireEvent.click(card);
    await waitFor(() => expect(view.getByText("An exact, registered original paragraph.")).toBeDefined());
    const dialog = view.getByRole("dialog"); expect(dialog.className).toContain("ds-document-drawer");
    fireEvent(dialog, new dom.window.Event("cancel", { bubbles: true, cancelable: true }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull()); expect(document.activeElement).toBe(card);
    fireEvent.click(view.getByRole("button", { name: "知识词条" }));
    fireEvent.click(await view.findByRole("button", { name: "词条索引" }));
    await waitFor(() => expect(view.getByText(/暂无已登记的知识条目/)).toBeDefined()); expect(location.search).toBe("?view=wiki");
    fireEvent.click(view.getByRole("button", { name: "检索探索" }));
    await waitFor(() => expect(view.getByText("沿着问题检索与探索")).toBeDefined());
    expect(view.queryByText("Original card")).toBeNull();
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});

test("manual source form submits a pending public source without exposing settings", async () => {
  const oldFetch = globalThis.fetch; const submitted: { url: string; body: unknown }[] = [];
  (globalThis as any).fetch = async (url: string, init: RequestInit) => { if (init?.body) submitted.push({ url, body: JSON.parse(String(init.body)) }); return Response.json(url.endsWith("/session") ? { token: "fixture" } : url.endsWith("/source-validation") ? { items: [] } : url.endsWith("/source-recognition") ? { items: [], counts: [] } : { id: "custom-fixture" }); };
  const view = render(<SourceManager onChange={() => undefined}/>);
  try {
    fireEvent.click(view.getByText("添加公开知识源"));
    fireEvent.change(view.getByLabelText("名称"), { target: { value: "Example public" } });
    fireEvent.change(view.getByLabelText("网站或栏目地址"), { target: { value: "https://example.com/blog" } });
    fireEvent.click(view.getByRole("button", { name: "添加知识源" }));
    await waitFor(() => expect(submitted.length).toBe(1));
    expect(submitted[0]).toEqual({ url: "/api/studio/source-feeds", body: { title: "Example public", url: "https://example.com/blog", type: "web" } });
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});

test("wiki displays researched company summary separately from missing knowledge and offers agent research", async () => {
  const oldFetch = globalThis.fetch;
  history.replaceState(null, "", "/knowledge?view=wiki");
  (globalThis as any).fetch = async (url: string) => Response.json(url.includes("/entries/deepseek") ? { id: "deepseek", name: "DeepSeek", type: "公司", summary: "DeepSeek 开发开放模型，模型卡说明评测条件与使用限制。", sources: [], relations: [] } : url.includes("/entries?") ? { items: [{ id: "deepseek", name: "DeepSeek", type: "公司" }], total: 1 } : { ...emptyGraph, entities: [{ id: "deepseek", name: "DeepSeek", type: "公司", summary: "DeepSeek 开发开放模型，模型卡说明评测条件与使用限制。", sources: [], sourceCount: 0, degree: 0 }], relations: [] });
  const view = render(<Workspace/>);
  try {
    await waitFor(() => expect(view.getByRole("button", { name: /DeepSeek/ })).toBeDefined());
    fireEvent.click(view.getByRole("button", { name: /DeepSeek/ }));
    await waitFor(() => expect(view.getByText("DeepSeek 开发开放模型，模型卡说明评测条件与使用限制。")).toBeDefined());
    expect(view.queryByText(/内置视觉实体目录|蓝色、鲸鱼/)).toBeNull();
    expect(view.getByRole("button", { name: "让小墨研究补全" })).toBeDefined();
    expect(view.queryByLabelText("查看历史知识图谱")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "知识图谱" }));
    await waitFor(() => expect(view.queryByLabelText("查看历史知识图谱")).toBeNull());
  } finally { cleanup(); globalThis.fetch = oldFetch; history.replaceState(null, "", "/knowledge"); }
});
