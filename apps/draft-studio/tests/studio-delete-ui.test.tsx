import { test, expect, mock } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/projects" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle", "history", "location"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const navigation: string[] = [];
mock.module("next/navigation", () => ({ useRouter: () => ({ push: (url: string) => navigation.push(url), replace: (url: string) => navigation.push(url) }), useSearchParams: () => new URLSearchParams(location.search) }));
mock.module("next/link", () => ({ default: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a> }));
mock.module("../app/studio/Shell", () => ({ default: ({ children }: any) => <main className="ds-shell">{children}</main> }));
mock.module("../app/studio/Conversation", () => ({ default: () => <div>会话</div> }));
mock.module("../app/studio/Analytics", () => ({ WorkbenchOverview: () => null }));
mock.module("../app/studio/CollectionPanel", () => ({ default: () => null }));
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { ProjectsPage, TopicsPage } = await import("../app/studio/Pages");
const { default: SourceSettings } = await import("../app/studio/SourceSettings");
const { default: KnowledgeWorkspace } = await import("../app/studio/KnowledgeWorkspace");
const { default: DeleteAction } = await import("../app/studio/DeleteAction");

for (const [kind, View] of [["projects", ProjectsPage], ["topics", TopicsPage], ["source-feeds", SourceSettings], ["documents", KnowledgeWorkspace]] as const) {
  test(`${kind}: every row deletes with explicit confirmation and revision, cancel keeps data and navigation intact`, async () => {
    history.replaceState(null, "", kind === "documents" ? "/knowledge" : kind === "source-feeds" ? "/settings" : `/${kind}`);
    navigation.length = 0;
    const oldFetch = globalThis.fetch, calls: { url: string; method?: string; body?: unknown }[] = [];
    let rows = [0, 1].map(index => ({ id: `row-${index}`, revision: index + 3, createdAt: "2026-01-01", updatedAt: "2026-01-01", data: { title: `记录 ${index}`, thesis: "证据和说明", status: kind === "source-feeds" ? "rejected" : "accepted", url: `https://example.com/${index}`, channel: "article", latest: 1, enabled: false } }));
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/session")) return Response.json({ token: "fixture" });
      if (init?.method === "DELETE") { rows = rows.filter(row => !url.endsWith(`/${row.id}`)); return Response.json({ removed: url.split("/").at(-1) }); }
      if (url.startsWith(`/api/studio/${kind}?`)) return Response.json({ items: rows, total: rows.length });
      return Response.json({ items: [], total: 0, counts: [] });
    }) as typeof fetch;
    const view = render(<View/>);
    try {
      await waitFor(() => expect(view.getAllByRole("button", { name: /^删除“/ })).toHaveLength(2));
      expect(view.container.querySelector("button button, a .ds-delete-button")).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "删除“记录 0”" }));
      expect(view.getByRole("group", { name: "确认删除“记录 0”" })).toBeDefined();
      expect(calls.some(call => call.method === "DELETE")).toBe(false);
      fireEvent.click(view.getByRole("button", { name: "取消" }));
      expect(view.queryByRole("button", { name: "确认删除" })).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "删除“记录 0”" }));
      fireEvent.click(view.getByRole("button", { name: "确认删除" }));
      await waitFor(() => expect(view.queryByRole("button", { name: "删除“记录 0”" })).toBeNull());
      expect(view.getByRole("button", { name: "删除“记录 1”" })).toBeDefined();
      expect(calls.filter(call => call.method === "DELETE")).toEqual([{ url: `/api/studio/${kind}/row-0`, method: "DELETE", body: { expectedRevision: 3 } }]);
      expect(navigation).toEqual([]);
    } finally { cleanup(); globalThis.fetch = oldFetch; }
  });
}

test("delete conflict retains row and offers retry with refreshed revision; pending request is disabled", async () => {
  const oldFetch = globalThis.fetch; let refreshed = 0, deleted = 0, finish!: (response: Response) => void;
  globalThis.fetch = (async (url: string) => url.endsWith("/session") ? Response.json({ token: "fixture" }) : new Promise<Response>(resolve => { finish = resolve; })) as typeof fetch;
  const view = render(<DeleteAction endpoint="/topics/t" title="原记录" revision={2} description="保留共同资料" onRefresh={() => refreshed++} onDeleted={() => { deleted++; }}/>);
  try {
    fireEvent.click(view.getByRole("button", { name: "删除“原记录”" })); fireEvent.click(view.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect((view.getByRole("button", { name: "正在删除…" }) as HTMLButtonElement).disabled).toBe(true));
    finish(Response.json({ error: "记录已更新，请刷新后删除。" }, { status: 409 }));
    await waitFor(() => expect(view.getByRole("alert").textContent).toContain("已更新"));
    expect(deleted).toBe(0); expect(refreshed).toBe(1);
    view.rerender(<DeleteAction endpoint="/topics/t" title="原记录" revision={3} description="保留共同资料" onDeleted={() => { deleted++; }}/>);
    fireEvent.click(view.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect((view.getByRole("button", { name: "正在删除…" }) as HTMLButtonElement).disabled).toBe(true));
    finish(Response.json({ removed: "t" })); await waitFor(() => expect(deleted).toBe(1));
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});

for (const [kind, View] of [["projects", ProjectsPage], ["topics", TopicsPage], ["source-feeds", SourceSettings], ["documents", KnowledgeWorkspace]] as const) {
  test(`${kind}: deleting the only row on the last page returns to a valid page`, async () => {
    history.replaceState(null, "", kind === "topics" ? "/topics?offset=30" : kind === "documents" ? "/knowledge" : `/${kind}`);
    navigation.length = 0;
    const oldFetch = globalThis.fetch, offsets: number[] = []; let removed = false;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/session")) return Response.json({ token: "fixture" });
      if (init?.method === "DELETE") { removed = true; return Response.json({ removed: "last" }); }
      if (url.startsWith(`/api/studio/${kind}?`)) {
        const offset = Number(new URL(url, "http://localhost").searchParams.get("offset")); offsets.push(offset);
        const row = { id: offset ? "last" : "first", revision: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01", data: { title: offset ? "末页记录" : "首页记录", status: "accepted", url: "https://example.com/post", latest: 1, enabled: false } };
        return Response.json({ total: removed ? 30 : 31, items: removed && offset ? [] : [row] });
      }
      return Response.json({ items: [], total: 0, counts: [] });
    }) as typeof fetch;
    const view = render(<View/>);
    try {
      if (kind !== "topics") {
        await waitFor(() => expect(view.getByRole("button", { name: "下一页" }).hasAttribute("disabled")).toBe(false));
        fireEvent.click(view.getByRole("button", { name: "下一页" }));
      }
      await waitFor(() => expect(view.getByRole("button", { name: "删除“末页记录”" })).toBeDefined());
      fireEvent.click(view.getByRole("button", { name: "删除“末页记录”" })); fireEvent.click(view.getByRole("button", { name: "确认删除" }));
      if (kind === "topics") await waitFor(() => expect(navigation).toContain("/topics?offset=0"));
      else await waitFor(() => expect(view.getByRole("button", { name: "删除“首页记录”" })).toBeDefined());
      expect(offsets).toContain(30);
    } finally { cleanup(); globalThis.fetch = oldFetch; }
  });
}
