import { StudioRepository, type Conversation, type StudioJob } from './repository';
import type { StudioAsset } from './artifacts';

/** Authoritative, bounded context rebuilt on every step, including after native
 * compaction. Never use an LLM summary as the registry for IDs or revisions. */
export function workCheckpoint(repo: StudioRepository, conversation: Conversation) {
 if (conversation.ownerType !== 'project' || conversation.ownerId.startsWith('review:')) return undefined;
 const id=conversation.ownerId,project=repo.get('project',id),composition=repo.get('composition',id);
 const jobs=repo.list<StudioJob>('job',{equals:{ownerType:'project',ownerId:id},limit:16});
 const assets=repo.list<StudioAsset>('asset',{equals:{ownerType:'project',ownerId:id,sourceRevision:project?.revision??0,stale:false},limit:20});
 return {
  authority:'数据库实时检查点；完整ID不可缩写或猜测。未列出的任务用progress_read按kind分页，读取当前版本后写入。',
  contentRevision:project?.revision,compositionRevision:composition?.revision??0,
  composition:composition?.data.stale?{stale:true}:composition?.data.value,
  sections:['video_script','visual_spec','scene_variant'].flatMap(kind=>(kind==='scene_variant'?[`${id}:portrait`,`${id}:landscape`]:[id]).map(key=>{const r=repo.get(kind,key);return{kind,id:key,revision:r?.revision??0,contentRevision:r?.data.contentRevision,stale:r?.data.stale};})),
  jobs:{total:jobs.total,partial:jobs.total>jobs.items.length,items:jobs.items.map(j=>{const input=j.data.input as Record<string,unknown>,result=j.data.result as Record<string,unknown>|undefined;return{id:j.id,kind:j.data.kind,state:j.data.state,contentRevision:input.contentRevision,sceneId:input.sceneId,format:input.format,outputs:result&&Object.fromEntries(['assetId','audioAssetId','timestampAssetId','movieAssetId','subtitleAssetId'].filter(k=>typeof result[k]==='string').map(k=>[k,result[k]]))};})},
  assets:{total:assets.total,partial:assets.total>assets.items.length,items:assets.items.filter(a=>['cover','video','narration','word_timestamps'].includes(a.data.role)).map(a=>({id:a.id,role:a.data.role,format:a.data.format}))},
 };
}
