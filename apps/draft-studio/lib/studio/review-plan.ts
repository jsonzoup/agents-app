import { digest } from './domain';
import type { StudioProject } from './service';
export const REVIEW_POLICY='review-v4';
export const reviewLimits={full:{timeoutMs:240_000,maxTokens:12000},delta:{timeoutMs:120_000,maxTokens:6000}};
export const reviewConvergenceInstructions='审校额度按用户工作轮次计算：用户发送新消息或附件后，宿主重置本任务的次数与时间限制，可复用原成果继续审校；后台通知、自主重试、服务重启不重置。每轮默认初审一次、集中修正一次、复检一次。事实、误导、理解障碍和用户明确要求是必须修复项；可选文风、措辞偏好只作建议，不反复换标准。一次列全实质问题，复检优先确认这些问题，不重查已确认段落。同一轮相同内容复用已有任务和结论，失败不换key原样重审，不自行改版本号或新建简报绕过本轮限制。审校服务故障不意味着内容不合格，不为修环境故障重写文章。选题每轮每份简报最多3次受理（含故障），不是要求用满。通过即继续交付，未完成保留成果、问题及状态报告，不伪称通过。';
const fields=['title','shortTitle','summary','shortBody','body','topics'] as const;
/** Conservative dependency closure: core body/argument and evidence changes
 * always force a full review. A delta still receives the whole current text. */
export function reviewPlan(current:StudioProject,previous:StudioProject|undefined,previousReport:any,contextHash:string){
  const changed=previous?fields.filter(field=>digest(current[field]??null)!==digest(previous[field]??null)):[...fields];
  const inheritable=previousReport?.reviewPolicy===REVIEW_POLICY&&previousReport?.contextHash===contextHash&&previousReport?.coverage?.text&&previousReport?.status!=='incomplete';
  const full=!previous||!inheritable||changed.includes('body')||previous.evidenceHash!==current.evidenceHash;
  return{mode:full?'full' as const:'delta' as const,changed,contextHash,policy:REVIEW_POLICY,previousReportId:previousReport?.id,
    scope:full?'完整检查所有文字、事实边界与六维质量；复审时先核对上轮问题，不为可选润色扩大返工范围。':'只复检变更形态、旧问题及跨形态承诺；标题修改核对是否夸大、是否由正文兑现。全文作为上下文，不重新做一遍全文文风评审。无变化区域继承同一上下文的有效覆盖；发现新事实错误仍必须报告。',
    inherited:full?[]:fields.filter(field=>!changed.includes(field)),limits:reviewLimits[full?'full':'delta']};
}
export function stableIssueKey(issue:{category:string;quote:string;affected:string[]}){return digest({category:issue.category,quote:issue.quote,affected:[...issue.affected].sort()}).slice(0,24);}
