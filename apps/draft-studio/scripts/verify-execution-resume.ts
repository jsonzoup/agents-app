/** Resume only an explicitly supplied isolated verification Home. Uses its real
 * model configuration and original native session, without regenerating media. */
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {writeFile} from 'node:fs/promises';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {StudioExecutionBudget} from '../lib/studio/execution-budget';
import {handleStudioMcp} from '../lib/studio/mcp';
const home=path.resolve(process.argv[2]??'');
if(!process.argv.includes('--live')||path.dirname(home).toLowerCase()!==path.resolve(tmpdir()).toLowerCase()||!path.basename(home).startsWith('studio-efficiency-real-'))throw new Error('Explicit isolated verification Home and --live required');
const repo=new StudioRepository(path.join(home,'db/workspace.sqlite'));let service:StudioService;
const server=createServer(async(req,res)=>{try{const chunks=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const response=await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`,{method:req.method,headers:req.headers as Record<string,string>,...(chunks.length?{body:Buffer.concat(chunks)}:{})}),service);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));}catch{res.writeHead(500);res.end();}});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
service=new StudioService(home,repo,{mcpUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`});
try{
 const project=repo.list('project',{limit:1}).items[0],conversation=repo.conversation('project',project.id),before=new StudioExecutionBudget(repo).status(conversation)!;
 if(before.status!=='active')throw new Error('Original admission must remain active');
 const report=repo.list('quality_report',{equals:{projectId:project.id},limit:1}).items[0]??[...repo.scan('quality_report')][0];
 if(report?.data.status!=='passed')throw new Error('Actual passed report required');
 const started=Date.now(),requests=before.requests;
 await service.submit(conversation,`原生会话恢复验证：当前正文revision=${project.revision}已完成，独立审校reportId=${report.id}已通过。不要再改写或加载技能，不重做素材。只调用delivery_save保存当前通过版本（expectedRevision=${project.revision}，reportId=${report.id}），然后结束当前目标。`,'verify-committed-delivery-v70','job');
 const agent=(await(await service.getRuntime()).get(conversation)).agent;
 await Promise.race([agent.whenIdle(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('Resume exceeded three minutes')),180000).unref())]);
 const budget=new StudioExecutionBudget(repo).status(conversation),edition=repo.list('delivery',{equals:{projectId:project.id},limit:1}).items[0];
 const result={kind:'real-model-original-session-resume',elapsedSeconds:Math.round((Date.now()-started)/1000),additionalRequests:(budget?.requests??0)-requests,originalAdmissionPreserved:before.startedAt===budget?.startedAt,sessionId:conversation.sessionId,editionStatus:edition?.data.status,budgetStatus:budget?.status,reason:budget?.reason,goal:(await service.getRuntime()).ctx.goals.get(agent)?.phase,mediaGenerated:false};
 await writeFile(path.join(process.cwd(),'EXECUTION_RESUME_V69.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 if(result.budgetStatus!=='settled'||result.goal!=='complete'||result.editionStatus!=='delivered')process.exitCode=1;
}finally{await service.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));repo.close();}
