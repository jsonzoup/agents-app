import { test, expect, mock } from 'bun:test';
import { JSDOM } from 'jsdom';
import React from 'react';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
for (const key of ['window','document','navigator','HTMLElement','Element','Node','MutationObserver']) Object.defineProperty(globalThis,key,{value:(dom.window as any)[key],configurable:true});
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
mock.module('../lib/dsh-ui/HarnessChat',()=>({default:(props:any)=><div><span data-testid="records">{props.events.map((e:any)=>e.id).join(',')}</span>{props.hasMore&&<button onClick={props.onLoadOlder}>Older</button>}</div>}));
mock.module('../lib/dsh-ui/HarnessComposer',()=>({default:(props:any)=><div>{props.running&&<button>Stop</button>}</div>}));
mock.module('../lib/dsh-ui/HarnessFrame',()=>({default:(props:any)=><div>{props.children}{props.composer}</div>}));
mock.module('../lib/dsh-ui/vendor/packages/client/ui-conversation/src/client/skeleton/TodoPanel.js',()=>({TodoPanel:()=>null}));
const {render,waitFor,fireEvent,act,cleanup}=await import('@testing-library/react');
const {default:Conversation}=await import('../app/studio/Conversation');
class Stream {
  static OPEN=1;readyState=1;onopen?:()=>void;onerror?:()=>void;listeners=new Map<string,(event:any)=>void>();closed=false;
  constructor(readonly url:string){ streams.push(this); }
  addEventListener(name:string,fn:any){this.listeners.set(name,fn);} close(){this.closed=true;}
  emit(event:any){this.listeners.get('update')?.({data:JSON.stringify(event)});}
}
const streams:Stream[]=[];
test('a new accepted request clears the pinned previous failure without removing history',async()=>{
  const original=globalThis.fetch,oldSource=globalThis.EventSource;
  const failure={id:'failure',seq:2,kind:'input.error',data:{error:'同一工具连续三次出现相同错误，已停止无效重试；结果与具体错误保留。'}};
  let retried=false;
  (globalThis as any).EventSource=Stream;
  globalThis.fetch=(async(input:any)=>{const url=String(input);if(url.includes('/capabilities'))return Response.json({tools:[],skills:[],execution:{active:false,cursor:4},projections:{values:{}}});if(url.includes('/context'))return Response.json({pressure:{}});return Response.json({events:[failure,...(retried?[{id:'retry',seq:3,kind:'input.accepted',data:{text:'继续'}}]:[])],hasMore:false,cursor:retried?3:2});}) as typeof fetch;
  let view=render(<Conversation ownerType="research" ownerId="retry"/>);
  try{
    await waitFor(()=>expect(view.queryByText(failure.data.error)).not.toBeNull());
    await act(async()=>{retried=true;streams.at(-1)!.emit({id:'retry',seq:3,kind:'input.accepted',data:{text:'继续'}});});
    expect(view.queryByText(failure.data.error)).toBeNull();
    expect(view.getByTestId('records').textContent).toContain('failure');
    await act(async()=>{streams.at(-1)!.emit({id:'current-error',seq:4,kind:'input.error',data:{error:'本次请求失败'}});});
    expect(view.queryByText('本次请求失败')).not.toBeNull();
    view.unmount();view=render(<Conversation ownerType="research" ownerId="retry"/>);
    await waitFor(()=>expect(view.getByTestId('records').textContent).toContain('retry'));
    expect(view.queryByText(failure.data.error)).toBeNull();
  }finally{view.unmount();cleanup();globalThis.fetch=original;globalThis.EventSource=oldSource;streams.length=0;}
});
test('opening and reopening only loads latest window and reconnects; history paging cannot rewind live cursor or show stale Stop',async()=>{
  const original=globalThis.fetch, oldSource=globalThis.EventSource, calls:{url:string;method:string}[]=[];
  let active=true,cursor=100;
  (globalThis as any).EventSource=Stream;
  globalThis.fetch=(async(input:any,init:any)=>{
    const url=String(input);if(url.endsWith('/chat-sessions'))return Response.json({items:[{id:'chat',createdAt:new Date().toISOString(),archived:false}],activeId:'chat'});calls.push({url,method:init?.method??'GET'});
    if(url.includes('/context?'))return Response.json({sessionId:'original',revision:1,pressure:{},compacting:false});
    if(url.includes('/capabilities?'))return Response.json({sessionId:'original',status:active?'running':'idle',tools:[],skills:[],execution:{active,cursor},projections:{values:{}}});
    if(url.includes('before='))return Response.json({events:[{id:'old',seq:20,kind:'input.error',data:{error:'saved'}}],before:20,hasMore:false,cursor:110,latestCursor:110});
    return Response.json({events:[{id:'latest',seq:99,kind:'input.error',data:{error:'latest'}}],before:50,hasMore:true,cursor:100,latestCursor:100});
  }) as typeof fetch;
  let view=render(<Conversation ownerType="project" ownerId="original"/>);
  try{
    await waitFor(()=>expect(view.queryByText('Stop')).not.toBeNull());
    expect(streams.at(-1)?.url).toEndWith('/events?conversationId=chat&after=100');
    expect(calls.some(call=>call.url.includes('?after=0'))).toBe(false);
    fireEvent.click(view.getByText('Older'));
    await waitFor(()=>expect(view.getByTestId('records').textContent).toBe('old,latest'));
    expect(calls.filter(call=>call.url.includes('before=')).map(call=>call.url)).toEqual(['/api/studio/projects/original/conversations?conversationId=chat&before=50']);
    await act(async()=>{active=false;cursor=111;streams.at(-1)!.emit({id:'idle',seq:111,kind:'harness.status',data:{status:'idle'}});});
    await waitFor(()=>expect(view.queryByText('Stop')).toBeNull());
    view.unmount();expect(streams.at(-1)?.closed).toBe(true);
    view=render(<Conversation ownerType="project" ownerId="original"/>);
    await waitFor(()=>expect(streams).toHaveLength(2));
    expect(view.queryByText('Stop')).toBeNull();expect(calls.every(call=>call.method==='GET')).toBe(true);
    expect(streams[1].url).toEndWith('/events?conversationId=chat&after=100');
  }finally{view.unmount();cleanup();globalThis.fetch=original;globalThis.EventSource=oldSource;}
});


test('article chat creation opens a clean session and archived history stays read only',async()=>{
 const original=globalThis.fetch,oldSource=globalThis.EventSource,calls:{url:string;method:string}[]=[];let items=[{id:'old-chat',title:'研究 AI 工具的实际用途',createdAt:'2026-11-01',archived:false}];let activeId='old-chat';
 (globalThis as any).EventSource=Stream;
 globalThis.fetch=(async(input:any,init:any)=>{const url=String(input),method=init?.method??'GET';calls.push({url,method});if(url.endsWith('/chat-sessions')){if(method==='POST'){items=[{...items[0],archived:true},{id:'new-chat',title:'新对话',createdAt:'2026-11-02',archived:false}];activeId='new-chat';return Response.json({id:activeId});}return Response.json({items,activeId});}if(url.includes('/capabilities?'))return Response.json({tools:[],skills:[],execution:{active:false,cursor:0},projections:{values:{}}});if(url.includes('/context?'))return Response.json({pressure:{}});return Response.json({events:[],hasMore:false,cursor:0});}) as typeof fetch;
 const view=render(<Conversation ownerType="project" ownerId="p"/>);
 try{await waitFor(()=>expect((view.getByLabelText('选择对话') as HTMLSelectElement).value).toBe('old-chat'));expect(view.getByRole('option',{name:'研究 AI 工具的实际用途'})).toBeTruthy();expect(view.getByLabelText('选择对话').textContent).not.toContain('2026-11');fireEvent.click(view.getByText('归档并新开'));await waitFor(()=>expect((view.getByLabelText('选择对话') as HTMLSelectElement).value).toBe('new-chat'));expect(calls.filter(c=>c.method==='POST')).toHaveLength(1);fireEvent.change(view.getByLabelText('选择对话'),{target:{value:'old-chat'}});await waitFor(()=>expect(view.queryByText('此对话已归档，记录保留。可新建对话继续创作。')).not.toBeNull());expect(calls.filter(c=>c.method==='POST')).toHaveLength(1);expect(view.queryByText('Stop')).toBeNull();}
 finally{view.unmount();cleanup();globalThis.fetch=original;globalThis.EventSource=oldSource;}
});
