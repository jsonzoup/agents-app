import { z } from 'zod';
import { StudioError } from './repository';
import { editorialScoreSchema, weightedScore } from './editorial-score';

export const repairPlanSchema = z.array(z.object({
  dimension: z.enum(['value', 'depth', 'clarity', 'engagement', 'reliability']),
  quote: z.string().trim().min(1).max(1500),
  reason: z.string().trim().min(5).max(1500),
  action: z.string().trim().min(5).max(1500),
  acceptance: z.string().trim().min(5).max(1500),
}).strict()).max(5);

export const reviewFeedbackInstructions = '未通过必须给写作者可执行的反馈。issues保留必须修复的事实、误导和用户要求；评分不足90时，用repairPlan列出1—3项最重要的质量提升，每项包含dimension、作品连续原句quote、具体不足reason、修改行动action及可核对的验收条件acceptance。不要把“无需改进”“可选增益”当作拒绝通过的理由；若无实质不足，应让评分与判断一致，不为凑分虚构问题。priorReviews含上轮评分、改进建议、repairPlan及中断检查点：复审先核对这些重点是否落实，已解决的不换标准再次否决；旧意见不是事实，发现旧意见错误须说明依据。写作者修改前先读取报告，集中处理issues和repairPlan；评分建议不授权新增无依据事实。服务故障与内容缺陷分开，不为重置审校而改正文。';

const vague = /无需改进|无须改进|不需(?:要)?改进|无需修改|无须修改|可选|非必须|非必需|不构成必须/;
export function validateReviewFeedback(value: {status: string; issues: unknown[]; scores: z.infer<typeof editorialScoreSchema>; repairPlan?: z.infer<typeof repairPlanSchema>}) {
  if (value.status === 'incomplete') return;
  const actionable = value.repairPlan?.some(item => !vague.test(item.action) && !vague.test(item.acceptance));
  if ((weightedScore(value.scores) < 90 || !value.issues.length && value.status === 'failed') && !actionable)
    throw new StudioError('REVIEW_FEEDBACK_INCOMPLETE', '未通过却没有具体修改要求：请补交 repairPlan，逐项给出作品原句、真实不足、修改行动和验收条件；不能只给低分及“无需改进/可选建议”。不要重审全文或虚构问题。', 422);
}

/** Bounded feedback survives writer compaction and is also frozen for re-review.
 * Checkpoint findings remain provisional; never promote them to a passed review. */
export function reviewFeedback(id: string, data: Record<string, any>) {
  const issues = (data.issues ?? []).slice(0, 12).map((item: any) => ({id:item.id,quote:item.quote,reason:item.reason,fix:item.fix,affected:item.affected}));
  const scores = editorialScoreSchema.safeParse(data.scores);
  const totalScore = typeof data.totalScore === 'number' ? data.totalScore : scores.success ? weightedScore(scores.data) : undefined;
  const failureReasons = [
    ...(data.status === 'incomplete' ? ['审校未完成；检查点仅为已发现线索，不能视为通过。'] : []),
    ...(issues.length ? [`存在 ${data.issues.length} 项必须修复的问题。`] : []),
    ...(typeof totalScore === 'number' && totalScore < 90 ? [`综合评分 ${totalScore}，未达到90分门槛。`] : []),
    ...(data.error?.message ? [String(data.error.message)] : []),
  ];
  const repairPlan = (data.repairPlan ?? []).slice(0, 5);
  return {id,contentRevision:data.contentRevision,contentHash:data.contentHash,evidenceHash:data.evidenceHash,status:data.status,totalScore,
    scores:scores.success?scores.data:undefined,issues,repairPlan,failureReasons,
    checkpoint:data.checkpoint, error:data.error,
    guidance:data.status==='passed'?'覆盖当前版本且无失效时继续交付。':data.status==='incomplete'?'保留检查点并处理具体故障；检查点发现待核实，不为重试改写正文。':!issues.length&&!repairPlan.length&&typeof totalScore==='number'&&totalScore<90?'旧报告缺少明确验收要求；保留原评分理由和建议，不能把可选润色冒充必须修复。':'先按issues及repairPlan集中修改，再逐项核对验收条件；不扩写无依据事实。'};
}
