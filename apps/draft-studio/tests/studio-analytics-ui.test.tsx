import { test, expect, mock } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/analytics" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle", "history", "location"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
mock.module("next/navigation", () => ({ usePathname: () => "/analytics" }));
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: Analytics, WorkbenchOverview } = await import("../app/studio/Analytics");
const fixture = (days = 30) => ({
  generatedAt: "2026-11-01T12:00:00Z", days,
  totals: { sniffs: 3, sniffDocuments: 14, researches: 9, adoptedTopics: 3, topics: 12, articles: 3, documents: 113, images: 7, videos: 2 },
  recent: { sniffs: 1, sniffDocuments: 5, researches: 2, adoptedTopics: 1, topics: 5, articles: 2, documents: 9, images: 2, videos: 1 },
  previous: { sniffs: 1, sniffDocuments: 3, researches: 1, adoptedTopics: 1, topics: 1, articles: 0, documents: 3, images: 1, videos: 0 },
  daily: [{ date: "2026-11-01", topics: 5, articles: 2, documents: 9, images: 2, videos: 1, inputTokens: 200, outputTokens: 30 }],
  entities: { duplicates: 0, total: 9, evidenceLinked: 8, historical: 6, relations: 4, categories: [{ label: "公司", count: 9 }], historicalCategories: [{ label: "公司", count: 6 }] },
  tokens: { input: 200, output: 30, cachedInput: 40, recentInput: 100, recentOutput: 20, previousInput: 20, previousOutput: 5, exactTurns: 1, partialTurns: 2, unreportedAttempts: 3, incompleteSamples: 1, firstRecordedAt: "2026-10-31T00:00:00Z" },
  research: {completed: 7, withTopics: 4}, knowledgeBuilding: {total:113,completed:9,pending:101,running:3,failed:0,enabled:true,batchSize:3},
  pipeline: { writtenTopics:2,deliveredTopics:1, projects: 5, delivered: 1, awaitingReview: 2, usedTopics: 3, unusedTopics: 9, historicalTopics: 2 },
  topics: [{ id: "stable-topic", title: "为什么代码变快，交付仍然慢", thesis: "值得研究的机制", createdAt: "2026-11-01" }], notes: ["实际统计口径"],
});

test("analytics renders navigation, truthful coverage, range selection, daily details and knowledge drilldown", async () => {
  const oldFetch = globalThis.fetch, requests: string[] = [];
  globalThis.fetch = (async (url: string) => { requests.push(url); return Response.json(fixture(Number(new URL(url, "http://localhost").searchParams.get("days")))); }) as typeof fetch;
  const view = render(<Analytics/>);
  try {
    await waitFor(() => expect(view.getByText("113")).toBeDefined());
    expect(view.getByRole("link", { name: "数据分析" }).getAttribute("aria-current")).toBe("page");
    expect(view.getByText(/不能视为完整账单/)).toBeDefined();
    expect(view.getByRole("link", { name: /知识 Wiki/ }).getAttribute("href")).toBe("/knowledge?view=wiki");
    fireEvent.change(view.getByLabelText("统计时间范围"), { target: { value: "90" } });
    await waitFor(() => expect(requests.some(url => url.endsWith("days=90"))).toBe(true));
    fireEvent.change(view.getByLabelText("趋势指标"), { target: { value: "tokens" } });
    await waitFor(() => expect(view.getByRole("img").getAttribute("aria-label")).toContain("230"));
    expect(view.getByRole("table").textContent).toContain("2026-11-01");
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});

test("workbench surfaces unused topics with stable session deep links and can recover from failure", async () => {
  const oldFetch = globalThis.fetch; let fail = true;
  globalThis.fetch = (async () => fail ? Response.json({ error: "暂时不可用" }, { status: 503 }) : Response.json(fixture(7))) as unknown as typeof fetch;
  const view = render(<WorkbenchOverview/>);
  try {
    await waitFor(() => expect(view.getByRole("alert")).toBeDefined());
    fail = false; fireEvent.click(view.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(view.getByText("为什么代码变快，交付仍然慢")).toBeDefined());
    expect(view.getByRole("link", { name: /为什么代码变快/ }).getAttribute("href")).toBe("/topics?topicId=stable-topic&panel=xiaomo");
    expect(view.getByText(/9 个还未开始/)).toBeDefined();
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});
