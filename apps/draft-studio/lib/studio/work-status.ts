import { StudioRepository, type OwnerType, type Conversation } from "./repository";
import { digest } from "./domain";

export type WorkReport = { ownerType: OwnerType; ownerId: string; conversationId: string; startedAt: string; status: "completed" | "incomplete"; summary: string; reason?: string; remaining: string[] };

/** Explain the current saved state without treating a draft as failed prose. */
export function projectDeliveryBlocker(repo: StudioRepository, projectId: string) {
  const project=repo.get('project',projectId),card=repo.get('creative_brief',projectId);
  if(!project)return '作品已删除，无法继续本期。';
  const report=repo.list('quality_report',{equals:{projectId},limit:1}).items[0];
  if(!report)return '尚未完成文本审校，请在本期作品中继续审校和交付。';
  if(report.data.contentRevision!==project.revision||report.data.contentHash!==project.data.contentHash||report.data.evidenceHash!==project.data.evidenceHash||report.data.stale)return '正文或证据更新后尚未重新完成审校，请在本期作品中继续。';
  if(!card||card.data.stale||report.data.editorialCardHash!==digest(card.data))return '创作卡在审校后发生变化，原报告已过期；需重新审校并保存通过交付。';
  if(report.data.status==='passed')return '文本审校已通过，但尚未保存当前版本的通过交付；请继续完成交付。';
  if(report.data.status==='incomplete')return '独立审校未完成有效检查，请查看审校任务原因并继续；不代表正文不合格。';
  const issues=report.data.issues as {message?:string;description?:string}[]|undefined;
  const issue=issues?.[0]?.message||issues?.[0]?.description;
  return `当前文本审校未通过${issue?`：${issue.slice(0,200)}`:'；具体问题见审校报告'}。`;
}

function executionFailure(repo:StudioRepository, conversationId:string, startedAt:string) {
  const row=repo.db.prepare("SELECT data FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND created_at>=? AND json_extract(data,'$.type')='turn/end' ORDER BY seq DESC LIMIT 1").get(conversationId,startedAt) as {data:string}|undefined;
  if(!row)return;
  const failure=JSON.parse(row.data).data?.reason?.error;
  // Only mapped provider failures are user-facing; never expose raw requests.
  return ({RATE_LIMIT:'文本模型请求受限（HTTP 429），已保留本轮成果和原会话；系统会按服务商等待时间有限重试，若仍受限可稍后点击“继续本期”，不会重复已完成步骤。',TIMEOUT:'文本模型响应超时，已保留结果；请继续本期。',TRANSPORT:'文本模型连接中断，已保留结果；请继续本期。',AUTH:'文本模型认证失败，请检查服务配置后继续本期。',SERVER:'文本模型服务暂时异常，已保留结果；请稍后继续本期。'} as Record<string,string>)[failure?.code];
}

/** Called only at a verified delivery boundary, before the native loop stops.
 * Derive the outcome from the edition; never infer approval from model prose. */
export function reportCommittedDelivery(repo: StudioRepository, conversation: Conversation) {
  return repo.transaction(() => {
    const budget=repo.get<{startedAt:string}>('execution_budget',conversation.id);
    if(!budget||conversation.ownerType!=='project')return;
    const id=`${conversation.id}:${budget.data.startedAt}`;
    if(repo.get('work_report',id))return;
    const project=repo.get('project',conversation.ownerId);
    const edition=repo.list('delivery',{equals:{projectId:conversation.ownerId},limit:1}).items[0];
    const intent=repo.db.prepare("SELECT id FROM studio_records WHERE kind='intent' AND json_extract(data,'$.conversation.id')=? AND json_extract(data,'$.source')='user' ORDER BY created_at DESC,id DESC LIMIT 1").get(conversation.id) as {id:string}|undefined;
    if(!project||!edition||edition.data.intentId!==intent?.id||edition.createdAt<budget.data.startedAt||edition.data.contentRevision!==project.revision||edition.data.contentHash!==project.data.contentHash||!Array.isArray(edition.data.missingOutputs)||edition.data.missingOutputs.length)return;
    const approved=edition.data.status==='delivered'&&edition.data.coverage&&typeof edition.data.coverage==='object'&&(edition.data.coverage as {text?:boolean}).text===true;
    const reason=projectDeliveryBlocker(repo,conversation.ownerId);
    return repo.put<WorkReport>('work_report',id,{ownerType:'project',ownerId:conversation.ownerId,conversationId:conversation.id,startedAt:budget.data.startedAt,status:approved?'completed':'incomplete',summary:approved?'当前版本已保存交付，文本审校通过；媒体检查范围以交付清单为准。':'已保存本轮可用初版，未将文本审校未通过标记为完成。',...(approved?{}:{reason}),remaining:approved?[]:['处理当前文本审校未通过的问题']},0);
  });
}
/** Execution state takes precedence over self-reported outcomes. An old report
 * cannot describe a later admission, and missing reports never imply success. */
export function workStatus(repo: StudioRepository, ownerType: OwnerType, ownerId: string) {
  const execution = repo.executionStatus(ownerType, ownerId);
  const chats = repo.conversations(ownerType, ownerId);
  const budgets = chats.flatMap(chat => { const value = repo.get<{startedAt:string;status:string;reason?:string}>("execution_budget", chat.id)?.data; return value ? [{chat, value}] : []; }).sort((a,b) => b.value.startedAt.localeCompare(a.value.startedAt));
  const latest = budgets[0];
  const report = latest && repo.get<WorkReport>("work_report", `${latest.chat.id}:${latest.value.startedAt}`)?.data;
  if (execution !== "idle") return { state: execution, label: ({queued:"排队中",running:"进行中",waiting:"等待中",unknown:"状态待确认"} as Record<string,string>)[execution], report: report ?? null };
  if (latest?.value.reason && !["finished", "delivered"].includes(latest.value.reason)) return { state:"incomplete", label:"未完成", reason: (latest.value.reason==='execution_error'&&executionFailure(repo,latest.chat.id,latest.value.startedAt)) || report?.reason || ({time_limit:"达到本轮时间限制",execution_error:"执行发生错误",tool_loop:"工具反复失败，已停止重试",quality_limit:"第二轮审校未达标，已停止本次生成"} as Record<string,string>)[latest.value.reason] || `执行停止：${latest.value.reason}`, report: report ?? null };
  if (report) return { state:report.status, label:report.status === "completed" ? "已报告完成" : "未完成", reason:report.reason, report };
  const owner = repo.get<any>(ownerType, ownerId);
  if (ownerType === "research" && owner?.data.finishedAt) {
    const done=owner.data.status === "completed";
    return { state:done ? "completed" : "incomplete", label:done ? "已结束" : "未完成", reason:done ? undefined : String(owner.data.summary || owner.data.stopReason || "未记录具体原因"), report:null };
  }
  return { state:"unreported", label:"完成情况未报告", report:null };
}
