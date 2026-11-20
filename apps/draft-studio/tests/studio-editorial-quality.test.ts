import { expect, test } from 'bun:test';
import { editorialQualityInstructions, repeatedQuoteCandidates } from '../lib/studio/editorial-quality';
import { editorialScoreSchema, scoreForProject, weightedScore } from '../lib/studio/editorial-score';
import { digest } from '../lib/studio/domain';

test('repair accident candidates are scoped to quoted repetitions and retain the field and exact text', () => {
  expect(repeatedQuoteCandidates({ body: '他说：“我的所作所为我的所作所为没有借口。”', shortBody: '“保持原样。”' })).toEqual([
    { field: 'body', quote: '我的所作所为我的所作所为', repeated: '我的所作所为' },
  ]);
  expect(repeatedQuoteCandidates({ body: '他反复强调我的所作所为我的所作所为，但未引用。' })).toEqual([]);
  expect(repeatedQuoteCandidates({ body: '“人人都说是是非非。”' })).toEqual([]);
});

test('weighted scoring is calculated by host with strict ranges', () => {
  const item = (score:number) => ({score,quote:'一个具体句子',reason:'结合全文的具体评价。',improvement:'改善关键机制。'});
  const scores = editorialScoreSchema.parse({value:item(100),depth:item(80),clarity:item(90),engagement:item(80),reliability:item(100)});
  expect(weightedScore(scores)).toBe(90);
  expect(editorialScoreSchema.safeParse({...scores,value:item(101)}).success).toBe(false);
});

test('article score uses latest completed report and identifies historical results', () => {
  const project = { id: 'p', revision: 3, data: { contentHash: 'current', evidenceHash: 'e' } };
  const card = { value: 'current card' };
  const reports = [
    { id: 'old', createdAt: '2026-01-01', data: { reviewPolicy: 'review-v4', coverage: { text: true }, totalScore: 90, status: 'passed', contentRevision: 3, contentHash: 'current', evidenceHash: 'e', editorialCardHash: digest(card) } },
    { id: 'latest', createdAt: '2026-01-02', data: { reviewPolicy: 'review-v4', coverage: { text: true }, totalScore: 94, status: 'passed', contentRevision: 3, contentHash: 'current', evidenceHash: 'e', editorialCardHash: 'changed-card' } },
    { id: 'partial', createdAt: '2026-01-03', data: { reviewPolicy: 'review-v4', coverage: { text: false }, status: 'incomplete' } },
  ];
  const repo = { scan: () => reports, get: () => ({ data: card }) };
  expect(scoreForProject(repo, project)).toEqual({ total: 94, status: 'passed', reportId: 'latest', revision: 3, current: false });
  reports[1].data.editorialCardHash = digest(card);
  expect(scoreForProject(repo, project)?.current).toBe(true);
  project.data.contentHash = 'edited';
  expect(scoreForProject(repo, project)?.current).toBe(false);
});

test('reader quality guidance preserves evidence and explicitly bounds editing', () => {
  expect(editorialQualityInstructions).toContain('个案到趋势');
  expect(editorialQualityInstructions).toContain('不能靠创作卡中的兑现声明代替正文');
  expect(editorialQualityInstructions).toContain('一次有界编辑通读');
  expect(editorialQualityInstructions).toContain('不通过不冒充通过');
});
