/** Copy only registered inputs into an isolated Home, then run the real executor. */
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import path from 'node:path';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {StudioVideo} from '../lib/studio/video';
import {digest} from '../lib/studio/domain';
const [projectId,codeFile]=process.argv.slice(2);if(!projectId||!codeFile)throw new Error('project and code file required');
const originalHome=path.join(homedir(),'xhs-home'),home=process.env.VIDEO_VERIFY_HOME??await mkdtemp(path.join(tmpdir(),'studio-video-flow-'));
if(!path.resolve(home).startsWith(path.resolve(tmpdir())+path.sep)||!path.basename(home).startsWith('studio-video-flow-'))throw new Error('Isolated temporary Home required');
const source=new DatabaseSync(path.join(originalHome,'db/workspace.sqlite'),{readOnly:true}),repo=new StudioRepository(path.join(home,'db.sqlite'));
const records=source.prepare("SELECT * FROM studio_records WHERE (kind IN ('project','video_script','composition') AND id=?) OR (kind='job' AND json_extract(data,'$.ownerType')='project' AND json_extract(data,'$.ownerId')=? AND json_extract(data,'$.kind')='voice_generate') OR (kind='asset' AND json_extract(data,'$.ownerType')='project' AND json_extract(data,'$.ownerId')=?) OR (kind='media_provenance' AND id IN (SELECT 'voice:'||id FROM studio_records WHERE kind='asset' AND json_extract(data,'$.ownerId')=? UNION SELECT 'image:'||id FROM studio_records WHERE kind='asset' AND json_extract(data,'$.ownerId')=?))").all(projectId,projectId,projectId,projectId,projectId) as any[];
const insert=repo.db.prepare('INSERT INTO studio_records(kind,id,revision,title,status,created_at,updated_at,data) VALUES(?,?,?,?,?,?,?,?)');
if(!process.env.VIDEO_VERIFY_HOME)for(const row of records){insert.run(row.kind,row.id,row.revision,row.title,row.status,row.created_at,row.updated_at,row.data);if(row.kind==='asset'){const asset=JSON.parse(row.data),from=path.resolve(originalHome,asset.relativePath),to=path.resolve(home,asset.relativePath);if(!from.startsWith(originalHome+path.sep)||!to.startsWith(home+path.sep))throw new Error('Invalid registered path');await mkdir(path.dirname(to),{recursive:true});await copyFile(from,to);}}
source.close();
const project=repo.get('project',projectId)!,sceneCode=await readFile(codeFile,'utf8');
if(!process.env.VIDEO_VERIFY_HOME)repo.put('scene_variant',`${projectId}:portrait`,{contentRevision:project.revision,stale:false,sceneCode},0);
const service=new StudioService(home,repo);
console.log(JSON.stringify({home}));
try{
 const prepared=await service.prepareVideo(projectId,'portrait');await writeFile(path.join(home,'preflight.json'),JSON.stringify(prepared,null,2));if(!prepared.ready)throw new Error(JSON.stringify(prepared.gaps)+' '+JSON.stringify(prepared.dependencies));
 const identity={projectId,sceneId:`${projectId}:portrait`,contentRevision:project.revision,sectionRevision:1,spec:{orientation:'portrait' as const,sceneCode,scenes:prepared.scenes,coverAssetId:prepared.coverAssetId!}},input={...identity,operationId:digest(identity)};
 const started=Date.now();const result=await new StudioVideo(home,repo,service.artifacts).execute(input,{signal:AbortSignal.timeout(25*60000),checkpoint:data=>console.log(JSON.stringify(data)),submitting:()=>{}});
 await writeFile(path.join(home,'verification.json'),JSON.stringify({elapsedMs:Date.now()-started,result},null,2));console.log(JSON.stringify({home,movie:repo.get('asset',(result as {movieAssetId:string}).movieAssetId)?.data.relativePath,elapsedMs:Date.now()-started}));
}finally{await service.close();repo.close();}
