import { archiveDocument,digest,type EvidenceRef } from "../../lib/studio/domain";
import { EDITORIAL_VERSION } from "../../lib/studio/editorial-contract";
import type { StudioService,StudioProject } from "../../lib/studio/service";
import type { StudioRepository } from "../../lib/studio/repository";
export const handoff=(refs:EvidenceRef[])=>({version:EDITORIAL_VERSION,scopeReason:"仅解释已有原文明确支持的机制，暂无需要扩展的历史或替代比较。",horizontal:[],vertical:[],findings:[{claim:"资料说明局部效率不足以保证全程效果。",nature:"public_verified" as const,evidence:refs,boundary:"仅适用于所引资料的时间和样本。"}],counterPosition:"也可能受任务差异影响，不推定普遍因果。",decisionChange:"先识别瓶颈再决定优化投入。",unresolved:[]});
export function fixtureCard(project:StudioProject,refs:EvidenceRef[]){
 const quote=project.body;
 return {version:EDITORIAL_VERSION,reader:"预算有限的小型团队",question:"为什么局部提速不等于全程改善",valuePromise:"理解约束并选择值得优化的环节",judgment:"依据现有资料判断，不外推普遍效果",humanSituation:"团队需要在工具与验收投入之间做选择",opening:"从实际交付等待进入问题",understandingChange:"从只看速度转为识别整体瓶颈",counterPosition:"任务难度与流程差异也可能解释结果",emotionalBasis:"保持平静解释，不人为制造反转",emotionalMovement:[],ending:"回到有边界的流程选择",identity:"explainer" as const,firsthandEvidence:[],titlePromises:(["change","question","judgment"] as const).map((angle,i)=>({angle,text:i?`${project.title} · ${i}`:project.title,promise:"解释当前正文支持的核心判断",fulfillmentQuote:quote,evidence:refs,boundary:"仅据当前资料，不外推普遍结论"})),selectedTitle:project.title,surfacePromises:[...(["shortTitle","summary","shortBody"] as const).filter(key=>project[key]).map(key=>({surface:key,quote:project[key]!,promise:"与正文一致的理解承诺",fulfillmentQuote:quote})),{surface:"cover" as const,quote:"解释一个有依据的流程问题",promise:"与正文一致的解释承诺",fulfillmentQuote:quote},{surface:"videoHook" as const,quote:"为什么局部速度不代表全程效果",promise:"解释正文支持的局部与整体差异",fulfillmentQuote:quote}],evidence:refs};
}
/** Seed isolated persisted fixtures at their declared revision, never production data. */
export function seedEditorial(service:StudioService,projectId:string){
 const repo=service.repo,project=repo.get<StudioProject>("project",projectId)!;
 if(!project.data.body)project.data.body="局部效率提升不能直接证明全程交付改善。";
 let refs:EvidenceRef[]=[];
 if(project.data.briefId&&project.data.briefRevision){const old=repo.version("brief",project.data.briefId,project.data.briefRevision);refs=(old?.data.supports??[]) as EvidenceRef[];if(old){const data={...old.data,editorial:handoff(refs)};repo.db.prepare("UPDATE studio_records SET data=? WHERE kind='brief' AND id=?").run(JSON.stringify(data),old.id);repo.db.prepare("UPDATE studio_record_versions SET data=? WHERE kind='brief' AND id=? AND revision=?").run(JSON.stringify(data),old.id,old.revision);}}
 if(!refs.length){const doc=archiveDocument(repo,{url:`https://fixture.example/${projectId}`,publisher:"隔离测试原始资料",title:"原始资料",text:project.data.body});refs=[{documentId:doc.data.documentId,documentVersion:1,paragraphId:doc.data.paragraphs[0].id,quote:doc.data.text}];const id=`editorial:${projectId}`;const old=repo.get("brief",id);if(!old)repo.put("brief",id,{supports:refs,refutes:[],gaps:[],searchHistory:[],editorial:handoff(refs)},0);project.data.briefId=id;project.data.briefRevision=1;project.data.evidenceHash=digest(refs);}
 const serialized=JSON.stringify(project.data);repo.db.prepare("UPDATE studio_records SET data=? WHERE kind='project' AND id=?").run(serialized,projectId);repo.db.prepare("UPDATE studio_record_versions SET data=? WHERE kind='project' AND id=? AND revision=?").run(serialized,projectId,project.revision);
 const card=fixtureCard(project.data,refs),old=repo.get("creative_brief",projectId);
 repo.put("creative_brief",projectId,{...card,contentRevision:project.revision,contentHash:project.data.contentHash,evidenceHash:project.data.evidenceHash,stale:false},old?.revision??0);
 return {project:repo.get<StudioProject>("project",projectId)!,refs,card};
}
export function narrative(scenes:{id:string;narration:string;duration?:number}[]){return {version:EDITORIAL_VERSION,hook:"为什么局部速度不代表全程效果",promise:"解释局部速度与全程约束的差异",articleConnection:"保留正文的判断与事实边界",ending:"回到实际流程的选择",scenes:scenes.map(s=>({...s,duration:s.duration??12,knowledgeGap:"局部变化怎样影响整体",learning:"区分局部效率与全程交付",visualPurpose:"对照两个流程的约束",visual:"展示局部和整体的关系",subtitle:"先识别真正瓶颈",emotionalReason:"平静说明差异与边界",evidence:[]}))};}
export const observations=(quote:string)=>["judgment","reader_value","title_promise","emotion","voice","narrative"].map(dimension=>({dimension,quote,assessment:"当前原句在证据边界内解释了实际问题，平静叙述有效。",evidence:[]}));
