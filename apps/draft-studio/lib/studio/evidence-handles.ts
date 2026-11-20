import {z} from 'zod';
import {briefSchema,evidenceSchema,validateEvidence} from './domain';
import {creativeCardSchema,videoNarrativeSchema,researchHandoffSchema} from './editorial-contract';
import {StudioError,type StudioRepository,type Conversation} from './repository';
export const evidenceInput=z.union([evidenceSchema,z.object({evidenceId:z.string().length(64)}).strict()]);
const refs=z.array(evidenceInput),h=researchHandoffSchema.shape;
export const handoffInput=z.object({...researchHandoffSchema.shape,horizontal:z.array(h.horizontal.element.extend({evidence:refs})),vertical:z.array(h.vertical.element.extend({evidence:refs})),findings:z.array(z.object({...h.findings.element.shape,evidence:refs}).strict()).min(1)}).strict();
export const briefInput=briefSchema.extend({editorial:handoffInput,supports:refs.min(1),refutes:refs});
export const cardInput=z.object({...creativeCardSchema.shape,evidence:refs.min(1).optional().describe('可省略并汇总本次卡片 firsthandEvidence/titlePromises 内显式提供的引用；不会自动补取其他资料，仍须通过证据归属与原句校验。'),firsthandEvidence:refs,titlePromises:z.array(creativeCardSchema.shape.titlePromises.element.extend({evidence:refs})).length(3)}).strict();
/** Avoid requiring the model to repeat references already present in the same
 * card. Explicit empty/invalid arrays still fail; no sources are invented. */
export function completeCardEvidence(raw:unknown):unknown {
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.hasOwn(raw,'evidence'))return raw;
 const value=raw as Record<string,unknown>;
 const nested=[...(Array.isArray(value.firsthandEvidence)?value.firsthandEvidence:[]),...(Array.isArray(value.titlePromises)?value.titlePromises.flatMap(p=>p&&typeof p==='object'&&Array.isArray(p.evidence)?p.evidence:[]):[])];
 return {...value,evidence:[...new Map(nested.map(ref=>[JSON.stringify(ref),ref])).values()]};
}
export const scriptInput=z.object({...videoNarrativeSchema.shape,scenes:z.array(videoNarrativeSchema.shape.scenes.element.extend({evidence:refs})).min(2).max(12)}).strict();
export function expandEvidence(repo:StudioRepository,c:Conversation,value:any):any{
 if(Array.isArray(value))return value.map(v=>expandEvidence(repo,c,v));
 if(value&&typeof value==='object'){
  if(Object.keys(value).length===1&&typeof value.evidenceId==='string'){
   const row=repo.get('selected_evidence',value.evidenceId);
   if(!row||row.data.ownerType!==c.ownerType||row.data.ownerId!==c.ownerId)throw new StudioError('INVALID_EVIDENCE','证据句柄不属于当前任务。',403);
   return validateEvidence(repo,row.data.ref);
  }
  return Object.fromEntries(Object.entries(value).map(([key,v])=>[key,expandEvidence(repo,c,v)]));
 }
 return value;
}
