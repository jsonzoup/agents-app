import { test, expect } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/projects/p" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: ChannelPreview } = await import("../app/studio/ChannelPreview");
const { default: ContentCatalog } = await import("../app/studio/ContentCatalog");
const { default: RichArticleBody } = await import("../app/studio/RichArticleBody");
const value = { title: "完整标题", shortTitle: "短标题", shortBody: "这是独立的小红书短正文。", body: "第一段。\n\n第二段。", contentRevision: 2, contentHash: "hash", layout: { revision: 1, data: { projectId: "p", contentRevision: 2, contentHash: "hash", stale: false, value: { richArticle: [{ afterParagraph: 1, assetId: "inline", caption: "机制解释" }], cards: ["card-1", "card-2"], coverLandscape: "wide", coverToutiao: "toutiao-wide", coverPortrait: "tall", videos: { landscape: { assetId: "movie-wide", coverAssetId: "wide" }, portrait: { assetId: "movie-tall", coverAssetId: "tall" } } } } } };
const footers = { wechat: "公众号结尾", toutiao: "头条结尾" };
const previewResponse = (url: string, composition: unknown = value) => Response.json(url.endsWith("/channel-footers") ? footers : composition);

test("all channel previews share saved text and ordered assets; changing preview never mutates or starts generation", async () => {
  const old = globalThis.fetch, requests: { url: string; method?: string }[] = [];
  const clipboardProperty = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  globalThis.fetch = (async (url: string, init?: RequestInit) => { requests.push({ url, method: init?.method }); return previewResponse(url); }) as typeof fetch;
  const view = render(<ChannelPreview projectId="p" revision={2} title={value.title} shortTitle={value.shortTitle} shortBody={value.shortBody} body={value.body} topics={["AI", "模型安全"]}/>);
  try {
    await waitFor(() => expect(view.container.querySelector('img[src$="inline"]')).not.toBeNull());
    expect(view.container.querySelector('[aria-label="公众号封面"] img')?.getAttribute("src")).toBe("/api/studio/assets/wide");
    expect(view.getByLabelText("发布话题").textContent).toBe("#AI#模型安全");
    const article = view.container.querySelector("article")!; expect(article.textContent!.indexOf("第一段")).toBeLessThan(article.textContent!.indexOf("机制解释")); expect(article.textContent!.indexOf("机制解释")).toBeLessThan(article.textContent!.indexOf("第二段"));
    fireEvent.click(view.getByRole("button", { name: "小红书" }));
    expect(view.container.querySelector("article")?.textContent).toContain(value.shortBody);
    expect(view.container.querySelector("article")?.textContent).not.toContain("第一段。");
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied = text; } } });
    fireEvent.click(view.getByRole("button", { name: "复制内容" }));
    await waitFor(() => expect(copied).toBe(`短标题\n\n${value.shortBody}\n\n#AI #模型安全`));
    expect(await view.findByRole("button", { name: "已复制纯文本" })).toBeTruthy();
    expect(view.getByLabelText("发布话题").textContent).toContain("#模型安全");
    expect(view.getByRole("heading", { name: "短标题" })).toBeTruthy();
    expect(view.container.querySelector('img')?.src).toEndWith("card-1");
    fireEvent.click(view.getByRole("button", { name: "下一张" })); expect(view.container.querySelector('img')?.src).toEndWith("card-2");
    fireEvent.click(view.getByRole("button", { name: "抖音" })); expect(view.container.querySelector('video')?.poster).toEndWith("tall");
    fireEvent.click(view.getByRole("button", { name: "横版 16:9" })); expect(view.container.querySelector('video')?.src).toEndWith("movie-wide");
    fireEvent.click(view.getByRole("button", { name: "视频号" })); expect(view.container.querySelector('video')?.poster).toEndWith("wide");
    fireEvent.click(view.getByRole("button", { name: "头条" })); expect(view.container.querySelector('img[src$="inline"]')).not.toBeNull();
    expect(view.container.querySelector('[aria-label="头条封面"] img')?.getAttribute("src")).toBe("/api/studio/assets/toutiao-wide");
    expect(requests.map(request => request.url).sort()).toEqual(["/api/studio/channel-footers", "/api/studio/projects/p/composition"]);
    expect(requests.every(request => !request.method || request.method === "GET")).toBe(true);
    view.rerender(<ChannelPreview projectId="p" revision={2} title={value.title} shortTitle="人工修改" body={value.body}/>);
    expect(view.container.querySelector('img')).toBeNull(); expect(view.getAllByRole("status").some(item => item.textContent?.includes("旧排版"))).toBe(true);
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    view.rerender(<ChannelPreview projectId="different-project" revision={2} title={value.title} shortTitle={value.shortTitle} shortBody={value.shortBody} body={value.body}/>);
    expect(view.container.querySelector('img')).toBeNull();
  } finally {
    cleanup(); globalThis.fetch = old;
    if (clipboardProperty) Object.defineProperty(navigator, "clipboard", clipboardProperty); else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("WeChat clipboard HTML carries portable section heading styles", async () => {
  const oldFetch = globalThis.fetch;
  const clipboardProperty = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const itemProperty = Object.getOwnPropertyDescriptor(globalThis, "ClipboardItem");
  const body = "## 机制如何运转\n第一段。\n\n### 关键证据\n第二段。";
  class ClipboardFixture {
    constructor(readonly content: Record<string, Blob>) {}
  }
  let payload: Record<string, Blob> | undefined;
  Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, value: ClipboardFixture });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write: async ([item]: ClipboardFixture[]) => { payload = item.content; } } });
  globalThis.fetch = (async (url: string) => previewResponse(url, { ...value, body })) as typeof fetch;
  const view = render(<ChannelPreview projectId="p" revision={2} title={value.title} shortTitle={value.shortTitle} body={body}/>);
  try {
    await waitFor(() => expect(view.container.querySelector('img[src$="inline"]')).not.toBeNull());
    fireEvent.click(await view.findByRole("button", { name: "复制内容" }));
    await waitFor(() => expect(payload?.["text/html"]).toBeDefined());
    const pasted = document.createElement("div");
    pasted.innerHTML = await payload!["text/html"].text();
    const section = pasted.querySelector("h2")!;
    expect(section.textContent).toBe("机制如何运转");
    expect(section.style.marginTop).toBe("24px");
    expect(section.querySelector("strong")?.style.fontSize).toBe("20px");
    expect(section.querySelector("strong")?.style.fontWeight).toBe("700");
    expect(pasted.querySelector("h3 strong")?.textContent).toBe("关键证据");
    expect((pasted.querySelector("h3 strong") as HTMLElement).style.fontSize).toBe("18px");
    expect(pasted.querySelector("p")?.textContent).toBe("第一段。");
    expect(pasted.querySelector('[data-paragraph="1"] figcaption')?.textContent).toBe("机制解释");
    expect(pasted.querySelector('.ds-wechat-footer')?.textContent).toBe(footers.wechat);
    expect(await payload!["text/plain"].text()).toContain(body);
    expect(view.container.querySelector("h2")?.getAttribute("style")).toBeNull();
  } finally {
    cleanup(); globalThis.fetch = oldFetch;
    if (clipboardProperty) Object.defineProperty(navigator, "clipboard", clipboardProperty); else Reflect.deleteProperty(navigator, "clipboard");
    if (itemProperty) Object.defineProperty(globalThis, "ClipboardItem", itemProperty); else Reflect.deleteProperty(globalThis, "ClipboardItem");
  }
});

test("Xiaohongshu never substitutes the full article when short text is missing", async()=>{
  const old=globalThis.fetch;globalThis.fetch=(async(url: string)=>previewResponse(url)) as unknown as typeof fetch;
  const view=render(<ChannelPreview projectId="p" revision={2} title={value.title} shortTitle={value.shortTitle} body={value.body}/>);
  try{
    fireEvent.click(view.getByRole("button",{name:"小红书"}));
    expect(view.container.querySelector("article")?.textContent).not.toContain("第一段。");
    expect(view.container.textContent).toContain("尚未生成短正文");
    fireEvent.click(view.getByRole("button",{name:"公众号"}));
    expect(view.container.querySelector("article")?.textContent).toContain("第一段。");
  }finally{cleanup();globalThis.fetch=old;}
});

test("content catalog exposes all reusable formats and targeted regeneration instead of channel duplication", async () => {
  const old = globalThis.fetch, chosen: string[] = [];
  globalThis.fetch = (async () => Response.json(value)) as unknown as typeof fetch;
  const view = render(<ContentCatalog projectId="p" revision={2} title={value.title} shortTitle={value.shortTitle} shortBody={value.shortBody} body={value.body} topics={["AI"]} onGenerate={kind => chosen.push(kind)} onEdit={() => {}} onPreview={() => {}}/>);
  try {
    await waitFor(() => expect(view.container.querySelectorAll('.ds-content-tile')).toHaveLength(14));
    await waitFor(() => expect(view.container.querySelector('video')).not.toBeNull());
    expect(view.queryByRole("button", { name: "渠道预览" })).toBeNull();
    expect(view.getAllByRole("button", { name: "预览" }).length).toBeGreaterThan(0);
    const cards = [...view.container.querySelectorAll('.ds-content-tile')].find(tile => tile.querySelector('h3')?.textContent === "贴图")!;
    const rich = view.getByRole("region", { name: "图文正文与插图位置" });
    expect(rich.querySelector('[data-paragraph="1"] img')?.getAttribute("src")).toBe("/api/studio/assets/inline");
    expect(rich.textContent!.indexOf("第一段。")).toBeLessThan(rich.textContent!.indexOf("第 1 段后"));
    expect(rich.textContent!.indexOf("机制解释")).toBeLessThan(rich.textContent!.indexOf("第二段。"));
    const plain = [...view.container.querySelectorAll('.ds-content-tile')].find(tile => tile.querySelector('h3')?.textContent === "纯文字正文")!;
    expect(plain.querySelector("img")).toBeNull(); expect(plain.textContent).toContain(value.body);
    fireEvent.click(cards.querySelector('button')!); expect(chosen).toEqual(["cards"]);
    const topics = [...view.container.querySelectorAll('.ds-content-tile')].find(tile => tile.querySelector('h3')?.textContent === "话题")!;
    expect(topics.textContent).toContain("#AI"); fireEvent.click(topics.querySelector('button')!); expect(chosen).toEqual(["cards", "topics"]);
    expect(view.container.querySelectorAll('video')).toHaveLength(2);
    view.rerender(<ContentCatalog projectId="p" revision={3} title={value.title} shortTitle={value.shortTitle} shortBody={value.shortBody} body={value.body} onGenerate={kind => chosen.push(kind)} onEdit={() => {}} onPreview={() => {}}/>);
    expect(view.container.querySelectorAll('video,img')).toHaveLength(0);
    view.rerender(<ContentCatalog projectId="p" revision={2} title={value.title} shortTitle={value.shortTitle} body="人工修改" onGenerate={kind => chosen.push(kind)} onEdit={() => {}} onPreview={() => {}}/>);
    expect(view.container.querySelectorAll('video')).toHaveLength(0);
    expect(view.getByRole("region", { name: "图文正文与插图位置" }).querySelector("img")).toBeNull();
    expect(view.container.textContent).toContain("待更新");
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    view.rerender(<ContentCatalog projectId="different-project" revision={2} title={value.title} shortTitle={value.shortTitle} shortBody={value.shortBody} body={value.body} onGenerate={kind => chosen.push(kind)} onEdit={() => {}} onPreview={() => {}}/>);
    expect(view.container.querySelectorAll('video,img')).toHaveLength(0);
  } finally { cleanup(); globalThis.fetch = old; }
});

test("channel preview hides an old response as soon as the authoritative project revision advances", async () => {
  const old = globalThis.fetch;
  globalThis.fetch = (async (url: string) => previewResponse(url)) as unknown as typeof fetch;
  const view = render(<ChannelPreview projectId="p" revision={2} title={value.title} shortTitle={value.shortTitle} shortBody={value.shortBody} body={value.body}/>);
  try {
    await waitFor(() => expect(view.container.querySelector("img")).not.toBeNull());
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    view.rerender(<ChannelPreview projectId="p" revision={3} title={value.title} shortTitle={value.shortTitle} shortBody={value.shortBody} body={value.body}/>);
    expect(view.container.querySelector("img")).toBeNull();
  } finally { cleanup(); globalThis.fetch = old; }
});

test("slow composition requests are never overlapped by polling", async () => {
  const oldFetch = globalThis.fetch, oldInterval = globalThis.setInterval, oldClear = globalThis.clearInterval;
  const fakeTimer = {} as ReturnType<typeof setInterval>;
  let poll: () => void = () => {}, resolve!: (response: Response) => void, requests = 0;
  globalThis.setInterval = ((callback: () => void, delay: number) => { if (delay === 4000) { poll = callback; return fakeTimer; } return oldInterval(callback, delay); }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((id: ReturnType<typeof setInterval>) => { if (id !== fakeTimer) oldClear(id); }) as typeof clearInterval;
  globalThis.fetch = ((url: string) => {
    if (url.endsWith("/channel-footers")) return Promise.resolve(Response.json(footers));
    requests++; return new Promise<Response>(done => { resolve = done; });
  }) as unknown as typeof fetch;
  const view = render(<ChannelPreview projectId="p" revision={2} title={value.title} shortTitle={value.shortTitle} shortBody={value.shortBody} body={value.body}/>);
  try {
    poll(); poll(); expect(requests).toBe(1);
    resolve(Response.json(value)); await waitFor(() => expect(view.container.querySelector("img")).not.toBeNull());
    await waitFor(() => { poll(); expect(requests).toBe(2); }); poll(); expect(requests).toBe(2);
  } finally { cleanup(); globalThis.fetch = oldFetch; globalThis.setInterval = oldInterval; globalThis.clearInterval = oldClear; }
});

test("rich article renders every saved image at its paragraph position, preserving order within a position", () => {
  const view = render(<RichArticleBody body={"开场。\n\n\n## 机制如何运转\n解释机制。\n\n结论。"} illustrations={[
    { afterParagraph: 2, assetId: "second", caption: "机制图" },
    { afterParagraph: 1, assetId: "first", caption: "开场图" },
    { afterParagraph: 2, assetId: "third", caption: "对照图" },
  ]} showPositions/>);
  try {
    expect([...view.container.querySelectorAll("img")].map(img => img.getAttribute("src"))).toEqual(["/api/studio/assets/first", "/api/studio/assets/second", "/api/studio/assets/third"]);
    expect(view.container.querySelector('[data-paragraph="1"]')?.textContent).toContain("开场图");
    expect(view.container.querySelector('[data-paragraph="2"] h2')?.textContent).toBe("机制如何运转");
    expect(view.container.querySelector('[data-paragraph="2"]')?.querySelectorAll("figure")).toHaveLength(2);
    expect(view.container.querySelector('[data-paragraph="3"]')?.querySelector("figure")).toBeNull();
  } finally { cleanup(); }
});

test("article channels disclose missing cover and illustrations without starting generation", async () => {
  const old = globalThis.fetch;
  globalThis.fetch = (async (url: string) => previewResponse(url, { ...value, layout: null })) as unknown as typeof fetch;
  const view = render(<ChannelPreview projectId="p" revision={2} title={value.title} shortTitle={value.shortTitle} shortBody={value.shortBody} body={value.body}/>);
  try {
    await waitFor(() => expect(view.getAllByRole("status").length).toBe(2));
    for (const channel of ["公众号", "头条"]) {
      fireEvent.click(view.getByRole("button", { name: channel }));
      expect(view.container.textContent).toContain("尚未关联对应渠道封面"); expect(view.container.textContent).toContain("尚未关联正文插图");
      expect(view.container.querySelector("img")).toBeNull(); expect(view.container.textContent).toContain("第一段。");
    }
  } finally { cleanup(); globalThis.fetch = old; }
});
