import {test} from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {JSDOM} from "jsdom";
import { register } from "node:module";
register(new URL("./wiki-css-loader.mjs", import.meta.url));
const dom = new JSDOM("<!doctype html><html><body></body></html>",{url:"http://localhost/knowledge"});
for(const key of ["window","self","document","navigator","HTMLElement","Element","Node","MutationObserver","getComputedStyle","history","location"])Object.defineProperty(globalThis,key,{value:(dom.window as any)[key],configurable:true});
(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
const {render,fireEvent,waitFor,cleanup,within}=await import("@testing-library/react");
const {default:Wiki}=await import("../app/studio/KnowledgeWiki");
const {default:Workspace}=await import("../app/studio/KnowledgeWorkspace");
const source={id:"doc:1",title:"公开原文",url:"https://example.org/wiki",summary:"",category:"Example",quotes:["Alpha created Beta."]};
const relation={fromId:"alpha",fromName:"Alpha",toId:"beta",toName:"Beta",predicate:"创建",explanation:"登记关系",evidence:[{...source,quote:"Alpha created Beta."}]};
const graph={entities:[{id:"alpha",name:"Alpha",type:"公司",summary:"",degree:1,sourceCount:1,sources:[source]},{id:"beta",name:"Beta",type:"模型",summary:"",degree:1,sourceCount:1,sources:[source]}],relations:[relation],sources:[source],counts:{entities:2,relations:1,sources:1}};

test("Wiki graph reads real node details, follows related entries and returns; expanding neighbors fetches a subgraph",async()=>{
 const old=globalThis.fetch,requests:string[]=[],opened:string[]=[];
 globalThis.fetch=(async(raw:RequestInfo|URL)=>{const url=String(raw);requests.push(url);if(url.includes("/wiki/graph"))return Response.json(graph);if(url.includes("/entries?"))return Response.json({total:2,items:graph.entities});const id=url.endsWith("beta")?"beta":"alpha";return Response.json({id,name:id==="alpha"?"Alpha":"Beta",type:id==="alpha"?"公司":"模型",summary:id==="alpha"?"## 简介\n\nAlpha 的公开介绍。":"Beta 是模型。",revision:2,sources:[source],relations:[relation]});}) as typeof fetch;
 try {
  const view=render(<Wiki query="" onOpenSource={s=>opened.push(s.id)} onResearch={async()=>{}} researchBusy={false}/>);
  const node=await view.findByRole("button",{name:"Alpha，公司，1 份来源，1 条关系"});
  fireEvent.click(node);
  const reader=await view.findByRole("complementary",{name:"知识词条详情"});
  await waitFor(()=>assert(within(reader).getByRole("heading",{name:"简介"})));
  assert(within(reader).getByText("v2"));
  fireEvent.click(within(reader).getByRole("button",{name:"Beta"}));
  await waitFor(()=>assert(within(reader).getByText("Beta 是模型。")));
  fireEvent.click(within(reader).getByRole("button",{name:"返回上一词条"}));
  await waitFor(()=>assert(within(reader).getByText("Alpha 的公开介绍。")));
  fireEvent.click(within(reader).getByRole("button",{name:"展开邻居"}));
  await waitFor(()=>assert(requests.some(url=>url.includes("focus=alpha"))));
  fireEvent.click(within(reader).getAllByRole("button",{name:"公开原文"})[0]);assert.equal(opened[0],"doc:1");
  fireEvent.click(within(reader).getByRole("button",{name:"关闭知识词条详情"}));
  assert.equal(view.queryByRole("complementary"),null);
  const svg=view.container.querySelector(".knowledge-edges path")!;
  assert(svg.getAttribute("marker-end"));
  fireEvent.click(view.getByRole("button",{name:"隐藏箭头"}));assert.equal(svg.getAttribute("marker-end"),null);
 } finally {cleanup();globalThis.fetch=old;}
});
test("Wiki graph failure preserves searchable paginated index and retries detail errors",async()=>{
 const old=globalThis.fetch,requests:string[]=[];let failed=true;
 globalThis.fetch=(async(raw:RequestInfo|URL)=>{const url=String(raw);requests.push(url);if(url.includes("/wiki/graph"))return Response.json({error:"图谱故障"},{status:503});if(url.includes("/entries?"))return Response.json({total:36,items:[{id:"alpha",name:"Alpha",type:"公司",hasSource:false}]});if(failed)return Response.json({error:"词条故障"},{status:503});return Response.json({id:"alpha",name:"Alpha",type:"公司",summary:"",sources:[],relations:[]});}) as typeof fetch;
 try {
  const view=render(<Wiki query="阿尔法" onOpenSource={()=>{}} onResearch={async()=>{}} researchBusy={false}/>);
  await waitFor(()=>assert(view.getByRole("alert").textContent?.includes("图谱故障")));
  fireEvent.click(view.getByRole("button",{name:"词条索引"}));
  const entry=await view.findByRole("button",{name:/Alpha.*公司/});
  fireEvent.click(view.getByLabelText("第 2 页"));
  await waitFor(()=>assert(requests.some(url=>url.includes("offset=35")&&url.includes(encodeURIComponent("阿尔法")))));
  fireEvent.click(entry);
  const reader=await view.findByRole("complementary");
  await waitFor(()=>assert(within(reader).getByRole("alert").textContent?.includes("词条故障")));
  failed=false;fireEvent.click(within(reader).getByRole("button",{name:"重新加载词条"}));
  await waitFor(()=>assert(within(reader).getByText(/暂无有原文依据的简介/)));
  assert((within(reader).getByRole("button",{name:"展开邻居"}) as HTMLButtonElement).disabled);
  fireEvent.keyDown(document,{key:"Escape"});assert.equal(view.queryByRole("complementary"),null);
 }finally{cleanup();globalThis.fetch=old;}
});

test("switching from a pending document request to Wiki releases search and research controls",async()=>{
 const old=globalThis.fetch;
 history.replaceState(null,"","/knowledge");
 globalThis.fetch=(async(raw:RequestInfo|URL)=>{
  const url=String(raw);
  if(url.includes("/documents?"))return new Promise<Response>(()=>{});
  if(url.includes("/wiki/graph"))return Response.json(graph);
  if(url.includes("/entries?"))return Response.json({items:graph.entities,total:2});
  if(url.includes("/entries/alpha"))return Response.json({id:"alpha",name:"Alpha",type:"公司",summary:"",sources:[source],relations:[]});
  return Response.json({items:[],total:0,settings:{revision:1,data:{enabled:false}},jobs:[]});
 }) as typeof fetch;
 try {
  const view=render(<Workspace/>);
  assert((view.getByRole("button",{name:"搜索"}) as HTMLButtonElement).disabled);
  fireEvent.click(view.getByRole("button",{name:"知识词条"}));
  await waitFor(()=>assert(!(view.getByRole("button",{name:"搜索"}) as HTMLButtonElement).disabled));
  fireEvent.click(await view.findByRole("button",{name:"Alpha，公司，1 份来源，1 条关系"}));
  const research=await view.findByRole("button",{name:"让小墨研究补全"});
  assert(!(research as HTMLButtonElement).disabled);
 } finally {cleanup();globalThis.fetch=old;history.replaceState(null,"","/knowledge");}
});
