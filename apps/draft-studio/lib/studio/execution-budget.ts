import {digest} from './domain';
import { StudioRepository, StudioError, type Conversation } from './repository';
export const efficiencyInstructions = '执行以约10分钟完成为目标，最多30分钟。先读取当前成品、证据摘要与已有素材，列出最短交付路径；只为事实缺口补研。已有技能本轮只加载一次。正文/口播审校稳定后再制作媒体；修改一幕只重做该幕。scene_save保存代码后video_render_submit省略sceneCode，直接使用已保存代码。工具先批量完成互不依赖的操作：按当前阶段实际加载技能，独立证据阅读、同一稳定脚本的各幕语音可同时提交；有依赖的保存/审校顺序执行，避免每次操作前后都project_read。后台Job未完成时job_wait一次让出执行，等待自动通知，不反复轮询。工作已获授权，选择普通风格、默认音色、画面实现或继续修复都由你决定，不能提问用户等确认。只有缺少主题或用户要求互相冲突无法合理决定时才问，明确说明阻塞。工具报错先读参数规范与权威版本，同一错误最多修正两次；依赖或能力不支持则说明阻塞并收尾，不循环试探。首次正文直接满足用户篇幅，汉字数与token数不同，短文只保留一个中心判断和必需证据，不把简报全部展开。超长先用article_patch的deleteParagraphs删除非必要整段，edits留空，长度约束优先于罗列所有论据。局部修复优先用article_patch的replaceParagraphs按段号改整段，一次修复报告全部具体问题；find匹配失败后不要反复猜原句。不要全文重写来试字数。若超字数，删除完整非必要段落并保留合理余量；不要逐次只删几个字。不要为可选风格偏好重复改写。所有未通过的检查保留未通过；不得用时限为由降低事实与交付门槛。';
export const executionTiming = { targetMs: 10 * 60_000, softMs: 8 * 60_000, hardMs: 30 * 60_000 };
export type ExecutionBudget = { policy?: 'time-first-v2'; startedAt: string; softDeadline: string; deadline: string; status: 'active'|'settled'; mediaContinuation?: boolean; reason?: string; noticeAt?: string; requests: number; inputTokens: number; outputTokens: number; reservedTokens: number; /** Historical fields only; never used as execution limits. */ maxRequests?: number; maxTokens?: number };
/** Time controls admission; usage is telemetry, never a cumulative quota.
 * Restart and job notifications retain the original admission timestamp. */
export function toolDependencyFingerprint(repo:StudioRepository,c:Conversation){
  const rows=repo.db.prepare("SELECT kind,id,revision FROM studio_records WHERE kind IN ('project','research','brief','creative_brief','visual_spec','video_script','scene','media_plan','selected_evidence') AND (id=? OR json_extract(data,'$.ownerId')=?) ORDER BY kind,id").all(c.ownerId,c.ownerId);
  const owner=repo.get(c.ownerType,c.ownerId),briefId=owner?.data.briefId;
  return digest({rows,sourceBrief:typeof briefId==='string'?repo.get('brief',briefId)?.revision:null});
}
export class StudioExecutionBudget {
  constructor(readonly repo: StudioRepository) {}
  /** Only durable admission of a new human message may renew an active round. */
  restart(c: Conversation) {
    const old=this.repo.get<ExecutionBudget>('execution_budget',c.id);
    const previousStart=old?Date.parse(old.data.startedAt):0;
    const now=Math.max(Date.now(),Number.isFinite(previousStart)?previousStart+1:0);
    this.settle(c,'new_user_round');
    return this.start(c,now);
  }
  start(c: Conversation, now = Date.now()) {
    const old=this.repo.get<ExecutionBudget>('execution_budget',c.id);
    if(old?.data.status==='active') { this.status(c); return this.repo.get<ExecutionBudget>('execution_budget',c.id)!; }
    return this.repo.put<ExecutionBudget>('execution_budget',c.id,{policy:'time-first-v2',startedAt:new Date(now).toISOString(),softDeadline:new Date(now+executionTiming.softMs).toISOString(),deadline:new Date(now+executionTiming.hardMs).toISOString(),status:'active',requests:0,inputTokens:0,outputTokens:0,reservedTokens:0},old?.revision??0);
  }
  status(c: Conversation) {
    const entry=this.repo.get<ExecutionBudget>('execution_budget',c.id);
    if(entry?.data.status==='active'&&!entry.data.policy){
      const {maxRequests:_requests,maxTokens:_tokens,...prior}=entry.data,start=Date.parse(prior.startedAt);
      // Adopt the new policy without resetting consumed time, usage or a stop.
      return this.repo.put<ExecutionBudget>('execution_budget',c.id,{...prior,policy:'time-first-v2',softDeadline:new Date(start+executionTiming.softMs).toISOString(),deadline:new Date(start+executionTiming.hardMs).toISOString()},entry.revision).data;
    }
    return entry?.data;
  }
  guidance(c: Conversation) {
    const b=this.status(c); if(!b)return '';
    const now=Date.now();
    return `执行目标：尽量10分钟内完成用户要求的全部成果，30分钟为硬时限。累计 token 和调用次数仅统计，不作为停止阈值。${now>=Date.parse(b.softDeadline)?'现在进入交付收尾：不扩大任务范围，优先完成当前任务的审校、针对性修复和本地交付；必须补齐的事实缺口仍可联网核实。未完成必需项就继续处理，不能为了10分钟目标提前宣布成功或放弃。研究完成后research_finish。':'按最短完整交付路径执行，尽快形成首个可审校成果，再完成所需修复和用户指定的其余输出。独立操作批量并行，复用证据和稳定素材，不遍历无关信源。'}质量与实际成果决定完成，不用取消、保留草稿或耗尽时间冒充成功。`;
  }
  settle(c: Conversation,reason:string) { const old=this.repo.get<ExecutionBudget>('execution_budget',c.id);if(old?.data.status==='active') this.repo.put('execution_budget',c.id,{...old.data,status:'settled',reason},old.revision); }
  reserve(c: Conversation,inputEstimate:number,outputCap:number) {
    this.status(c);
    const result=this.repo.transaction(()=>{
      const entry=this.repo.get<ExecutionBudget>('execution_budget',c.id);if(!entry) return undefined;
      const b=entry.data,charge=inputEstimate+outputCap;
      if(b.status!=='active'||b.reason||Date.now()>=Date.parse(b.deadline)) {
        if(b.status==='active'&&!b.reason)this.repo.put('execution_budget',c.id,{...b,reason:'time_limit'},entry.revision);
        return {rejected:true as const};
      }
      this.repo.put('execution_budget',c.id,{...b,requests:b.requests+1,reservedTokens:b.reservedTokens+charge},entry.revision);
      return {charge,entryId:c.id,startedAt:b.startedAt};
    });
    if(result&&'rejected'in result)throw new StudioError('EXECUTION_BUDGET_LIMIT',this.stopMessage(c),409);
    return result;
  }
  record(c:Conversation,reservation:{charge:number;startedAt:string}|undefined,usage?:{inputTokens:number;outputTokens:number;cacheReadTokens?:number;cacheWriteTokens?:number}) {
    const old=this.repo.get<ExecutionBudget>('execution_budget',c.id);if(!old||!reservation||old.data.startedAt!==reservation.startedAt)return;
    const actual=usage ? usage.inputTokens+usage.outputTokens+(usage.cacheReadTokens??0)+(usage.cacheWriteTokens??0):reservation.charge;
    this.repo.put('execution_budget',c.id,{...old.data,reservedTokens:old.data.reservedTokens-reservation.charge+actual,inputTokens:old.data.inputTokens+(usage?.inputTokens??0)+(usage?.cacheReadTokens??0)+(usage?.cacheWriteTokens??0),outputTokens:old.data.outputTokens+(usage?.outputTokens??0)},old.revision);
  }
  stopMessage(c: Conversation) {
    const b = this.status(c);
    if (b?.reason === 'tool_loop') return '同一工具在三轮模型决策中重复失败，已停止无效重试；具体工具错误和已完成结果保留。';
    if (b?.reason === 'time_limit' || b && Date.now() >= Date.parse(b.deadline)) return '本轮已达到30分钟执行时限，已完成结果保留，未通过的检查不放行。';
    return '本轮已停止，已完成结果保留；可在原会话继续任务。';
  }
  failure(c:Conversation,name:string,value:unknown,isError:boolean,batch?:string,inputFingerprint?:string) {
    const isMcp=name.startsWith('mcp__draft_studio__');name=name.replace(/^mcp__draft_studio__/,'');
    const run=this.status(c);if(!run||run.status!=='active')return;
    if(/web_search|web_read|job_read|job_wait/.test(name))return;
    const id=`${c.id}:${name}`,old=this.repo.get<{start:string;signature:string;count:number;batch?:string;dependencyHash?:string;inputFingerprint?:string}>('execution_failures',id);
    const raw=JSON.stringify(value)??'',signature=raw.match(/(?:Error: )?([A-Z][A-Z_]{3,}):/)?.[1]??raw.match(/\\?"code\\?"\s*:\s*\\?"([A-Z_]+)\\?"/)?.[1]??raw.slice(0,600);
    // Sibling calls were chosen before the model saw any error. They are one
    // failed attempt, not separate repair decisions. Gate errors are fallout,
    // never the root cause and must not overwrite its diagnostic.
    if (run.reason || ['EXECUTION_BUDGET_LIMIT','QUALITY_CYCLE_STOPPED','QUALITY_REPAIR_LIMIT','STAGE_NO_PROGRESS'].includes(signature)) return;
    if (batch && old?.data.start === run.startedAt && old.data.batch === batch && old.data.count > 0) return;
    // Changed arguments alone do not establish progress; local stage fencing
    // leaves independent tools available. Native tool loops retain a final stop.
    const dependencyHash=toolDependencyFingerprint(this.repo,c);
    const repeated = old?.data.start===run.startedAt && old.data.signature===signature && old.data.dependencyHash===dependencyHash;
    const count=isError?(repeated?old!.data.count+1:1):0;
    this.repo.put('execution_failures',id,{start:run.startedAt,signature,count,dependencyHash,...(batch?{batch}:{}),...(inputFingerprint?{inputFingerprint}:{})},old?.revision??0);
    if(count>=3&&!isMcp&&old?.data.inputFingerprint===inputFingerprint){const budget=this.repo.get<ExecutionBudget>('execution_budget',c.id)!;this.repo.put('execution_budget',c.id,{...budget.data,reason:'tool_loop'},budget.revision);}
    if(count>=2){const blockedId=`${c.id}:${name}`,blocked=this.repo.get('stage_block',blockedId);this.repo.put('stage_block',blockedId,{start:run.startedAt,tool:name,signature,dependencyHash,ownerRevision:this.repo.get(c.ownerType,c.ownerId)?.revision,reason:'同阶段同根因连续两轮无进展；修复前置或读取契约后再试，其他工作可继续。'},blocked?.revision??0);}
  }
}
