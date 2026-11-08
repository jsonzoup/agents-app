/** One real generation admission, isolated Home; stop before executing model tools. */
import {mkdtemp,writeFile} from 'node:fs/promises';import {tmpdir,homedir} from 'node:os';import path from 'node:path';import {createServer} from 'node:http';
import {StudioRepository} from '../lib/studio/repository';import {StudioSettings} from '../lib/studio/settings';import {StudioService} from '../lib/studio/service';import {StudioChatAdapter} from '../lib/studio/chat-adapter';import {handleStudioMcp} from '../lib/studio/mcp';import {LlmError,type GenerateOptions,type StreamChunk} from '@deepseek-ai/dsh-llm';
const home=await mkdtemp(path.join(tmpdir(),'draft-mimo-generation-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
const config=await new StudioSettings(path.join(homedir(),'xhs-home')).snapshot();let service:StudioService;let calls=0;const evidence:any[]=[];let captured:any;
const execute=process.argv.includes('--execute-text');
const server=createServer(async(req,res)=>{try{const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));const response=await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as any).port}/mcp`,{method:req.method,headers:req.headers as Record<string,string>,...(chunks.length?{body:Buffer.concat(chunks)}:{})}),service);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));}catch{res.writeHead(500);res.end();}});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
const original=globalThis.fetch;
globalThis.fetch=(async(url:any,init:any)=>{
 if(String(url).startsWith(config.chat.url)){
  const body=JSON.parse(init.body);captured=body;calls++;const response=await original(url,init);
  let error:unknown;if(!response.ok){const data=await response.clone().json().catch(()=>({}));error=data.error;}
  const safe=JSON.parse(JSON.stringify({http:response.status,error,model:body.model,maxTokens:body.max_completion_tokens,roles:body.messages.map((m:any)=>({role:m.role,contentType:typeof m.content,chars:JSON.stringify(m.content)?.length,toolCalls:m.tool_calls?.length})),toolCount:body.tools?.length,toolNames:body.tools?.map((t:any)=>t.function.name)}).replaceAll(config.chat.apiKey,'[redacted]').replace(/(?:sk|tp|ttp)-[A-Za-z0-9_-]+/g,'[redacted]'));
  evidence.push(safe);
  if(response.ok&&!execute){await response.body?.cancel();throw new LlmError('Diagnostic stopped before tool execution','INVALID_REQUEST');}
  return response;
 }
 return original(url,init);
}) as typeof fetch;
class Probe extends StudioChatAdapter{override async *stream(input:GenerateOptions):AsyncIterable<StreamChunk>{if(calls>=(execute?8:1))throw new LlmError('Diagnostic request limit','INVALID_REQUEST');yield*super.stream(input);}}
service=new StudioService(home,repo,{adapter:new Probe(()=>({baseURL:config.chat.url,apiKey:config.chat.apiKey,model:config.chat.model})),mcpUrl:`http://127.0.0.1:${(server.address() as any).port}/mcp`});
try{
 await service.settings.save({chat:config.chat});const {project,conversation}=service.createProject('AI创作测试','article','test');
 if(execute)await service.submit(conversation,'这是隔离的工具兼容验证，不需要研究、外部证据、审校、素材、交付或goal。请调用project_read读取当前作品，然后用article_save保存标题“雨后的纸船”、正文“一只纸船在雨后的水洼里打转。孩子用树枝替它拨开落叶，看着它慢慢驶向阳光。”和话题数组[“虚构故事”]。务必使用project_read返回的revision，提供幂等键。保存成功后只回复“保存成功”。','test');
 else service.requestGeneration(project.id,{channels:['article'],outputs:['title','topics','text','cover_portrait','cover_landscape','cards','rich_article','video_portrait','short_title'],instruction:''},project.revision,'test');
 for(let n=0;n<300&&!calls;n++)await new Promise(r=>setTimeout(r,100));await(await(await service.getRuntime()).get(conversation)).agent.whenIdle();
 if(process.argv.includes('--bisect')&&captured&&evidence[0]?.http===400){
  const probe=async(tools:any[],name:string)=>{const body={...captured,messages:[{role:'user',content:'只回复好，不调用工具。'}],max_completion_tokens:16,stream:false,tools};const r=await original(`${config.chat.url}/chat/completions`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${config.chat.apiKey}`},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const data=await r.json();evidence.push({name,http:r.status,tools:tools.map(t=>t.function.name),error:r.ok?undefined:data.error});return r.ok;};
  if(await probe([],'no-tools')){
   let subset=captured.tools;
   if(!await probe(subset,'all-tools')){
    while(subset.length>1){const mid=Math.ceil(subset.length/2),a=subset.slice(0,mid),b=subset.slice(mid);if(!await probe(a,'schema-bisect'))subset=a;else if(!await probe(b,'schema-bisect'))subset=b;else{evidence.push({interaction:subset.map((t:any)=>t.function.name)});break;}}
    if(subset.length===1){evidence.push({invalidSchema:subset[0]});const withoutPattern=JSON.parse(JSON.stringify(subset).replace(/,"pattern":"(?:[^"\\]|\\.)*"/g,''));await probe(withoutPattern,'isolated-without-pattern');
     const compatible=JSON.parse(JSON.stringify(captured.tools),(key,value)=>key==='pattern'&&typeof value==='string'&&value.includes('\\p{')?undefined:value);await probe(compatible,'all-tools-without-unicode-pattern');
    }
   }
  }
 }
 const saved=repo.get<any>('project',project.id);const textSaved=Boolean(saved?.data.body&&saved.data.topics?.includes('虚构故事'));
 console.log(JSON.stringify({home,calls,textSaved,evidence}));await writeFile(path.join(home,'diagnosis.json'),JSON.stringify({calls,textSaved,evidence},null,2));if(execute&&!textSaved)throw Error('Real article save did not complete');
}finally{globalThis.fetch=original;await service.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));repo.close();}
