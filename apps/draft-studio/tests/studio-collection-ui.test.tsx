import { test, expect } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/knowledge" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle", "history", "location"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: Panel } = await import("../app/studio/CollectionPanel");

test("collection panel saves daily rules, runs once and shows per-source progress and stop", async () => {
  const oldFetch = globalThis.fetch; const calls: { url: string; body: any }[] = [];
  let status: any = { settings: { revision: 1, data: { enabled: false, mode: "daily", times: ["08:00"], timeZone: "Asia/Shanghai", sourceIds: [], sourceLimits: {}, perSource: 3, totalLimit: 30, refreshDays: 7, nextAt: "2026-11-02T00:00:00Z" } }, jobs: [] };
  (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/session")) return Response.json({ token: "test" });
    if (url.includes("/source-feeds")) return Response.json({ items: [{ id: "s", data: { title: "arXiv", enabled: true, status: "verified" } }] });
    if (init?.body) {
      const body = JSON.parse(String(init.body)); calls.push({ url, body });
      if (init.method === "PUT") status = { ...status, settings: { revision: 2, data: { ...body.value, nextAt: "2026-11-02T00:00:00Z" } } };
      if (url.endsWith("/run")) status.jobs = [{ id: "job-one", createdAt: "2026-11-01T00:00:00Z", data: { state: "running", checkpoint: { archived: 1, duplicates: 2, failed: 0, sources: [{ id: "s", title: "arXiv", status: "reading", discovered: 5, currentUrl: "https://arxiv.org/pdf/2610.12345", articles: [{ url: "https://arxiv.org/abs/2610.12344", title: "AI research original", status: "archived" }] }] } } }];
      if (url.endsWith("/cancel")) status.jobs[0].data.state = "cancelled";
    }
    return Response.json(status);
  };
  const view = render(<Panel/>);
  try {
    const toggle = view.getByRole("button", { name: /自动采集/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByRole('button', { name: '采集设置' })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect((view.getByRole("button", { name: "采集设置" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(view.getByRole("button", { name: "采集设置" }));
    await waitFor(() => expect(view.getByLabelText("每天采集时间")).toBeDefined());
    fireEvent.change(view.getByLabelText("每天采集时间"), { target: { value: "08:00, 18:30" } });
    fireEvent.click(toggle);
    expect(view.queryByRole('textbox', { name: '每天采集时间' })).toBeNull();
    fireEvent.click(toggle);
    expect((view.getByLabelText('每天采集时间') as HTMLInputElement).value).toBe('08:00, 18:30');
    fireEvent.click(view.getByLabelText("开启自动采集"));
    fireEvent.click(view.getByRole("button", { name: "保存采集设置" }));
    await waitFor(() => expect(calls.some(call => call.body.value?.enabled)).toBe(true));
    expect(calls[0].body).toMatchObject({ expectedRevision: 1, value: { times: ["08:00", "18:30"], enabled: true } });
    await waitFor(() => expect((view.getByRole("button", { name: "立即抓取" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(view.getByRole("button", { name: "立即抓取" }));
    await waitFor(() => expect(view.getByText("AI research original")).toBeDefined());
    expect(view.getByText(/正在读取：https:\/\/arxiv.org/)).toBeDefined();
    expect((view.getByRole("button", { name: "立即抓取" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByRole("button", { name: "停止抓取" }));
    await waitFor(() => expect(calls.some(call => call.url.endsWith("/job-one/cancel"))).toBe(true));
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});
