import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/studio" });
for (const name of ["window", "self", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle"]) Object.defineProperty(globalThis, name, { value: (dom.window as any)[name], configurable: true });
(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
const { render, fireEvent, waitFor, cleanup, within } = await import("@testing-library/react");
const { default: SeriesPanel } = await import("../app/studio/SeriesPanel");

test("outline drawer exposes source excerpts, episode questions and gaps; schedule toggle preserves references", async () => {
  const old = globalThis.fetch, writes: any[] = [];
  const chapter = "模型怎样接住一句话";
  const item = { id: "planned", revision: 3, data: { title: "一句话里的 AI", goal: "清楚解释复杂机制", mode: "outline", outline: [chapter], currentIndex: 0, outlineStatus: "review", enabled: false, time: "09:00", timeZone: "Asia/Shanghai", references: "原始论文", readerFeedback: "请说明维度", generation: { channels: ["article"], outputs: ["text"], instruction: "" } }, plan: { id: "planned", revision: 2, data: { researchId: "plan", status: "review", feedback: "", outline: [chapter], rationale: "从具体疑问进入机制", learning: { materials: [{ id: "paper", kind: "paper", purpose: "核对机制", location: "第 2 节", evidence: [{ documentId: "doc", documentVersion: 1, paragraphId: "p1", quote: "原文解释查询与键的关系。" }] }], episodes: [{ chapter, question: "为什么词之间需要关系？", outcome: "读懂两词例子", prerequisites: [], concepts: ["查询", "键"], boundaries: ["不讨论训练"], materialIds: ["paper"], example: "沿用同一句话", depth: "可复算的维度示例", bridge: "下期计算权重", visuals: [{ question: "信息怎样流动", kind: "flow", caption: "机制示意" }] }], gaps: ["后续章节还需核查实验条件"] } } } };
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method) { writes.push(JSON.parse(String(init.body))); return Response.json({}); }
    if (String(url).endsWith("/chapters")) return Response.json({ items: [{ sequence: 1, chapter, status: "pending" }] });
    return Response.json({ items: [item], total: 1 });
  }) as typeof fetch;
  try {
    const view = render(<SeriesPanel/>);
    fireEvent.click(await view.findByRole("button", { name: "开启自动日更" }));
    await waitFor(() => assert.equal(writes.length, 1));
    assert.equal(writes[0].value.references, item.data.references); assert.equal(writes[0].value.readerFeedback, item.data.readerFeedback);
    fireEvent.click(view.getByRole("button", { name: "审核大纲" }));
    const drawer = await view.findByRole("dialog", { name: "系列大纲与创作进度" });
    assert(within(drawer).getByText("为什么词之间需要关系？"));
    assert(within(drawer).getByText("可复算的维度示例"));
    assert(within(drawer).getByText("原文解释查询与键的关系。"));
    assert(within(drawer).getByRole("button", { name: "原文 · 版本 1" }));
    assert(within(drawer).getByText("后续章节还需核查实验条件"));
    fireEvent.change(within(drawer).getByLabelText("第 1 期章节"), { target: { value: "换一个更容易理解的问题" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "让 AI 重新研究和调整" }));
    await waitFor(() => assert.equal(writes.length, 2));
    assert.deepEqual(writes[1].proposedOutline, ["换一个更容易理解的问题"]);
  } finally { cleanup(); globalThis.fetch = old; }
});

test("series editor waits for defaults, saves a separate content scope, outline and daily clock", async () => {
  const old = globalThis.fetch, writes: { url: string; body: any }[] = [];
  let resolveDefaults: (value: Response) => void = () => {};
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const address = String(url);
    if (address.endsWith("/generation-defaults")) return new Promise<Response>(resolve => { resolveDefaults = resolve; });
    if (address.endsWith("/session")) return Response.json({ token: "fixture" });
    if (init?.method) { writes.push({ url: address, body: JSON.parse(String(init.body)) }); return Response.json({}); }
    return Response.json({ items: [], total: 0 });
  }) as typeof fetch;
  try {
    const view = render(<SeriesPanel/>);
    fireEvent.click(view.getByRole("button", { name: "新建系列" }));
    fireEvent.change(view.getByLabelText("系列名称"), { target: { value: "每天认识一个 AI 概念" } });
    fireEvent.change(view.getByLabelText("系列目标"), { target: { value: "让没有技术背景的读者逐步理解 AI" } });
    assert.equal(view.queryByLabelText("系列大纲（每行一期，按顺序执行）"), null);
    fireEvent.change(view.getByLabelText("大纲基本要求（选填）"), { target: { value: "由浅入深，20期左右" } });
    fireEvent.change(view.getByLabelText("参考材料（选填）"), { target: { value: "开放教材与原始论文" } });
    fireEvent.change(view.getByLabelText("读者反馈与后续调整（选填）"), { target: { value: "需要具体例子" } });
    assert((view.getByRole("button", { name: "正在读取默认选项…" }) as HTMLButtonElement).disabled);
    resolveDefaults(Response.json({ outputs: ["title", "text", "cover_toutiao"] }));
    await waitFor(() => assert((view.getByRole("checkbox", { name: "头条文章封面" }) as HTMLInputElement).checked));
    assert(!(view.getByRole("checkbox", { name: "贴图" }) as HTMLInputElement).checked);
    fireEvent.click(view.getByRole("checkbox", { name: "贴图" }));
    fireEvent.click(view.getByRole("checkbox", { name: "开启自动日更（大纲模式需先确认大纲）" }));
    fireEvent.click(view.getByRole("button", { name: "建立任务并研究大纲" }));
    await waitFor(() => assert.equal(writes.length, 1));
    assert.match(writes[0].url, /\/series\//);
    assert.deepEqual(writes[0].body.value.generation.outputs, ["title", "text", "cover_toutiao", "cards"]);
    assert.equal(writes[0].body.value.outline, undefined);
    assert.equal(writes[0].body.value.outlinePrompt,"由浅入深，20期左右");
    assert.equal(writes[0].body.value.references,"开放教材与原始论文");
    assert.equal(writes[0].body.value.readerFeedback,"需要具体例子");
    assert.equal(writes[0].body.value.timeZone, "Asia/Shanghai");
    assert.equal(writes[0].body.value.enabled, true);
    assert.equal(writes[0].body.expectedRevision, 0);
  } finally { cleanup(); globalThis.fetch = old; }
});

test("failed episodes show the reason and continue the same episode without overwriting series defaults", async () => {
  const old = globalThis.fetch, writes: any[] = [];
  const item = { id: "series-one", revision: 3, data: { title: "从零学 Transformer", goal: "理解模型的工作原理", audience: "初学者", mode: "outline", outline: ["理解注意力", "学习计算"], currentIndex: 0, currentEpisodeId: "series-one:1", enabled: true, time: "09:00", timeZone: "Asia/Shanghai", nextAt: "2026-11-18T01:00:00Z", generation: { channels: ["article"], outputs: ["title", "text"], instruction: "解释例子" } }, currentEpisode: { id: "series-one:1", revision: 2, data: { sequence: 1, status: "failed", chapter: "理解注意力", projectId: "project-one", failureReason: "达到时间限制" } } };
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method) { writes.push({ url: String(url), body: JSON.parse(String(init.body)) }); return Response.json({ episode: item.currentEpisode }); }
    return Response.json({ items: [item], total: 1 });
  }) as typeof fetch;
  try {
    const view = render(<SeriesPanel/>);
    await waitFor(() => assert(view.getByText(/达到时间限制/)));
    assert.equal(view.getByRole("link", { name: "打开本期作品与会话" }).getAttribute("href"), "/projects/project-one");
    fireEvent.click(view.getByRole("button", { name: "继续完成本期" }));
    await waitFor(() => assert.equal(writes.length, 1));
    assert.equal(writes[0].url, "/api/studio/series/series-one/run");
    assert.equal(writes[0].body.retry, true);
    assert(writes[0].body.idempotencyKey);
    assert((view.getByRole("button",{name:"生成下一期（第 2 期）"}) as HTMLButtonElement).disabled);
  } finally { cleanup(); globalThis.fetch = old; }
});

test("review edits AI chapters and explicitly approves the reviewed revision; no episode action before approval", async () => {
  const old = globalThis.fetch, writes: any[] = [];
  const item = { id: "course", revision: 4, data: { title: "从零学 Transformer", goal: "理解注意力机制", audience: "初学者", mode: "outline", outlineStatus: "review", outline: ["注意力的动机", "计算注意力"], currentIndex: 0, enabled: true, time: "09:00", timeZone: "Asia/Shanghai", nextAt: "2026-11-18T01:00:00Z", generation: { channels: ["article"], outputs: ["title", "text"], instruction: "" } }, plan: { id: "course", revision: 2, data: {researchId:"plan-research",status:"review",outline:["注意力的动机","计算注意力"],rationale:"由浅入深",feedback:""} } };
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method) { writes.push({url:String(url),body:JSON.parse(String(init.body))}); return Response.json({}); }
    return Response.json({items:[item],total:1});
  }) as typeof fetch;
  try {
    const view = render(<SeriesPanel/>);
    await waitFor(() => assert(view.getByRole("button", { name: "审核大纲" })));
    assert.equal(view.queryByRole("dialog"), null);
    fireEvent.click(view.getByRole("button", { name: "审核大纲" }));
    assert(view.getByRole("dialog", { name: "系列大纲与创作进度" }));
    assert(view.getByText("大纲待审核"));
    assert((view.getByRole("button", {name:"生成第 1 期"}) as HTMLButtonElement).disabled);
    fireEvent.change(view.getByLabelText("第 2 期章节"),{target:{value:"用例子计算注意力"}});
    fireEvent.click(view.getByRole("button",{name:"确认大纲，开始系列任务"}));
    await waitFor(() => assert.equal(writes.length,1));
    assert.equal(writes[0].url,"/api/studio/series/course/outline/approve");
    assert.deepEqual(writes[0].body,{expectedRevision:4,planRevision:2,outline:["注意力的动机","用例子计算注意力"]});
  } finally { cleanup(); globalThis.fetch=old; }
});

test("unchecking the outline uses ongoing topic research without requesting a plan", async () => {
  const old = globalThis.fetch, writes: any[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method) { writes.push({url:String(url),body:JSON.parse(String(init.body))}); return Response.json({}); }
    if (String(url).endsWith("/generation-defaults")) return Response.json({outputs:["title","text"]});
    return Response.json({items:[],total:0});
  }) as typeof fetch;
  try {
    const view=render(<SeriesPanel/>);
    fireEvent.click(view.getByRole("button",{name:"新建系列"}));
    fireEvent.change(view.getByLabelText("系列名称"),{target:{value:"每天了解AI"}});
    fireEvent.change(view.getByLabelText("系列目标"),{target:{value:"每天研究一个AI新问题"}});
    fireEvent.click(view.getByRole("checkbox",{name:"由 AI 生成系列大纲"}));
    assert.equal(view.queryByLabelText("大纲基本要求（选填）"),null);
    await waitFor(() => assert(!(view.getByRole("button",{name:"保存系列"}) as HTMLButtonElement).disabled));
    fireEvent.click(view.getByRole("button",{name:"保存系列"}));
    await waitFor(() => assert.equal(writes.length,1));
    assert.equal(writes[0].body.value.mode,"ongoing");
  } finally {cleanup();globalThis.fetch=old;}
});

test("outline drawer shows full names, episode status, article links and restores focus on close", async () => {
  const old = globalThis.fetch;
  const longName = "从零理解 Transformer：为什么注意力机制能够连接上下文，以及它在真实语言任务中解决的具体问题与边界";
  const outline = [longName, "自注意力的计算步骤", "多头注意力的作用", "实践与总结"];
  const item = { id: "course", revision: 8, data: { title: longName, goal: "逐步理解机制", mode: "outline", outlineStatus: "approved", outline, currentIndex: 1, enabled: false, time: "09:00", timeZone: "Asia/Shanghai", generation: { channels: ["article"], outputs: ["title", "text"], instruction: "" } } };
  const progress = outline.map((chapter, index) => ({ sequence: index + 1, chapter, status: ["completed", "running", "failed", "pending"][index], ...(index < 3 ? {projectId: "article-" + index, articleTitle: "实际作品标题 " + index} : {}), ...(index === 2 ? {failureReason:"图片任务未完成"} : {}) }));
  globalThis.fetch = (async (url: string | URL | Request) => Response.json(String(url).endsWith("/chapters") ? {items:progress} : {items:[item],total:1})) as typeof fetch;
  try {
    const view = render(<SeriesPanel/>);
    await waitFor(() => assert(view.getByRole("button", {name:"查看大纲与进度"})));
    assert.equal(view.queryByRole("dialog"),null);
    const button = view.getByRole("button", {name:"查看大纲与进度"}); button.focus(); fireEvent.click(button);
    const drawer = view.getByRole("dialog", {name:"系列大纲与创作进度"});
    await waitFor(() => assert(view.getByRole("link", {name:"进入文章 · 第 1 期"})));
    assert(within(drawer).getByRole("heading", {level:3,name:longName}));
    for(const status of ["已完成","正在研究与创作","本期未完成","尚未开始"]) assert(drawer.textContent?.includes(status));
    assert(drawer.textContent?.includes("图片任务未完成"));
    assert.equal(view.getByRole("link",{name:"进入文章 · 第 2 期"}).getAttribute("href"),"/projects/article-1");
    assert.equal(view.queryByRole("link",{name:"进入文章 · 第 4 期"}),null);
    assert.equal(document.body.style.overflow,"hidden");
    fireEvent.click(view.getByRole("button",{name:"关闭系列大纲"}));
    assert.equal(view.queryByRole("dialog"),null); assert.equal(document.activeElement,button); assert.equal(document.body.style.overflow,"");
  } finally { cleanup(); globalThis.fetch=old; }
});

test("completed series episode exposes a separate next episode action with the exact sequence", async () => {
  const old = globalThis.fetch, writes: any[] = [];
  const item = {id:"course",revision:5,data:{title:"每天理解AI",goal:"理解模型机制",mode:"ongoing",outline:[],currentIndex:1,enabled:false,time:"09:00",timeZone:"Asia/Shanghai",generation:{channels:["article"],outputs:["title","text"],instruction:""}}};
  globalThis.fetch=(async (url: string | URL | Request, init?: RequestInit) => {
    if(init?.method){writes.push({url:String(url),body:JSON.parse(String(init.body))});return Response.json({});}
    return Response.json({items:[item],total:1});
  }) as typeof fetch;
  try {
    const view=render(<SeriesPanel/>);
    await waitFor(()=>assert(view.getByRole("button",{name:"生成下一期（第 2 期）"})));
    assert.equal(view.queryByRole("button",{name:"继续完成本期"}),null);
    fireEvent.click(view.getByRole("button",{name:"生成下一期（第 2 期）"}));
    await waitFor(()=>assert.equal(writes.length,1));
    assert.equal(writes[0].url,"/api/studio/series/course/next");
    assert.equal(writes[0].body.expectedSequence,2); assert(writes[0].body.idempotencyKey);
  } finally {cleanup();globalThis.fetch=old;}
});

test("series history opens in a right drawer and links each saved episode to its article", async () => {
  const old = globalThis.fetch;
  const item = { id: "history-series", revision: 3, data: { title: "每天理解 AI", goal: "理解真实变化", mode: "ongoing", outline: [], currentIndex: 2, enabled: false, time: "09:00", timeZone: "Asia/Shanghai", generation: { channels: ["article"], outputs: ["title", "text"], instruction: "" } } };
  const episodes = { items: [
    { id: "history-series:2", revision: 2, data: { seriesId: "history-series", sequence: 2, title: "为什么模型现在能处理更长的上下文", chapter: "为什么模型现在能处理更长的上下文", status: "completed", projectId: "article-two", summary: "本期解释上下文窗口变化。" } },
    { id: "history-series:1", revision: 1, data: { seriesId: "history-series", sequence: 1, title: "聊天机器人为什么会接住你的话", chapter: "聊天机器人为什么会接住你的话", status: "failed", projectId: "article-one", failureReason: "文本审校未完成" } },
  ], total: 2 };
  globalThis.fetch = (async (url: string | URL | Request) => String(url).includes("/episodes") ? Response.json(episodes) : Response.json({ items: [item], total: 1 })) as typeof fetch;
  try {
    const view = render(<SeriesPanel/>);
    await waitFor(() => assert(view.getByRole("button", { name: "查看系列历史" })));
    const opener = view.getByRole("button", { name: "查看系列历史" }); opener.focus(); fireEvent.click(opener);
    const drawer = view.getByRole("dialog", { name: "系列历史" });
    await waitFor(() => assert(within(drawer).getByText("共 2 期记录")));
    assert(within(drawer).getByText("为什么模型现在能处理更长的上下文"));
    assert(within(drawer).getByText("文本审校未完成"));
    assert.equal(within(drawer).getByRole("link", { name: "进入文章 · 第 2 期" }).getAttribute("href"), "/projects/article-two");
    assert.equal(within(drawer).getByRole("link", { name: "进入文章 · 第 1 期" }).getAttribute("href"), "/projects/article-one");
    assert.equal(document.body.style.overflow, "hidden");
    fireEvent.click(view.getByRole("button", { name: "关闭系列历史" }));
    assert.equal(view.queryByRole("dialog", { name: "系列历史" }), null); assert.equal(document.activeElement, opener); assert.equal(document.body.style.overflow, "");
  } finally { cleanup(); globalThis.fetch = old; }
});
