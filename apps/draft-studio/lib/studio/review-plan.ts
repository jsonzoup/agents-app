import { digest } from './domain';
import type { StudioProject } from './service';
export const REVIEW_POLICY='review-v3.1';
export const reviewLimits={full:{timeoutMs:240_000,maxTokens:12000},delta:{timeoutMs:120_000,maxTokens:6000}};
const fields=['title','shortTitle','summary','shortBody','body','topics'] as const;
/** Conservative dependency closure: core body/argument and evidence changes
 * always force a full review. A delta still receives the whole current text. */
export function reviewPlan(current:StudioProject,previous:StudioProject|undefined,previousReport:any,contextHash:string){
  const changed=previous?fields.filter(field=>digest(current[field]??null)!==digest(previous[field]??null)):[...fields];
  const inheritable=previousReport?.reviewPolicy===REVIEW_POLICY&&previousReport?.contextHash===contextHash&&previousReport?.coverage?.text&&previousReport?.status!=='incomplete';
  const full=!previous||!inheritable||(changed.includes('body')||changed.includes('title'))||previous.evidenceHash!==current.evidenceHash||!changed.length;
  return{mode:full?'full' as const:'delta' as const,changed,contextHash,policy:REVIEW_POLICY,previousReportId:previousReport?.id,
    scope:full?'完整检查所有文字、事实边界与六维质量。':'完整查看当前作品，重点复检变更形态、旧问题及跨形态承诺。无变化区域仅继承同一上下文的有效覆盖；发现新事实错误仍必须报告。',
    inherited:full?[]:fields.filter(field=>!changed.includes(field)),limits:reviewLimits[full?'full':'delta']};
}
export function stableIssueKey(issue:{category:string;quote:string;affected:string[]}){return digest({category:issue.category,quote:issue.quote,affected:[...issue.affected].sort()}).slice(0,24);}
