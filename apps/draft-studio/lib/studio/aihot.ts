import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { digest } from './domain';
import { StudioError, type StudioRepository } from './repository';
import { publicFetch, plainHtml } from './sources';
import { aihotCategories } from './aihot-categories';

export const aihotEndpoint = 'https://aihot.news/api/mcp';
export const aihotToolName = 'aihot_query';
const category = z.enum(aihotCategories.map(item => item.id));
const window = z.enum(['24h', '7d']);
export const aihotQuerySchema = z.object({
  questionId: z.string().min(1).max(200),
  action: z.enum(['latest', 'search', 'hot', 'story', 'daily', 'weekly', 'monthly', 'models', 'prices', 'rules']),
  q: z.string().trim().min(2).max(200).optional(), window: window.optional(),
  mode: z.enum(['selected', 'all']).optional(), category: category.optional(),
  limit: z.number().int().min(1).max(30).optional(), publicId: z.string().min(1).max(128).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  week: z.string().regex(/^\d{4}-W\d{2}$/).optional(),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
}).strict();
type Query = z.infer<typeof aihotQuerySchema>;
export const aihotDescription = '通过 AIHot 官方只读 MCP 获取实时 AI 新闻、7日主题/人物检索、Top10热点、事件时间线及日/周/月报。action=latest/search/hot/story/daily/weekly/monthly；search 必填 q；story 的 publicId 只能取 hot 返回的 links.story。opinion 可检索人物 X 观点。另支持 models/prices/rules 读取官方榜单/价格/方法网页快照（非API、非全文证据）。摘要不是原文证据，重要事实用 web_read 回溯原文。短时缓存，失败用其他搜索渠道，不循环重试。';

export function aihotRequest(input: Query) {
  const { action, questionId: _question, ...args } = input;
  const allowed: Record<Query['action'], string[]> = {
    latest: ['window', 'mode', 'category', 'limit'], search: ['q', 'window', 'category', 'limit'],
    hot: ['limit'], story: ['publicId'], daily: ['date'], weekly: ['week'], monthly: ['month'],
    models: [], prices: [], rules: [],
  };
  if (Object.keys(args).some(key => args[key as keyof typeof args] !== undefined && !allowed[action].includes(key)))
    throw new StudioError('AIHOT_ARGUMENTS', '参数不适用于此 AIHot 操作。', 422);
  if (action === 'search' && !args.q || action === 'story' && !args.publicId)
    throw new StudioError('AIHOT_ARGUMENTS', 'search 需要 q；story 需要来自热点链接的 publicId。', 422);
  const names = { latest: 'aihot_get_latest', search: 'aihot_search', hot: 'aihot_get_hot_topics', story: 'aihot_get_story', daily: 'aihot_get_daily', weekly: 'aihot_get_weekly', monthly: 'aihot_get_monthly', models: 'web_models', prices: 'web_prices', rules: 'web_rules' };
  const parameters: Record<string, unknown> = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
  if (action === 'hot') parameters.limit = Math.min(args.limit ?? 10, 10);
  if (action === 'latest' || action === 'search') parameters.limit ??= 8;
  // A category request means all activity in that category, unless the caller
  // explicitly asks for the editorially selected subset.
  if (action === 'latest' && args.category) parameters.mode ??= 'all';
  if (action === 'story') { delete parameters.publicId; parameters.public_id = args.publicId; parameters.report_limit = 10; }
  return { name: names[action], arguments: parameters };
}

async function readAIHotPage(name: string, signal: AbortSignal) {
  const paths: Record<string, string> = { web_models: '/leaderboard', web_prices: '/leaderboard/prices', web_rules: '/leaderboard/rules' };
  const url = `https://aihot.news${paths[name]}`, result = await publicFetch(url, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
  if (new URL(result.url).origin !== 'https://aihot.news' || !result.contentType.includes('html')) throw new StudioError('AIHOT_PAGE_CHANGED', 'AIHot 榜单页面入口已变化。', 502);
  const html = result.bytes.toString('utf8'), main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  if (!main) throw new StudioError('AIHOT_PAGE_CHANGED', 'AIHot 页面未提供可读主体。', 502);
  const text = plainHtml(main);
  if (text.length < 300) throw new StudioError('AIHOT_PAGE_CHANGED', 'AIHot 页面主体缺少足够数据。', 502);
  return { url, mode: 'public_web_snapshot', evidence: false, text, guidance: '这是聚合榜单与计价口径快照，不是单一模型官方证据。保留时间、覆盖率、计价单位，关键价格回原厂核实。' };
}

/** A fresh, bounded official MCP session on cache miss; no credentials or eager startup connection. */
export async function callAIHot(request: ReturnType<typeof aihotRequest>, signal: AbortSignal) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  const client = new Client({ name: 'draft-studio', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(aihotEndpoint), {
    fetch: (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.any([bounded, ...(init?.signal ? [init.signal] : [])]) }),
  });
  try {
    await client.connect(transport);
    const response = await client.callTool(request, undefined, { signal: bounded, timeout: 15000 });
    if (response.isError) throw new StudioError('AIHOT_UNAVAILABLE', 'AIHot 返回错误；请稍后再试或用 web_search 查原始来源。', 502);
    // Prefer structured data: the Markdown rendering repeats it and carries remote answer hints.
    return response.structuredContent ?? (Array.isArray(response.content) ? response.content.filter((item: { type?: string }) => item.type === 'text') : []);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof StudioError) throw error;
    throw new StudioError('AIHOT_UNAVAILABLE', 'AIHot MCP 暂时不可用；可继续使用 web_search、web_read 和已有知识。', 502);
  } finally { await client.close().catch(() => undefined); }
}

export class StudioAIHot {
  constructor(readonly repo: StudioRepository, private call = callAIHot) {}
  async query(raw: unknown, signal: AbortSignal, onCacheMiss?: () => void) {
    signal.throwIfAborted();
    const input = aihotQuerySchema.parse(raw), request = aihotRequest(input);
    if (input.action === 'story') {
      const known = this.repo.list<{ data: { items?: { links?: { story?: string } }[] } }>('aihot_cache', { limit: 100 }).items
        .some(record => record.data.data?.items?.some(item => item.links?.story === `https://aihot.news/story/${input.publicId}`));
      if (!known) throw new StudioError('AIHOT_STORY_NOT_DISCOVERED', '先获取 AIHot 热点，再使用其返回的事件 publicId。', 422);
    }
    const id = digest(request), previous = this.repo.get<{ fetchedAt: string; data: unknown }>('aihot_cache', id);
    const ttl = ['daily', 'weekly', 'monthly', 'models', 'prices', 'rules'].includes(input.action) ? 30 * 60000 : 60000;
    if (previous && Date.now() - Date.parse(previous.data.fetchedAt) < ttl) return { ...previous.data, cached: true, trust: 'external_leads_verify_originals' };
    onCacheMiss?.();
    const response = request.name.startsWith('web_') ? await readAIHotPage(request.name, signal) : await this.call(request, signal);
    signal.throwIfAborted();
    const serialized = JSON.stringify(response), truncated = serialized.length > 48000;
    const value = { fetchedAt: new Date().toISOString(), data: truncated ? serialized.slice(0, 48000) : response, truncated };
    this.repo.put('aihot_cache', id, value, this.repo.get('aihot_cache', id)?.revision ?? 0);
    return { ...value, cached: false, trust: 'external_leads_verify_originals' };
  }
}
