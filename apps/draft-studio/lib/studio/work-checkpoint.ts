import { StudioRepository, type Conversation, type StudioJob } from './repository';
import {reviewFeedback} from './review-feedback';

/** Authoritative, bounded context rebuilt on every step, including after native
 * compaction. Never use an LLM summary as the registry for IDs or revisions. */
export function workCheckpoint(repo: StudioRepository, conversation: Conversation) {
 if (conversation.ownerType !== 'project' || conversation.ownerId.startsWith('review:')) return undefined;
 const id=conversation.ownerId,project=repo.get('project',id),composition=repo.get('composition',id);
 const jobs=repo.list<StudioJob>('job',{equals:{ownerType:'project',ownerId:id},limit:16});
 // Apply the media filter before pagination: stage snapshots must not crowd
 // actual illustrations out of the context and trigger duplicate generation.
 const assets=repo.projectAssets(id,{scope:'current',view:'images',limit:20});
 const audiovisual=repo.projectAssets(id,{scope:'current',view:'video',limit:12});
 const history=repo.projectAssets(id,{scope:'history',view:'images',limit:6});
 return {
  authority:'数据库实时检查点；完整ID不可缩写或猜测。未列出的任务用progress_read按kind分页，读取当前版本后写入。',
  contentRevision:project?.revision,compositionRevision:composition?.revision??0,
  composition:composition?.data.stale?{stale:true}:composition?.data.value,
  sections:['video_script','visual_spec','scene_variant'].flatMap(kind=>(kind==='scene_variant'?[`${id}:portrait`,`${id}:landscape`]:[id]).map(key=>{const r=repo.get(kind,key);return{kind,id:key,revision:r?.revision??0,contentRevision:r?.data.contentRevision,stale:r?.data.stale};})),
  review:repo.list('quality_report',{equals:{projectId:id},limit:1}).items.map(r=>({...reviewFeedback(r.id,r.data),appliesToCurrent:r.data.contentRevision===project?.revision&&r.data.contentHash===project?.data.contentHash&&r.data.evidenceHash===project?.data.evidenceHash})),
  jobs:{total:jobs.total,partial:jobs.total>jobs.items.length,items:jobs.items.map(j=>{const input=j.data.input as Record<string,unknown>,result=j.data.result as Record<string,unknown>|undefined;return{id:j.id,kind:j.data.kind,state:j.data.state,contentRevision:input.contentRevision,sceneId:input.sceneId,format:input.format,outputs:result&&Object.fromEntries(['assetId','audioAssetId','timestampAssetId','movieAssetId','subtitleAssetId'].filter(k=>typeof result[k]==='string').map(k=>[k,result[k]]))};})},
  assets:{total:assets.total+audiovisual.total,partial:assets.total>assets.items.length||audiovisual.total>audiovisual.items.length,items:[...assets.items,...audiovisual.items].map(a=>({id:a.id,role:a.data.role,format:a.data.format}))},
  historicalImages:{total:history.total,partial:history.total>history.items.length,items:history.items.map(a=>({id:a.id,role:a.data.role,format:a.data.format,contentRevision:a.data.sourceRevision})),guidance:'旧图片不能直接绑定当前正文。先实际查看并核对内容、文字及尺寸；相符时用 image_reuse 创建当前版本引用，再 composition_save。不能因版本失效直接重做所有图片，也不能未经核对一律恢复；不合适的仅补生成对应缺项。'},
 };
}
