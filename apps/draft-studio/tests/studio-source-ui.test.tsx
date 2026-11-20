import { test, expect, mock } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/settings" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
mock.module("../app/studio/Conversation", () => ({ default: ({ ownerId, readOnly }: { ownerId: string; readOnly?: boolean }) => <div data-testid="conversation">原维护会话：{ownerId}{!readOnly && <textarea aria-label="补充识别线索"/>}</div> }));
const { render, fireEvent, waitFor, cleanup, within } = await import("@testing-library/react");
const { default: SourceSettings } = await import("../app/studio/SourceSettings");

test('AIHot displays six real category checks with original links and rechecks without full-text validation controls',async()=>{
 const old=globalThis.fetch,calls:string[]=[];
 const ids=['tip','ai-products','industry','paper','ai-models','opinion'];
 const connection={status:'connected',checkedAt:'2026-11-11T16:58:20Z',categories:ids.map(category=>({category,status:'passed',count:3,sample:{title:`样本 ${category}`,url:`https://aihot.news/items/${category}`,originalUrl:`https://example.com/${category}`,source:'原作者'}}))};
 globalThis.fetch=(async(url:string,init?:RequestInit)=>{calls.push(url);if(url.includes('source-feeds?'))return Response.json({items:[{id:'aihot',revision:3,data:{title:'AIHot',status:'connected',url:'https://aihot.news/',enabled:false},connection}],total:1});return Response.json({token:'fixture',items:[],counts:[],...connection});}) as typeof fetch;
 const view=render(<SourceSettings/>);
 try{
  await view.findByRole('heading',{name:'AIHot · AI 动态'});
  expect(view.getAllByText('实测可用')).toHaveLength(6);expect(view.getAllByText('查看原文 ↗')).toHaveLength(6);
  expect(view.queryByRole('button',{name:'验证正文'})).toBeNull();expect(view.queryByRole('button',{name:'智能识别知识源'})).toBeNull();
  fireEvent.click(view.getByRole('button',{name:'重新检测六类连接'}));
  await waitFor(()=>expect(calls).toContain('/api/studio/source-feeds/aihot/check'));
 }finally{cleanup();globalThis.fetch=old;}
});

test("every source including excluded has smart recognition; batch and record drawer keep source identity", async () => {
  const old = globalThis.fetch, calls: { url: string; input?: any }[] = [];
  const feeds = ["verified", "pending", "rejected"].map((status, index) => ({ id: `s${index}`, revision: 1, data: { title: `知识源 ${index}`, url: `https://example.com/${index}`, status, enabled: status === "verified" }, recognition: index === 0 ? { id: "r1", data: { runId: "r1", status: "completed", summary: "已建立规则" } } : undefined }));
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, input: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === "/api/studio/session") return Response.json({ token: "fixture" });
    if (url.startsWith("/api/studio/source-feeds?")) return Response.json({ items: feeds, total: feeds.length });
    if (url === "/api/studio/source-validation") return Response.json({ items: [] });
    if (url === "/api/studio/source-recognition") return Response.json(init?.method === "POST" ? { items: feeds } : { items: [], counts: [] });
    return Response.json({});
  }) as typeof fetch;
  const view = render(<SourceSettings/>);
  try {
    await waitFor(() => expect(view.getAllByRole("button", { name: "智能识别知识源" })).toHaveLength(3));
    fireEvent.click(view.getAllByRole("button", { name: "智能识别知识源" })[2]);
    await waitFor(() => expect(calls.find(call => call.url.endsWith("/source-recognition") && call.input?.ids)?.input.ids).toEqual(["s2"]));
    await waitFor(() => expect(view.getByRole("button", { name: "全部智能识别" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(view.getByRole("button", { name: "全部智能识别" }));
    await waitFor(() => expect(calls.some(call => call.url.endsWith("/source-recognition") && call.input?.idempotencyKey && !call.input.ids)).toBe(true));
    fireEvent.click(view.getByRole("button", { name: "查看小墨的工作" }));
    expect(new URL(window.location.href).pathname).toBe("/knowledge");
    expect(new URLSearchParams(window.location.search).get("sourceRun")).toBe("r1");
    expect(view.getByRole("dialog", { name: "知识源识别过程" }).textContent).toContain("原维护会话：r1");
    expect(view.getByLabelText("补充识别线索")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "关闭识别记录" }));
    expect(view.queryByRole("dialog")).toBeNull();
    expect(new URLSearchParams(window.location.search).has("sourceRun")).toBe(false);
  } finally { cleanup(); globalThis.fetch = old; }
});

test("workbench deep link opens the original source session even outside the current source page", async () => {
  const old = globalThis.fetch;
  window.history.replaceState(null, "", "/knowledge?view=sources&sourceRun=older-source-run");
  globalThis.fetch = (async (url: string) => Response.json(url.includes("source-feeds?") ? { items: [], total: 0 } : { items: [], counts: [] })) as typeof fetch;
  const view = render(<SourceSettings/>);
  try {
    await waitFor(() => expect(view.getByRole("dialog", { name: "知识源识别过程" }).textContent).toContain("older-source-run"));
  } finally { cleanup(); globalThis.fetch = old; window.history.replaceState(null, "", "/settings"); }
});

test("every source has explicit enable and disable actions; eligibility and user preference survive refresh", async () => {
  const old = globalThis.fetch, calls: any[] = [];
  const feeds = ["verified", "pending", "rejected"].map((status, index) => ({ id: `toggle-${index}`, revision: 2, enablement: { canEnable: index === 0, reason: index === 0 ? undefined : "需要验证公开正文" }, data: { title: `开关 ${index}`, url: `https://example.com/${index}`, status, enabled: index === 0, disabledByUser: false } }));
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)); calls.push(body);
      const feed = feeds.find(feed => url.endsWith(feed.id))!;
      feed.data.enabled = body.enabled; feed.data.disabledByUser = !body.enabled; feed.revision++;
      return Response.json(feed);
    }
    return Response.json(url.includes("source-feeds?") ? { items: feeds, total: feeds.length } : { items: [], counts: [], token: "fixture" });
  }) as typeof fetch;
  const view = render(<SourceSettings/>);
  try {
    await view.findByRole("button", { name: "禁用知识源 开关 0" });
    for (let index = 0; index < 3; index++) {
      expect((view.getByRole("button", { name: `启用知识源 开关 ${index}` }) as HTMLButtonElement).disabled).toBe(true);
      expect((view.getByRole("button", { name: `禁用知识源 开关 ${index}` }) as HTMLButtonElement).disabled).toBe(false);
    }
    fireEvent.click(view.getByRole("button", { name: "禁用知识源 开关 0" }));
    await waitFor(() => expect((view.getByRole("button", { name: "启用知识源 开关 0" }) as HTMLButtonElement).disabled).toBe(false));
    expect(calls[0]).toEqual({ enabled: false, expectedRevision: 2 });
    expect((view.getByRole("button", { name: "禁用知识源 开关 0" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByRole("button", { name: "启用知识源 开关 0" }));
    await waitFor(() => expect((view.getByRole("button", { name: "禁用知识源 开关 0" }) as HTMLButtonElement).disabled).toBe(false));
    expect(calls[1]).toEqual({ enabled: true, expectedRevision: 3 });
    expect(view.getAllByText("需要验证公开正文")).toHaveLength(2);
  } finally { cleanup(); globalThis.fetch = old; }
}, 15000);

test("every source opens an editing drawer; conflicts keep user changes, successful saves refresh the list", async () => {
  const old = globalThis.fetch; let conflict = true, saved: any;
  const feed = { id: "custom-edit", revision: 4, data: { title: "示例", url: "https://example.com/blog", type: "rss", feedUrl: "https://example.com/rss", status: "verified", enabled: true } };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.includes("source-feeds?")) return Response.json({ items: [feed], total: 1 });
    if (url.endsWith("source-feeds/custom-edit") && init?.method === "PUT") { saved = JSON.parse(String(init.body)); return conflict ? Response.json({ error: "知识源已更新，请重新打开后合并修改。" }, { status: 409 }) : Response.json(feed); }
    return Response.json({ items: [], counts: [], token: "fixture" });
  }) as typeof fetch;
  const view = render(<SourceSettings/>);
  try {
    fireEvent.click(await view.findByRole("button", { name: "编辑知识源 示例" }));
    const dialog = view.getByRole("dialog", { name: "编辑知识源" }); expect(dialog.hasAttribute("open")).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "新名称" } });
    fireEvent.change(within(dialog).getByLabelText("RSS / Atom 地址（可选）"), { target: { value: "" } });
    fireEvent.click(view.getByRole("button", { name: "保存知识源" }));
    await view.findByText("知识源已更新，请重新打开后合并修改。");
    expect((within(dialog).getByLabelText("名称") as HTMLInputElement).value).toBe("新名称");
    expect(saved).toMatchObject({ expectedRevision: 4, feedUrl: null, type: "rss" });
    await waitFor(() => expect(view.getByRole("button", { name: "保存知识源" }).hasAttribute("disabled")).toBe(false));
    conflict = false; fireEvent.click(view.getByRole("button", { name: "保存知识源" }));
    await waitFor(() => expect(view.queryByRole("dialog", { name: "编辑知识源" })).toBeNull());
    await waitFor(() => expect(document.body.style.overflow).toBe(""));
  } finally { cleanup(); globalThis.fetch = old; }
}, 15000);
