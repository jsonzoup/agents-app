import { z } from 'zod';
import { digest } from './domain';

export const scoreWeights = { value: 25, depth: 25, clarity: 20, engagement: 15, reliability: 15 } as const;
const criterion = z.object({ score: z.number().min(0).max(100), quote: z.string().min(1), reason: z.string().min(5), improvement: z.string().min(1) }).strict();
export const editorialScoreSchema = z.object({ value: criterion, depth: criterion, clarity: criterion, engagement: criterion, reliability: criterion }).strict();
export type EditorialScore = z.infer<typeof editorialScoreSchema>;
export function weightedScore(score: EditorialScore) {
  return Math.round((Object.keys(scoreWeights) as (keyof typeof scoreWeights)[]).reduce((sum, key) => sum + score[key].score * scoreWeights[key] / 100, 0) * 10) / 10;
}
export function scoreForProject(repo: any, project: any) {
  const reports = [...repo.scan('quality_report', { projectId: project.id })].filter((r: any) => r.data.reviewPolicy === 'review-v4' && r.data.coverage?.text && typeof r.data.totalScore === 'number');
  reports.sort((a: any, b: any) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const report = reports[0];
  if (!report) return null;
  const current = !report.data.stale && report.data.contentHash === project.data.contentHash && report.data.evidenceHash === (project.data.evidenceHash ?? digest([])) && report.data.editorialCardHash === digest(repo.get('creative_brief', project.id)?.data ?? null) && (report.data.contentRevision === project.revision || project.data.reviewId === report.id);
  return { total: report.data.totalScore, status: report.data.status, reportId: report.id, revision: report.data.contentRevision, current };
}
