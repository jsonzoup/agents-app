import { test, expect, mock } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/projects/p" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).EventSource = class { addEventListener() {} close() {} };
mock.module("../lib/dsh-ui/HarnessChat", () => ({ default: () => null }));
mock.module("../lib/dsh-ui/HarnessFrame", () => ({ default: ({ composer, children }: any) => <div>{children}{composer}</div> }));
mock.module("../lib/dsh-ui/HarnessComposer", () => ({ default: ({ seed, onSend }: any) => {
  const [draft, setDraft] = React.useState(seed);
  React.useEffect(() => setDraft(seed), [seed]);
  return <><textarea aria-label="聊天输入" value={draft} onChange={event => setDraft(event.target.value)}/><button onClick={() => void onSend(draft, [])}>发送</button></>;
} }));
mock.module("../lib/dsh-ui/vendor/packages/client/ui-conversation/src/client/skeleton/TodoPanel.js", () => ({ TodoPanel: () => null }));
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: Conversation } = await import("../app/studio/Conversation");

test("creation starters only fill composer; sending submits exactly the user's request once without a workflow prompt", async () => {
  const oldFetch = globalThis.fetch, messages: any[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if(url.endsWith('/chat-sessions'))return Response.json({activeId:'chat',items:[{id:'chat',createdAt:new Date().toISOString(),archived:false}]});
    if (url.endsWith("/session")) return Response.json({ token: "test" });
    if (url.includes("/messages?")) { messages.push(JSON.parse(String(init?.body))); return Response.json({ accepted: true }); }
    if (url.includes("/capabilities?")) return Response.json({ status: "idle", tools: [], skills: [] });
    return Response.json({ events: [], cursor: 0, latestCursor: 0 });
  }) as typeof fetch;
  const view = render(<Conversation ownerType="project" ownerId="p"/>);
  try {
    await waitFor(() => expect(view.getByRole("button", { name: "收集资料写文章" })).toBeDefined());
    fireEvent.click(view.getByRole("button", { name: "收集资料写文章" }));
    await waitFor(() => expect((view.getByLabelText("聊天输入") as HTMLTextAreaElement).value).toContain("【主题】"));
    expect(messages).toHaveLength(0);
    const request = "帮我收集harness平方也就是harness2相关的资料写一篇文章";
    fireEvent.change(view.getByLabelText("聊天输入"), { target: { value: request } });
    fireEvent.click(view.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(messages).toHaveLength(1));
    expect(messages[0].text).toBe(request);
    expect(JSON.stringify(messages)).not.toContain("请读取最新项目");
    expect(view.queryByRole("button", { name: "让小墨创作" })).toBeNull();
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});
