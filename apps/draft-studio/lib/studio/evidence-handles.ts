import {z} from 'zod';
import {briefSchema,evidenceSchema,validateEvidence} from './domain';
import {creativeCardSchema,videoNarrativeSchema,researchHandoffSchema} from './editorial-contract';
import {StudioError,type StudioRepository,type Conversation} from './repository';
export const evidenceInput=z.union([evidenceSchema,z.object({evidenceId:z.string().length(64)}).strict()]);
const refs=z.array(evidenceInput),h=researchHandoffSchema.shape;
export const handoffInput=z.object({...researchHandoffSchema.shape,horizontal:z.array(h.horizontal.element.extend({evidence:refs})),vertical:z.array(h.vertical.element.extend({evidence:refs})),findings:z.array(z.object({...h.findings.element.shape,evidence:refs}).strict()).min(1)}).strict();
export const briefInput=briefSchema.extend({editorial:handoffInput,supports:refs.min(1),refutes:refs});
export const cardInput=z.object({...creativeCardSchema.shape,evidence:refs.min(1),firsthandEvidence:refs,titlePromises:z.array(creativeCardSchema.shape.titlePromises.element.extend({evidence:refs})).length(3)}).strict();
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
