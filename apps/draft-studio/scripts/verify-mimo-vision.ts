/** Explicit real-provider verification; no user documents/images are uploaded. */
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
import sharp from 'sharp';import {randomInt} from 'node:crypto';
import {StudioSettings} from '../lib/studio/settings';import {StudioRepository} from '../lib/studio/repository';import {StudioService} from '../lib/studio/service';
import {isMiMoEndpoint} from '../lib/studio/text-models';
const {chat}=await new StudioSettings(process.env.DRAFT_STUDIO_HOME??path.join(homedir(),'xhs-home')).snapshot();
assert(isMiMoEndpoint(chat.url)&&chat.apiKey);
const home=await mkdtemp(path.join(tmpdir(),'draft-mimo-vision-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
const evidence:any[]=[];
async function raw(name:string,messages:unknown[]){
 const start=Date.now();const response=await fetch(`${chat.url}/chat/completions`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${chat.apiKey}`},body:JSON.stringify({model:chat.model,messages,max_completion_tokens:200,thinking:{type:'disabled'},stream:false}),signal:AbortSignal.timeout(60000)});
 assert.equal(response.status,200,`${name} HTTP status`);const data=await response.json();const text=data.choices?.[0]?.message?.content;assert.equal(typeof text,'string');
 evidence.push({name,status:'passed',http:response.status,reply:text,usage:data.usage,elapsedMs:Date.now()-start});return text as string;
}
try{
 const text=await raw('OpenAI-compatible text JSON + Bearer auth',[{role:'user',content:'只回答：17乘以19的结果。'}]);assert(text.includes('323'));
 const urlReply=await raw('OpenAI-compatible image URL',[{role:'user',content:[{type:'image_url',image_url:{url:'https://example-files.cnbj1.mi-fds.com/example-files/image/image_example.png'}},{type:'text',text:'请用一句中文描述这张图片的主要景物，不猜拍摄地点。'}]}]);assert(/树|森林|树林|溪|林/.test(urlReply));
 const marker=String(randomInt(10000,99999));
 const png=await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><rect width="800" height="400" fill="white"/><rect x="50" y="60" width="160" height="160" fill="red"/><circle cx="360" cy="140" r="80" fill="blue"/><text x="60" y="335" font-family="Arial" font-size="72" fill="black">${marker}</text></svg>`)).png().toBuffer();
 await writeFile(path.join(home,'visual-probe.png'),png);
 await service.settings.save({chat});
 const conversation=repo.conversation('research','review:vision-verification');
 const uploaded=await service.uploadAttachment(conversation,{type:'image',mediaType:'image/png',name:'visual-probe.png',data:png.toString('base64')});
 const blocks=await service.messageAttachments(conversation,[{type:'image',attachmentId:String(uploaded.attachment.attachmentId)}]);
 const started=Date.now();const input=service.accept(conversation,'只检查上传图片，不研究、不加载技能、不调用工具。用一句中文描述图形的颜色、形状、左右位置，并抄写图中数字。',crypto.randomUUID(),blocks);
 for(let i=0;i<200&&repo.get('intent',input.id)?.data.state!=='accepted';i++)await new Promise(r=>setTimeout(r,50));
 assert.equal(repo.get('intent',input.id)?.data.state,'accepted');const runtime=await service.getRuntime();await Promise.race([(await runtime.get(conversation)).agent.whenIdle(),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Vision verification timed out')),60000);timer.unref();})]);
 const events=(await runtime.get(conversation)).agent.session.snapshotEvents();const reply=events.filter(e=>e.type==='assistant/message').flatMap(e=>e.type==='assistant/message'?e.data.message.content.filter(b=>b.type==='text').map(b=>b.text):[]).join('\n');
 assert(reply.includes(marker)&&/红/.test(reply)&&/蓝/.test(reply)&&/圆/.test(reply)&&/方/.test(reply),`Visual content mismatch: ${reply}`);
 const usage=repo.events(conversation.id,0,1000).filter(e=>e.kind==='execution.model').map(e=>(e.data as {usage?:unknown}).usage);
 evidence.push({name:'Application upload → native Harness → OpenAI Base64 image → visual recognition',status:'passed',reply,marker,elapsedMs:Date.now()-started,usage});
 const result={date:new Date().toISOString(),model:chat.model,provider:'MiMo Token Plan',home,real:true,evidence};await writeFile(path.join(home,'verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await service.close();repo.close();}
