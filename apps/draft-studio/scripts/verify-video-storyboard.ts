/** Real executor, registered paid inputs reused read-only; no provider calls. */
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,mkdir,copyFile,writeFile} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import path from 'node:path';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {StudioVideo} from '../lib/studio/video';
import {digest} from '../lib/studio/domain';
import type {Storyboard} from '../lib/studio/video-storyboard';
const projectId='38beaea2-9631-4d42-8af6-48709e9578d5';
const originalHome=path.join(homedir(),'xhs-home'),home=await mkdtemp(path.join(tmpdir(),'studio-storyboard-real-'));
const source=new DatabaseSync(path.join(originalHome,'db/workspace.sqlite'),{readOnly:true}),repo=new StudioRepository(path.join(home,'db.sqlite'));
const rows=source.prepare("SELECT * FROM studio_records WHERE (kind IN ('project','video_script','composition') AND id=?) OR (kind='job' AND json_extract(data,'$.ownerId')=? AND json_extract(data,'$.kind')='voice_generate' AND status='succeeded') OR (kind='asset' AND json_extract(data,'$.ownerId')=? AND json_extract(data,'$.role') IN ('narration','word_timestamps','subtitles','cover')) OR (kind='media_provenance' AND json_extract(data,'$.projectId')=?)").all(projectId,projectId,projectId,projectId) as any[];
try {
 const insert=repo.db.prepare('INSERT INTO studio_records(kind,id,revision,title,status,created_at,updated_at,data) VALUES(?,?,?,?,?,?,?,?)');
 for(const row of rows){insert.run(row.kind,row.id,row.revision,row.title,row.status,row.created_at,row.updated_at,row.data);if(row.kind==='asset'){const data=JSON.parse(row.data),from=path.resolve(originalHome,data.relativePath),to=path.resolve(home,data.relativePath);if(!from.startsWith(originalHome+path.sep)||!to.startsWith(home+path.sep))throw Error('Invalid registered path');await mkdir(path.dirname(to),{recursive:true});await copyFile(from,to);}}
}finally{source.close();}
const board:Storyboard={scenes:[
 {id:'s1-hook',layout:'contrast',kicker:'日常里的反差',headline:'AI提效，谁在返工？',items:[{label:'账号已经发了',detail:'培训、工具、口号都齐了'},{label:'流程还是原样',detail:'周报、审批、责任没有变化',cue:'但你的日常流程'},{label:'多了一份核验',detail:'你开始替同事的AI稿返工',cue:'还多了一件活'}]},
 {id:'s2-experiment',layout:'evidence',kicker:'同一模型，不同任务',headline:'流畅的答案，也可能错',items:[{label:'边界内：快约25%',detail:'用GPT-4的顾问完成任务更快'},{label:'不用AI：84.5%',detail:'超出能力边界任务的对照组正确率',cue:'不用 AI 的对照组'},{label:'使用AI：70.6%',detail:'同类超出能力边界任务的正确率',cue:'用 AI 的反而'},{label:'先判断任务边界',detail:'不能把流畅表达当作可靠推理',cue:'他们顺着流畅的分析'}],source:'哈佛商学院实验；咨询式任务，不能直接外推所有行业'},
 {id:'s3-rework',layout:'contrast',kicker:'省下的时间去了哪里',headline:'生成便宜，核验有成本',items:[{label:'52%：修同事稿',detail:'调查中经常修正他人AI成果的受访者'},{label:'42%：核验更久',detail:'自报核验时间超过使用AI省下的时间'},{label:'责任需要说清',detail:'谁生成、谁核验、谁签字？'}],source:'五国2500名员工调查；自报、二手转述，只说明方向'},
 {id:'s4-judgment',layout:'takeaway',kicker:'从你的流程开始',headline:'先问这三个问题',items:[{label:'哪一步允许改？',detail:'让一线人员能调整手头流程'},{label:'谁来核验？',detail:'把质量和责任放进工作分工',cue:'谁来核验'},{label:'时间算给谁？',detail:'让节省和返工都进入评估',cue:'省下的时间'}],source:'Heimstaden厂商案例仅作案例，不代表行业平均'},
]};
const project=repo.get('project',projectId)!;
repo.put('scene_variant',`${projectId}:portrait`,{renderer:'storyboard',storyboard:board,contentRevision:project.revision,stale:false},0);
const service=new StudioService(home,repo);
try{
 const prepared=await service.prepareVideo(projectId,'portrait');if(!prepared.ready)throw Error(JSON.stringify({gaps:prepared.gaps,dependencies:prepared.dependencies}));
 const identity={projectId,sceneId:`${projectId}:portrait`,contentRevision:project.revision,sectionRevision:1,spec:{orientation:'portrait' as const,renderer:'storyboard' as const,storyboard:board,sceneCode:'',scenes:prepared.scenes,coverAssetId:prepared.coverAssetId!}};
 const input={...identity,operationId:digest(identity)},started=Date.now();
 const result=await new StudioVideo(home,repo,service.artifacts).execute(input,{signal:AbortSignal.timeout(10*60000),submitting:()=>{throw Error('Provider calls forbidden');},checkpoint:value=>{const data=value as any;if(!data.result)console.log(JSON.stringify(data));}}) as {movieAssetId:string;plan:{renderer:string;renderElapsedMs:unknown;duration:number;frames:{assetId:string;reasons:string[]}[];coverage:unknown;technicalFindings:unknown}};
 const movie=String(repo.get('asset',result.movieAssetId)!.data.relativePath);
 const evidence={home,movie:path.join(home,movie),elapsedMs:Date.now()-started,renderer:result.plan.renderer,renderElapsedMs:result.plan.renderElapsedMs,duration:result.plan.duration,frames:result.plan.frames.length,coverage:result.plan.coverage,technicalFindings:result.plan.technicalFindings,providerCalls:0};
 await writeFile(path.join(home,'verification.json'),JSON.stringify(evidence,null,2));
 await writeFile(new URL('../VIDEO_STORYBOARD_V90_REAL.json',import.meta.url),JSON.stringify(evidence,null,2));
 console.log(JSON.stringify(evidence,null,2));
 const frames=result.plan.frames.filter(f=>f.reasons.some(r=>r.includes(':middle')));
 for(const [i,frame] of frames.entries())await copyFile(path.join(home,String(repo.get('asset',frame.assetId)!.data.relativePath)),path.join(home,`preview-${i+1}.png`));
 console.log(JSON.stringify({previews:frames.map((_,i)=>path.join(home,`preview-${i+1}.png`))}));
}finally{await service.close();repo.close();}
