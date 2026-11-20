import type {TaskPrompt} from './task-prompt';
import { editorialInstructions } from "./editorial-contract";
import { editorialQualityInstructions } from "./editorial-quality";
import { z } from "zod";
import { StudioRepository, StudioError, type Conversation } from "./repository";
import { digest, topicGate, type ResearchBrief, type EvidenceRef, type DocumentVersion } from "./domain";
import type { StudioRuntime } from "./runtime";
import type { JobContext } from "./jobs";
import { topicReviewSkills } from "./review-skills";

export type TopicReviewInput = { briefId: string; briefRevision: number; writerSessionId: string; operationId: string; ownerId: string };
export const topicReviewDecisionSchema = z.object({ decision: z.enum(["accepted", "needs_research", "rejected"]), explanationBenefit: z.boolean(), readerRelevance: z.boolean(), evidenceSupportsThesis: z.boolean(), causalityBounded: z.boolean(), titles: z.array(z.object({ accurate: z.boolean(), reason: z.string().min(5) })).length(3), reasons: z.array(z.string().min(5)).min(1), improvements: z.array(z.string()) }).strict();
export type TopicReview = z.infer<typeof topicReviewDecisionSchema> & { briefId: string; briefRevision: number; briefHash: string; ownerId: string; writerSessionId: string; reviewerSessionId: string; skillLoads: { name: string; hash: string }[]; accepted: boolean; modelDecision?: z.infer<typeof topicReviewDecisionSchema>["decision"]; deterministicGate?: ReturnType<typeof topicGate> };

/** Keep the model's opinion, but report one effective decision to the writer.
 * A successful review job is not an accepted topic when a hard gate failed. */
export function resolveTopicReview(result: z.infer<typeof topicReviewDecisionSchema>, gate: ReturnType<typeof topicGate>) {
  const accepted = gate.accepted && result.decision === "accepted" && result.explanationBenefit && result.readerRelevance && result.evidenceSupportsThesis && result.causalityBounded && result.titles.every(title => title.accurate);
  const issues = [...gate.issues, ...(!gate.accepted && !gate.issues.length ? ["简报尚未标记为可入池候选。"] : []), ...(!result.explanationBenefit ? ["选题尚无明确解释收益。"] : []), ...(!result.readerRelevance ? ["普通人相关性尚未成立。"] : []), ...(!result.evidenceSupportsThesis ? ["原文证据尚不足以支持论点。"] : []), ...(!result.causalityBounded ? ["因果边界尚未守住。"] : []), ...(!result.titles.every(title => title.accurate) ? ["仍有标题未通过准确性核验。"] : [])];
  return { ...result, modelDecision: result.decision, decision: accepted ? "accepted" as const : result.decision === "rejected" ? "rejected" as const : "needs_research" as const, accepted, deterministicGate: gate, reasons: [...new Set([...result.reasons, ...issues])], improvements: [...new Set([...result.improvements, ...issues])] };
}

/** Deterministic evidence validation cannot judge a story's value to readers.
 * A separate native Harness session performs that judgment against originals. */
export async function reviewResearch(input: TopicReviewInput, context: JobContext, dependencies: {
  repo: StudioRepository; runtime: () => Promise<StudioRuntime>; bind: (conversation: Conversation) => Promise<void>;
}) {
  const deadline = AbortSignal.timeout(4 * 60_000);
  context = { ...context, signal: AbortSignal.any([context.signal, deadline]) };
  const { repo } = dependencies, previous = repo.get<TopicReview>("topic_review", input.operationId);
  if (previous) return previous;
  const brief = repo.version<ResearchBrief & { ownerId: string }>("brief", input.briefId, input.briefRevision);
  if (!brief || brief.data.ownerId !== input.ownerId) throw new StudioError("RESEARCH_REVIEW_INPUT", "研究简报版本或归属无效。", 422);
  const gate = topicGate(repo, brief.data);
  const locate = (ref: EvidenceRef) => {
    const doc = repo.get<DocumentVersion>("document_version", `${ref.documentId}:${ref.documentVersion}`)!.data;
    return { ...ref, publisher: doc.publisher, title: doc.title, url: doc.url, independenceKey: doc.independenceKey, paragraph: doc.paragraphs.find(paragraph => paragraph.id === ref.paragraphId)?.text };
  };
  const conversation = repo.conversation("research", `review:research:${input.operationId}`), runtime = await dependencies.runtime();
  await dependencies.bind(conversation);
  if(!repo.get('review_input',conversation.id))repo.put('review_input',conversation.id,{briefId:brief.id,revision:brief.revision,ownerType:'research',ownerId:input.ownerId,inputHash:digest(brief.data),evidenceRefs:[...brief.data.supports,...brief.data.refutes],plan:{mode:'full',limits:{maxTokens:12000,timeoutMs:240000}}},0);
  const modelContext=`冻结输入：${JSON.stringify({brief,deterministicGate:gate,supports:brief.data.supports.map(locate),refutes:brief.data.refutes.map(locate)})}`;
  const frozen=repo.get('review_input',conversation.id)!;if(!frozen.data.modelContext)repo.put('review_input',frozen.id,{...frozen.data,modelContext},frozen.revision);
  const cancel = () => { void runtime.cancel(conversation).catch(() => undefined); }; context.signal.addEventListener("abort", cancel, { once: true });
  try {
    context.signal.throwIfAborted();
    const reviewTask:TaskPrompt = { kind: "research-review", version: 1, instructions: editorialInstructions + editorialQualityInstructions + `实际加载 draft-studio-editorial-v2。核对交接中的事实、推断、模拟和亲历归属，横纵比较按研究问题是否需要判断，不能强制空泛填表。你是独立选题审校员，不是研究作者。先用原生 skill 工具实际加载 draft-studio-editorial-v2、draft-studio-research、draft-studio-editorial、draft-studio-quality、grill-with-docs、grilling、domain-modeling、humanizer-zh。技能加载互不依赖，一次并列调用，不逐个模型往返。自行质询，不向人提问或等待确认。仅据冻结简报及原句判断。可 evidence_read 读取冻结段落，不够上下文时不得断言原文没有。阶段完成可 review_checkpoint_save 保存发现及未完成项，不代表通过。普通人读后应能理解一个现实处境、机制或选择；参数罗列、发布摘要、牵强共现、制造焦虑、没有解释收益和证据外推必须拒绝或补研，不能只凭字数或文采通过。核对三个标题是否准确、归属和时间边界有无夸大。official_announcement只审当前官方公开案例，官方自述须明确归属，不要求第二来源证明官方说过什么。未比较替代方案、未独立复现且没有对此作结论时属于bounds，不要求为此新增gaps；若当前论点确有外推则必须收窄或补证。refutes可为空，禁止为填反证栏强加无关研究。改进仅列阻塞当前论点或标题通过的具体问题，可选延伸不作为修复要求。最后调用 topic_review_result_submit 原生工具提交结构化结论，不要用自由文本 JSON 代替工具。结构说明：{"decision":"accepted|needs_research|rejected","explanationBenefit":true,"readerRelevance":true,"evidenceSupportsThesis":true,"causalityBounded":true,"titles":[{"accurate":true,"reason":"具体理由至少五字"},{"accurate":true,"reason":"具体理由至少五字"},{"accurate":true,"reason":"具体理由至少五字"}],"reasons":["具体判断理由"],"improvements":[]}。`, context: modelContext };
    await runtime.prompt(conversation, "请独立审校这份研究简报、证据与选题标题。", undefined, "chat", undefined, reviewTask);
    const handle = await runtime.get(conversation); await handle.agent.whenIdle(); context.signal.throwIfAborted(); await runtime.ctx.sessions.flush(handle.agent.session);
    const events = []; let cursor = 0;
    while (true) { const page = repo.events(conversation.id, cursor, 500); if (!page.length) break; events.push(...page); cursor = page.at(-1)!.seq; }
    const messages = events.filter(event => event.kind === "harness.event").map(event => event.data as { type: string; data: { message?: { content: { type: string; text?: string }[] } } });
    const text = messages.filter(event => event.type === "assistant/message").at(-1)?.data.message?.content.filter(block => block.type === "text").map(block => block.text).join("\n") ?? "";
    repo.append(conversation.id, "review.output", { text, briefId: brief.id, briefRevision: brief.revision });
    if(!repo.get('topic_review_submission',conversation.id)&&!repo.get('review_stop',conversation.id)){
      repo.append(conversation.id,'review.protocol_repair',{attempt:1,reason:'missing_submission'});
      await runtime.prompt(conversation,'已有检查保留，只调用 topic_review_result_submit 补交结构化结论；未完成时 needs_research 并解释剩余范围，不重载技能或扩研。',undefined,'chat',undefined,reviewTask);
      await handle.agent.whenIdle();context.signal.throwIfAborted();await runtime.ctx.sessions.flush(handle.agent.session);
      while(true){const page=repo.events(conversation.id,cursor,500);if(!page.length)break;events.push(...page);cursor=page.at(-1)!.seq;}
    }
    let decoded: unknown = repo.get("topic_review_submission", conversation.id)?.data;
    if(!decoded)throw new StudioError("REVIEW_RESPONSE_INVALID","选题审校没有调用结构化工具提交，原回答已保存，未放行。",422);
    const parsed = topicReviewDecisionSchema.safeParse(decoded);
    if (!parsed.success) throw new StudioError("REVIEW_RESPONSE_INVALID", "选题审校结构无效，原回答已保存，未放行。", 422, parsed.error.issues.map(issue => ({ path: issue.path.join(".") || "$", code: issue.code, message: issue.message })));
    const result = parsed.data;
    const loads = events.filter(event => event.kind === "skill.loaded").map(event => { const data = event.data as { value: { name: string; content: string } }; return { name: data.value.name, hash: digest(data.value.content) }; });
    for (const required of topicReviewSkills) if (!loads.some(load => load.name === required)) throw new StudioError("SKILL_NOT_LOADED", `选题独立审校没有实际加载 ${required}。`, 422);
    return repo.put<TopicReview>("topic_review", input.operationId, { ...resolveTopicReview(result, gate), briefId: brief.id, briefRevision: brief.revision, briefHash: digest(brief.data), ownerId: input.ownerId, writerSessionId: input.writerSessionId, reviewerSessionId: conversation.sessionId, skillLoads: loads }, 0);
  } catch (error) {
    if(!repo.get('topic_review_incomplete',input.operationId))repo.put('topic_review_incomplete',input.operationId,{ownerType:'research',ownerId:input.ownerId,briefId:brief.id,briefRevision:brief.revision,status:'incomplete',checkpoint:repo.get('review_checkpoint',conversation.id)?.data,reason:deadline.aborted?'stage_timeout':context.signal.aborted?'cancelled':repo.get('review_stop',conversation.id)?.data.reason??'protocol_failure'},0);
    if (deadline.aborted) throw new StudioError("RESEARCH_REVIEW_TIMEOUT", "独立审校达到4分钟时限，原始记录已保留，没有自动通过。请收敛简报和证据后再审，不重复原样提交。", 408);
    throw error;
  } finally { context.signal.removeEventListener("abort", cancel); await runtime.release(conversation); }
}
