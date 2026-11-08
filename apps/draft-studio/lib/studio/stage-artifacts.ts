import { StudioRepository, StudioError, type OwnerType, type RecordEntry } from './repository';
import { StudioArtifacts } from './artifacts';
import { digest } from './domain';
type Stage = { ownerType: OwnerType; ownerId: string; stage: string; sourceId: string; sourceRevision: number; status: string; payload: unknown; hash: string; assetId?: string; readableAssetId?: string; state: 'pending'|'ready'|'failed'; error?: string };
const stages = new Set(['project','brief','research_question','creative_brief','visual_spec','video_script','scene','review_input','review_submission','topic_review_submission','quality_report','topic_review','review_checkpoint','tool_candidate','research','topic_review_incomplete','media_plan','tool_result','scene_variant','review_attempt','review_preflight']);

/** Transactional outbox of immutable source snapshots. Files are a projection,
 * never an independently editable business authority. No historic home scan. */
export class StageArtifacts {
  private queue: Promise<void> = Promise.resolve();
  private unsubscribe: () => void;
  constructor(readonly repo: StudioRepository, readonly artifacts: StudioArtifacts) {
    this.unsubscribe = repo.onRecord((kind, record) => {
      if (!stages.has(kind)) return;
      const data=record.data as Record<string,any>;
      let ownerType:OwnerType = kind === 'project' || data.projectId ? 'project' : data.ownerType === 'project' ? 'project' : 'research';
      let ownerId=kind==='project'||kind==='research'?record.id:String(data.projectId??data.ownerId??data.researchRunId??'');
      if(['creative_brief','visual_spec','video_script','scene'].includes(kind)){ownerType='project';ownerId=record.id;}
      if(kind==='review_input'){ownerType=data.projectId?'project':'research';ownerId=String(data.projectId??data.ownerId??'');}
      if(['review_submission','topic_review_submission','review_checkpoint'].includes(kind)){
        const input=repo.get('review_input',record.id),conversation=repo.conversationById(record.id),parent=conversation&&repo.get('execution_parent',conversation.id)?.data.conversationId;
        const original=parent?repo.conversationById(String(parent)):undefined;
        if(input){ownerType=input.data.projectId?'project':'research';ownerId=String(input.data.projectId??input.data.ownerId??'');}else if(original){ownerType=original.ownerType;ownerId=original.ownerId;}
      }
      if(kind==='brief'||kind==='research_question'){ownerType=repo.get('project',ownerId)?'project':'research';}
      if(!ownerId||ownerId.startsWith('review:')||repo.isDeleted(ownerType,ownerId))return;
      this.plan(ownerType,ownerId,kind,record);
    });
  }
  private plan(ownerType:OwnerType,ownerId:string,stage:string,record:RecordEntry<any>){
    const id=digest({ownerType,ownerId,stage,id:record.id,revision:record.revision});
    if(this.repo.get('stage_artifact',id))return;
    const value:Stage={ownerType,ownerId,stage,sourceId:record.id,sourceRevision:record.revision,status:String(record.data.status??record.data.decision??(stage==='tool_candidate'?'invalid':'saved')),payload:record.data,hash:digest(record.data),state:'pending'};
    this.repo.put('stage_artifact',id,value,0);
    this.repo.afterCommit(()=>{this.queue=this.queue.catch(()=>undefined).then(()=>this.materialize(id));});
  }
  private async materialize(id:string){
    const record=this.repo.get<Stage>('stage_artifact',id);if(!record||record.data.state==='ready')return;
    const d=record.data;if(this.repo.isDeleted(d.ownerType,d.ownerId))return;
    try{
      const manifest={ownerType:d.ownerType,ownerId:d.ownerId,artifactId:id,createdAt:record.createdAt,schemaVersion:'workflow-v3',stage:d.stage,sourceId:d.sourceId,sourceRevision:d.sourceRevision,status:d.status,sha256:d.hash,payload:d.payload};
      const asset=await this.artifacts.save({ownerType:d.ownerType,ownerId:d.ownerId,bytes:Buffer.from(JSON.stringify(manifest,null,2)),extension:'json',mime:'application/json',role:'stage_snapshot',title:`${d.stage} · v${d.sourceRevision}`,sourceRevision:d.sourceRevision,area:'archive',idempotencyKey:`stage:${id}:json`});
      const p=d.payload as any;
      const text=`# ${d.stage} · 版本 ${d.sourceRevision}\n\n状态：${d.status}\n\n${d.stage==='project'?`# ${p.title}\n\n${p.body}\n\n## 短正文\n\n${p.shortBody??''}`:d.stage==='brief'?`${p.question}\n\n${p.thesis}\n\n${p.readerValue}\n\n`:''}\n\n\`\`\`json\n${JSON.stringify(manifest,null,2)}\n\`\`\`\n`;
      const readable=await this.artifacts.save({ownerType:d.ownerType,ownerId:d.ownerId,bytes:Buffer.from(text),extension:'md',mime:'text/markdown; charset=utf-8',role:'stage_readable',title:`${d.stage} · v${d.sourceRevision}`,sourceRevision:d.sourceRevision,area:'archive',idempotencyKey:`stage:${id}:md`});
      const current=this.repo.get<Stage>('stage_artifact',id)!;this.repo.put('stage_artifact',id,{...current.data,state:'ready',assetId:asset.id,readableAssetId:readable.id,error:undefined},current.revision);
    }catch{const current=this.repo.get<Stage>('stage_artifact',id);if(current&&!this.repo.isDeleted(d.ownerType,d.ownerId))this.repo.put('stage_artifact',id,{...current.data,state:'failed',error:'阶段文件尚未完成；原始版本保留，可恢复生成。'},current.revision);}
  }
  recover(){for(const row of this.repo.scan<Stage>('stage_artifact'))if(row.data.state!=='ready')this.queue=this.queue.catch(()=>undefined).then(()=>this.materialize(row.id));}
  captureResult(ownerType:OwnerType,ownerId:string,tool:string,payload:unknown){
    const sourceId=digest({ownerType,ownerId,tool,payload});
    if(!this.repo.get('tool_result',sourceId))this.repo.put('tool_result',sourceId,{ownerType,ownerId,tool,status:'saved',result:payload},0);
    return digest({ownerType,ownerId,stage:'tool_result',id:sourceId,revision:1});
  }
  async flush(){await this.queue;}
  list(ownerType:OwnerType,ownerId:string,offset=0){this.repo.assertActive(ownerType,ownerId);const page=this.repo.list<Stage>('stage_artifact',{equals:{ownerType,ownerId},offset,limit:30});return{...page,items:page.items.map(({data,...record})=>({...record,data:{...data,payload:undefined}}))};}
  private allowed(id:string,ownerType:OwnerType,ownerId:string){const row=this.repo.get<Stage>('stage_artifact',id);if(!row||row.data.ownerType!==ownerType||row.data.ownerId!==ownerId||this.repo.isDeleted(ownerType,ownerId))throw new StudioError('ARTIFACT_FORBIDDEN','产物不属于当前任务。',403);return row;}
  async read(id:string,ownerType:OwnerType,ownerId:string,offset=0,limit=120,query?:string,characterOffset=0){
    const row=this.allowed(id,ownerType,ownerId);
    if(row.data.state!=='ready'||!row.data.readableAssetId)throw new StudioError('ARTIFACT_PENDING','阶段文件尚未完成，原始数据库版本仍保留。',409);
    const {bytes}=await this.artifacts.read(row.data.readableAssetId),lines=bytes.toString('utf8').split('\n');
    const start=query?lines.findIndex(line=>line.includes(query)):offset;
    if(start<0)return{id,hash:row.data.hash,offset,characterOffset:0,totalLines:lines.length,lines:[],matched:false,nextOffset:null,nextCharacterOffset:0,downloadAssetId:row.data.readableAssetId};
    const selected:string[]=[];let chars=0,lineIndex=start,column=characterOffset,truncated=false;
    while(lineIndex<lines.length&&selected.length<limit&&chars<16000){
      const remaining=lines[lineIndex].slice(column),part=remaining.slice(0,16000-chars);selected.push(part);chars+=part.length;
      if(part.length<remaining.length){column+=part.length;truncated=true;break;}
      lineIndex++;column=0;
    }
    return{id,hash:row.data.hash,offset:start,characterOffset,totalLines:lines.length,lines:selected,matched:true,longLineTruncated:truncated,nextOffset:lineIndex<lines.length?lineIndex:null,nextCharacterOffset:column,downloadAssetId:row.data.readableAssetId};
  }
  diff(a:string,b:string,ownerType:OwnerType,ownerId:string){const left=this.allowed(a,ownerType,ownerId),right=this.allowed(b,ownerType,ownerId);if(left.data.stage!==right.data.stage||left.data.sourceId!==right.data.sourceId)throw new StudioError('ARTIFACT_DIFF_TARGET','只能比较同一阶段对象的版本。',422);const l=left.data.payload as any,r=right.data.payload as any;return{from:a,to:b,changes:[...new Set([...Object.keys(l),...Object.keys(r)])].filter(key=>digest(l[key]??null)!==digest(r[key]??null)).map(key=>{const preview=(v:any)=>{const raw=JSON.stringify(v);return raw?.length>6000?{truncated:true,characters:raw.length,preview:raw.slice(0,6000)}:v;};return{field:key,before:preview(l[key]),after:preview(r[key])};})};}
  async close(){this.unsubscribe();await this.queue;}
}
