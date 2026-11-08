import { z } from "zod";
import { StudioError } from "./repository";
import type { SettingsSnapshot } from "./settings";

export function searchCapability(settings:SettingsSnapshot){
 const config=settings.search;
 const available=config.model==='duckduckgo'||Boolean(config.apiKey)||(config.model==='deepseek'&&new URL(config.url).origin==='https://api.deepseek.com'&&new URL(settings.chat.url).origin==='https://api.deepseek.com'&&Boolean(settings.chat.apiKey));
 return{available,provider:config.model,nextAction:available?'可检索':'搜索缺配置，换查询无法修复；使用归档证据或已知公开原文，保留未知。'};
}
export const searchFilters = {
  query: z.string().trim().min(1).max(4000),
  domains: z.array(z.string().regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i)).max(20).optional(),
  from: z.iso.date().optional(), to: z.iso.date().optional(),
};
export type SearchInput = z.infer<z.ZodObject<typeof searchFilters>>;
export type SearchLead = { title: string; url: string; snippet: string; publishedAt?: string; evidence: false };
export const searchEndpoints = { duckduckgo: "https://html.duckduckgo.com/html/", deepseek: "https://api.deepseek.com/v1/tools/search", tavily: "https://api.tavily.com/search" } as const;
const resultSchema = z.object({ title: z.string(), url: z.string(), snippet: z.string(), date: z.string().nullable().optional() });
let duckDuckGoNextRequest = 0;

function plain(html: string) {
  return html.replace(/<[^>]*>/g, " ").replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n: string) => { const point = n[0].toLowerCase() === "x" ? parseInt(n.slice(1), 16) : Number(n); return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : ""; })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[name]!).replace(/\s+/g, " ").trim();
}
function publicResult(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|\[|172\.(1[6-9]|2\d|3[01])\.)/i.test(url.hostname) || !url.hostname.includes(".")) return;
    return url.href;
  } catch { return; }
}
export function parseDuckDuckGo(html: string): SearchLead[] {
  if (/anomaly\.js|anomaly-modal|challenge-form|bots use DuckDuckGo|verify you are a human/i.test(html)) throw new StudioError("SEARCH_RATE_LIMITED", "DuckDuckGo 暂时要求验证或限制访问，请稍后重试，或在设置中切换搜索服务。", 503);
  const leads: SearchLead[] = [], seen = new Set<string>();
  // Only actual organic result anchors. Ads, navigation and summary-only pages
  // are never converted into invented search results.
  const anchors = [...html.matchAll(/<a\b([^>]*\bclass\s*=\s*["'][^"']*\bresult__a\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi)];
  for (let i = 0; i < anchors.length; i++) {
    const match = anchors[i], href = match[1].match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1]; if (!href) continue;
    let link: URL; try { link = new URL(plain(href), "https://html.duckduckgo.com"); } catch { continue; }
    const url = publicResult((link.hostname === "duckduckgo.com" || link.hostname.endsWith(".duckduckgo.com")) ? link.searchParams.get("uddg") ?? "" : link.href);
    const chunk = html.slice(match.index! + match[0].length, anchors[i + 1]?.index ?? html.length);
    const snippet = plain(chunk.match(/<(?:a|div)\b[^>]*class\s*=\s*["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div)>/i)?.[1] ?? "");
    if (url && !seen.has(url)) { seen.add(url); leads.push({ title: plain(match[2]), url, snippet, evidence: false }); }
  }
  if (!leads.length && !/no-results|No results found|没有找到/i.test(html)) throw new StudioError("SEARCH_RESPONSE_INVALID", "DuckDuckGo 页面结构无法识别，没有将空页面当成搜索成功。", 502);
  return leads.slice(0, 8);
}
export function constrainedQuery(input: SearchInput) {
  return [input.query, input.domains?.length ? `(${input.domains.map(domain => `site:${domain}`).join(" OR ")})` : "", input.from ? `after:${input.from}` : "", input.to ? `before:${input.to}` : ""].filter(Boolean).join(" ");
}

/** Single dispatch, bounded response, no Python or paid fallback. Search
 * snippets are discovery leads; only web_read can make archived evidence. */
export async function searchWeb(input: SearchInput, settings: SettingsSnapshot, signal: AbortSignal, request: typeof fetch = fetch) {
  input = z.object(searchFilters).strict().parse(input);
  if (input.from && input.to && input.from > input.to) throw new StudioError("BAD_SEARCH_RANGE", "搜索开始日期不能晚于结束日期。", 422);
  const config = settings.search, provider = config.model;
  if (!Object.hasOwn(searchEndpoints, provider)) throw new StudioError("SEARCH_PROVIDER_UNSUPPORTED", "请选择 DuckDuckGo、DeepSeek 或 Tavily 搜索。", 422);
  const query = constrainedQuery(input), warnings: string[] = [];
  const options: RequestInit = { method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]) };
  let endpoint = config.url;
  if (provider === "duckduckgo") {
    if (request === fetch) {
      if (Date.now() < duckDuckGoNextRequest) throw new StudioError("SEARCH_RATE_LIMITED", "DuckDuckGo 正在冷却，请稍后重试。", 429);
      duckDuckGoNextRequest = Date.now() + 1500;
    }
    // Credentials are never sent to the public keyless scraper.
    endpoint = searchEndpoints.duckduckgo;
    const url = new URL(endpoint); url.searchParams.set("q", query);
    if (input.from || input.to) url.searchParams.set("df", `${input.from?.replaceAll("-", "") ?? ""}..${input.to?.replaceAll("-", "") ?? ""}`);
    endpoint = url.href; options.method = "GET";
    options.headers = { "user-agent": "Mozilla/5.0 (compatible; DraftStudio/1.0)", accept: "text/html" };
    warnings.push("DuckDuckGo 为免费公开网页检索，可能限流；日期由搜索端筛选，采用证据前仍须核对原文日期。");
  } else {
    const apiKey = config.apiKey || (provider === "deepseek" && new URL(config.url).origin === "https://api.deepseek.com" && new URL(settings.chat.url).origin === 'https://api.deepseek.com' ? settings.chat.apiKey : "");
    if (!apiKey) throw new StudioError("SEARCH_NOT_CONFIGURED", "此搜索服务需要密钥；可切换无需密钥的 DuckDuckGo。", 503);
    options.headers = { "content-type": "application/json", ...(provider === "deepseek" ? { authorization: `Bearer ${apiKey}` } : {}) };
    options.body = JSON.stringify(provider === "deepseek" ? { query, count: 8, need_content: false } : { api_key: apiKey, query: input.query, include_domains: input.domains, start_date: input.from, end_date: input.to, max_results: 8, include_raw_content: false });
    if (provider === "deepseek" && (input.from || input.to)) warnings.push("DeepSeek Search API 以查询词传递日期约束，尚非严格日期过滤；采用证据前须核对原文日期。");
  }
  let response: Response;
  try { response = await request(endpoint, options); } catch { signal.throwIfAborted(); throw new StudioError("SEARCH_UNAVAILABLE", "搜索服务连接失败或超时，未自动改用收费服务。", 502); }
  if (!response.ok) {
    if (provider === "duckduckgo" && request === fetch && [429, 403].includes(response.status)) duckDuckGoNextRequest = Date.now() + 30000;
    await response.body?.cancel();
    throw new StudioError(response.status === 429 || response.status === 403 ? "SEARCH_RATE_LIMITED" : "SEARCH_UNAVAILABLE", `搜索服务返回 HTTP ${response.status}，请稍后重试或切换服务。`, 502);
  }
  if (Number(response.headers.get("content-length") ?? 0) > 2_000_000) { await response.body?.cancel(); throw new StudioError("SEARCH_RESPONSE_INVALID", "搜索响应超过上限。", 502); }
  const reader = response.body?.getReader(); if (!reader) throw new StudioError("SEARCH_RESPONSE_INVALID", "搜索服务没有返回内容。", 502);
  const chunks: Uint8Array[] = []; let bytes = 0;
  try { while (true) { const item = await reader.read(); if (item.done) break; bytes += item.value.length; if (bytes > 2_000_000) { await reader.cancel(); throw new StudioError("SEARCH_RESPONSE_INVALID", "搜索响应超过上限。", 502); } chunks.push(item.value); } } catch (error) { signal.throwIfAborted(); if (error instanceof StudioError) throw error; throw new StudioError("SEARCH_UNAVAILABLE", "搜索响应中断，请稍后重试。", 502); } finally { reader.releaseLock(); }
  const text = Buffer.concat(chunks).toString("utf8");
  let leads: SearchLead[];
  if (provider === "duckduckgo") {
    try { leads = parseDuckDuckGo(text); } catch (error) { if (request === fetch && error instanceof StudioError && error.code === "SEARCH_RATE_LIMITED") duckDuckGoNextRequest = Date.now() + 30000; throw error; }
  }
  else {
    try {
      const body = JSON.parse(text);
      const rows = provider === "tavily" ? z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), content: z.string(), published_date: z.string().optional() })) }).parse(body).results.map(row => ({ ...row, snippet: row.content, date: row.published_date })) : z.object({ results: z.array(resultSchema) }).parse(body).results;
      leads = rows.flatMap(row => { const url = publicResult(row.url); return url ? [{ title: row.title, url, snippet: row.snippet, ...(row.date ? { publishedAt: row.date } : {}), evidence: false as const }] : []; });
    } catch { throw new StudioError("SEARCH_RESPONSE_INVALID", "搜索结果格式无效，没有把模型回答当作真实搜索结果。", 502); }
  }
  if (input.domains?.length) leads = leads.filter(lead => input.domains!.some(domain => { const host = new URL(lead.url).hostname.toLowerCase(); return host === domain.toLowerCase() || host.endsWith(`.${domain.toLowerCase()}`); }));
  return { provider, query: input.query, effectiveQuery: provider === "tavily" ? input.query : query, leads: [...new Map(leads.map(lead => [lead.url, lead])).values()].slice(0, 8), warnings };
}
