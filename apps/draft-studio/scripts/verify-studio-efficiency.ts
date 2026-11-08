/** Real, paid text smoke verification in an isolated Home. No user records are
 * written and no image/audio/video requests are made. Never print credentials. */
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
if(!process.argv.includes('--live'))throw new Error('真实验证须显式传入 --live；会调用已配置的文本服务。');
const option=(name:string,fallback:string)=>{const at=process.argv.indexOf(name);return at>=0?process.argv[at+1]:fallback;};
const originalHome=path.join(homedir(),'xhs-home'),original=new DatabaseSync(path.join(originalHome,'db/workspace.sqlite'),{readOnly:true});
const home=await mkdtemp(path.join(tmpdir(),'studio-efficiency-real-')),repo=new StudioRepository(path.join(home,'db/workspace.sqlite'));
let service:StudioService;
const server=createServer(async(req,res)=>{try{const chunks=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const response=await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`,{method:req.method,headers:req.headers as Record<string,string>,...(chunks.length?{body:Buffer.concat(chunks)}:{})}),service);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));}catch{res.writeHead(500);res.end();}});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
service=new StudioService(home,repo,{mcpUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`});
try{
 const config=await new StudioSettings(originalHome).snapshot();await service.settings.save(config);
 const row=original.prepare("SELECT data FROM studio_records WHERE kind='project' AND id=?").get(option('--project','a3e111c8-6bfe-450a-aa5a-bad37cfe664b')) as {data:string};const existing=JSON.parse(row.data);
 const version=original.prepare("SELECT data FROM studio_record_versions WHERE kind='brief' AND id=? AND revision=?").get(existing.briefId,existing.briefRevision) as {data:string};
 if(!version)throw new Error('Original evidence version missing');
 const brief=JSON.parse(version.data);
 for(const ref of [...brief.supports,...brief.refutes]){
  const id=`${ref.documentId}:${ref.documentVersion}`;if(repo.get('document_version',id))continue;
  const doc=original.prepare("SELECT data FROM studio_records WHERE kind='document_version' AND id=?").get(id) as {data:string};repo.put('document_version',id,JSON.parse(doc.data),0);
 }
 repo.put('brief','verified-brief',brief,0);
 const {project,conversation}=service.createProject('单篇短文执行效率真实验证','article','real-efficiency');
 repo.put('project',project.id,{...project.data,briefId:'verified-brief',briefRevision:1,evidenceHash:existing.evidenceHash},project.revision);
 const started=Date.now();service.accept(conversation,option('--instruction','请直接复用project_read中的已核实简报与原句，为普通读者写一篇450—650字短文，解释这个版本管理案例为何不能直接变成普通团队替换Git的建议。不要补搜无关材料，不新增事实，不改动原始时间口径，不做图片视频。实际加载创作/表达技能；互不依赖的技能一次加载，不分多轮。保存创作卡及正文，独立审校，仅修复具体问题，通过后本地纯文字交付。写作与审校按实际完成结束，不必请用户确认任何普通取舍。'),'live-efficiency',[],'user','goal');
 let signature='';
 while(Date.now()-started<11*60000){
  await new Promise(resolve=>setTimeout(resolve,3000));
  const state=new StudioExecutionBudget(repo).status(conversation),owner=repo.get('project',project.id)!;
  const steps=Number((repo.db.prepare("SELECT count(*) n FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='step/end'").get(conversation.id) as {n:number}).n);
  const next=`${steps}:${owner.data.status}:${state?.reason}`;
  if(next!==signature){signature=next;console.log(JSON.stringify({elapsedSeconds:Math.round((Date.now()-started)/1000),steps,status:owner.data.status,requests:state?.requests,inputTokens:state?.inputTokens,outputTokens:state?.outputTokens,budgetState:state?.status,reason:state?.reason}));}
  if(owner.data.status==='delivered'||state?.status==='settled')break;
 }
 const final=repo.get('project',project.id)!,budget=new StudioExecutionBudget(repo).status(conversation);
 const report={kind:'real-model-native-harness-mcp',checkedAt:new Date().toISOString(),isolatedHome:home,projectId:project.id,conversationId:conversation.id,elapsedSeconds:Math.round((Date.now()-started)/1000),status:repo.list('delivery',{equals:{projectId:project.id},limit:1}).items[0]?.data.status??final.data.status,executionSettled:budget?.status==='settled',bodyCharacters:String(final.data.body??'').replace(/\s/g,'').length,budget,tools:repo.db.prepare("SELECT json_extract(data,'$.data.name') name,count(*) calls FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='tool/call' GROUP BY name").all(conversation.id),errors:repo.db.prepare("SELECT json_extract(data,'$.data.message.content') content,count(*) count FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='tool/result' AND json_extract(data,'$.data.message.isError')=1 GROUP BY content").all(conversation.id),compactions:Number((repo.db.prepare("SELECT count(*) n FROM studio_events WHERE kind='harness.event' AND json_extract(data,'$.type')='compaction/start'").get() as {n:number}).n),modelTiming:repo.db.prepare("SELECT count(*) calls,sum(json_extract(data,'$.elapsedMs')) elapsedMs,sum(coalesce(json_extract(data,'$.usage.inputTokens'),0)) inputTokens,sum(coalesce(json_extract(data,'$.usage.outputTokens'),0)) outputTokens FROM studio_events WHERE kind='execution.model'").get(),limitations:'Text/evidence/review/delivery only. No paid image/TTS/video regeneration; not an all-media benchmark.'};
 await writeFile(path.resolve(option('--report','EFFICIENCY_REAL_VERIFICATION.json')),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await service.close();await new Promise<void>(resolve=>server.close(()=>resolve()));repo.close();original.close();}
