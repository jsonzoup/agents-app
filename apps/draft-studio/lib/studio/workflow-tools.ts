import { toutiaoCoverReferences, imageReferenceShape, resolveImageInputs, imageViewConnection } from "./image-input";
import {z} from 'zod';
import {searchCapability} from './search';
import {briefInput,handoffInput,expandEvidence} from './evidence-handles';
import {digest,evidenceSchema,validateEvidence,type DocumentVersion} from './domain';
import {StudioError,type Conversation} from './repository';
import {toolFailure} from './tool-errors';
import type {StudioService,ToolSpec,StudioProject} from './service';
const key=z.string().min(1).max(200);
export const workflowTools=['workflow_prepare','tool_contract_read','artifact_list','artifact_read','artifact_diff','evidence_select','research_create','research_drafts','research_patch','media_prepare','image_submit','image_reuse','voice_submit','article_commit'];
export const workflowReplacements:Record<string,string[]>={article_save:['article_save','article_commit'],research_save:['research_create','research_patch'],image_generate_submit:['image_submit'],voice_generate_submit:['voice_submit']};
export const workflowReads=['workflow_prepare','tool_contract_read','artifact_list','artifact_read','artifact_diff','evidence_select'];
export const retiredModelTools=new Set(['research_save','image_generate_submit','voice_generate_submit','quality_review_retry']);
export function workflowInstructions(){return '当前执行契约 workflow-v3。实际加载 draft-studio-workflow-v3（审校按冻结专用工具执行）。先 workflow_prepare 核对能力、版本及前置阻塞。research_create 新建当前任务简报，research_patch 明确 id/revision 局部修改，来源简报只读；写作补研属于当前作品。evidence_select 登记逐字证据，后续可用 {evidenceId} 引用，宿主展开冻结原句。工具字段以 tool_contract_read 为准，不猜字段。媒体先 media_prepare 冻结计划，再 image_submit/voice_submit 引用计划项，不手抄旧版本和口播。查看作品的封面、插图、贴图或聊天上传图用 image_view（assetIds/attachmentIds），会把真实像素交给视觉模型；媒体审校关闭不等于不能看图，image_view 不签发审校通过。参考已有作品图片时 media_prepare.images[].referenceAssetIds 填真实素材 ID；上传图填 referenceImageIds（兼容单张 referenceImageId）。宿主校验归属后将原图编码为 base64，通过 images/edits JSON 发送，不要手写base64。局部编辑必须先 image_view 查看原图，再以原图为第一张参考图并传 preserveLayout=true，只描述指定修改与保留要求；不因图片修改重写正文。头条封面 cover_toutiao/cover_toutiao_list 必须基于当前有效的公众号封面 coverLandscape：先完成并绑定公众号封面，再单独准备头条计划。宿主将公众号封面作为第一张参考图并发送真实base64，头条文章约839:654、列表3:2，保持元素和配色统一但重新排版；跨比例适配用preserveLayout=false，不保持公众号原画幅。仅选头条时允许生成缺失的公众号前置封面，不重做其他内容。失败须如实说明，不能声称看过或编辑成功。artifact_list/read/diff 查看已保存阶段产物。依赖未满足先修前置，不批量提交下游；可选文风不触发全稿重写。';}
export function buildWorkflowTools(service:StudioService,c:Conversation,base:Record<string,ToolSpec>):Record<string,ToolSpec>{
 const {repo}=service;
 if(repo.get('skill_maintenance',c.ownerId)||repo.get('source_recognition',c.ownerId))return {};
 const tool=(description:string,shape:z.ZodRawShape,readOnly:boolean,execute:ToolSpec['execute']):ToolSpec=>({description,schema:z.object(shape).strict(),readOnly,execute});
 const own=(id:string)=>{const row=repo.get('brief',id);if(!row||row.data.ownerId!==c.ownerId)throw new StudioError('FORBIDDEN','来源简报只读；请 research_create 保存当前作品自己的补研交接。',403);return row;};
 const handle=()=>{const project=repo.get<StudioProject>(c.ownerType,c.ownerId);const dependencies=Object.fromEntries(['creative_brief','visual_spec','video_script'].map(kind=>[kind,repo.get(kind,c.ownerId)?.data??null]));return digest({ownerType:c.ownerType,ownerId:c.ownerId,revision:project?.revision,dependencies});};
 const checkPlan=(id:string)=>{
  const row=repo.get<any>('media_plan',id),owner=repo.get<any>(c.ownerType,c.ownerId);
  if(!row||row.data.ownerId!==c.ownerId||row.data.ownerType!==c.ownerType)throw new StudioError('VERSION_CONFLICT','计划已过期或不属于当前任务，请 media_prepare；旧任务保留，不重复提交。',409);
  if(owner?.revision!==row.data.revision||row.data.snapshotHandle!==handle())throw new StudioError('VERSION_CONFLICT','计划已过期或不属于当前任务，请 media_prepare；旧任务保留，不重复提交。',409);
  return row.data as any;
 };
 const tools:Record<string,ToolSpec>={
  article_commit:tool('原子保存文字与创作卡；卡片校验失败时文字与阶段记录一起回滚。字段取 article_save 与 creative_brief_save 的真实契约。',{article:base.article_save.schema.omit({idempotencyKey:true}),card:base.creative_brief_save.schema.shape.value,expectedCardRevision:z.number().int().nonnegative(),idempotencyKey:key},false,async(args,signal)=>{
   if(c.ownerType!=='project')throw new StudioError('PROJECT_REQUIRED','仅用于作品。',422);
   return repo.transaction(()=>repo.once(`${c.id}:article-commit`,String(args.idempotencyKey),digest(args),()=>{
     // Keep both writes and their stage outboxes in the same synchronous transaction.
     const beforeCard=repo.get('creative_brief',c.ownerId);if((beforeCard?.revision??0)!==args.expectedCardRevision)throw new StudioError('VERSION_CONFLICT','创作卡已更新，先读取当前版本。',409);
     const a=args.article as any;const saved=service.saveArticle(c.ownerId,a.title,a.body,a.expectedRevision,'agent',a.shortTitle,a.topics,a.shortBody,a.summary);
     const value=service.validateCreativeCard(c.ownerId,expandEvidence(repo,c,args.card));
     const card=repo.put('creative_brief',c.ownerId,{...value,contentRevision:saved.revision,contentHash:saved.data.contentHash,evidenceHash:saved.data.evidenceHash,stale:false},repo.get('creative_brief',c.ownerId)?.revision??0);
     return{project:{id:saved.id,revision:saved.revision},card:{id:card.id,revision:card.revision},saved:true};
   }));
  }),
  workflow_prepare:tool('只读核对当前对象、版本、能力和下一步；不会调用外部生成。',{},true,async()=>{
   const owner=repo.get(c.ownerType,c.ownerId),config=await service.settings.bindSession(c.sessionId);const blockedBy:string[]=[],blockers:ReturnType<typeof toolFailure>[]=[];
   if(c.ownerType==='project'){try{service.requireEditorial(c.ownerId);}catch(error){blockedBy.push(error instanceof Error?error.message:'创作交接未就绪');blockers.push(toolFailure(error));}}
   let imageView;try{const vision=imageViewConnection(config);imageView={available:true,model:vision.model,reviewRequired:false};}catch(error){imageView={available:false,reason:error instanceof Error?error.message:'视觉模型未配置',reviewRequired:false};}
   return{owner:owner&&{id:owner.id,revision:owner.revision},snapshotHandle:handle(),toolNames:Object.keys(service.tools(c)),sections:Object.fromEntries(['creative_brief','visual_spec','video_script','scene'].map(kind=>[kind,repo.get(kind,c.ownerId)&&{revision:repo.get(kind,c.ownerId)!.revision,stale:repo.get(kind,c.ownerId)!.data.stale}])),capabilities:{search:searchCapability(config),imageView,imageReferences:{projectAssets:true,chatUploads:true,transport:"base64-json",maxImages:4}},blockedBy,blockers,ready:!blockedBy.length,nextAction:blockedBy.length?'按 blockers 修正前置；先完成当前创作卡，再审校文字或准备媒体。':'保存/审校所选文字后 media_prepare。'};
  }),
  tool_contract_read:tool('读取当前工具真实 JSON Schema 和说明，不调用模型。',{name:key},true,async args=>{const spec=service.tools(c)[String(args.name)];if(!spec||retiredModelTools.has(String(args.name)))throw new StudioError('TOOL_UNKNOWN','当前契约没有该工具。',404);const block=repo.get('stage_block',`${c.id}:${args.name}`);if(block){repo.put('stage_block',block.id,{...block.data,recovered:true},block.revision);const failure=repo.get('execution_failures',block.id);if(failure)repo.put('execution_failures',failure.id,{...failure.data,count:0},failure.revision);}return{name:args.name,description:spec.description,schema:z.toJSONSchema(spec.schema)};}),
  artifact_list:tool('分页列出当前任务的阶段成果、版本和落盘状态。',{offset:z.number().int().nonnegative().default(0)},true,async args=>service.stages.list(c.ownerType,c.ownerId,Number(args.offset))),
  artifact_read:tool('按行窗口读取已校验阶段文件；只读取当前任务登记产物。',{id:key,offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(200).default(100),query:z.string().max(300).optional(),characterOffset:z.number().int().nonnegative().default(0)},true,async args=>service.stages.read(String(args.id),c.ownerType,c.ownerId,Number(args.offset),Number(args.limit),args.query as string|undefined,Number(args.characterOffset))),
  artifact_diff:tool('比较同一阶段对象的两个不可变版本。',{from:key,to:key},true,async args=>service.stages.diff(String(args.from),String(args.to),c.ownerType,c.ownerId)),
  evidence_select:tool('从冻结原文段落登记连续逐字引文，返回可复用 evidenceId。',{...evidenceSchema.shape},false,async args=>{const ref=validateEvidence(repo,args);if(repo.isDeleted('document',ref.documentId))throw new StudioError('INVALID_EVIDENCE','资料已删除。',410);const id=digest({owner:c.ownerId,type:c.ownerType,ref});if(!repo.get('selected_evidence',id))repo.put('selected_evidence',id,{ownerType:c.ownerType,ownerId:c.ownerId,ref},0);return{evidenceId:id,ref,paragraph:repo.get<DocumentVersion>('document_version',`${ref.documentId}:${ref.documentVersion}`)!.data.paragraphs.find(p=>p.id===ref.paragraphId)};}),
  research_drafts:tool('读取本会话尚未验证的研究草稿及缺失字段；继续时使用返回的 draftId 和 revision 调用 research_create。草稿不是正式简报。',{offset:z.number().int().nonnegative().default(0)},true,async args=>{
   const page=repo.list<any>('research_brief_draft',{equals:{conversationId:c.id},offset:Number(args.offset),limit:10});
   return {...page,items:page.items.map(row=>{const parsed=briefInput.safeParse(row.data.brief);return {draftId:row.id,revision:row.revision,createdAt:row.createdAt,brief:row.data.brief,issues:parsed.success?[]:parsed.error.issues.map(issue=>({path:`brief.${issue.path.join('.')}`,code:issue.code,message:issue.message}))};})};
  }),
  research_create:tool('新建研究交接。可先提交部分 brief；不完整时保存未验证草稿并返回 draftId、revision 和缺失字段，不会创建正式简报或入池。补充时传 draftId、expectedDraftRevision 和变更字段；editorial 按字段合并，数组整体替换。完整后仍执行全部证据及业务校验，成功才创建正式简报。brief.status 为 accepted、needs_research 或 rejected；editorial 必须完整，引用可用 evidence_select 的 evidenceId。',{brief:briefInput.partial().extend({editorial:handoffInput.partial().optional()}),draftId:key.optional(),expectedDraftRevision:z.number().int().positive().optional(),idempotencyKey:key},false,async(args,signal)=>{
   const draftId=args.draftId as string|undefined;
   if(Boolean(draftId)!==Boolean(args.expectedDraftRevision))throw new StudioError('INVALID_TOOL_ARGUMENTS','续写草稿须同时提供 draftId 和 expectedDraftRevision。',422);
   const previous=draftId?repo.get<any>('research_brief_draft',draftId):undefined;
   if(draftId&&(!previous||previous.data.conversationId!==c.id))throw new StudioError('FORBIDDEN','草稿不存在或不属于当前会话。',403);
   if(previous&&previous.revision!==args.expectedDraftRevision)throw new StudioError('VERSION_CONFLICT',`草稿已更新，currentRevision=${previous.revision}。`,409);
   const change=args.brief as Record<string,any>, prior=previous?.data.brief??{};
   const brief={...prior,...change,...(change.editorial?{editorial:{...prior.editorial,...change.editorial}}:{})};
   const parsed=briefInput.safeParse(brief);
   if(!parsed.success){
    return repo.transaction(()=>repo.once(`${c.id}:research-draft`,String(args.idempotencyKey),digest(args),()=>{
     const id=draftId??crypto.randomUUID();
     const saved=repo.put('research_brief_draft',id,{ownerType:c.ownerType,ownerId:c.ownerId,conversationId:c.id,brief},previous?.revision??0);
     return {saved:false,draftId:id,revision:saved.revision,issues:parsed.error.issues.map(issue=>({path:`brief.${issue.path.join('.')}`,code:issue.code,message:issue.message})),nextAction:'仅补充或修正 issues 中的字段，传回 draftId 和 expectedDraftRevision；已保存字段无需重写。草稿尚未验证，不可用于入池或创作。'};
    }));
   }
   const result=await base.research_save.execute({brief:expandEvidence(repo,c,parsed.data),expectedRevision:0,idempotencyKey:args.idempotencyKey},signal);
   return result;
  }),
  research_patch:tool('局部修改当前任务自己的交接，省略字段保留、数组替换；必须明确 id/revision。',{id:key,expectedRevision:z.number().int().positive(),brief:briefInput.partial(),idempotencyKey:key},false,async(args,signal)=>{own(String(args.id));return base.research_save.execute({...args,brief:expandEvidence(repo,c,args.brief)},signal);}),
  media_prepare:tool('检查当前版本创作卡和所需规格，冻结全部媒体计划项；参考作品封面/插图/贴图传 referenceAssetIds；参考当前聊天上传图传 referenceImageIds（兼容 referenceImageId）；局部修改传 preserveLayout=true；头条封面会自动加入当前公众号封面为第一参考图，缺少时先完成并绑定 coverLandscape，再单独准备头条；跨比例适配不传 preserveLayout=true；不调用收费生成。',{images:z.array(z.object({id:key,prompt:z.string().min(10).max(32000),preset:z.enum(['cards','rich_article','cover_portrait','cover_landscape','cover_toutiao','cover_toutiao_list']),...imageReferenceShape}).strict()).max(20).default([]),sceneIds:z.array(key).max(12).default([])},false,async args=>{
   if(c.ownerType!=='project')throw new StudioError('PROJECT_REQUIRED','媒体仅用于作品。',422);
   const project=repo.get<StudioProject>('project',c.ownerId)!;const card=repo.get('creative_brief',c.ownerId);service.requireEditorial(c.ownerId);if(!card||card.data.stale||card.data.contentRevision!==project.revision)throw new StudioError('EDITORIAL_CARD_REQUIRED','先保存当前版本创作卡。',422);
    const images=args.images as any[],sceneIds=args.sceneIds as string[];if(new Set(images.map(i=>i.id)).size!==images.length||new Set(sceneIds).size!==sceneIds.length)throw new StudioError('INVALID_TOOL_ARGUMENTS','计划项 ID 不可重复。',422);
    if(images.some(i=>i.preset==='cover_landscape')&&images.some(i=>i.preset==='cover_toutiao'||i.preset==='cover_toutiao_list'))throw new StudioError('TOUTIAO_BASE_COVER_REQUIRED','先单独完成并绑定本轮公众号封面，再 media_prepare 头条封面，避免头条引用旧图。',422);
    for (const item of images) Object.assign(item, toutiaoCoverReferences(repo, c.ownerId, project.revision, item.preset, item));
   for (const item of images) item.referenceSources = (await resolveImageInputs(repo, service.artifacts, c, item)).map(image => image.source);
   if(images.some(item=>item.preset.startsWith('cover'))&&!service.requireEditorial(c.ownerId).surfacePromises.some(p=>p.surface==='cover'))throw new StudioError('TITLE_PROMISE_MISMATCH','先核对创作卡的封面承诺。',422);
   if(images.length){const visual=repo.get('visual_spec',c.ownerId);if(!visual||visual.data.stale||visual.data.contentRevision!==project.revision)throw new StudioError('VISUAL_SPEC_REQUIRED','先保存当前版本视觉规格。',422);}
   if(sceneIds.length){const script=repo.get('video_script',c.ownerId);if(!script||script.data.stale||script.data.contentRevision!==project.revision||sceneIds.some(id=>!(script.data.scenes as any[])?.some(s=>s.id===id)))throw new StudioError('NARRATION_NOT_SAVED','先保存当前版本口播和场景 ID。',422);}
   const value={ownerType:c.ownerType,ownerId:c.ownerId,revision:project.revision,snapshotHandle:handle(),images,sceneIds};const id=digest(value);if(!repo.get('media_plan',id))repo.put('media_plan',id,value,0);return{planId:id,...value};
  }),
  image_reuse:tool('复用本作品已生成的旧版本图片，不调用生图服务。先用 asset_list scope=history 和 asset_read 核对图片；reason须具体说明与当前正文及视觉规格相符。生成新的版本引用，保留原素材历史，不表示媒体审校通过。',{assetId:key,expectedRevision:z.number().int().positive(),reason:z.string().trim().min(10).max(2000),idempotencyKey:key},false,async args=>service.reuseProjectImage(c.ownerId,String(args.assetId),Number(args.expectedRevision),String(args.reason),String(args.idempotencyKey))),
  image_submit:tool('提交已冻结媒体计划项；宿主推导角色和尺寸，重复调用复用原操作。',{planId:key,itemId:key},false,async(args,signal)=>{const plan=checkPlan(String(args.planId));const item=plan.images.find((i:any)=>i.id===args.itemId);if(!item)throw new StudioError('MEDIA_PLAN_ITEM','计划没有该图片。',422);const effective = toutiaoCoverReferences(repo, c.ownerId, plan.revision, item.preset, item); if(digest(effective.referenceAssetIds ?? [])!==digest(item.referenceAssetIds ?? []))throw new StudioError('IMAGE_REFERENCE_CHANGED','公众号封面已变化，请重新 media_prepare 头条封面。',409); const sources = (await resolveImageInputs(repo, service.artifacts, c, item)).map(image=>image.source); if(item.referenceSources && digest(sources)!==digest(item.referenceSources))throw new StudioError('IMAGE_REFERENCE_CHANGED','参考图已变化，请重新制定计划。',409);return base.image_generate_submit.execute({prompt:item.prompt,role:item.preset.startsWith('cover')?'cover':'illustration',format:item.preset,...(item.referenceImageId?{referenceImageId:item.referenceImageId}:{}),...(item.referenceAssetIds?{referenceAssetIds:item.referenceAssetIds}:{}),...(item.referenceImageIds?{referenceImageIds:item.referenceImageIds}:{}),...(item.preserveLayout?{preserveLayout:true}:{}),size:['cover_landscape','cover_toutiao','cover_toutiao_list'].includes(item.preset)?'1536x1024':item.preset==='rich_article'?'1536x1024':'1024x1536',expectedRevision:plan.revision,idempotencyKey:`${args.planId}:${args.itemId}`},signal);}),
  voice_submit:tool('按冻结计划场景提交语音；口播从已保存脚本读取，不重复抄写。',{planId:key,sceneId:key,voice:key.default('longxiaoxia_v3.1'),rate:z.number().min(.5).max(2).default(1)},false,async(args,signal)=>{const plan=checkPlan(String(args.planId));if(!plan.sceneIds.includes(args.sceneId))throw new StudioError('MEDIA_PLAN_ITEM','计划没有该语音场景。',422);const scene=(repo.get('video_script',c.ownerId)!.data.scenes as any[]).find(s=>s.id===args.sceneId);return base.voice_generate_submit.execute({sceneId:args.sceneId,narration:scene.narration,voice:args.voice,rate:args.rate,expectedRevision:plan.revision,idempotencyKey:digest(args),reuseOnly:false},signal);}),
 };
 return tools;
}
