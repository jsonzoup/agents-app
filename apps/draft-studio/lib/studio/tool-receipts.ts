/** Writes acknowledge authority, not another copy of the material just sent.
 * Full versions stay in the repository and explicit read tools. */
export function modelToolResult(name:string,value:unknown):unknown {
 if(!value||typeof value!=='object'||Array.isArray(value))return value;
 const result=value as Record<string,any>;
 if(name==='research_create' && result.saved===false) return result;
 if(['document_read','web_read','document_archive'].includes(name)&&Array.isArray(result.data?.paragraphs)){
  const {text:_text,...data}=result.data;
  return {...result,data};
 }
 if(['source_discover','source_candidates'].includes(name)&&Array.isArray(result.items)){
  const items=result.items.slice(0,8).map((item:any)=>({id:item.id,revision:item.revision,data:{sourceId:item.data.sourceId,title:item.data.title,url:item.data.url,status:item.data.status}}));
  return {...result,items,returned:items.length,guidance:'这些是发现线索，不是原文证据。优先阅读最相关的2—3篇；更多候选用source_candidates分页读取，offset按已返回数量推进。'};
 }
 if(result.data?.kind&&result.data?.state&&result.data?.ownerId){
  const {input:_input,config:_config,checkpoint,...data}=result.data;
  return {...result,data:{...data,checkpoint:checkpoint?{available:true}:undefined}};
 }
 if(['research_save','research_create','research_patch','research_question_save'].includes(name)&&typeof result.revision==='number'){
  return {id:result.id,revision:result.revision,saved:true,status:result.data?.status,evidenceHash:result.data?.evidenceHash,questionId:result.data?.questionId,deterministicGate:result.deterministicGate,guidance:name!=='research_question_save'?'简报及原句已保存；先检查deterministicGate的具体问题，修复后用此id/revision提交独立审校。bounds是排除范围，gaps是当前论点必需但缺失的证据，不可混淆或隐瞒。不要重新回读全部搜索日志。需要修改时research_brief_read读取。':'问题已保存；未形成结论不必重写，继续验证假设。'};
 }
 if(['article_save','article_patch','creative_brief_save','visual_spec_save','video_script_save','scene_save','research_brief_save','composition_save','delivery_save'].includes(name)&&typeof result.revision==='number'){
  const d=result.data??{};
  return {id:result.id,revision:result.revision,updatedAt:result.updatedAt,saved:true,title:d.title,status:d.status,contentRevision:d.contentRevision,contentHash:d.contentHash,evidenceHash:d.evidenceHash,stale:d.stale,assets:d.assets,missingOutputs:d.missingOutputs,intentId:d.intentId,measurements:result.measurements,paragraphIndex:result.paragraphIndex,...(['article_save','article_patch'].includes(name)?{downstream:'正文或标题变更会使旧视觉规格、视频脚本、场景与素材失效。先完成审校修复，再用对应 save 工具按最新作品版本核对更新所需规格，之后提交图片/语音/视频；不要在审校修复前批量生成媒体。'}:{}),...(result.measurements?.lengthFits===false?{nextAction:'正文超出明确篇幅。用article_patch一次删除非必要整段；不能连续保存仍超长的全文。',paragraphs:String(d.body??'').split(/\n\s*\n/).map((text,index)=>({index:index+1,characters:Array.from(text.replace(/\s/g,'')).length,opening:text.slice(0,45)}))}:{}),guidance:name==='delivery_save'?'本版已保存。missingOutputs列出仍缺内容；全部完成后结束当前目标，不为可选措辞改正文而作废媒体。审校状态按实际报告保留。':'内容已持久保存；不要为复述结果再次读取或保存。未改数据保留当前版本。长度合格就提交审校，不为可选措辞反复重写。'};
 }
 return value;
}
