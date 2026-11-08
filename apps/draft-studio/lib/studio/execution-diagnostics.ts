import type {StudioRepository,OwnerType} from './repository';
function union(spans:[number,number][]){let total=0,end=-Infinity;for(const [a,b]of spans.sort((x,y)=>x[0]-y[0])){total+=Math.max(0,b-Math.max(a,end));end=Math.max(end,b);}return total;}
/** Allowlisted metadata only: never export prompts, arguments, credentials or reasoning. */
export function executionDiagnostics(repo:StudioRepository,ownerType:OwnerType,ownerId:string){
 repo.assertActive(ownerType,ownerId);
 const chats=repo.conversations(ownerType,ownerId),ids=new Set(chats.map(c=>c.id));
 for(const row of repo.scan('execution_parent'))if(ids.has(String(row.data.conversationId)))ids.add(row.id);
 const spans:[number,number][]=[],modelSpans:[number,number][]=[],toolSpans:[number,number][]=[];
 const models:any[]=[],tools:any[]=[],stops:any[]=[];
 for(const id of ids){let cursor=0;while(true){const page=repo.events(id,cursor,500);if(!page.length)break;cursor=page.at(-1)!.seq;
  for(const event of page){const d=event.data as any,at=Date.parse(event.createdAt);
   if(event.kind==='execution.model'){const elapsed=Math.max(0,Number(d.elapsedMs)||0),span:[number,number]=[at-elapsed,at];spans.push(span);modelSpans.push(span);models.push({conversationId:id,at:event.createdAt,elapsedMs:elapsed,firstChunkMs:d.firstChunkMs,purpose:d.purpose,review:d.review,outputCap:d.outputCap,usage:d.usage??null,usageReported:Boolean(d.usage),reasoningCharacters:d.reasoningCharacters,textCharacters:d.textCharacters,toolArgumentCharacters:d.toolArgumentCharacters,finish:d.finish});}
   if(event.kind==='execution.tool'){const elapsed=Math.max(0,Number(d.elapsedMs)||0),span:[number,number]=[at-elapsed,at];spans.push(span);toolSpans.push(span);tools.push({conversationId:id,at:event.createdAt,name:d.name,stage:d.stage,elapsedMs:elapsed,errorCode:d.errorCode});}
  }
 }const b=repo.get('execution_budget',id);if(b)stops.push({conversationId:id,status:b.data.status,reason:b.data.reason,startedAt:b.data.startedAt,deadline:b.data.deadline});}
 const jobs=[...repo.scan<any>('job',{ownerType,ownerId})].map(row=>({id:row.id,kind:row.data.kind,state:row.data.state,createdAt:row.createdAt,updatedAt:row.updatedAt,errorCode:row.data.errorCode,submission:row.data.submission}));
 return{schemaVersion:'workflow-v3',ownerType,ownerId,generatedAt:new Date().toISOString(),timing:{activeUnionMs:union(spans),modelUnionMs:union(modelSpans),toolUnionMs:union(toolSpans),note:'模型与工具按时间区间并集合并；父子审校不重复相加。历史记录缺失不估为零费用。Job时间包含排队和执行，不代表纯生成时长。'},models,tools,jobs,stops,errors:tools.filter(t=>t.errorCode).reduce((counts,t)=>({...counts,[`${t.name}:${t.errorCode}`]:(counts[`${t.name}:${t.errorCode}`]??0)+1}),{} as Record<string,number>)};
}
