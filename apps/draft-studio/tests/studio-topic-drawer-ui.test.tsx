import { test, expect } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/topics" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: TopicDrawer } = await import("../app/studio/TopicDrawer");
const topic = { id: "t", revision: 1, createdAt: "2026-11-01", updatedAt: "2026-11-01", data: { title: "代码快了，交付为什么还在等？", thesis: "局部快不等于整体快", status: "accepted", lenses: ["developer"] } };
const payload = { topic, brief: { ...topic, revision: 2, data: { question: "交付为何仍然缓慢？", thesis: "验收等待抵消编码收益", mechanism: "瓶颈从编码转移到验证", readerValue: "帮助小团队减少等待", readerSituation: "等项目上线的小团队", alternatives: ["需求复杂度变化"], bounds: ["仅限样本团队"], gaps: ["尚缺长期记录"], titles: [{ text: "备选标题", reason: "保留因果边界" }] } }, evidence: { supports: [{ documentId: "doc", documentVersion: 3, paragraphId: "p1", quote: "验收等待占据主要时间。", title: "原始报告", url: "https://example.com/report", publisher: "研究机构", paragraph: { text: "完整段落：验收等待占据主要时间。样本仅有十个项目。" } }], refutes: [] } };

test("topic drawer displays saved brief and exact references, offers creation and research, closes and restores focus", async () => {
  const original = globalThis.fetch; globalThis.fetch = (async () => Response.json(payload)) as unknown as typeof fetch;
  let created = "", research = "", closed = 0;
  const opener = document.createElement("button"); document.body.append(opener); opener.focus();
  const view = render(<TopicDrawer id="t" onClose={() => closed++} onCreate={async row => { created = row.id; }} onResearch={row => { research = row.id; }}/>);
  try {
    await waitFor(() => expect(view.getByRole("dialog", { name: "选题详情" }).textContent).toContain("验收等待抵消编码收益"));
    for (const text of ["瓶颈从编码转移到验证", "帮助小团队减少等待", "等项目上线的小团队", "需求复杂度变化", "仅限样本团队", "尚缺长期记录", "备选标题", "验收等待占据主要时间。", "简报版本 2", "原文版本 3"]) expect(view.getByRole("dialog").textContent).toContain(text);
    expect(view.getByRole("link", { name: "原始报告 ↗" }).getAttribute("href")).toBe("https://example.com/report");
    fireEvent.click(view.getByRole("button", { name: "从这个选题开始" })); await waitFor(() => expect(created).toBe("t"));
    fireEvent.click(view.getByRole("button", { name: "查看小墨的工作" })); expect(research).toBe("t");
    fireEvent.click(view.getByRole("button", { name: "关闭选题详情" })); expect(closed).toBe(1);
    expect(document.body.style.overflow).toBe("hidden");
  } finally { cleanup(); expect(document.body.style.overflow).toBe(""); expect(document.activeElement === opener).toBe(true); opener.remove(); globalThis.fetch = original; }
});

test("failed topic details can retry and legacy topics do not invent research", async () => {
  const original = globalThis.fetch; let fail = true;
  globalThis.fetch = (async () => fail ? Response.json({ error: "简报缺失" }, { status: 409 }) : Response.json({ topic })) as unknown as typeof fetch;
  const view = render(<TopicDrawer id="t" onClose={() => {}} onCreate={async () => {}} onResearch={() => {}}/>);
  try {
    await waitFor(() => expect(view.getByRole("alert").textContent).toContain("简报缺失"));
    fail = false; fireEvent.click(view.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(view.getByText("这条选题没有保存研究简报，以下仅展示已有信息。")).toBeDefined());
    expect(view.getByText("局部快不等于整体快")).toBeDefined(); expect(view.queryByText("支持证据")).toBeNull();
  } finally { cleanup(); globalThis.fetch = original; }
});

test("existing articles replace the create action in the topic drawer", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ ...payload, articles: [{ id: "one", title: "已有文章", updatedAt: "2026-11-01" }, { id: "two", title: "另一篇文章", updatedAt: "2026-11-02" }] })) as unknown as typeof fetch;
  const view = render(<TopicDrawer id="t" onClose={() => {}} onCreate={async () => {}} onResearch={() => {}}/>);
  try {
    await waitFor(() => expect(view.getByText("查看文章（2）")).toBeDefined());
    expect(view.queryByRole("button", { name: "从这个选题开始" })).toBeNull();
    fireEvent.click(view.getByText("查看文章（2）"));
    expect(view.getByRole("link", { name: /已有文章/ }).getAttribute("href")).toBe("/projects/one");
    expect(view.getByRole("link", { name: /另一篇文章/ }).getAttribute("href")).toBe("/projects/two");
  } finally { cleanup(); globalThis.fetch = original; }
});
