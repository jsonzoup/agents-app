import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import net from "node:net";
const home=await mkdtemp(path.join(tmpdir(),"studio-short-http-")),dist=process.env.DRAFT_STUDIO_DIST_DIR??".next-short-body-v88";
let child;
try{
  await mkdir(path.join(home,"config"));
  await writeFile(path.join(home,"config/model-settings.json"),JSON.stringify(Object.fromEntries(["chat","image","embedding","tts","search","inspection"].map(name=>[name,{model:"isolated-no-provider",url:"http://127.0.0.1:1",apiKey:""}]))));
  const socket=net.createServer();await new Promise(r=>socket.listen(0,"127.0.0.1",r));const port=socket.address().port;await new Promise(r=>socket.close(r));
  const origin=`http://127.0.0.1:${port}`,base=`${origin}/api/studio`;
  child=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(port)],{cwd:process.cwd(),env:{...process.env,DRAFT_STUDIO_DIST_DIR:dist,DRAFT_STUDIO_HOME:home,WEKNORA_ENABLED:"false",PORT:String(port),NEXT_TELEMETRY_DISABLED:"1"},windowsHide:true,stdio:"ignore"});
  let ready=false;for(let i=0;i<120;i++){if(child.exitCode!==null)throw Error("Isolated server exited");try{if((await fetch(`${base}/session`)).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,250));}assert(ready);
  const {token}=await(await fetch(`${base}/session`)).json(),headers={origin,"content-type":"application/json","x-draft-studio-token":token};
  const created=await fetch(`${base}/projects`,{method:"POST",headers,body:JSON.stringify({title:"独立短正文验证",idempotencyKey:"short-body"})});assert.equal(created.status,201);
  const {project}=await created.json(),url=`${base}/projects/${project.id}`;
  const body="完整正文保留。\n\n这部分有完整论据和边界。",shortBody="短".repeat(900);
  const input={title:"独立短正文验证",shortTitle:"短标题",body,shortBody,topics:["AI"],expectedRevision:project.revision};
  const first=await fetch(url,{method:"PATCH",headers,body:JSON.stringify(input)});assert.equal(first.status,200);const saved=await first.json();assert.equal(saved.data.shortBody,shortBody);assert.equal(saved.data.body,body);
  const read=await(await fetch(url)).json();assert.equal(read.project.data.shortBody,shortBody);
  const composition=await(await fetch(`${url}/composition`)).json();assert.equal(composition.shortBody,shortBody);assert.equal(composition.body,body);
  const oversized=await fetch(url,{method:"PATCH",headers,body:JSON.stringify({...input,expectedRevision:saved.revision,shortBody:"字".repeat(1000)})});assert.equal(oversized.status,422);
  const unchanged=await(await fetch(url)).json();assert.equal(unchanged.project.revision,saved.revision);assert.equal(unchanged.project.data.shortBody,shortBody);
  const preserved=await fetch(url,{method:"PATCH",headers,body:JSON.stringify({title:"仅更新标题",body,expectedRevision:saved.revision})});assert.equal(preserved.status,200);const latest=await preserved.json();assert.equal(latest.data.shortBody,shortBody);
  assert.equal((await fetch(`${origin}/projects/${project.id}`)).status,200);
  const evidence={at:new Date().toISOString(),isolation:"temporary Home; production HTTP endpoints; no model requests",checks:{create:created.status,save:first.status,read:true,composition:true,oversized:oversized.status,failedWriteAtomic:true,omittedFieldPreserved:true,projectPage:200},characters:Array.from(shortBody).length};
  await writeFile(new URL("../SHORT_BODY_V88_HTTP.json",import.meta.url),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));
}finally{
  if(child&&child.exitCode===null){child.kill();await new Promise(r=>child.once("exit",r));}
  const target=path.resolve(home);assert(target.startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(target).startsWith("studio-short-http-"));
  await rm(target,{recursive:true,force:true,maxRetries:10,retryDelay:300});
}
