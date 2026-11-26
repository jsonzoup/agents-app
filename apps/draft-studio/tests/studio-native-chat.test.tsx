import { test, expect } from "bun:test";
import { JSDOM } from "jsdom";
import React from "react";
import { createConversationProjection, pendingSubmissions } from "../lib/dsh-ui/projection.js";
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'getComputedStyle']) Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
(globalThis as any).requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
(globalThis as any).cancelAnimationFrame = clearTimeout;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(dom.window.document, 'fonts', {value:{addEventListener(){},removeEventListener(){},ready:Promise.resolve()},configurable:true});
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
(dom.window.Range.prototype as any).getBoundingClientRect = () => ({x:0,y:0,top:0,left:0,right:0,bottom:0,width:0,height:0});
(dom.window.Range.prototype as any).getClientRects = () => [];

(dom.window.HTMLElement.prototype as any).scrollTo = function() {};
const { render, fireEvent, waitFor, cleanup } = await import('@testing-library/react');
const { default: HarnessChat } = await import('../lib/dsh-ui/HarnessChat');
const { default: HarnessQuestion } = await import('../lib/dsh-ui/HarnessQuestion');
const native = (seq: number, type: string, data: any, surface = false) => ({ id:String(seq), seq, kind:'harness.event', createdAt:new Date(1000+seq).toISOString(), data:{ seq,time:1000+seq,type,data,...(surface ? { surfaceOp:'append' } : {}) } });
function history() { return [native(1,'turn/start',{turn:1}),native(2,'step/start',{turn:1,step:1}),native(3,'user/message',{id:'u',role:'user',source:{kind:'user'},content:[{type:'text',text:'请研究公开证据'}]},true),native(4,'tool/call',{turn:1,step:1,callId:'tool',name:'web_search',arguments:'{"query":"evidence"}'}),native(5,'tool/result',{turn:1,step:1,message:{id:'r',role:'tool',toolCallId:'tool',source:{kind:'tool',callId:'tool'},content:[{type:'text',text:'公开原文'}]}},true),native(6,'assistant/message',{turn:1,step:1,stream:[],message:{id:'a',role:'assistant',source:{kind:'model',provider:'test',model:'test'},content:[{type:'reasoning',text:'先核对证据边界。'},{type:'text',text:'这是有证据的结论。'}]}},true),native(7,'step/end',{turn:1,step:1,reason:{kind:'completed'}}),native(8,'turn/end',{turn:1,reason:{kind:'completed'}})]; }
test('reused native projection and ChatView mount, fold tools and reveal real reasoning without duplicate replies', async () => {
  const events=history(), projection=createConversationProjection(); projection.update(events);
  const snapshot=projection.source.getSnapshot(); expect(snapshot.order.map((key: string)=>snapshot.nodes.get(key).kind)).toContain('tool-call'); await projection.dispose();
  const view=render(<HarnessChat base="/projects/isolated/conversations" events={events} running={false}/>);
  try {
    await waitFor(()=>expect(view.container.textContent).toContain('这是有证据的结论。'));
    expect(view.container.querySelectorAll('[data-chat-flow-kind="assistant-step"][data-chat-group-part="response"]')).toHaveLength(1);
    const process=view.container.querySelector('button[data-turn-process]') as HTMLButtonElement; expect(process).not.toBeNull();
    fireEvent.click(process);
    await waitFor(()=>expect(process.getAttribute('aria-expanded')).toBe('true'));
    expect(view.container.querySelector('[data-chat-call-id="tool"]')).not.toBeNull();
    const group=Array.from(view.container.querySelectorAll('button')).find(button=>button.textContent?.includes('已搜索网页')); if(group) fireEvent.click(group);
    const reasoning=Array.from(view.container.querySelectorAll('[role=button]')).find(button=>button.textContent?.includes('思考'));
    expect(reasoning).toBeDefined(); if(reasoning) fireEvent.click(reasoning);
    await waitFor(()=>expect(view.container.textContent).toContain('先核对证据边界。'));
    view.rerender(<HarnessChat base="/projects/isolated/conversations" events={[...events]} running={false}/>);
    await waitFor(()=>expect(view.container.querySelectorAll('[data-chat-flow-kind="assistant-step"][data-chat-group-part="response"]')).toHaveLength(1));
  } finally { cleanup(); }
});
test('reused question composer submits original option values and settles the matching call', async () => {
  let body:any;
  const original=globalThis.fetch; (globalThis as any).fetch=async (_input:any, init:any)=>{ if(init?.body) body=JSON.parse(init.body);return new Response(JSON.stringify({ok:true,data:{accepted:true}}),{headers:{'content-type':'application/json'}}); };
  const view=render(<React.StrictMode><HarnessQuestion base="/projects/isolated/conversations" value={{callId:'question1',questions:[{id:'q',question:'选择研究方向',options:[{label:'技术（推荐）',description:'分析机制'},{label:'商业',description:'分析成本'}]}]}}/></React.StrictMode>);
  try {
    expect(view.container.textContent).toContain('选择研究方向');
    const submit=Array.from(view.container.querySelectorAll('button')).find(button=>button.textContent?.includes('发送回答'));
    expect(submit).toBeDefined(); if(submit) fireEvent.click(submit);
    await waitFor(()=>expect(body?.callId).toBe('question1'));
    expect(body.answers[0]).toMatchObject({id:'q',selected:['技术（推荐）']});
  } finally { globalThis.fetch=original;cleanup(); }
});

test('native transient blocks settle atomically and context remains unknown until real measurement', async () => {
  const events=history().slice(0,3), model=createConversationProjection();
  const frame=(seq:number,frame:any)=>({seq,id:String(seq),kind:'harness.stream',createdAt:new Date(1000+seq).toISOString(),data:{frame}});
  events.push(frame(100,{type:'start',attemptId:'live',turn:1,step:1}) as any,frame(101,{type:'chunk',attemptId:'live',index:0,chunk:{type:'text-delta',index:0,text:'live'}}) as any);
  model.update(events);let snapshot=model.source.getSnapshot();
  expect(snapshot.order.map((key:string)=>snapshot.nodes.get(key)).find((node:any)=>node.kind==='assistant-step').data.blocks[0]).toMatchObject({kind:'text',text:'live'});
  model.update([...events,...history().slice(5)]);snapshot=model.source.getSnapshot();
  expect(snapshot.order.map((key:string)=>snapshot.nodes.get(key)).filter((node:any)=>node.kind==='assistant-step')).toHaveLength(1);await model.dispose();
  const {default:HarnessContext}=await import('../lib/dsh-ui/HarnessContext');
  const view=render(<HarnessContext/>);
  expect(view.getByRole('button',{name:'上下文占用未知'}).textContent).toBe('');
  view.rerender(<HarnessContext pressure={{projectedTokens:192865,contextWindow:1000000}}/>);
  expect(view.container.querySelector('[aria-label*="19%"]')).not.toBeNull();
  fireEvent.click(view.getByRole('button',{name:'上下文占用 19%'}));
  expect(view.getByRole('dialog').textContent).toContain('192,865 tokens');
  view.rerender(<HarnessContext pressure={{projectedTokens:810000,contextWindow:1000000}} compacting/>);
  expect(view.getByRole('button',{name:'上下文占用 81%'})).toBeDefined();
  expect(view.getByRole('status').textContent).toContain('正在自动压缩上下文');
  view.rerender(<HarnessContext pressure={{projectedTokens:120000,contextWindow:1000000}} refreshError="上下文信息暂未更新，正在重试。"/>);
  expect(view.getByRole('button',{name:'上下文占用 12%'})).toBeDefined();
  expect(view.getByRole('dialog').textContent).toContain('120,000 tokens');
  expect(view.getByRole('status').textContent).toContain('正在重试');
  view.rerender(<HarnessContext pressure={{projectedTokens:460799,contextWindow:512000}}/>);
  expect(view.getByRole('button',{name:'上下文占用 89%'})).toBeDefined();
  view.rerender(<HarnessContext pressure={{projectedTokens:460800,contextWindow:512000}}/>);
  expect(view.getByRole('button',{name:'上下文占用 90%'})).toBeDefined();
  cleanup();
});


test('pending question is embedded in its native tool row and answers without a composer overlay', async () => {
  const question = { callId: 'inline-question', questions: [{ id: 'key-choice', question: '这次关键取舍是什么？', options: [{ label: '优先可靠性（推荐）' }, { label: '优先速度' }] }] };
  const events = history().slice(0, 3).concat(native(4, 'tool/call', { turn: 1, step: 1, callId: question.callId, name: 'ask_user_question', arguments: JSON.stringify({ questions: question.questions }) }));
  let answer: any;
  const original = globalThis.fetch;
  (globalThis as any).fetch = async (_url: any, init: any) => { if (init?.body) answer = JSON.parse(init.body); return new Response(JSON.stringify({ accepted: true }), { headers: { 'content-type': 'application/json' } }); };
  const { default: HarnessFrame } = await import('../lib/dsh-ui/HarnessFrame');
  const view = render(<HarnessFrame composer={<div data-test-input=""/>}><HarnessChat base="/inline" events={events} running questions={{ active: [question] }}/></HarnessFrame>);
  try {
    await waitFor(() => expect(view.container.querySelector('[data-chat-call-id="inline-question"] [data-question-inline]')).not.toBeNull());
    expect(view.container.querySelector('[data-composer-seat] .ds-native-question')).toBeNull();
    expect(document.body.querySelectorAll('[data-question-inline]')).toHaveLength(1);
    const submit = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent?.includes('发送回答'))!;
    fireEvent.click(submit);
    await waitFor(() => expect(answer?.callId).toBe(question.callId));
    expect(answer.answers[0].selected).toEqual(['优先可靠性（推荐）']);
  } finally { globalThis.fetch = original; cleanup(); }
});

test('native pending echoes settle by identity and retain identical consecutive inputs', async () => {
  const accepted = (id:string) => ({id:'accepted-'+id,seq:1,kind:'input.accepted',createdAt:new Date().toISOString(),data:{messageId:id,text:'相同内容',source:'user'}});
  const events=[accepted('a'),accepted('b')];
  expect(pendingSubmissions(events)).toHaveLength(2);
  const view=render(<HarnessChat base="/queued" events={events} running={true}/>);
  try {
    await waitFor(()=>expect(view.container.textContent?.match(/相同内容/g)).toHaveLength(2));
    const admitted=native(2,'user/message',{id:'a',role:'user',source:{kind:'user'},content:[{type:'text',text:'相同内容'}]},true);
    expect(pendingSubmissions([...events,admitted]).map((value:any)=>value.requestId)).toEqual(['b']);
    expect(pendingSubmissions([...events, admitted, { kind: 'input.cancelled', data: { messageId: 'b' } }])).toHaveLength(0);
    view.rerender(<HarnessChat base="/queued" events={[...events,admitted]} running={true}/>);
    await waitFor(()=>expect(view.container.textContent?.match(/相同内容/g)).toHaveLength(2));
  } finally {cleanup();}
});

test('native tool tree preserves nested failures, escapes hostile arguments and records answered questions', async () => {
  const events=history().slice(0,3);
  events.push(native(4,'tool/call',{turn:1,step:1,callId:'root',name:'run_code',arguments:JSON.stringify({query:'<script>alert(1)</script>'})}),native(5,'tool/ptc-dispatch-start',{turn:1,step:1,rootCallId:'root',parentCallId:'root',subCallId:'child',name:'web_read',arguments:{url:'https://example.com'}}),native(6,'tool/ptc-dispatch',{turn:1,step:1,rootCallId:'root',parentCallId:'root',subCallId:'child',name:'web_read',arguments:{url:'https://example.com'},isError:true,content:[{type:'text',text:'HTTP 429'}]}),native(7,'tool/call',{turn:1,step:1,callId:'ask',name:'ask_user_question',arguments:JSON.stringify({questions:[{id:'q',question:'选择角度',options:[{label:'技术'}]}]})}),native(8,'tool/result',{turn:1,step:1,message:{id:'answer',role:'tool',toolCallId:'ask',source:{kind:'tool',callId:'ask'},content:[{type:'text',text:JSON.stringify({answers:[{id:'q',selected:['技术']}]})}]}},true));
  const view=render(<HarnessChat base="/nested" events={events} running={true}/>);
  try {
    await waitFor(()=>expect(view.container.querySelector('[data-chat-call-id="child"]')).not.toBeNull());
    const parent=view.container.querySelector('[data-chat-call-id="root"]')!;
    expect(parent.querySelector('[data-chat-call-id="child"]')).not.toBeNull();
    for(const button of view.container.querySelectorAll('button[aria-expanded="false"]'))fireEvent.click(button);
    await waitFor(()=>expect(view.container.textContent).toContain('HTTP 429'));
    expect(view.container.querySelector('script')).toBeNull();
    expect(view.container.textContent).toContain('<script>alert(1)</script>');
    expect(view.container.textContent).toContain('1/1 已回答');
    const questionRow=view.container.querySelector('[data-chat-call-id="ask"]')!;
    for(const control of questionRow.querySelectorAll('[role=button],button'))fireEvent.click(control);
    await waitFor(()=>expect(view.container.textContent).toContain('选择角度'));
    expect(view.container.textContent).toContain('技术');
  } finally {cleanup();}
});

test('native InputBar and submit machine restore failed drafts, submit via Enter, stop and upload', async () => {
  const {default:HarnessComposer}=await import('../lib/dsh-ui/HarnessComposer');
  let sends:string[]=[],stops=0,uploads=0,fail=true;
  const props={base:'/composer',seed:'待验证任务',running:false,uploading:false,attachments:[],onUpload:async()=>{uploads++;},onRemove:()=>{},onSend:async(text:string)=>{sends.push(text);if(fail)throw Error('受理失败');},onStop:async()=>{stops++;}};
  const view=render(<HarnessComposer {...props}/>);
  try {
    const editor=view.container.querySelector('[data-composer-input]')!;
    await waitFor(()=>expect(editor.textContent).toBe('待验证任务'));
    fireEvent.click(view.getByRole('button',{name:'发送消息'}));
    await waitFor(()=>expect(sends).toEqual(['待验证任务']));
    await waitFor(()=>expect(editor.textContent).toBe('待验证任务'));
    fail=false;fireEvent.keyDown(editor,{key:'Enter',code:'Enter'});
    await waitFor(()=>expect(sends).toHaveLength(2));
    await waitFor(()=>expect(editor.textContent).toBe(''));
    view.rerender(<HarnessComposer {...props} running={true}/>);
    fireEvent.click(view.getByRole('button',{name:'停止生成'}));expect(stops).toBe(1);
    fireEvent.change(view.getByLabelText('上传附件'),{target:{files:[new dom.window.File(['x'],'public.txt')]}});
    expect(uploads).toBe(1);
  } finally {cleanup();}
});

test('composer keeps attachment, context ring and send inside the native card, with automatic compaction status in its popover', async () => {
  const {default:HarnessComposer}=await import('../lib/dsh-ui/HarnessComposer');
  const props={base:'/ring',seed:'',running:false,uploading:false,attachments:[],pressure:{projectedTokens:192865,contextWindow:1000000},onUpload:async()=>{},onRemove:()=>{},onSend:async()=>{},onStop:async()=>{}};
  const view=render(<HarnessComposer {...props}/>);
  try {
    const card=view.container.querySelector('[data-composer-card]')!;
    for(const name of ['添加附件','上下文占用 19%','发送消息']) expect(card.contains(view.getByRole('button',{name}))).toBe(true);
    expect(view.container.querySelector('[data-composer-dock]')?.textContent).toBe('');
    expect(view.queryByRole('button',{name:'压缩当前上下文'})).toBeNull();
    const ring=view.getByRole('button',{name:'上下文占用 19%'});
    expect(ring.querySelectorAll('circle')).toHaveLength(2);
    fireEvent.click(ring);
    expect(view.getByRole('dialog').textContent).toContain('192,865 tokens');
    expect(view.getByRole('dialog').querySelector('button')).toBeNull();
    fireEvent.keyDown(document,{key:'Escape'});
    expect(view.queryByRole('dialog')).toBeNull();
    view.rerender(<HarnessComposer {...props} running={true} pressure={{projectedTokens:78051,contextWindow:65536}}/>);
    fireEvent.click(view.getByRole('button',{name:'上下文占用 119%'}));
    expect(view.getByRole('dialog').textContent).toContain('达到 90% 时自动压缩');
    expect(view.queryByRole('button',{name:'压缩当前上下文'})).toBeNull();
    expect(card.contains(view.getByRole('button',{name:'停止生成'}))).toBe(true);
  } finally {cleanup();}
});

test('embedded DSH frame shares its scroll owner with sticky composer and renders MCP tools as native rows', async () => {
  const {default:HarnessFrame}=await import('../lib/dsh-ui/HarnessFrame');
  const {default:HarnessComposer}=await import('../lib/dsh-ui/HarnessComposer');
  const events=history();
  (events[3].data.data as any).name='mcp__draft_studio__web_search';
  const composer=<HarnessComposer base="/embedded" seed="" running={false} uploading={false} attachments={[]} onUpload={async()=>{}} onRemove={()=>{}} onSend={async()=>{}} onStop={async()=>{}}/>;
  const view=render(<div className="ds-shell"><section className="ds-conversation"><HarnessFrame composer={composer}><HarnessChat base="/embedded" events={events} running={false}/></HarnessFrame></section></div>);
  try {
    await waitFor(()=>expect(view.container.textContent).toContain('这是有证据的结论。'));
    const scroller=view.container.querySelector('[data-conversation-scroll]')!;
    expect(scroller.contains(view.container.querySelector('[data-composer-seat]'))).toBe(true);
    expect(scroller.contains(view.container.querySelector('[data-chat-flow]'))).toBe(true);
    expect(view.container.querySelectorAll('[data-conversation-scroll]')).toHaveLength(1);
    fireEvent.click(view.container.querySelector('button[data-turn-process]')!);
    for(const control of view.container.querySelectorAll('button[aria-expanded="false"]')) { if(control.textContent?.match(/工具|搜索网页/))fireEvent.click(control); }
    await waitFor(()=>expect(view.container.querySelector('[data-chat-call-id="tool"]')?.textContent).toContain('搜索网页'));
    const row=view.container.querySelector('[data-chat-call-id="tool"]')!;
    expect(row.textContent).toContain('evidence');
    expect(row.textContent).not.toContain('mcp__draft_studio__');
    expect((events[3].data.data as any).name).toBe('mcp__draft_studio__web_search');
    const toggle=row.querySelector('[role="button"]')!;fireEvent.click(toggle);
    await waitFor(()=>expect(row.textContent).toContain('公开原文'));
    expect(row.textContent).toContain('"query": "evidence"');
  } finally {cleanup();}
});

test('native todo history is indexed and plan tool uses the original todo row', async () => {
  const todos=[{content:'核对公开资料',status:'in_progress'},{content:'形成文章',status:'pending'}];
  const events=history().slice(0,3);
  events.push(native(4,'tool/call',{turn:1,step:1,callId:'plan',name:'todo_write',arguments:JSON.stringify({todos})}),native(5,'todo/write',{todos}),native(6,'tool/result',{turn:1,step:1,message:{id:'plan-result',role:'tool',toolCallId:'plan',source:{kind:'tool',callId:'plan'},content:[{type:'text',text:'saved'}]}},true));
  const view=render(<HarnessChat base="/plan" events={events} running={true}/>);
  try {
    await waitFor(()=>expect(view.container.querySelector('[data-chat-call-id="plan"]')?.textContent).toContain('0/2 已完成'));
    expect(view.container.querySelector('[data-chat-call-id="plan"]')?.textContent).toContain('核对公开资料');
  } finally {cleanup();}
});


test('native retry clears abandoned stream text and recorded answer review cannot submit', async () => {
  const model=createConversationProjection();
  const events=history().slice(0,3);
  const frame=(seq:number,frame:any)=>({seq,id:String(seq),kind:'harness.stream',createdAt:new Date().toISOString(),data:{frame}});
  events.push(frame(4,{type:'start',attemptId:'old',turn:1,step:1}) as any,frame(5,{type:'chunk',attemptId:'old',index:0,chunk:{type:'text-delta',index:0,text:'discard'}}) as any,native(6,'llm/retry',{retryId:'r',turn:1,step:1,retry:1,maxRetries:3,delayMs:0,mode:'normal',failure:{code:'NETWORK',message:'retry'}}),frame(7,{type:'start',attemptId:'new',turn:1,step:1}) as any,frame(8,{type:'chunk',attemptId:'new',index:0,chunk:{type:'text-delta',index:0,text:'new answer'}}) as any);
  try {
    model.update(events);const snapshot=model.source.getSnapshot();
    const assistant=snapshot.order.map((key:string)=>snapshot.nodes.get(key)).find((node:any)=>node.kind==='assistant-step');
    expect(assistant.data.blocks).toEqual([{kind:'text',text:'new answer'}]);
  } finally {await model.dispose();}
  const view=render(<HarnessQuestion base="/review" value={{callId:'answered',questions:[{id:'q',question:'原始问题',options:[{label:'技术'},{label:'商业'}]}],review:[{id:'q',selected:['商业']}]}}/>);
  try {
    expect(view.container.textContent).toContain('原始问题');
    expect(view.container.textContent).toContain('商业');
    expect(view.queryByRole('button',{name:'发送回答'})).toBeNull();
  } finally {cleanup();}
});

test('native history control and upward scroll request older pages without replacing the live conversation', async () => {
  let loads = 0;
  const view = render(<div data-conversation-scroll=""><HarnessChat base="/projects/paged/conversations" events={history()} running={false} hasMore onLoadOlder={async () => { loads++; }}/></div>);
  try {
    await waitFor(() => expect(view.container.textContent).toContain('这是有证据的结论。'));
    const older = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent?.includes('更早'))!;
    expect(older).toBeDefined();
    fireEvent.click(older); expect(loads).toBe(1);
    const viewport = view.container.querySelector('[data-conversation-scroll]') as HTMLElement;
    viewport.scrollTop = 240; fireEvent.scroll(viewport);
    viewport.scrollTop = 60; fireEvent.scroll(viewport);
    expect(loads).toBe(2);
    view.rerender(<div data-conversation-scroll=""><HarnessChat base="/projects/paged/conversations" events={history()} running={false} hasMore loadingOlder onLoadOlder={async () => { loads++; }}/></div>);
    await waitFor(() => expect(older.disabled).toBe(true));
    viewport.scrollTop = 20; fireEvent.scroll(viewport); expect(loads).toBe(2);
  } finally { cleanup(); }
});
