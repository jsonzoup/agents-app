import {test,expect,mock} from "bun:test";
import {JSDOM} from "jsdom";
import React from "react";
const dom=new JSDOM("<!doctype html><html><body></body></html>",{url:"http://localhost/studio"});
for(const key of ["window","document","navigator","HTMLElement","Element","Node","MutationObserver","getComputedStyle","history","location"])Object.defineProperty(globalThis,key,{value:(dom.window as any)[key],configurable:true});
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute("open","")};
const navigations:string[]=[];
mock.module("next/navigation",()=>({useRouter:()=>({push(path:string){navigations.push(path)},replace(path:string){navigations.push(path)}}),useSearchParams:()=>new URLSearchParams(location.search)}));
mock.module("next/link",()=>({default:({href,children,...props}:any)=><a href={href} {...props}>{children}</a>}));
mock.module("../app/studio/Shell",()=>({default:({children}:any)=><main>{children}</main>}));
mock.module("../app/studio/Conversation",()=>({default:({ownerId}:any)=><div aria-label="工作会话">{ownerId}</div>}));
mock.module("../app/studio/Analytics",()=>({WorkbenchOverview:()=>null}));
const {render,fireEvent,waitFor,cleanup}=await import("@testing-library/react");
const {HomePage,ProjectsPage}=await import("../app/studio/Pages");
const {default:NewProject}=await import("../app/studio/NewProject");
test("new project loads saved defaults before allowing a custom selection and submission",async()=>{
 const old=globalThis.fetch,writes:any[]=[];let resolveDefaults:(value:Response)=>void=()=>{};
 globalThis.fetch=((url:string,init?:RequestInit)=>{
  if(url.endsWith('/generation-defaults'))return new Promise<Response>(resolve=>{resolveDefaults=resolve;});
  if(url.endsWith('/session'))return Promise.resolve(Response.json({token:'fixture'}));
  if(init?.method){writes.push(JSON.parse(String(init.body)));return Promise.resolve(Response.json({project:{id:'defaults-created'}}));}
  return Promise.resolve(Response.json({items:[],total:0}));
 }) as typeof fetch;
 const view=render(<NewProject/>);try{
  fireEvent.change(view.getByLabelText('把您的创作想法告诉小墨吧'),{target:{value:'研究新话题'}});
  expect((view.getByRole('button',{name:'发送给小墨'}) as HTMLButtonElement).disabled).toBe(true);
  resolveDefaults(Response.json({outputs:['title','video_portrait']}));
  await waitFor(()=>expect((view.getByRole('checkbox',{name:'竖版视频与封面'}) as HTMLInputElement).checked).toBe(true));
  expect((view.getByRole('checkbox',{name:'贴图'}) as HTMLInputElement).checked).toBe(false);
  fireEvent.click(view.getByRole('checkbox',{name:'贴图'}));fireEvent.click(view.getByRole('button',{name:'发送给小墨'}));
  await waitFor(()=>expect(writes).toHaveLength(1));expect(writes[0].generation.outputs).toEqual(['title','video_portrait','cards']);
 }finally{cleanup();globalThis.fetch=old;}
});
test("active work appears above ongoing exploration and opens its conversation",async()=>{
 const old=globalThis.fetch;
 globalThis.fetch=(async(url:string)=>url.includes('/tasks?')?Response.json({items:[{id:'task',ownerId:'run',ownerType:'research',title:'正在研究的选题',status:'running'}],total:1}):Response.json({items:[],total:0})) as typeof fetch;
 const view=render(<HomePage/>);try{
  await waitFor(()=>expect(view.getByRole('button',{name:/正在研究的选题/})).toBeDefined());
  const active=view.getByRole('region',{name:'正在进行的任务'}), exploration=view.getByRole('heading',{name:'持续探索'});
  expect(active.compareDocumentPosition(exploration)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(view.getByRole('button',{name:/正在研究的选题/}));expect(view.getByLabelText('工作会话').textContent).toBe('run');
  fireEvent.click(view.getByRole('button',{name:'关闭'}));fireEvent.click(view.getByRole('button',{name:'工作记录'}));expect(view.queryByRole('region',{name:'正在进行的任务'})).toBeNull();
 }finally{cleanup();globalThis.fetch=old;}
});
test("workbench separates research and overview and filters work with category tabs",async()=>{const old=globalThis.fetch,requests:{url:string;body?:any}[]=[];globalThis.fetch=(async(url:string,init?:RequestInit)=>{requests.push({url,body:init?.body&&JSON.parse(String(init.body))});if(url.endsWith('/session'))return Response.json({token:'test'});if(url.includes('/knowledge/entities/research'))return Response.json({run:{id:'entity'}});if(url.includes('/hotspots/run'))return Response.json({run:{id:'hot'}});return Response.json({items:[],total:0});}) as typeof fetch;const view=render(<HomePage/>);try{fireEvent.click(view.getByRole('button',{name:'工作记录'}));expect(view.getByRole('tab',{name:'全部'}).getAttribute('aria-selected')).toBe('true');fireEvent.click(view.getByRole('tab',{name:'热点嗅探'}));await waitFor(()=>expect(requests.some(r=>r.url.includes('/activities?category=hotspot'))).toBe(true));expect(view.getByRole('tab',{name:'热点嗅探'}).getAttribute('aria-selected')).toBe('true');fireEvent.keyDown(view.getByRole('tab',{name:'热点嗅探'}),{key:'ArrowRight'});expect(view.getByRole('tab',{name:'知识研究与构建'}).getAttribute('aria-selected')).toBe('true');fireEvent.click(view.getByRole('button',{name:'工作台'}));expect(view.queryByRole('tablist',{name:'工作记录类型'})).toBeNull();fireEvent.change(view.getByLabelText('研究类型'),{target:{value:'knowledge'}});fireEvent.change(view.getByLabelText('要研究的实体名称'),{target:{value:'AI'}});fireEvent.click(view.getByRole('button',{name:'立即开始'}));await waitFor(()=>expect(view.getByLabelText('工作会话').textContent).toBe('entity'));expect(requests.find(r=>r.url.includes('/knowledge/entities/research'))?.body.name).toBe('AI');fireEvent.click(view.getByRole('button',{name:'关闭'}));fireEvent.click(view.getByRole('button',{name:'工作概况'}));expect(view.getByRole('region',{name:'工作概况'})).toBeDefined();}finally{cleanup();globalThis.fetch=old;}});
test("project work opens without navigating away from the list",async()=>{const old=globalThis.fetch;globalThis.fetch=(async(url:string)=>url.includes('/projects?')?Response.json({items:[{id:'p',revision:1,updatedAt:'2026-11-01',data:{title:'作品一',status:'draft'}}],total:1}):Response.json({items:[],total:0})) as typeof fetch;const view=render(<ProjectsPage/>);try{await waitFor(()=>expect(view.getByRole('button',{name:'查看小墨对“作品一”的工作'})).toBeDefined());fireEvent.click(view.getByRole('button',{name:'查看小墨对“作品一”的工作'}));expect(view.getByLabelText('工作会话').textContent).toBe('p');expect(view.getByRole('link',{name:/作品一/}).getAttribute('href')).toBe('/projects/p');}finally{cleanup();globalThis.fetch=old;}});

test("work records provide a separate result link and preserve the work conversation",async()=>{const old=globalThis.fetch;globalThis.fetch=(async(url:string)=>url.includes('/activities?')?Response.json({items:[{id:'r',type:'research',category:'选题研究',updatedAt:'2026-11-01',data:{title:'选题研究',status:'completed'},result:{href:'/topics?researchRunId=r&results=1',label:'查看本轮选题'}}],total:1}):Response.json({items:[],total:0})) as typeof fetch;const view=render(<HomePage/>);try{fireEvent.click(view.getByRole('button',{name:'工作记录'}));await waitFor(()=>expect(view.getByRole('link',{name:'查看本轮选题'}).getAttribute('href')).toBe('/topics?researchRunId=r&results=1'));fireEvent.click(view.getByRole('button',{name:/选题研究/}));expect(view.getByLabelText('工作会话').textContent).toBe('r');}finally{cleanup();globalThis.fetch=old;}});


test("new project stays temporary until a message is sent",async()=>{
 const old=globalThis.fetch;const writes:{url:string;body:any}[]=[];navigations.length=0;
 globalThis.fetch=(async(url:string,init?:RequestInit)=>{if(init?.method){writes.push({url,body:JSON.parse(String(init.body))});return Response.json({project:{id:"created"}})}return Response.json(url.endsWith("/session")?{token:"fixture"}:{items:[],total:0});}) as typeof fetch;
 const view=render(<NewProject/>);try{
  await waitFor(()=>expect(view.queryByText('正在读取默认选项…')).toBeNull());
  expect(writes).toHaveLength(0);expect((view.getByRole("checkbox",{name:"公众号宽幅封面"}) as HTMLInputElement).checked).toBe(true);expect((view.getByRole("checkbox",{name:"头条列表缩略图"}) as HTMLInputElement).checked).toBe(true);expect((view.getByRole("checkbox",{name:"竖版视频与封面"}) as HTMLInputElement).checked).toBe(false);expect((view.getByRole("checkbox",{name:"横版视频与封面"}) as HTMLInputElement).checked).toBe(false);expect((view.getByRole("button",{name:"发送给小墨"}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(view.getByLabelText("把您的创作想法告诉小墨吧"),{target:{value:"请研究 AI 数据中心"}});fireEvent.click(view.getByRole("button",{name:"发送给小墨"}));
  await waitFor(()=>expect(navigations).toEqual(["/projects/created"]));expect(writes).toHaveLength(1);expect(writes[0].url).toContain("/projects/start");expect(writes[0].body.text).toBe("请研究 AI 数据中心");expect(writes[0].body.generation.outputs).toContain("cover_toutiao_list");expect(writes[0].body.generation.outputs).not.toContain("video_portrait");
 }finally{cleanup();globalThis.fetch=old;}
});


test("project list opens a dialog without creating until confirmation",async()=>{
 const old=globalThis.fetch;const writes:any[]=[];navigations.length=0;
 globalThis.fetch=(async(url:string,init?:RequestInit)=>{if(init?.method){writes.push(JSON.parse(String(init.body)));return Response.json({project:{id:"new-project"}})}return Response.json(url.endsWith("/session")?{token:"fixture"}:{items:[],total:0});}) as typeof fetch;
 const view=render(<ProjectsPage/>);try{fireEvent.click(view.getByRole("button",{name:"新建作品"}));expect(view.getByRole("dialog",{name:"新建作品"})).toBeDefined();expect(writes).toHaveLength(0);expect((view.getByRole("button",{name:"确认创建"}) as HTMLButtonElement).disabled).toBe(true);await waitFor(()=>expect(view.queryByText('正在读取默认选项…')).toBeNull());fireEvent.change(view.getByLabelText("把您的创作想法告诉小墨吧"),{target:{value:"研究新的模型"}});fireEvent.click(view.getByRole("button",{name:"确认创建"}));await waitFor(()=>expect(navigations).toContain("/projects/new-project"));expect(writes[0].text).toBe("研究新的模型");}finally{cleanup();globalThis.fetch=old;}
});
