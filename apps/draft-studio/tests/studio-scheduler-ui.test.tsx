import { test, expect, mock } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/research" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver", "getComputedStyle"]) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
mock.module("next/navigation", () => ({ useRouter: () => ({ push() {} }) }));
const { render, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const { default: HotspotSchedules } = await import("../app/studio/HotspotSchedules");
const { default: ResearchSchedule } = await import("../app/studio/ResearchSchedule");

test("research settings edit multiple daily times, persist timezone, reload, and switch back to intervals", async () => {
  const oldFetch = globalThis.fetch, writes: any[] = [];
  let items: any[] = [{ id: "default", revision: 1, data: { enabled: false, question: "研究 AI 公司变化", intervalHours: 24, nextAt: "2026-11-01T01:00:00Z", budget: { topics: 6 } } }];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/studio/session") return Response.json({ token: "fixture" });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)); writes.push(body);
      items = [{ ...items[0], revision: items[0].revision + 1, data: { ...body.value, nextAt: "2026-11-01T10:30:00Z" } }]; return Response.json(items[0]);
    }
    return Response.json({ items });
  }) as unknown as typeof fetch;
  let view = render(<ResearchSchedule/>);
  try {
    await waitFor(() => expect(view.getByLabelText("执行方式")).toBeDefined());
    expect((view.getByLabelText("执行方式") as HTMLSelectElement).value).toBe("interval");
    fireEvent.change(view.getByLabelText("执行方式"), { target: { value: "daily" } });
    expect(view.queryByLabelText("间隔（小时）")).toBeNull();
    fireEvent.change(view.getByLabelText("执行时区"), { target: { value: "Asia/Shanghai" } });
    fireEvent.change(view.getByLabelText("时间 1"), { target: { value: "09:00" } });
    fireEvent.click(view.getByRole("button", { name: "添加时间点" }));
    fireEvent.change(view.getByLabelText("时间 2"), { target: { value: "18:30" } });
    fireEvent.click(view.getByRole("button", { name: "添加时间点" }));
    fireEvent.click(view.getByRole("button", { name: "删除时间 3" }));
    fireEvent.click(view.getByRole("button", { name: "保存方向" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ expectedRevision: 1, value: { enabled: false, mode: "daily", times: ["09:00", "18:30"], timeZone: "Asia/Shanghai", budget: { topics: 6 } } });
    expect(writes[0].value.intervalHours).toBeUndefined();
    cleanup(); view = render(<ResearchSchedule/>);
    await waitFor(() => expect((view.getByLabelText("时间 2") as HTMLInputElement).value).toBe("18:30"));
    expect(view.container.textContent).toContain("每天 09:00、18:30（Asia/Shanghai）");
    fireEvent.change(view.getByLabelText("执行方式"), { target: { value: "interval" } });
    fireEvent.change(view.getByLabelText("间隔（小时）"), { target: { value: "3" } });
    fireEvent.click(view.getByRole("button", { name: "保存方向" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toMatchObject({ expectedRevision: 2, value: { mode: "interval", intervalHours: 3 } });
    expect(writes[1].value.times).toBeUndefined(); expect(writes[1].value.timeZone).toBeUndefined();
  } finally { cleanup(); globalThis.fetch = oldFetch; }
});


test("hotspot direction shows the global default and cannot be saved empty",async()=>{
 const old=globalThis.fetch,writes:any[]=[];let items:any[]=[{id:"default",revision:1,data:{enabled:true,direction:"",times:["08:00"],promotionThreshold:10,nextAt:"2026-11-03T00:00:00Z"}}];
 globalThis.fetch=(async(url:string,init?:RequestInit)=>{if(url.endsWith("/session"))return Response.json({token:"fixture"});if(init?.method==="PUT"){writes.push(JSON.parse(String(init.body)));return Response.json({});}return Response.json({items});}) as typeof fetch;
 const view=render(<HotspotSchedules onRun={()=>{}}/>);try{await waitFor(()=>expect(view.getByText(/默认 AI 热点嗅探/)).toBeDefined());fireEvent.click(view.getByText(/默认 AI 热点嗅探/));const input=view.getByLabelText("关注方向") as HTMLInputElement;expect(input.value).toBe("AI 全局热点");fireEvent.change(input,{target:{value:" "}});expect((view.getByRole("button",{name:"保存任务"}) as HTMLButtonElement).disabled).toBe(true);fireEvent.change(input,{target:{value:"AI 教育"}});fireEvent.change(view.getByLabelText("执行方式"),{target:{value:"interval"}});fireEvent.change(view.getByLabelText("间隔（小时）"),{target:{value:"6"}});fireEvent.click(view.getByRole("button",{name:"保存任务"}));await waitFor(()=>expect(writes[0].value).toMatchObject({direction:"AI 教育",mode:"interval",intervalHours:6}));}finally{cleanup();globalThis.fetch=old;}
});
