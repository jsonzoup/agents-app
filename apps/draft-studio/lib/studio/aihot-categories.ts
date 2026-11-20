export const aihotCategories = [
  { id: 'tip', label: '教程' },
  { id: 'ai-products', label: '产品' },
  { id: 'industry', label: '行业' },
  { id: 'paper', label: '论文' },
  { id: 'ai-models', label: '模型' },
  { id: 'opinion', label: '观点' },
] as const;
export type AIHotCategory = typeof aihotCategories[number]['id'];
export type AIHotCategoryCheck = { category: AIHotCategory; label: string; status: 'passed' | 'failed'; checkedAt: string; elapsedMs: number; count: number; sample?: { title: string; url: string; originalUrl: string; source: string; publishedAt: string }; reason?: string };
export type AIHotConnection = { endpoint: string; status: 'connected' | 'degraded'; checkedAt: string; categories: AIHotCategoryCheck[] };
