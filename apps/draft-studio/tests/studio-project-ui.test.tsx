import { test, expect, mock } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/projects/p" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
const navigations: string[] = [];
mock.module("next/navigation", () => ({ useRouter: () => ({ push: (url: string) => navigations.push(url) }) }));
mock.module("next/link", () => ({ default: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a> }));
mock.module("../app/studio/Shell", () => ({ default: ({ children }: any) => <main>{children}</main> }));
mock.module("../app/studio/Conversation", () => ({ default: () => <div>会话</div> }));
mock.module("../app/studio/ProjectMaterials", () => ({ AssetPanel: () => null, EvidencePanel: () => null, SectionPanel: () => null }));
mock.module("../app/studio/QualityPanel", () => ({ default: () => null }));
mock.module("../app/studio/ContentCatalog", () => ({ default: () => null }));
const { render, fireEvent, waitFor, cleanup, act } = await import("@testing-library/react");
const { default: Project } = await import("../app/studio/Project");
const value = (revision: number, body = "已有正文") => ({ id: "p", revision, data: { title: "已有标题", body, status: "draft", channel: "article", contentHash: "hash" } });

test("project initial load fences edits and creation; pending deletion prevents writes and duplicate actions", async () => {
  const previous = globalThis.fetch; let load!: (response: Response) => void, finishDelete!: (response: Response) => void;
  const mutations: string[] = []; navigations.length = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/session")) return Response.json({ token: "fixture" });
    if (!init?.method) return await new Promise<Response>(resolve => { load = resolve; });
    mutations.push(init.method);
    if (init.method === "DELETE") return await new Promise<Response>(resolve => { finishDelete = resolve; });
    return Response.json(value(2));
  }) as typeof fetch;
  window.confirm = () => true;
  const view = render(<Project id="p"/>);
  fireEvent.click(view.getByRole("button", { name: "文章" }));
  try {
    expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).disabled).toBe(true);
    expect(view.queryByRole("button", { name: "让小墨创作" })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "保存" })); expect(mutations).toHaveLength(0);
    await act(async () => load(Response.json({ project: value(1), sections: [] })));
    await waitFor(() => expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).value).toBe("已有正文"));
    expect(view.getByRole("status").textContent).toBe("草稿");
    expect(view.getByRole("button", { name: "导出所有素材" })).toBeTruthy();
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied = text; } } });
    fireEvent.click(view.getByRole("button", { name: "复制内容" }));
    await waitFor(() => expect(copied).toBe("已有标题\n\n已有正文"));
    expect(view.container.textContent).not.toContain("draft");
    fireEvent.click(view.getByRole("button", { name: "删除作品" }));
    await waitFor(() => expect(mutations).toEqual(["DELETE"]));
    expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).disabled).toBe(true);
    fireEvent.click(view.getByRole("button", { name: "保存" }));
    expect(mutations).toEqual(["DELETE"]);
    await act(async () => finishDelete(Response.json({ removed: "p" })));
    expect(navigations).toEqual(["/projects"]);
  } finally { cleanup(); globalThis.fetch = previous; }
});

test("regeneration saves manual edits first and submits selected scope to the existing project", async () => {
  const previous = globalThis.fetch, calls: { url: string; body: any }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/session")) return Response.json({ token: "fixture" });
    if (init?.method) { const body = JSON.parse(String(init.body)); calls.push({ url, body }); return url.endsWith("/generate") ? Response.json({ accepted: true }) : Response.json(value(2, body.body)); }
    return Response.json({ project: value(1), sections: [] });
  }) as typeof fetch;
  const view = render(<Project id="p"/>);
  fireEvent.click(view.getByRole("button", { name: "文章" }));
  try {
    await waitFor(() => expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(view.getByLabelText("文章正文"), { target: { value: "需要保留的人工编辑" } });
    fireEvent.click(view.getByRole("button", { name: "生成／重新生成" }));
    const coverBox = view.getByRole("checkbox", {name:"公众号宽幅封面"});
    for (const box of view.getAllByRole("checkbox") as HTMLInputElement[]) if (box.checked !== (box === coverBox)) fireEvent.click(box);
    fireEvent.click(view.getByRole("button", { name: "交给小墨生成" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0].body.body).toBe("需要保留的人工编辑");
    expect(calls[1].url).toBe("/api/studio/projects/p/generate");
    expect(calls[1].body).toMatchObject({ expectedRevision: 2, selection: { channels: ["article"], outputs: ["cover_landscape"] } });
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  } finally { cleanup(); globalThis.fetch = previous; }
});

test("publishing topics load, edit and save independently without being appended to the body", async () => {
  const previous = globalThis.fetch, saves: any[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") { const body = JSON.parse(String(init.body)); saves.push(body); return Response.json({ ...value(2), data: { ...value(2).data, topics: body.topics } }); }
    return Response.json({ project: { ...value(1), data: { ...value(1).data, topics: ["AI", "模型安全"] } }, sections: [] });
  }) as typeof fetch;
  const view = render(<Project id="p"/>);
  try {
    fireEvent.click(view.getByRole("button", { name: "文章" }));
    await waitFor(() => expect((view.getByLabelText("发布话题") as HTMLInputElement).value).toBe("AI 模型安全"));
    fireEvent.change(view.getByLabelText("发布话题"), { target: { value: "#DeepSeek，#人工智能" } });
    fireEvent.click(view.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0].topics).toEqual(["DeepSeek", "人工智能"]); expect(saves[0].body).toBe("已有正文");
    expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).value).toBe("已有正文");
  } finally { cleanup(); globalThis.fetch = previous; }
});

test("short body loads, edits, copies and saves independently from the full article",async()=>{
  const old=globalThis.fetch,saves:any[]=[];
  globalThis.fetch=(async(url:string,init?:RequestInit)=>{
    if(init?.method==="PATCH"){const body=JSON.parse(String(init.body));saves.push(body);return Response.json({...value(2),data:{...value(2).data,shortBody:body.shortBody}});}
    return Response.json({project:{...value(1),data:{...value(1).data,shortBody:"原来的短正文。"}},sections:[]});
  }) as typeof fetch;
  let copied="";Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(text:string)=>{copied=text;}}});
  const view=render(<Project id="p"/>);
  try{
    fireEvent.click(view.getByRole("button",{name:"文章"}));
    await waitFor(()=>expect((view.getByLabelText("短正文") as HTMLTextAreaElement).value).toBe("原来的短正文。"));
    fireEvent.change(view.getByLabelText("短正文"),{target:{value:"新的精简正文。"}});
    fireEvent.click(view.getByRole("button",{name:"复制短正文"}));
    await waitFor(()=>expect(copied).toBe("新的精简正文。"));
    fireEvent.click(view.getByRole("button",{name:"保存"}));
    await waitFor(()=>expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({shortBody:"新的精简正文。",body:"已有正文",expectedRevision:1});
    expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).value).toBe("已有正文");
  }finally{cleanup();globalThis.fetch=old;}
});

test("summary editor preserves independent fields and refuses invalid length before saving",async()=>{
  const old=globalThis.fetch,saves:any[]=[],summary="摘".repeat(95);
  globalThis.fetch=(async(_url:string,init?:RequestInit)=>{
    if(init?.method==="PATCH"){const body=JSON.parse(String(init.body));saves.push(body);return Response.json({...value(2),data:{...value(2).data,summary:body.summary,shortBody:"独立短正文"}});}
    return Response.json({project:{...value(1),data:{...value(1).data,summary,shortBody:"独立短正文"}},sections:[]});
  }) as typeof fetch;
  let copied="";Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(text:string)=>{copied=text;}}});
  const view=render(<Project id="p"/>);
  try{
    fireEvent.click(view.getByRole("button",{name:"文章"}));
    await waitFor(()=>expect((view.getByLabelText("摘要") as HTMLTextAreaElement).value).toBe(summary));
    fireEvent.click(view.getByRole("button",{name:"复制摘要"}));await waitFor(()=>expect(copied).toBe(summary));
    fireEvent.change(view.getByLabelText("摘要"),{target:{value:"太短"}});fireEvent.click(view.getByRole("button",{name:"保存"}));expect(saves).toHaveLength(0);
    fireEvent.change(view.getByLabelText("摘要"),{target:{value:"新".repeat(90)}});fireEvent.click(view.getByRole("button",{name:"保存"}));
    await waitFor(()=>expect(saves).toHaveLength(1));expect(saves[0]).toMatchObject({summary:"新".repeat(90),body:"已有正文",shortBody:"独立短正文"});
  }finally{cleanup();globalThis.fetch=old;}
});

test("successive edits during a slow save flush the latest draft with the new revision, then allow deletion", async () => {
  const previous = globalThis.fetch; let finish!: (response: Response) => void;
  const saves: any[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/session")) return Response.json({ token: "fixture" });
    if (init?.method === "PATCH") { saves.push(JSON.parse(String(init.body))); return saves.length === 1 ? await new Promise<Response>(resolve => { finish = resolve; }) : Response.json(value(3, saves.at(-1).body)); }
    return Response.json({ project: value(1), sections: [] });
  }) as typeof fetch;
  const view = render(<Project id="p"/>);
  fireEvent.click(view.getByRole("button", { name: "文章" }));
  try {
    const editor = view.getByLabelText("文章正文") as HTMLTextAreaElement;
    await waitFor(() => expect(editor.disabled).toBe(false));
    fireEvent.change(editor, { target: { value: "第一版人工编辑" } });
    expect((view.getByRole("button", { name: "删除作品" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    fireEvent.change(editor, { target: { value: "保存中继续编辑的最新版" } });
    await act(async () => finish(Response.json(value(2, "第一版人工编辑"))));
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(saves[1]).toMatchObject({ expectedRevision: 2, body: "保存中继续编辑的最新版" });
    await waitFor(() => expect((view.getByRole("button", { name: "删除作品" }) as HTMLButtonElement).disabled).toBe(false));
    expect(editor.value).toBe("保存中继续编辑的最新版");
  } finally { cleanup(); globalThis.fetch = previous; }
});

test("changing project resets pending deletion and editing state without displaying or mutating the former work", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") return new Promise(() => {});
    if (url.includes("/projects/new")) return Response.json({ project: { ...value(1, "新作品正文"), id: "new" }, sections: [] });
    return Response.json({ project: value(1), sections: [] });
  }) as typeof fetch;
  window.confirm = () => true;
  const view = render(<Project id="p"/>);
  try {
    fireEvent.click(view.getByRole("button", { name: "文章" }));
    await waitFor(() => expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).value).toBe("已有正文"));
    fireEvent.click(view.getByRole("button", { name: "删除作品" }));
    await waitFor(() => expect(view.getByRole("button", { name: "正在删除…" })).toBeTruthy());
    view.rerender(<Project id="new"/>);
    fireEvent.click(view.getByRole("button", { name: "文章" }));
    expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).value).toBe("");
    await waitFor(() => expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).value).toBe("新作品正文"));
    expect((view.getByLabelText("文章正文") as HTMLTextAreaElement).disabled).toBe(false);
  } finally { cleanup(); globalThis.fetch = previous; }
});
