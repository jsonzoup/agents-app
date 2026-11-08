import {test,expect} from 'bun:test';
import React from 'react';
import {JSDOM} from 'jsdom';
const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost/projects/p'});
for(const key of ['window','document','navigator','HTMLElement','Element','Node','MutationObserver','getComputedStyle','FormData'])Object.defineProperty(globalThis,key,{value:(dom.window as any)[key],configurable:true});
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
const {render,fireEvent,waitFor,cleanup}=await import('@testing-library/react');
const {EditorialFeedback,AuthorVoice}=await import('../app/studio/Editorial');
test('feedback UI submits real zero while leaving absent metrics unknown and displays saved reflection',async()=>{
 const previous=globalThis.fetch;let saved:any;let items:any[]=[];
 globalThis.fetch=(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/session'))return Response.json({token:'fixture'});
  if(init?.method==='POST'){saved=JSON.parse(init.body as string);items=[{id:'f',data:saved.value}];return Response.json(items[0]);}
  return Response.json({items,total:items.length});
 }) as typeof fetch;
 const view=render(<EditorialFeedback projectId="p" revision={3}/>);
 try{
  await waitFor(()=>expect(view.getByRole('heading',{name:'真实发布反馈'})).toBeTruthy());
  fireEvent.change(view.getByLabelText('发布渠道'),{target:{value:'微信公众号'}});
  fireEvent.change(view.getByLabelText('观察窗口'),{target:{value:'发布后24小时'}});
  fireEvent.change(view.getByLabelText('阅读'),{target:{value:'0'}});
  fireEvent.change(view.getByLabelText('作者复盘'),{target:{value:'样本很少，保留观察'}});
  fireEvent.change(view.getByLabelText('下一轮要验证的假设'),{target:{value:'下次测试更具体的开场'}});
  fireEvent.submit(view.getByRole('button',{name:'保存真实反馈'}).closest('form')!);
  await waitFor(()=>expect(saved?.value.metrics).toEqual({reads:0}));expect(saved.value.projectRevision).toBe(3);
  await waitFor(()=>expect(view.getByText('复盘：样本很少，保留观察')).toBeTruthy());
 }finally{cleanup();globalThis.fetch=previous;}
});
test('voice UI restores saved preferences and preserves exact author-confirmed examples',async()=>{
 const previous=globalThis.fetch;let saved:any;const value={stance:'先解释事实边界',readerRelationship:'和读者共同思考',preferred:['具体的解释'],avoid:[],examples:[{text:'这个选择需要看实际条件。',reason:'保留判断和限制',authorship:'user_confirmed'}]};
 globalThis.fetch=(async(url:string,init?:RequestInit)=>{if(url.endsWith('/session'))return Response.json({token:'fixture'});if(init?.method==='PUT'){saved=JSON.parse(init.body as string);return Response.json({revision:5});}return Response.json({revision:4,data:value});}) as typeof fetch;
 const view=render(<AuthorVoice/>);
 try{await waitFor(()=>expect((view.getByLabelText('长期立场') as HTMLTextAreaElement).value).toBe(value.stance));fireEvent.submit(view.getByRole('button',{name:'保存作者表达'}).closest('form')!);await waitFor(()=>expect(saved?.expectedRevision).toBe(4));expect(saved.value.examples).toEqual(value.examples);expect(saved.value.avoid).toEqual([]);}finally{cleanup();globalThis.fetch=previous;}
});
