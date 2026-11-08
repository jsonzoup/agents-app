/** Production HTTP and queue verification using registered local inputs only. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,copyFile,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {StudioRepository} from '../lib/studio/repository';
const previous=JSON.parse(await readFile(new URL('../VIDEO_STORYBOARD_V90_REAL.json',import.meta.url),'utf8'));
const source=new StudioRepository(path.join(previous.home,'db.sqlite'));
const home=await mkdtemp(path.join(tmpdir(),'studio-board-http-'));
await mkdir(path.join(home,'db'));await mkdir(path.join(home,'config'));
const repo=new StudioRepository(path.join(home,'db/workspace.sqlite'));
const projectId='38beaea2-9631-4d42-8af6-48709e9578d5';
const contentRevision=source.get('project',projectId)!.revision;
const storyboard=source.get('scene_variant',`${projectId}:portrait`)!.data.storyboard;
for(const kind of ['project','video_script','composition','job','asset','media_provenance']) {
 for(const entry of source.scan(kind)) {
  if(kind==='asset'&&!['cover','narration','word_timestamps','subtitles'].includes(String(entry.data.role)))continue;
  const indexed=source.db.prepare('SELECT title,status FROM studio_records WHERE kind=? AND id=?').get(kind,entry.id) as {title:string;status:string};
  // This fixture copies speech and covers only, so do not retain bindings to
  // unrelated illustrations or old movies whose files were deliberately omitted.
  const data=kind==='composition'?{...entry.data,value:{coverPortrait:(entry.data.value as any).coverPortrait,coverLandscape:(entry.data.value as any).coverLandscape}}:entry.data;
  repo.db.prepare('INSERT INTO studio_records(kind,id,revision,title,status,created_at,updated_at,data) VALUES(?,?,?,?,?,?,?,?)').run(kind,entry.id,entry.revision,indexed.title,indexed.status,entry.createdAt,entry.updatedAt,JSON.stringify(data));
  if(kind==='asset') {
   const relative=String(entry.data.relativePath),from=path.resolve(previous.home,relative),to=path.resolve(home,relative);
   assert(from.startsWith(path.resolve(previous.home)+path.sep)&&to.startsWith(home+path.sep));
   await mkdir(path.dirname(to),{recursive:true});await copyFile(from,to);
  }
 }
}
const chat=repo.conversation('project',projectId);
// Delivery still binds the finished movie; no automatic model continuation.
repo.put('conversation_archive',chat.id,{archivedAt:new Date().toISOString()},0);
for(const kind of ['research_schedule','collection_schedule','hotspot_schedule','knowledge_build_settings'])repo.put(kind,'default',{enabled:false},0);
repo.put('knowledge_automation','default',{paused:true},0);
repo.close();source.close();
await writeFile(path.join(home,'config/model-settings.json'),JSON.stringify(Object.fromEntries(['chat','image','embedding','tts','search','inspection'].map(name=>[name,{model:'isolated-no-provider',url:'http://127.0.0.1:1',apiKey:''}]))));
const socket=net.createServer();await new Promise<void>(r=>socket.listen(0,'127.0.0.1',r));const port=(socket.address() as net.AddressInfo).port;await new Promise<void>(r=>socket.close(()=>r()));
const origin=`http://127.0.0.1:${port}`,base=`${origin}/api/studio`;
const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p',String(port)],{env:{...process.env,DRAFT_STUDIO_DIST_DIR:process.env.DRAFT_STUDIO_DIST_DIR??'.next-video-storyboard-v90',DRAFT_STUDIO_HOME:home,PORT:String(port),WEKNORA_ENABLED:'false',NEXT_TELEMETRY_DISABLED:'1'},windowsHide:true,stdio:'ignore'});
try {
 let ready=false;
 for(let n=0;n<120;n++){assert(child.exitCode===null);try{if((await fetch(`${base}/session`)).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,250));}assert(ready);
 const {token}=await(await fetch(`${base}/session`)).json() as any;
 const headers={origin,'content-type':'application/json','x-draft-studio-token':token};
 const request=async(route:string,method='GET',body?:unknown)=>{const r=await fetch(base+route,{method,headers,body:body?JSON.stringify(body):undefined});const value=await r.json() as any;assert(r.ok,JSON.stringify({route,status:r.status,value}));return value;};
 const root=`/projects/${projectId}`,results=[];
 let revision=0;
 for(const orientation of ['portrait','landscape']) {
  const saved=await request(`${root}/video/scene`,'PUT',{orientation,renderer:'storyboard',storyboard,expectedRevision:revision,expectedContentRevision:contentRevision,idempotencyKey:`board-${orientation}`});revision=saved.revision;
  const invalid=await fetch(base+`${root}/video/scene`,{method:'PUT',headers,body:JSON.stringify({orientation,renderer:'storyboard',storyboard:{scenes:(storyboard as any).scenes.toReversed()},expectedRevision:revision,expectedContentRevision:contentRevision,idempotencyKey:`bad-${orientation}`})});assert.equal(invalid.status,422);
  const prepared=await request(`${root}/video/prepare?orientation=${orientation}`);assert.equal(prepared.ready,true);assert.equal(prepared.renderer,'storyboard');assert.deepEqual(prepared.dependencies.map((d:any)=>d.name).sort(),['caption-font','ffmpeg','ffprobe']);
  const input={orientation,expectedRevision:contentRevision,sectionRevision:prepared.sectionRevision,idempotencyKey:`render-${orientation}`},started=Date.now();
  const job=await request(`${root}/video/render`,'POST',input);assert(job.id);
  const replay=await request(`${root}/video/render`,'POST',{...input,idempotencyKey:`repeat-${orientation}`});assert.equal(replay.id,job.id);assert.equal(replay.reused,true);
  let terminal:any;
  for(let n=0;n<180;n++){terminal=await request(`/jobs/${job.id}`);if(['succeeded','failed','cancelled'].includes(terminal.data.state))break;await new Promise(r=>setTimeout(r,1000));}
  assert.equal(terminal.data.state,'succeeded',JSON.stringify(terminal.data.error));
  const result=terminal.data.result;assert.equal(result.plan.renderer,'storyboard');assert.equal(result.finalAudioVisualApproval,false);
  assert.deepEqual(result.plan.technicalFindings,[]);
  const movie=await fetch(`${base}/assets/${result.movieAssetId}`);assert.equal(movie.status,200);assert.equal(movie.headers.get('content-type'),'video/mp4');assert((await movie.arrayBuffer()).byteLength>100000);
  let bound=false;
  for(let n=0;n<40;n++){const composition=await request(`${root}/composition`);bound=composition.layout?.data.value.videos?.[orientation]?.assetId===result.movieAssetId;if(bound)break;await new Promise(r=>setTimeout(r,100));}assert(bound);
  results.push({orientation,jobId:job.id,movieAssetId:result.movieAssetId,elapsedMs:Date.now()-started,duration:result.plan.duration,renderElapsedMs:result.plan.renderElapsedMs,frames:result.plan.frames.length,geometry:result.plan.deliveryGeometry,bound:true});console.log(JSON.stringify(results.at(-1)));
 }
 const evidence={home,at:new Date().toISOString(),isolation:'temporary Home; reused registered speech and GPT Image covers; all providers disabled; no paid generation',checks:{productionHttp:true,wrongOrderRejected:422,idempotentRender:true,realQueue:true,download:200,automaticCompositionBinding:true},results};
 await writeFile(new URL(`../${process.env.VERIFY_VIDEO_OUTPUT??'VIDEO_STORYBOARD_V90_HTTP.json'}`,import.meta.url),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));
}finally{if(child.exitCode===null){child.kill();await new Promise(r=>child.once('exit',r));}}
