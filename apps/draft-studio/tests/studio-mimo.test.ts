import {test,expect} from 'bun:test';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';import path from 'node:path';
import {StudioSettings} from '../lib/studio/settings';
import {StudioChatAdapter} from '../lib/studio/chat-adapter';
import {textModelPresets,textModelLimits} from '../lib/studio/text-models';
import {searchWeb} from '../lib/studio/search';
import type {GenerateOptions} from '@deepseek-ai/dsh-llm';
import {LlmAdapter,type StreamChunk} from '@deepseek-ai/dsh-llm';
import {createServer} from 'node:http';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {handleStudioMcp} from '../lib/studio/mcp';
import {isMiMoEndpoint,textModelPreset} from '../lib/studio/text-models';
import {miMoToolSchema} from '../lib/studio/model-schema';
import {topicsSchema} from '../lib/studio/generation';
import {StudioRuntime} from '../lib/studio/runtime';

test('MiMo wire tool schema adapts Unicode regex without mutating validation, property names or literal values',()=>{
 const schema={type:'object',properties:{pattern:{type:'string',pattern:'^[a-z]+$'},topics:{type:'array',items:{type:'string',pattern:'^[\\p{L}\\p{N}_·-]+$',description:'发布话题',maxLength:31}},literal:{const:{pattern:'\\p{L}'}}},required:['topics'],additionalProperties:false};
 const before=structuredClone(schema),wire=miMoToolSchema(schema) as any;
 expect(schema).toEqual(before);expect(wire.properties.topics.items.pattern).toBeUndefined();expect(wire.properties.topics.items.maxLength).toBe(31);expect(wire.properties.topics.items.description).toContain('发布话题');
 expect(wire.properties.pattern.pattern).toBe('^[a-z]+$');expect(wire.properties.literal.const).toEqual(schema.properties.literal.const);expect(wire.required).toEqual(['topics']);expect(wire.additionalProperties).toBe(false);
 expect(topicsSchema.safeParse(['AI创作','MiMo-V2']).success).toBe(true);expect(topicsSchema.safeParse(['bad topic!']).success).toBe(false);
});

test('endpoint detection tolerates partially edited settings URLs',()=>{
 for(const url of ['', 'https:', 'not a URL']) {expect(isMiMoEndpoint(url)).toBe(false);expect(textModelPreset(url)).toBe('custom');}
});

test('MiMo advertises its full capacity and sends 128K output allowance without inflating explicit auxiliary caps',async()=>{
 const original=globalThis.fetch,bodies:any[]=[];
 globalThis.fetch=(async(_url:any,init:any)=>{bodies.push(JSON.parse(init.body));return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');}) as typeof fetch;
 try{
  const adapter=new StudioChatAdapter(()=>({baseURL:textModelPresets['xiaomimimo-tokenplan'].url,apiKey:'fixture',model:'mimo-v2.6-flash'}));
  for(const model of ['mimo-v2.6-flash','mimo-v2.6-pro','mimo-v2.6-pro-ultraspeed']){
   const info=await adapter.resolveModel('draft-studio-chat',model);
   expect(info.context.contextWindow).toBe(1048576);expect(info.defaultMaxTokens).toBe(131072);
  }
  for(const maxTokens of [undefined,4096,200000])for await(const _ of adapter.stream({model:'mimo-v2.6-flash',maxTokens,messages:[]} as unknown as GenerateOptions)){}
  expect(bodies.map(b=>b.max_completion_tokens)).toEqual([131072,4096,131072]);
  expect(textModelLimits('deepseek-chat')).toEqual({contextWindow:65536,maxOutputTokens:8192});
 }finally{globalThis.fetch=original;}
});

test('MiMo vision metadata follows the selected model after an idle provider switch',async()=>{
 const adapter=new StudioChatAdapter(()=>({baseURL:'https://api.deepseek.com',apiKey:'fixture',model:'deepseek-chat'}));
 expect((await adapter.resolveModel('draft-studio-chat','mimo-v2.6-flash')).inputModalities).toContain('image');
 expect((await adapter.resolveModel('draft-studio-chat','deepseek-chat')).inputModalities).not.toContain('image');
});

test('resuming a saved native session upgrades old adapter defaults without changing its identity',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-mimo-cap-upgrade-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 class Capacity extends LlmAdapter{
  cap=8192;requests:GenerateOptions[]=[];
  override async resolveModel(provider:string,model:string){return{provider,id:model,name:model,context:{contextWindow:this.cap===8192?65536:1048576},defaultMaxTokens:this.cap};}
  async *stream(o:GenerateOptions):AsyncIterable<StreamChunk>{this.requests.push(o);yield{type:'block-start',index:0,blockType:'text'};yield{type:'block-end',index:0,block:{type:'text',text:'ok'}};yield{type:'finish',reason:{kind:'stop'}};}
 }
 const adapter=new Capacity(),options={home,repository:repo,adapter,provider:'draft-studio-chat',model:'mimo-v2.6-flash',skillRoots:[]};let runtime=await StudioRuntime.create(options);
 try{
  const c=repo.conversation('project','p');await runtime.prompt(c,'old');await(await runtime.get(c)).agent.whenIdle();expect(adapter.requests.at(-1)!.maxTokens).toBe(8192);
  await runtime.close();adapter.cap=131072;runtime=await StudioRuntime.create(options);await runtime.prompt(c,'new');await(await runtime.get(c)).agent.whenIdle();
  expect(adapter.requests.at(-1)!.maxTokens).toBe(131072);expect((await runtime.contextStatus(c)).pressure.contextWindow).toBe(1048576);expect(repo.conversationById(c.id)!.sessionId).toBe(c.sessionId);
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('offloaded images remain text handles without reading pixels; unsupported image routes fail before sending',async()=>{
 const original=globalThis.fetch;let body:any,reads=0,calls=0;
 globalThis.fetch=(async(_url:any,init:any)=>{calls++;body=JSON.parse(init.body);return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');}) as typeof fetch;
 const attachment={attachmentId:'fixture',width:10,height:10,bytes:8,mediaType:'image/png',name:'photo.png'};
 try{
  const adapter=new StudioChatAdapter(()=>({baseURL:textModelPresets['xiaomimimo-tokenplan'].url,apiKey:'fixture',model:'mimo-v2.6-flash'}),async()=>{reads++;return{mediaType:'image/png',data:new Uint8Array(8)};});
  for await(const _ of adapter.stream({model:'mimo-v2.6-flash',messages:[{role:'user',content:[{type:'image',attachment,offloaded:true}]}]} as unknown as GenerateOptions)){}
  expect(reads).toBe(0);expect(JSON.stringify(body)).toContain('photo.png');expect(JSON.stringify(body)).not.toContain('data:image');
  const unsupported=new StudioChatAdapter(()=>({baseURL:'https://api.deepseek.com',apiKey:'fixture',model:'deepseek-chat'}));
  await expect((async()=>{for await(const _ of unsupported.stream({model:'deepseek-chat',messages:[{role:'user',content:[{type:'image',attachment}]}]} as unknown as GenerateOptions)){} })()).rejects.toThrow('不支持图片');expect(calls).toBe(1);
 }finally{globalThis.fetch=original;}
});

test('native persisted conversation switches model on next idle human task without replaying old messages',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-mimo-native-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 class Capture extends LlmAdapter {
  requests:GenerateOptions[]=[];
  async *stream(input:GenerateOptions):AsyncIterable<StreamChunk>{this.requests.push(input);yield{type:'block-start',index:0,blockType:'text'};yield{type:'block-end',index:0,block:{type:'text',text:'完成'}};yield{type:'finish',reason:{kind:'stop'}};}
 }
 const adapter=new Capture();let service:StudioService;
 const server=createServer(async(incoming,outgoing)=>{try{
  const chunks:Buffer[]=[];for await(const chunk of incoming)chunks.push(Buffer.from(chunk));
  const response=await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`,{method:incoming.method,headers:incoming.headers as Record<string,string>,...(chunks.length?{body:Buffer.concat(chunks)}:{})}),service);
  outgoing.writeHead(response.status,Object.fromEntries(response.headers));outgoing.end(Buffer.from(await response.arrayBuffer()));
 }catch{outgoing.writeHead(500);outgoing.end();}});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 service=new StudioService(home,repo,{adapter,mcpUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`});
 try{
  await service.settings.save({chat:{model:'deepseek-chat',url:'https://api.deepseek.com',apiKey:'fixture'}});
  const {conversation}=service.createProject('测试模型切换','article','fixture');
  await service.submit(conversation,'只回复完成，不创作。','first');const runtime=await service.getRuntime();await(await runtime.get(conversation)).agent.whenIdle();
  expect(adapter.requests.map(r=>r.model)).toEqual(['deepseek-chat']);
  const {model,url}=textModelPresets['xiaomimimo-tokenplan'];await service.settings.save({chat:{model,url,apiKey:'tp-fixture'}});
  expect((await service.settings.bindSession(conversation.sessionId)).chat.model).toBe('deepseek-chat');
  await service.submit(conversation,'再回复一次完成。','second');await(await runtime.get(conversation)).agent.whenIdle();
  expect(adapter.requests.map(r=>r.model)).toEqual(['deepseek-chat','mimo-v2.6-flash']);
  expect(repo.conversationById(conversation.id)?.sessionId).toBe(conversation.sessionId);
  const userEvents=repo.events(conversation.id,0,1000).filter(e=>e.kind==='harness.event'&&(e.data as any).type==='user/message');
  for(const text of ['只回复完成，不创作。','再回复一次完成。'])expect(userEvents.filter(e=>(e.data as any).data.content.some((b:any)=>b.type==='text'&&b.text===text))).toHaveLength(1);
  expect(repo.get<any>('session_config',conversation.id)?.data.providers.chat.model).toBe('mimo-v2.6-flash');
  // A pending asynchronous receipt pins the current task's text configuration.
  repo.put('job','pending-fixture',{kind:'unregistered-fixture',ownerType:'project',ownerId:conversation.ownerId,conversationId:conversation.id,state:'queued',input:{},config:{}},0);
  await service.settings.save({chat:{model:'deepseek-chat',url:'https://api.deepseek.com',apiKey:'fixture'}});
  await service.submit(conversation,'补充当前任务，不切换配置。','third');await(await runtime.get(conversation)).agent.whenIdle();
  expect(adapter.requests.at(-1)?.model).toBe('mimo-v2.6-flash');
  expect((await service.settings.bindSession(conversation.sessionId)).chat.model).toBe('mimo-v2.6-flash');
 }finally{await service.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));repo.close();await rm(home,{recursive:true,force:true});}
},20000);

test('MiMo uses official authentication, completion limit, fast thinking policy, and preserves reasoning tool history',async()=>{
 const original=globalThis.fetch;let input:any,headers:Headers,url='';
 globalThis.fetch=(async(u:any,init:any)=>{url=String(u);headers=new Headers(init.headers);input=JSON.parse(init.body);return new Response('data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n\n');}) as unknown as typeof fetch;
 try{
  const adapter=new StudioChatAdapter(()=>({baseURL:textModelPresets['xiaomimimo-tokenplan'].url,apiKey:'tp-fixture',model:'mimo-v2.6-flash',toolChoice:'save'}));
  const chunks=[];for await(const chunk of adapter.stream({model:'mimo-v2.6-flash',maxTokens:600,tools:[{name:'save',parameters:{type:'object',properties:{tag:{type:'string',pattern:'^[\\p{L}]+$'}}}}],messages:[{role:'assistant',content:[{type:'reasoning',text:'previous reasoning'},{type:'tool-call',id:'call',name:'lookup',arguments:'{}'}]},{role:'tool',toolCallId:'call',content:[{type:'text',text:'result'}]}]} as unknown as GenerateOptions))chunks.push(chunk);
  expect(url).toBe('https://token-plan-cn.xiaomimimo.com/v1/chat/completions');expect(headers!.get('authorization')).toBe('Bearer tp-fixture');expect(headers!.has('api-key')).toBe(false);
  expect(input).toMatchObject({model:'mimo-v2.6-flash',max_completion_tokens:600,thinking:{type:'disabled'},stream:true});expect(input.max_tokens).toBeUndefined();expect(input.messages[0].reasoning_content).toBe('previous reasoning');expect(chunks.at(-1)?.type).toBe('finish');
  expect(input.tools[0].function.parameters.properties.tag.pattern).toBeUndefined();
  expect(input.tool_choice).toEqual({type:'function',function:{name:'save'}});
 }finally{globalThis.fetch=original;}
});

test('switching providers never carries another provider key; only idle task refresh changes old text snapshot',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-mimo-settings-'));try{
  const settings=new StudioSettings(home);await settings.save({chat:{model:'deepseek-chat',url:'https://api.deepseek.com',apiKey:'deepseek-fixture'},image:{model:'image-fixture',url:'https://image.example',apiKey:'image-fixture'}});
  const before=await settings.bindSession('draft-mimo-fixture');
  const {model,url}=textModelPresets['xiaomimimo-tokenplan'];
  await settings.save({chat:{model,url}});expect((await settings.snapshot()).chat.apiKey).toBe('');
  await settings.save({chat:{model,url,apiKey:'tp-fixture'}});
  expect((await settings.bindSession('draft-mimo-fixture')).chat).toEqual(before.chat);
  expect(await settings.refreshTextForTask('draft-mimo-fixture')).toBe(true);
  const after=await settings.bindSession('draft-mimo-fixture');expect(after.chat.model).toBe('mimo-v2.6-flash');expect(after.chat.apiKey).toBe('tp-fixture');expect(after.image).toEqual(before.image);
  expect(await readdir(path.join(home,'config/sessions/history'))).toHaveLength(1);expect(await settings.refreshTextForTask('draft-mimo-fixture')).toBe(false);
  expect(JSON.stringify(await settings.public())).not.toContain('tp-fixture');
 }finally{await rm(home,{recursive:true,force:true});}
});

test('DeepSeek search cannot borrow a Xiaomi credential',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-mimo-search-'));try{
  const {model,url}=textModelPresets['xiaomimimo-tokenplan'];
  const settings=new StudioSettings(home);await settings.save({chat:{model,url,apiKey:'tp-fixture'},search:{model:'deepseek',url:'https://api.deepseek.com/v1/tools/search',clearKey:true}});
  let called=false;await expect(searchWeb({query:'test'},await settings.snapshot(),new AbortController().signal,(async()=>{called=true;return Response.json({});}) as unknown as typeof fetch)).rejects.toThrow();expect(called).toBe(false);
 }finally{await rm(home,{recursive:true,force:true});}
});
