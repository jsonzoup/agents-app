import { test, expect, mock } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/settings?tab=小墨人设" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle", "location"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
mock.module("../app/studio/Conversation", () => ({ default: ({ ownerId }: { ownerId: string }) => <div data-testid="conversation">原生会话 {ownerId}</div> }));
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: PersonaSettings } = await import("../app/studio/PersonaSettings");

test("persona checkboxes save real configuration; skill file tree saves with hash and handles conflicts without discarding edits; chat resumes", async () => {
  const previous = globalThis.fetch, calls: { url: string; input: any }[] = [];
  const ids = ["common", "research", "writing", "sources", "media", "quality", "maintenance"];
  const labels = ["通用能力", "探索研究与选题", "文章创作", "知识源处理", "图片与视频", "独立审校", "技能维护"];
  let content = "---\nname: example\ndescription: 示例\n---\n原内容", hash = "a".repeat(64), revision = 0;
  let value = { systemPrompt: "小墨人设", areas: Object.fromEntries(ids.map(id => [id, { skills: id === "common" ? ["example"] : [], tools: id === "common" ? ["web_search"] : [] }])) };
  const skills = [{ name: "example", description: "示例技能", hash, files: [{ path: "SKILL.md", bytes: 55, editable: true }, { path: "references/check.md", bytes: 30, editable: true }] }];
  let conflict = false;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const input = init?.body ? JSON.parse(String(init.body)) : undefined; calls.push({ url, input });
    if (url === "/api/studio/session") return Response.json({ token: "fixture" });
    if (url === "/api/studio/assistant") { if (init?.method === "PUT") { expect(input.expectedRevision).toBe(revision); value = input.value; revision++; return Response.json({ data: value, revision }); } return Response.json({ profile: { data: structuredClone(value), revision }, skills, tools: [{ name: "web_search", area: "common", description: "公开网页搜索" }], areas: ids.map((id, i) => ({ id, label: labels[i] })), skillsPath: "C:/isolated/skills" }); }
    if (url === "/api/studio/assistant/conversations") return Response.json(init?.method === "POST" ? { conversation: { ownerId: "skills:record" } } : { items: [{ id: "skills:record", updatedAt: "2026-11-01T00:00:00.000Z", skillName: "example" }] });
    if (url === "/api/studio/assistant/skills" && init?.method === "POST") { skills.push({ name: input.name, description: input.description, hash, files: [{ path: "SKILL.md", bytes: 10, editable: true }] }); return Response.json({ name: input.name, path: "SKILL.md", content: "新技能", hash }); }
    if (url.startsWith("/api/studio/assistant/skills/")) {
      if (init?.method === "PUT") { if (conflict) return Response.json({ error: "文件已被更新，请重读。" }, { status: 409 }); expect(input.expectedHash).toBe(hash); content = input.content; hash = "b".repeat(64); }
      const name = url.split("/skills/")[1].split("?")[0]; return Response.json({ name, path: input?.path ?? new URL(url, "http://localhost").searchParams.get("path"), content, hash });
    }
    return Response.json({});
  }) as typeof fetch;
  const view = render(<PersonaSettings/>);
  try {
    await waitFor(() => expect((view.getByRole("checkbox", { name: "启用工具 web_search" }) as HTMLInputElement).checked).toBe(true));
    fireEvent.click(view.getByRole("checkbox", { name: "启用工具 web_search" }));
    fireEvent.change(view.getByLabelText("人设 · System Prompt"), { target: { value: "新的人设" } });
    fireEvent.click(view.getByRole("button", { name: "保存人设与能力" }));
    await waitFor(() => expect(value.systemPrompt).toBe("新的人设")); expect(value.areas.common.tools).toEqual([]);
    fireEvent.click(view.getByRole("button", { name: "查看技能 example" }));
    const dialog = await view.findByRole("dialog", { name: "技能文件编辑" });
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(dialog.querySelector('[aria-label="技能文件树"]')).toBeTruthy();
    expect(dialog.querySelector('[aria-label="小墨技能维护"]')).toBeTruthy();
    expect(document.body.style.overflow).toBe("hidden");
    await waitFor(() => expect(view.getByRole("navigation", { name: "技能文件树" }).textContent).toContain("check.md"));
    const editor = view.getByLabelText("技能文件内容") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "手动修改" } });
    fireEvent.click(view.getByRole("button", { name: "保存文件" }));
    await waitFor(() => expect(content).toBe("手动修改"));
    conflict = true; fireEvent.change(editor, { target: { value: "不能丢失的内容" } });
    await waitFor(() => expect(view.getByRole("button", { name: "保存文件" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(view.getByRole("button", { name: "保存文件" }));
    await waitFor(() => expect(view.getByRole("alert").textContent).toContain("文件已被更新")); expect(editor.value).toBe("不能丢失的内容");
    fireEvent.click(view.getByRole("button", { name: "让小墨改技能" }));
    await waitFor(() => expect(view.getByTestId("conversation").textContent).toContain("skills:record"));
    expect(location.search).toContain("skillChat=skills%3Arecord");
    const oldConfirm = window.confirm; window.confirm = () => false;
    fireEvent.click(view.getByRole("button", { name: "关闭技能文件" }));
    // A dirty file cannot close without the user's explicit decision.
    expect(view.getByRole("dialog", { name: "技能文件编辑" })).toBeTruthy();
    window.confirm = () => true;
    fireEvent.click(view.getByRole("button", { name: "关闭技能文件" })); window.confirm = oldConfirm;
    expect(document.body.style.overflow).toBe("");
    fireEvent.click(view.getByRole("button", { name: "收起小墨" }));
    fireEvent.click(view.getByRole("button", { name: "让小墨改技能" }));
    await waitFor(() => expect(view.getByTestId("conversation").textContent).toContain("skills:record"));
    expect(calls.filter(call => call.url.endsWith("/assistant/conversations") && call.input)).toHaveLength(1);
  } finally { cleanup(); globalThis.fetch = previous; }
});

test("create skill checks it in chosen area but requires saving persona; existing maintenance history survives refresh", async () => {
  const previous = globalThis.fetch; let create: any; const areas = ["common", "research", "writing", "sources", "media", "quality", "maintenance"], selected = Object.fromEntries(areas.map(id => [id, { skills: [], tools: [] }]));
  window.history.replaceState(null, "", "?tab=小墨人设&skillChat=old-run");
  const skills: any[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/studio/assistant") return Response.json({ profile: { revision: 0, data: { systemPrompt: "小墨", areas: selected } }, skills, tools: [], areas: areas.map(id => ({ id, label: id === "research" ? "探索研究与选题" : id })), skillsPath: "C:/isolated/skills" });
    if (url.endsWith("/assistant/conversations")) return Response.json({ items: [{ id: "old-run", updatedAt: "2026-11-01T00:00:00.000Z" }] });
    if (url.endsWith("/assistant/skills")) { create = JSON.parse(String(init?.body)); skills.push({ ...create, hash: "h", files: [{ path: "SKILL.md", bytes: 10, editable: true }] }); return Response.json({ ...create, path: "SKILL.md", hash: "h" }); }
    if (url.includes("/skills/")) return Response.json({ name: create.name, path: "SKILL.md", content: "技能正文", hash: "h" });
    return Response.json({ token: "fixture" });
  }) as typeof fetch;
  const view = render(<PersonaSettings/>);
  try {
    await waitFor(() => expect(view.getByTestId("conversation").textContent).toContain("old-run"));
    fireEvent.click(view.getByRole("tab", { name: /探索研究与选题/ })); fireEvent.click(view.getByRole("button", { name: "新建技能" }));
    const createDialog = view.getByRole("dialog", { name: "新建技能" });
    expect(createDialog.querySelector('[aria-label="技能文件树"]')?.textContent).toContain("SKILL.md");
    expect(createDialog.querySelector('[aria-label="小墨技能维护"]')).toBeTruthy();
    fireEvent.change(view.getByLabelText("技能目录名"), { target: { value: "new-skill" } }); fireEvent.change(view.getByLabelText("用途与适用时机"), { target: { value: "研究证据规则" } }); fireEvent.change(view.getByLabelText("技能正文"), { target: { value: "寻找反证" } }); fireEvent.click(view.getByRole("button", { name: "创建技能" }));
    await waitFor(() => expect(create?.name).toBe("new-skill"));
    await view.findByRole("dialog", { name: "技能文件编辑" });
    fireEvent.click(view.getByRole("button", { name: "关闭技能文件" }));
    await waitFor(() => expect((view.getByRole("checkbox", { name: "启用技能 new-skill" }) as HTMLInputElement).checked).toBe(true));
    expect(selected.research.skills).toHaveLength(0);
    expect(view.getByRole("button", { name: "保存人设与能力" }).hasAttribute("disabled")).toBe(false);
  } finally { cleanup(); globalThis.fetch = previous; }
});

test("new resource replaces a pending file read; unsaved resources bind maintenance to an existing skill file", async () => {
  const previous = globalThis.fetch;
  window.history.replaceState(null, "", "?tab=小墨人设");
  const areas = ["common", "research", "writing", "sources", "media", "quality", "maintenance"];
  const primary = { name: "example", path: "SKILL.md", content: "规则", hash: "a".repeat(64) };
  let resolveRead!: (value: Response) => void, input: any;
  const pending = new Promise<Response>(resolve => { resolveRead = resolve; });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/studio/assistant") return Response.json({ profile: { revision: 0, data: { systemPrompt: "小墨", areas: Object.fromEntries(areas.map(id => [id, { skills: [], tools: [] }])) } }, skills: [{ name: "example", description: "示例", hash: primary.hash, files: [{ path: "SKILL.md", bytes: 6, editable: true }, { path: "references/slow.md", bytes: 6, editable: true }] }], tools: [], areas: areas.map(id => ({ id, label: id })), skillsPath: "C:/isolated/skills" });
    if (url.startsWith("/api/studio/assistant/skills/")) return url.includes("slow.md") ? pending : Response.json(primary);
    if (url === "/api/studio/assistant/conversations") {
      if (init?.method === "POST") { input = JSON.parse(String(init.body)); return Response.json({ conversation: { ownerId: "skills:new-resource" } }); }
      return Response.json({ items: input ? [{ id: "skills:new-resource", updatedAt: new Date().toISOString() }] : [] });
    }
    return Response.json({ token: "fixture" });
  }) as typeof fetch;
  const view = render(<PersonaSettings/>);
  try {
    fireEvent.click(await view.findByRole("button", { name: "查看技能 example" }));
    await view.findByLabelText("技能文件内容");
    fireEvent.click(view.getByRole("button", { name: "slow.md" }));
    await view.findByText("正在打开文件…");
    fireEvent.change(view.getByLabelText("新资源路径"), { target: { value: "references/new.md" } });
    fireEvent.click(view.getByRole("button", { name: "新建文件" }));
    expect((view.getByLabelText("技能文件内容") as HTMLTextAreaElement).value).toBe("");
    resolveRead(Response.json({ ...primary, path: "references/slow.md", content: "过期读取" }));
    fireEvent.change(view.getByLabelText("技能文件内容"), { target: { value: "新资源未保存内容" } });
    fireEvent.click(view.getByRole("button", { name: "让小墨改技能" }));
    await waitFor(() => expect(input).toEqual({ name: "example", path: "SKILL.md" }));
    await view.findByTestId("conversation");
    expect((view.getByLabelText("技能文件内容") as HTMLTextAreaElement).value).toBe("新资源未保存内容");
    expect(view.queryByText("正在打开文件…")).toBeNull();
    const oldConfirm = window.confirm; window.confirm = () => false;
    fireEvent(view.getByRole("dialog"), new dom.window.Event("cancel", { cancelable: true }));
    expect(view.getByRole("dialog")).toBeTruthy();
    window.confirm = () => true;
    fireEvent(view.getByRole("dialog"), new dom.window.Event("cancel", { cancelable: true }));
    window.confirm = oldConfirm;
    expect(view.queryByRole("dialog")).toBeNull();
  } finally { resolveRead(Response.json(primary)); cleanup(); globalThis.fetch = previous; }
});
