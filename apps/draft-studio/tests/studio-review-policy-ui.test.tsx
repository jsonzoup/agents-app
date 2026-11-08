import {test,expect} from "bun:test";
import {JSDOM} from "jsdom";
import React from "react";
const dom=new JSDOM("<!doctype html><html><body></body></html>",{url:"http://localhost"});
for(const key of ["window","document","navigator","HTMLElement","Element","Node","MutationObserver"])Object.defineProperty(globalThis,key,{value:(dom.window as any)[key],configurable:true});
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
const {render,fireEvent,waitFor,cleanup}=await import("@testing-library/react");
const {default:ReviewSettings}=await import("../app/studio/ReviewSettings");
const {default:QualityPanel}=await import("../app/studio/QualityPanel");
test("media review defaults off and can independently enable image review",async()=>{
  const old=globalThis.fetch;let policy={images:false,video:false};
  globalThis.fetch=(async(input:any,init:any)=>{if(String(input).endsWith("/session"))return Response.json({token:"fixture"});if(init?.method==="PUT")policy=JSON.parse(init.body);return Response.json(policy);}) as typeof fetch;
  const view=render(<ReviewSettings/>);
  try{await waitFor(()=>expect(view.getAllByRole("checkbox")).toHaveLength(2));expect((view.getByLabelText("图片审校") as HTMLInputElement).checked).toBe(false);expect((view.getByLabelText("视频画面审校") as HTMLInputElement).checked).toBe(false);fireEvent.click(view.getByLabelText("图片审校"));fireEvent.click(view.getByText("保存审校设置"));await waitFor(()=>expect(view.queryByText("已保存审校设置")).not.toBeNull());expect(policy).toEqual({images:true,video:false});}finally{cleanup();globalThis.fetch=old;}
});
test("initial edition is visible and downloadable without a passed report",async()=>{
  const old=globalThis.fetch;let posts=0;
  const edition={id:"edition",data:{title:"已有成果",status:"draft",contentRevision:8,missingOutputs:["竖版视频与封面"],assets:[{id:"md",title:"正文",role:"article_delivery",mime:"text/markdown"}]}};
  globalThis.fetch=(async(input:any,init:any)=>{const url=String(input);if(url.endsWith("/session"))return Response.json({token:"fixture"});if(url.endsWith("/draft")){posts++;return Response.json(edition);}return Response.json({items:[],total:0});}) as typeof fetch;
  const view=render(<QualityPanel projectId="p" revision={8}/>);
  try{await waitFor(()=>expect(view.queryByText("独立审校完成后，问题、修改要求与检查范围会显示在这里。")).not.toBeNull());fireEvent.click(view.getByText("保存当前初版"));await waitFor(()=>expect(view.queryByText(/已有成果 · 初版 8/)).not.toBeNull());expect(posts).toBe(1);expect(view.getByRole("link",{name:/下载正文/}).getAttribute("href")).toBe("/api/studio/assets/md");expect(view.queryByText(/尚缺：竖版视频与封面/)).not.toBeNull();}finally{cleanup();globalThis.fetch=old;}
});
