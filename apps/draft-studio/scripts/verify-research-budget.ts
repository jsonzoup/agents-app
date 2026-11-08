/** Small paid native-Harness regression. Original Home is read-only; all work
 * and private configuration snapshots live in an isolated temporary Home. */
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {StudioSettings} from '../lib/studio/settings';
import {handleStudioMcp} from '../lib/studio/mcp';
import {StudioExecutionBudget} from '../lib/studio/execution-budget';
const originalHome=path.join(homedir(),'xhs-home');
const original=new DatabaseSync(path.join(originalHome,'db/workspace.sqlite'),{readOnly:true});
const home=await mkdtemp(path.join(tmpdir(),'studio-research-budget-real-'));
const repo=new StudioRepository(path.join(home,'db/workspace.sqlite'));
const row=original.prepare("SELECT id,data FROM studio_records WHERE kind='document_version' AND json_extract(data,'$.url')=? ORDER BY created_at DESC LIMIT 1").get('https://openai.com/index/scaling-git-at-openai/') as {id:string;data:string}|undefined;
if(!row)throw Error('Required existing original missing');
const doc=JSON.parse(row.data);
repo.put('document_version',row.id,doc,0);
repo.put('document',doc.documentId,{title:doc.title,url:doc.url,latest:doc.version,hash:doc.hash,status:'archived'},0);
let service:StudioService;
const server=createServer(async(req,res)=>{
 try{
  const chunks=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
  const response=await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`,{method:req.method,headers:req.headers as Record<string,string>,...(chunks.length?{body:Buffer.concat(chunks)}:{})}),service);
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch{res.writeHead(500);res.end();}
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
service=new StudioService(home,repo,{mcpUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`});
try{
 await service.settings.save(await new StudioSettings(originalHome).snapshot());
 const {run,conversation}=service.createResearch('AI 代理增多后，为什么版本管理也会成为基础设施问题？','budget-regression');
 const started=Date.now();
 service.accept(conversation,`研究一个可交付的选题：OpenAI 的 Scaling Git 官方案例，能帮助普通人理解 AI 代理增多后版本管理的什么变化？已有官方完整原文 documentId=${doc.documentId}、version=${doc.version}，先 document_read query 按需读取关键段落并复用准确证据。只做一个问题，定位为 official_announcement 并明确 sourceAttribution；普通团队是否应替换 Git 不在本轮结论范围，不添加无依据的普遍因果。确有事实缺口才联网核对，不遍历信源。完成一个有解释收益、普通人可理解的简报、三个准确标题、独立审校、必要修复及入池，最后 research_finish。不要生成文章或媒体。`,'budget-regression',[],'user','goal');
 let signature='';
 while(Date.now()-started<6*60000){
  await new Promise(resolve=>setTimeout(resolve,1000));
  const budget=new StudioExecutionBudget(repo).status(conversation),current=repo.get('research',run.id)!;
  const next=`${budget?.requests}:${current.data.status}:${budget?.reason}`;
  if(next!==signature){signature=next;console.log(JSON.stringify({elapsedSeconds:Math.round((Date.now()-started)/1000),requests:budget?.requests,inputTokens:budget?.inputTokens,outputTokens:budget?.outputTokens,status:current.data.status,reason:budget?.reason}));}
  if(current.data.finishedAt||budget?.status==='settled'||budget?.reason)break;
 }
 const current=repo.get('research',run.id)!,budget=new StudioExecutionBudget(repo).status(conversation);
 const report={checkedAt:new Date().toISOString(),kind:'real-model-native-harness-mcp',isolatedHome:home,elapsedSeconds:Math.round((Date.now()-started)/1000),runId:run.id,status:current.data.status,finishedAt:current.data.finishedAt,budget,briefs:repo.list('brief',{equals:{ownerId:run.id}}).total,topics:repo.list('topic',{equals:{researchRunId:run.id}}).total,reviews:repo.list('topic_review',{equals:{ownerId:run.id}}).items.map(x=>({id:x.id,decision:x.data.decision,reasons:x.data.reasons})),tools:repo.db.prepare("SELECT json_extract(data,'$.data.name') name,count(*) calls FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='tool/call' GROUP BY name").all(conversation.id),errors:repo.db.prepare("SELECT json_extract(data,'$.data.message.content[0].text') message FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='tool/result' AND json_extract(data,'$.data.message.isError')=1").all(conversation.id),limitations:'One official-source research topic with existing real original; not a default open-ended batch or article/video benchmark. No simulated model or network.'};
 await writeFile(path.join(process.cwd(),process.env.BUDGET_VERIFY_REPORT??'RESEARCH_BUDGET_REAL_VERIFICATION.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
}finally{await service.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));repo.close();original.close();}
