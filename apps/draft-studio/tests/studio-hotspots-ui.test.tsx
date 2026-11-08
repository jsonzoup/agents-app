import { test, expect, mock } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/knowledge?view=hotspots" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle", "history", "location"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(dom.window.HTMLDialogElement.prototype as any).showModal = function () { this.setAttribute("open", ""); };
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
mock.module("../app/studio/Conversation", () => ({ default: ({ ownerId }: { ownerId: string }) => <div>小墨会话 {ownerId}</div> }));
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: Panel } = await import("../app/studio/HotspotPanel");
test("hotspot panel shows schedules, useful/rejected originals and toggles automatic work with optimistic revision", async () => {
  const old = globalThis.fetch, mutations: any[] = [];
  const status = { settings: { revision: 7, data: { enabled: true, times: ["08:00", "18:00"], promotionThreshold: 10, nextAt: "2026-11-03T00:00:00Z" } }, runs: [{ run: { id: "run1", createdAt: "2026-11-02T00:00:00Z", data: {} }, research: { data: { status: "completed", finishedAt: "2026-11-02T00:10:00Z", summary: "有一篇有用全文，其余仍缺原始数据" } }, topics: [{ id: "topic", title: "AI agents 使用变化", keywords: ["AI agents"], reason: "多个公开入口关注这个变化" }], articles: [{ id: "article", data: { topicId: "topic", title: "AI report", url: "https://example.org/ai", useful: true, reason: "含可核对的实际统计与局限", documentId: "doc1", documentVersion: 1 } }, { id: "reject", data: { topicId: "topic", title: "AI teaser", url: "https://example.org/teaser", useful: false, reason: "只有摘要，未取得完整原文" } }] }], contributions: [{ host: "example.org", count: 3 }] };
  globalThis.fetch = (async (raw: string, init?: RequestInit) => {
    if (raw.endsWith('/session')) return Response.json({ token: "token" });
    if (raw.includes('/hotspots/history')) return Response.json({ items: status.runs.map(run => ({ ...run.run, research: run.research, topicCount: run.topics.length, articleCount: 1, executionStatus: "idle" })), total: 1 });
    if (init?.method === "PUT") { mutations.push(JSON.parse(String(init.body))); status.settings.data.enabled = false; status.settings.revision++; return Response.json(status.settings); }
    return Response.json(status);
  }) as typeof fetch;
  const view = render(<Panel/>);
  try {
    await waitFor(() => expect(view.getByText("AI agents 使用变化")).toBeDefined());
    expect(view.getByText(/每天 08:00/)).toBeDefined(); expect(view.getByText("已入库")).toBeDefined(); expect(view.getByText("未收录")).toBeDefined();
    expect(view.getByRole("heading", { name: "本轮结果与缺口" })).toBeDefined();
    expect(view.getByRole("heading", { name: "网站知识贡献" })).toBeDefined();
    fireEvent.click(view.getByText("查看小墨的工作"));
    await waitFor(() => expect(view.getByRole("navigation", { name: "嗅探记录分页" })).toBeDefined());
    expect(view.queryByText("小墨会话 run1")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: /1 个热点 · 1 篇收录/ }));
    expect(view.getByText("小墨会话 run1")).toBeDefined();
    expect(view.getByRole("dialog", { name: "小墨的嗅探工作" }).className).toContain("has-chat");
    fireEvent.click(view.getByLabelText("关闭嗅探工作"));
    expect(view.queryByText("小墨会话 run1")).toBeNull();
    fireEvent.click(view.getByLabelText("开启自动热点嗅探"));
    await waitFor(() => expect(mutations).toHaveLength(1)); expect(mutations[0].expectedRevision).toBe(7); expect(mutations[0].value.enabled).toBe(false);
  } finally { cleanup(); history.replaceState(null, "", "/knowledge?view=hotspots"); globalThis.fetch = old; }
});

test('hotspot times can be edited, added, removed, validated and retained after reload', async () => {
  const old=globalThis.fetch,writes:any[]=[];
  const status={settings:{revision:1,data:{enabled:true,times:['08:00','18:00'],promotionThreshold:10,nextAt:'2026-11-03T00:00:00Z'}},runs:[],contributions:[]};
  globalThis.fetch=(async(raw:string,init?:RequestInit)=>{
    if(raw.endsWith('/session'))return Response.json({token:'fixture'});
    if(init?.method==='PUT'){const body=JSON.parse(String(init.body));writes.push(body);Object.assign(status.settings.data,body.value);status.settings.revision++;return Response.json(status.settings);}
    return Response.json(status);
  }) as typeof fetch;
  let view=render(<Panel/>);
  try{
    await waitFor(()=>expect(view.getByLabelText('嗅探时间 1')).toBeDefined());
    expect((view.getByRole('button',{name:'保存时间'}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(view.getByLabelText('嗅探时间 1'),{target:{value:'09:30'}});
    fireEvent.click(view.getByRole('button',{name:'添加时间点'}));
    fireEvent.change(view.getByLabelText('嗅探时间 3'),{target:{value:'18:00'}});
    expect(view.getByRole('alert').textContent).toContain('不能重复');
    expect((view.getByRole('button',{name:'保存时间'}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(view.getByLabelText('嗅探时间 3'),{target:{value:'21:45'}});
    fireEvent.click(view.getByRole('button',{name:'保存时间'}));
    await waitFor(()=>expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({value:{enabled:true,times:['09:30','18:00','21:45'],promotionThreshold:10},expectedRevision:1});
    await waitFor(()=>expect(view.getByText(/每天 09:30 \/ 18:00 \/ 21:45/)).toBeDefined());
    cleanup();view=render(<Panel/>);
    await waitFor(()=>expect((view.getByLabelText('嗅探时间 3') as HTMLInputElement).value).toBe('21:45'));
    fireEvent.click(view.getByRole('button',{name:'删除嗅探时间 3'}));
    fireEvent.click(view.getByRole('button',{name:'删除嗅探时间 2'}));
    expect((view.getByRole('button',{name:'删除嗅探时间 1'}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByRole('button',{name:'取消修改'}));expect(view.getByLabelText('嗅探时间 3')).toBeDefined();
  }finally{cleanup();globalThis.fetch=old;}
});

test("history paginates all runs, deep-links old sessions and never submits work when viewing", async () => {
  const old = globalThis.fetch, calls: { url: string; method: string }[] = [];
  const run = (id: string) => ({ run: { id, createdAt: "2026-11-02T00:00:00Z", data: { status: "completed" } }, research: { data: { status: "completed", summary: `总结 ${id}`, finishedAt: "2026-11-02T00:10:00Z" } }, topics: [], articles: [] });
  history.replaceState(null, "", "/knowledge?view=hotspots&runId=old-run");
  globalThis.fetch = (async (raw: string, init?: RequestInit) => {
    calls.push({ url: raw, method: init?.method ?? "GET" });
    const url = new URL(raw, location.origin);
    if (url.pathname.endsWith("/history")) {
      const id = url.searchParams.get("offset") === "20" ? "older-run" : "old-run";
      return Response.json({ items: [{ ...run(id).run, research: run(id).research, topicCount: 0, articleCount: 0, executionStatus: "idle" }], total: 21 });
    }
    return Response.json({ settings: { revision: 1, data: { enabled: false, times: ["08:00"], promotionThreshold: 10 } }, runs: [run("latest"), ...(url.searchParams.get("runId") ? [run(url.searchParams.get("runId")!)] : [])], contributions: [] });
  }) as typeof fetch;
  const view = render(<Panel/>);
  try {
    await waitFor(() => expect(view.getByText("小墨会话 old-run")).toBeDefined());
    await waitFor(() => expect(view.getByText("总结 old-run", { selector: ".ds-hotspot-summary-text" })).toBeDefined());
    fireEvent.click(view.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(calls.some(call => call.url.includes("offset=20"))).toBe(true));
    await waitFor(() => expect(view.getByRole("button", { name: /0 个热点 · 0 篇收录/ }).textContent).toContain("总结 older-run"));
    fireEvent.click(view.getByRole("button", { name: /0 个热点 · 0 篇收录/ }));
    expect(view.queryByText("小墨会话 old-run")).toBeNull();
    expect(view.getByText("小墨会话 older-run")).toBeDefined();
    await waitFor(() => expect(view.getByText("总结 older-run", { selector: ".ds-hotspot-summary-text" })).toBeDefined());
    fireEvent.change(view.getByLabelText("搜索嗅探记录"), { target: { value: "无结果" } });
    await waitFor(() => expect(calls.some(call => new URL(call.url, location.origin).searchParams.get("q") === "无结果")).toBe(true));
    expect(calls.every(call => call.method === "GET")).toBe(true);
    fireEvent.click(view.getByLabelText("关闭嗅探工作"));
    expect(document.body.style.overflow).toBe("");
    cleanup(); render(<Panel/>);
    await waitFor(() => expect(calls.some(call => call.url.includes("runId=older-run"))).toBe(true));
    expect(view.queryByRole("dialog")).toBeNull();
  } finally { cleanup(); history.replaceState(null, "", "/knowledge?view=hotspots"); globalThis.fetch = old; }
});
