/** Explicit small real-provider check. Reads the saved server credential;
 * all Harness state and evidence are written to an isolated temporary Home. */
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {StudioSettings} from '../lib/studio/settings';
import {StudioChatAdapter} from '../lib/studio/chat-adapter';
import {StudioRepository} from '../lib/studio/repository';
import {StudioRuntime} from '../lib/studio/runtime';
import {isMiMoEndpoint} from '../lib/studio/text-models';

const {chat}=await new StudioSettings(process.env.DRAFT_STUDIO_HOME??path.join(homedir(),'xhs-home')).snapshot();
assert(isMiMoEndpoint(chat.url)&&chat.model==='mimo-v2.6-flash'&&chat.apiKey,'Saved MiMo configuration required');
const home=await mkdtemp(path.join(tmpdir(),'draft-mimo-real-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
const started=Date.now();let calls=0;const usage={inputTokens:0,outputTokens:0};
const outputCaps:(number|undefined)[]=[];
class Measured extends StudioChatAdapter {
 override async *stream(options:Parameters<StudioChatAdapter['stream']>[0]) {
  calls++;outputCaps.push(options.maxTokens);for await(const chunk of super.stream(options)){if(chunk.type==='usage'){usage.inputTokens+=chunk.usage.inputTokens;usage.outputTokens+=chunk.usage.outputTokens;}yield chunk;}
 }
}
let toolCalls=0;
const runtime=await StudioRuntime.create({home,repository:repo,provider:'draft-studio-chat',model:chat.model,skillRoots:[],adapter:new Measured(()=>({baseURL:chat.url,apiKey:chat.apiKey,model:chat.model})),
 setup:async(ctx)=>{ctx.tools.register({name:'verify_connection',description:'Verify this connection. Call exactly once.',parameters:{type:'object',properties:{},additionalProperties:false},output:{schema:{type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false},render:()=>[{type:'text',text:'连接成功'}]},execute:async()=>{toolCalls++;return{ok:true};}});}});
try{
 const chatSession=repo.conversation('project','isolated-verification');
 await runtime.prompt(chatSession,'只验证连接，不研究或创作。调用 verify_connection 一次，收到工具结果后只回复“连接成功”。');
 await Promise.race([(await runtime.get(chatSession)).agent.whenIdle(),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(new Error('Verification timed out')),90000);timer.unref();})]);
 assert.equal(toolCalls,1);assert(calls>=2&&calls<=3);
 assert(outputCaps.every(cap=>cap===131072),'Native Harness must route the full MiMo output allowance');
 const events=repo.events(chatSession.id,0,1000);
 assert(events.some(e=>e.kind==='harness.event'&&JSON.stringify(e.data).includes('连接成功')));
 const result={date:new Date().toISOString(),provider:'Xiaomi MiMo Token Plan',model:chat.model,real:true,nativeHarness:true,calls,toolCalls,outputCaps,context:(await runtime.contextStatus(chatSession)).pressure,usage,elapsedMs:Date.now()-started,status:'passed',home};
 await writeFile(path.join(home,'verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await runtime.close();repo.close();}
