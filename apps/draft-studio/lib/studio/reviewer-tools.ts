import {z} from 'zod';
import type {Context} from '@deepseek-ai/cordis';
import {StudioRepository,StudioError,type Conversation} from './repository';
import {digest,type DocumentVersion,type EvidenceRef} from './domain';
/** Reviewer capabilities are frozen-input reads and durable progress only. */
export function installReviewerTools(ctx:Context,repo:StudioRepository,c:Conversation){
 if(!c.ownerId.startsWith('review:')||c.ownerId.startsWith('review:media:'))return;
 const binding=()=>repo.get('review_input',c.id)?.data;
 const readSchema=z.object({documentId:z.string(),version:z.number().int().positive(),paragraphId:z.string(),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(12000).default(6000)}).strict();
 ctx.tools.register({name:'evidence_read',description:'读取审校包冻结的原文段落。支持已登记 documentId/version/paragraphId；不能读取其他资料或改证据。',parameters:z.toJSONSchema(readSchema) as never,
  output:{schema:{},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},execute:async(args:any)=>{
   const raw=readSchema.parse(args),input=binding();const refs=(input?.evidenceRefs??[]) as EvidenceRef[];
   if(!refs.some(ref=>ref.documentId===raw.documentId&&ref.documentVersion===raw.version&&ref.paragraphId===raw.paragraphId))throw new StudioError('REVIEW_EVIDENCE_SCOPE','只能读取本审校冻结包的段落。',403);
   const doc=repo.get<DocumentVersion>('document_version',`${raw.documentId}:${raw.version}`)?.data,p=doc?.paragraphs.find(p=>p.id===raw.paragraphId);
   if(!p)throw new StudioError('REVIEW_EVIDENCE_MISSING','冻结原文段落缺失。',422);
   repo.append(c.id,'review.evidence_read',{documentId:raw.documentId,version:raw.version,paragraphId:p.id,documentHash:doc!.hash,paragraphHash:digest(p.text),offset:raw.offset,limit:raw.limit});
   return{documentId:raw.documentId,version:raw.version,paragraphId:p.id,documentHash:doc!.hash,text:p.text.slice(raw.offset,raw.offset+raw.limit),totalCharacters:p.text.length,nextOffset:raw.offset+raw.limit<p.text.length?raw.offset+raw.limit:null};
  }});
 const schema=z.object({checked:z.array(z.string().max(300)).max(100),findings:z.array(z.object({quote:z.string().min(1).max(3000),reason:z.string().min(3).max(3000)}).strict()).max(40),remaining:z.array(z.string().max(300)).max(100)}).strict();
 ctx.tools.register({name:'review_checkpoint_save',description:'提交已检查范围、已发现问题和未完成项；只是检查点，不是通过报告。每个实质阶段最多一次，最终仍须结构化结果提交。',parameters:z.toJSONSchema(schema) as never,
  output:{schema:{},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},execute:async(raw:any)=>{const value=schema.parse(raw),input=binding();if(!input)throw new StudioError('REVIEW_INPUT_MISSING','没有冻结审校输入。',422);
   const target=input.projectId?repo.version<any>('project',String(input.projectId),Number(input.revision))?.data:repo.version<any>('brief',String(input.briefId),Number(input.revision))?.data;
   const texts=(value:any):string[]=>typeof value==='string'?[value]:Array.isArray(value)?value.flatMap(texts):value&&typeof value==='object'?Object.values(value).flatMap(texts):[];
   const all=texts(target);for(const finding of value.findings)if(!all.some(text=>text.includes(finding.quote)))throw new StudioError('REVIEW_LOCATION_INVALID','检查点问题必须定位冻结内容真实原句。',422);
   const old=repo.get('review_checkpoint',c.id);repo.put('review_checkpoint',c.id,{...value,status:'incomplete',inputHash:input.inputHash,hash:digest(value)},old?.revision??0);return{saved:true,status:'incomplete'};
  }});
}
