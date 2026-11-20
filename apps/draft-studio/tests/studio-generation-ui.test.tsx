import { test, expect } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/projects/p" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: GenerationDialog } = await import("../app/studio/GenerationDialog");
const { AssetPanel, EvidencePanel } = await import("../app/studio/ProjectMaterials");
test("generation selection asks only for content, supports image-only reruns and failed submission retry", async () => {
  let submitted: any, fail = true;
  const view = render(<GenerationDialog current="article" initialOutputs={["title", "topics", "text"]} existing onClose={() => {}} onSubmit={async value => { if (fail) throw Error("作品版本已变化"); submitted = value; }}/>);
  try {
    expect(view.queryByText("预览渠道 · 可多选")).toBeNull();
    expect(view.queryByLabelText("公众号")).toBeNull();
    fireEvent.click(view.getByRole("checkbox", { name: "话题" })); fireEvent.click(view.getByRole("checkbox", { name: "标题" })); fireEvent.click(view.getByRole("checkbox", { name: "纯文字正文" })); fireEvent.click(view.getByRole("checkbox", { name: "公众号宽幅封面" }));
    fireEvent.change(view.getByLabelText("补充要求（可选）"), { target: { value: "仅重新画图" } });
    fireEvent.click(view.getByRole("button", { name: "交给小墨生成" }));
    await waitFor(() => expect(view.getByRole("alert").textContent).toContain("作品版本已变化"));
    fail = false; fireEvent.click(view.getByRole("button", { name: "交给小墨生成" }));
    await waitFor(() => expect(submitted).toEqual({ channels: ["article"], outputs: ["cover_landscape"], instruction: "仅重新画图" }));
  } finally { cleanup(); }
});

test("generation defaults include every non-video format and remember changes for each project", async () => {
  const old = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ outputs: null })) as unknown as typeof fetch;
  window.localStorage.clear();
  let view = render(<GenerationDialog projectId="remember-a" onClose={() => {}} onSubmit={async () => {}}/>);
  try {
    await waitFor(() => expect(view.getByRole("button", { name: "将当前选择保存为默认" }).hasAttribute("disabled")).toBe(false));
    const boxes = view.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes).toHaveLength(14);
    expect(boxes.filter(box => box.checked)).toHaveLength(12);
    expect((view.getByRole("checkbox", { name: "横版视频与封面" }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(view.getByRole("checkbox", { name: "贴图" }));
    fireEvent.click(view.getByRole("checkbox", { name: "横版视频与封面" }));
    view.unmount();
    view = render(<GenerationDialog projectId="remember-a" onClose={() => {}} onSubmit={async () => {}}/>);
    await waitFor(() => expect(view.getByRole("button", { name: "将当前选择保存为默认" }).hasAttribute("disabled")).toBe(false));
    expect((view.getByRole("checkbox", { name: "贴图" }) as HTMLInputElement).checked).toBe(false);
    expect((view.getByRole("checkbox", { name: "横版视频与封面" }) as HTMLInputElement).checked).toBe(true);
    view.unmount();
    view = render(<GenerationDialog projectId="remember-b" savedOutputs={["title", "text"]} onClose={() => {}} onSubmit={async () => {}}/>);
    await waitFor(() => expect(view.getByRole("button", { name: "将当前选择保存为默认" }).hasAttribute("disabled")).toBe(false));
    expect((view.getByRole("checkbox", { name: "贴图" }) as HTMLInputElement).checked).toBe(false);
    expect((view.getByRole("checkbox", { name: "纯文字正文" }) as HTMLInputElement).checked).toBe(true);
    expect((view.getAllByRole("checkbox") as HTMLInputElement[]).filter(box => box.checked)).toHaveLength(2);
  } finally { cleanup(); window.localStorage.clear(); globalThis.fetch = old; }
});

test("saved defaults apply across projects while single-item generation keeps its explicit selection", async () => {
  const old = globalThis.fetch;
  let stored: string[] | null = null;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input.endsWith("/session")) return Response.json({ token: "test" });
    if (init?.method === "PUT") stored = JSON.parse(String(init.body)).outputs;
    return Response.json({ outputs: stored });
  }) as typeof fetch;
  try {
    let view = render(<GenerationDialog projectId="defaults-a" onClose={() => {}} onSubmit={async () => {}}/>);
    await waitFor(() => expect(view.getByRole("button", { name: "将当前选择保存为默认" }).hasAttribute("disabled")).toBe(false));
    for (const box of view.getAllByRole("checkbox") as HTMLInputElement[]) if (box.checked) fireEvent.click(box);
    fireEvent.click(view.getByRole("checkbox", { name: "标题" }));
    fireEvent.click(view.getByRole("checkbox", { name: "横版视频与封面" }));
    fireEvent.click(view.getByRole("button", { name: "将当前选择保存为默认" }));
    await waitFor(() => expect(stored).toEqual(["title", "video_landscape"]));
    view.unmount();
    view = render(<GenerationDialog projectId="defaults-b" savedOutputs={["text"]} onClose={() => {}} onSubmit={async () => {}}/>);
    await waitFor(() => expect((view.getByRole("checkbox", { name: "横版视频与封面" }) as HTMLInputElement).checked).toBe(true));
    expect((view.getAllByRole("checkbox") as HTMLInputElement[]).filter(box => box.checked)).toHaveLength(2);
    view.unmount();
    view = render(<GenerationDialog initialOutputs={["summary"]} onClose={() => {}} onSubmit={async () => {}}/>);
    expect((view.getAllByRole("checkbox") as HTMLInputElement[]).filter(box => box.checked)).toHaveLength(1);
    expect((view.getByRole("checkbox", { name: "摘要" }) as HTMLInputElement).checked).toBe(true);
  } finally { cleanup(); window.localStorage.clear(); globalThis.fetch = old; }
});
test("images and movies render directly while ZIP files stay in optional downloads with separate pagination queries", async () => {
  const old = globalThis.fetch, requests: string[] = [];
  globalThis.fetch = (async (url: string) => {
    requests.push(url); const view = new URL(url, "http://localhost").searchParams.get("view");
    return Response.json({ total: 1, items: [{ id: view, data: { title: view, role: view === "files" ? "video_project" : view === "video" ? "video" : "cover", mime: view === "files" ? "application/zip" : view === "video" ? "video/mp4" : "image/png", bytes: 100, stale: false } }] });
  }) as typeof fetch;
  const view = render(<AssetPanel projectId="p"/>);
  try {
    await waitFor(() => expect(view.container.querySelector('img')?.getAttribute("src")).toBe("/api/studio/assets/images"));
    expect(view.container.querySelector('.ds-asset-grid')?.textContent).not.toContain("视频工程包");
    expect(view.container.querySelector('details')?.hasAttribute("open")).toBe(false);
    view.rerender(<AssetPanel projectId="p" video/>);
    await waitFor(() => expect(view.container.querySelector('video')?.getAttribute("src")).toBe("/api/studio/assets/video"));
    expect(view.container.querySelector('video')?.hasAttribute("controls")).toBe(true);
    expect(requests.some(url => url.includes("view=video"))).toBe(true);
  } finally { cleanup(); globalThis.fetch = old; }
});

test("narration cards expose scene numbers, one-line text and full hover copy", async () => {
  const old = globalThis.fetch, narration = "第一幕的完整口播文案，包含开场、背景与事实边界。";
  globalThis.fetch = (async (url: string) => Response.json(url.includes("view=files") ? { total: 0, items: [] } : { total: 1, items: [{ id: "voice-1", data: { role: "narration", mime: "audio/wav", bytes: 100, stale: false, narration: { sequence: 1, sceneId: "opening", text: narration } } }] })) as unknown as typeof fetch;
  const view = render(<AssetPanel projectId="p" video/>);
  try {
    await waitFor(() => expect(view.getByRole("heading", { name: "1. 口播音频" })).toBeTruthy());
    const excerpt = view.container.querySelector(".ds-narration-excerpt")!;
    expect(excerpt.textContent).toBe(narration); expect(excerpt.getAttribute("title")).toBe(narration);
    expect(view.container.querySelector("audio")?.hasAttribute("controls")).toBe(true);
  } finally { cleanup(); globalThis.fetch = old; }
});

test("material navigation sends purpose-specific queries for cards, rich images and video directions", async () => {
  const old=globalThis.fetch, requests:URL[]=[];
  globalThis.fetch=(async(input:string)=>{const url=new URL(input,"http://localhost");requests.push(url);return Response.json({total:0,items:[]});}) as typeof fetch;
  const view=render(<AssetPanel projectId="p"/>);
  const has=(category:string)=>requests.some(url=>url.searchParams.get("category")===category);
  try {
    await waitFor(()=>expect(has("cards")).toBe(true));
    fireEvent.click(view.getByRole("button",{name:"图文的插图"}));
    await waitFor(()=>expect(has("rich_article")).toBe(true));
    view.rerender(<AssetPanel projectId="p" video/>);
    await waitFor(()=>expect(has("voice")).toBe(true));
    fireEvent.click(view.getByRole("button",{name:"横版"}));
    await waitFor(()=>expect(has("landscape_video")).toBe(true));
    fireEvent.click(view.getByRole("button",{name:"封面"}));
    await waitFor(()=>expect(has("landscape_cover")).toBe(true));
    fireEvent.click(view.getByRole("button",{name:"竖版"}));
    await waitFor(()=>expect(has("portrait_video")).toBe(true));
    fireEvent.click(view.getByRole("button",{name:"封面"}));
    await waitFor(()=>expect(has("portrait_cover")).toBe(true));
    expect(requests.every(url=>url.searchParams.has("category"))).toBe(true);
  } finally {cleanup();globalThis.fetch=old;}
});

test("historical assets stay collapsed until requested and can be selected by content version", async () => {
  const old = globalThis.fetch, requests: URL[] = [];
  globalThis.fetch = (async (input: string) => {
    const url = new URL(input, "http://localhost"); requests.push(url);
    const history = url.searchParams.get("scope") === "history", files = url.searchParams.get("view") === "files";
    if (!history) return Response.json({ total: files ? 0 : 1, currentRevision: 3, items: files ? [] : [{ id: "current-cover", data: { role: "cover", mime: "image/png", bytes: 100, sourceRevision: 3, stale: false } }] });
    if (files) return Response.json({ total: 0, historyVersions: [{ revision: 1, total: 1 }], items: [] });
    return Response.json({ total: 1, historyVersions: [{ revision: 1, total: 1 }], items: [{ id: "old-cover", data: { role: "cover", mime: "image/png", bytes: 100, sourceRevision: 1, stale: true } }] });
  }) as typeof fetch;
  const view = render(<AssetPanel projectId="p"/>);
  try {
    await waitFor(() => expect(view.container.querySelector('img')?.getAttribute("src")).toBe("/api/studio/assets/current-cover"));
    const history = Array.from(view.container.querySelectorAll("details")).find(item=>item.querySelector("summary")?.textContent==="历史版本")!;
    expect(history.open).toBe(false); expect(view.container.querySelector('img[src="/api/studio/assets/old-cover"]')).toBeNull();
    fireEvent.click(history.querySelector("summary")!);
    await waitFor(() => expect(view.container.querySelector('img[src="/api/studio/assets/old-cover"]')).not.toBeNull());
    expect(view.getByLabelText("历史内容版本").textContent).toContain("内容版本 1");
    expect(requests.some(url => url.searchParams.get("scope") === "current" && url.searchParams.get("revision") === null)).toBe(true);
    expect(requests.some(url => url.searchParams.get("scope") === "history" && url.searchParams.get("revision") === "1")).toBe(true);
  } finally { cleanup(); globalThis.fetch = old; }
});

test("switching project or media view clears old files immediately, including during failed reloads", async () => {
  const old = globalThis.fetch;
  globalThis.fetch = (async (url: string) => Response.json({ total: 1, items: [{ id: url.includes("view=files") ? "old-download" : "old-image", data: { role: "cover", mime: "image/png", title: "上一作品", bytes: 100 } }] })) as unknown as typeof fetch;
  const view = render(<AssetPanel projectId="old"/>);
  try {
    await waitFor(() => expect(view.container.querySelector("img")).not.toBeNull());
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    view.rerender(<AssetPanel projectId="new"/>);
    expect(view.container.querySelector("img")).toBeNull(); expect(view.container.textContent).not.toContain("附加下载");
    globalThis.fetch = (async () => Response.json({ total: 1, items: [{ id: "new-image", data: { role: "cover", mime: "image/png", title: "本作品", bytes: 100 } }] })) as unknown as typeof fetch;
    view.rerender(<AssetPanel projectId="third"/>);
    await waitFor(() => expect(view.container.querySelector("img")).not.toBeNull());
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    view.rerender(<AssetPanel projectId="third" video/>); expect(view.container.querySelector("img")).toBeNull();
  } finally { cleanup(); globalThis.fetch = old; }
});

test("evidence from another project never remains visible while its replacement is loading", async () => {
  const old = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ bundle: { revision: 1, evidenceHash: "e", supports: [{ documentId: "d", documentVersion: 1, paragraphId: "p", quote: "上一作品的原文依据", title: "旧证据", url: "https://example.com", independenceKey: "d" }], refutes: [], gaps: [] } })) as unknown as typeof fetch;
  const view = render(<EvidencePanel projectId="old" revision={1}/>);
  try {
    await waitFor(() => expect(view.container.textContent).toContain("上一作品的原文依据"));
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    view.rerender(<EvidencePanel projectId="new" revision={1}/>);
    expect(view.container.textContent).not.toContain("上一作品的原文依据");
  } finally { cleanup(); globalThis.fetch = old; }
});
