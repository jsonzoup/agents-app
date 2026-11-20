/** Replay registered inputs in a new temporary Home. Source DB/files are read-only;
 * no provider, model, or user-project mutation is allowed. */
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { StudioRepository, type StudioJob } from '../lib/studio/repository';
import { StudioService } from '../lib/studio/service';
import type { VideoInput } from '../lib/studio/video';

const sourceHome=path.resolve(process.env.VIDEO_REPLAY_SOURCE_HOME??path.join(homedir(),'xhs-home'));
const source=new DatabaseSync(path.join(sourceHome,'db/workspace.sqlite'),{readOnly:true});
const home=await mkdtemp(path.join(tmpdir(),'studio-video-reliability-'));
const repo=new StudioRepository(path.join(home,'db.sqlite'));
const insert=repo.db.prepare('INSERT INTO studio_records(kind,id,revision,title,status,created_at,updated_at,data) VALUES(?,?,?,?,?,?,?,?)');
const copied=new Set<string>();
async function copy(kind:string,id:string) {
  const key=`${kind}:${id}`;if(copied.has(key))return;
  const row=source.prepare('SELECT * FROM studio_records WHERE kind=? AND id=?').get(kind,id) as any;
  if(!row)throw Error(`Missing replay record ${key}`);
  insert.run(row.kind,row.id,row.revision,row.title,row.status,row.created_at,row.updated_at,row.data);copied.add(key);
  if(kind==='asset') {
    const data=JSON.parse(row.data),from=path.resolve(sourceHome,data.relativePath),to=path.resolve(home,data.relativePath);
    if(!from.startsWith(sourceHome+path.sep)||!to.startsWith(home+path.sep))throw Error('Invalid asset path');
    await mkdir(path.dirname(to),{recursive:true});await copyFile(from,to);
  }
}
let input:VideoInput,sourceJobId:string;
try {
  const job=source.prepare("SELECT id,data FROM studio_records WHERE kind='job' AND status='succeeded' AND json_extract(data,'$.kind')='video_render' AND json_extract(data,'$.input.spec.renderer')='storyboard' ORDER BY created_at DESC LIMIT 1").get() as {id:string;data:string}|undefined;
  if(!job)throw Error('No registered storyboard input available');
  sourceJobId=job.id;input=(JSON.parse(job.data) as StudioJob).input as VideoInput;
  await copy('project',input.projectId);await copy('video_script',input.projectId);await copy('scene_variant',input.sceneId);
  for(const id of [input.spec.coverAssetId,...input.spec.scenes.flatMap(s=>[s.audioAssetId,s.timestampAssetId])]) {
    await copy('asset',id);await copy('media_provenance',`${id===input.spec.coverAssetId?'image':'voice'}:${id}`);
  }
} finally { source.close(); }
globalThis.fetch=Object.assign(async()=>{throw Error('Network calls forbidden during local replay');},{preconnect:()=>{throw Error('Network calls forbidden during local replay');}}) as typeof fetch;
const service=new StudioService(home,repo),started=Date.now();
try {
  const conversation=repo.conversation('project',input.projectId);
  repo.put('conversation_archive',conversation.id,{archivedAt:new Date().toISOString()},0);
  const job=service.jobs.submit({kind:'video_render',ownerType:'project',ownerId:input.projectId,conversationId:conversation.id,input,config:{audioReview:'not_verified',reviewPolicy:{video:false,images:false}}},'isolated-replay');
  let current=service.jobs.read(job.id),last='';
  while(['queued','running','waiting'].includes(current.data.state)) {
    if(Date.now()-started>10*60000)throw Error('Replay timeout');
    current=await service.jobs.wait(job.id,2000);
    const stage=String((current.data.checkpoint as any)?.stage??current.data.state);
    if(stage!==last){console.log(JSON.stringify({stage,elapsedMs:Date.now()-started}));last=stage;}
  }
  if(current.data.state!=='succeeded')throw Error(JSON.stringify({state:current.data.state,error:current.data.error}));
  await service.jobs.deliver();
  const result=current.data.result as any,layout=repo.get<any>('composition',input.projectId)?.data.value;
  if(layout?.videos?.[input.spec.orientation]?.assetId!==result.movieAssetId)throw Error('Successful movie was not bound to composition');
  for(const id of [result.movieAssetId,result.subtitleAssetId,result.projectAssetId])await service.artifacts.inspect(id);
  const replayStarted=Date.now();
  const { StudioVideo }=await import('../lib/studio/video');
  const reused=await new StudioVideo(home,repo,service.artifacts).execute(input,{signal:AbortSignal.timeout(30000),submitting:()=>{throw Error('Unexpected provider call');},checkpoint:()=>{}});
  if(!('movieAssetId' in reused)||reused.movieAssetId!==result.movieAssetId)throw Error('Resume regenerated completed movie');
  const evidence={home,sourceJobId,jobId:job.id,state:current.data.state,elapsedMs:replayStarted-started,resumeMs:Date.now()-replayStarted,duration:result.plan.duration,renderElapsedMs:result.plan.renderElapsedMs,scenes:input.spec.scenes.length,movie:path.join(home,String(repo.get('asset',result.movieAssetId)!.data.relativePath)),compositionBound:true,providerCalls:0,mediaReview:'not_verified'};
  await writeFile(path.join(home,'verification.json'),JSON.stringify(evidence,null,2));
  console.log(JSON.stringify(evidence,null,2));
} finally {await service.close();repo.close();}
