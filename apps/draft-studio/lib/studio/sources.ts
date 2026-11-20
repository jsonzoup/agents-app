import { XMLParser } from "fast-xml-parser";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { createUnzip } from "node:zlib";
import { PublicHttpError, retryPublicGet, pacePublicHost } from "./public-network";
import { extractPdfText } from "./pdf-text";
import { canonicalUrl, archiveDocument, digest } from "./domain";
import { StudioRepository, StudioError } from "./repository";
import { sourcePolicy, sourcePolicyVersion, effectiveSourcePolicy, policyUrlAllowed, knowledgeDocumentReason, irrelevantPage, catalogPolicyForUrl } from "./source-policy";

export type SourceFeed = { smartPolicy?: import("./source-policy").SourcePolicy; smartRuleId?: string; title: string; url: string; feedUrl?: string; type: "web" | "rss" | "github" | "api"; status: "pending" | "verifying" | "verified" | "connected" | "rejected" | "degraded" | "disabled"; enabled: boolean; disabledByUser?: boolean; reason?: string; verifiedDocument?: string; verifiedPolicyVersion?: string; lastVerifiedAt?: string; lastAttemptAt?: string; failureCode?: string; catalogVersion: string; researchRef: string; cursor?: { seen: string[]; checkedAt: string }; lenses?: string[]; category?: string; discoveryOnly?: boolean };
const entries = [
  ["hf-blog", "Hugging Face", "https://huggingface.co/blog", "https://huggingface.co/blog/feed.xml"],
  ["openreview", "OpenReview", "https://openreview.net/"], ["artificial-analysis", "Artificial Analysis", "https://artificialanalysis.ai/"],
  ["anthropic-engineering", "Anthropic Engineering", "https://www.anthropic.com/engineering"],
  ["simon-willison", "Simon Willison", "https://simonwillison.net/", "https://simonwillison.net/atom/everything/"],
  ["chip-huyen", "Chip Huyen", "https://huyenchip.com/blog/", "https://huyenchip.com/feed.xml"],
  ["eugene-yan", "Eugene Yan", "https://eugeneyan.com/", "https://eugeneyan.com/rss.xml"],
  ["vllm", "vLLM", "https://blog.vllm.ai/"], ["langchain-releases", "LangChain Releases", "https://github.com/langchain-ai/langchain/releases"],
  ["sglang-releases", "SGLang Releases", "https://github.com/sgl-project/sglang/releases"],
  ["cursor-changelog", "Cursor Changelog", "https://cursor.com/changelog"], ["deepseek-projects", "DeepSeek Projects", "https://github.com/deepseek-ai"],
  ["qwen-blog", "Qwen", "https://qwen.ai/blog"], ["moonshot-projects", "Moonshot", "https://github.com/MoonshotAI"],
  ["zai-docs", "Z.ai Docs", "https://docs.z.ai/"], ["sequoia-stories", "Sequoia", "https://sequoiacap.com/stories/"],
  ["anthropic-research", "Anthropic Research", "https://www.anthropic.com/research"], ["tldr-ai", "TLDR AI", "https://tldr.tech/ai"],
  ["the-batch", "The Batch", "https://www.deeplearning.ai/the-batch/"], ["qbitai", "量子位", "https://www.qbitai.com/"],
  ["openai-news", "OpenAI", "https://openai.com/news/", "https://openai.com/news/rss.xml"],
  ["anthropic-news", "Anthropic", "https://www.anthropic.com/news"], ["deepmind", "Google DeepMind", "https://deepmind.google/discover/blog/"],
  ["meta-ai", "Meta AI", "https://ai.meta.com/blog/"], ["nvidia", "NVIDIA", "https://nvidianews.nvidia.com/"],
  ["arxiv-ai", "arXiv cs.AI", "https://arxiv.org/list/cs.AI/recent", "https://rss.arxiv.org/rss/cs.AI"],
  ["hacker-news", "Hacker News", "https://news.ycombinator.com/", "https://hnrss.org/newest?q=AI"],
  ["world-labs", "World Labs", "https://www.worldlabs.ai/blog"], ["karpathy", "Andrej Karpathy", "https://karpathy.ai/"],
  ["lilian-weng", "Lil’Log", "https://lilianweng.github.io/", "https://lilianweng.github.io/index.xml"],
  ["raschka", "Ahead of AI", "https://magazine.sebastianraschka.com/", "https://magazine.sebastianraschka.com/feed"],
  ["mollick", "One Useful Thing", "https://www.oneusefulthing.org/", "https://www.oneusefulthing.org/feed"],
  ["a16z", "a16z AI", "https://a16z.com/ai/"], ["latent-space", "Latent Space", "https://www.latent.space/", "https://www.latent.space/feed"],
  ["interconnects", "Interconnects", "https://www.interconnects.ai/", "https://www.interconnects.ai/feed"],
  ["deepseek-models", "DeepSeek 模型与报告", "https://huggingface.co/deepseek-ai"],
  ["qwen-research", "Qwen Research", "https://qwenlm.github.io/"],
  ["arxiv-cl", "arXiv cs.CL", "https://arxiv.org/list/cs.CL/recent", "https://rss.arxiv.org/rss/cs.CL"],
  ["arxiv-lg", "arXiv cs.LG", "https://arxiv.org/list/cs.LG/recent", "https://rss.arxiv.org/rss/cs.LG"],
  ["vllm-releases", "vLLM Releases", "https://github.com/vllm-project/vllm/releases"],
  ["vercel-blog", "Vercel Blog", "https://vercel.com/blog"],
  ["hf-learn", "Hugging Face Learn", "https://huggingface.co/learn"],
  ["distill", "Distill", "https://distill.pub/"],
  ["nist", "NIST AI", "https://www.nist.gov/artificial-intelligence"],
  ["cac", "国家网信办", "https://www.cac.gov.cn/"],
  ["landing-ai", "LandingAI", "https://landing.ai/"],
  ["microsoft-research", "Microsoft Research", "https://www.microsoft.com/en-us/research/blog/"],
  ["google-research", "Google Research", "https://research.google/blog/"],
  ["hf-papers", "Hugging Face Papers", "https://huggingface.co/papers"],
  ["acl", "ACL Anthology", "https://aclanthology.org/"],
  ["neurips", "NeurIPS", "https://neurips.cc/"], ["icml", "ICML", "https://icml.cc/"],
  ["iclr", "ICLR", "https://iclr.cc/"], ["aaai", "AAAI", "https://aaai.org/"],
  ["nature-mi", "Nature Machine Intelligence", "https://www.nature.com/natmachintell/"],
  ["stanford-hai", "Stanford HAI", "https://hai.stanford.edu/news"],
  ["mit-csail", "MIT CSAIL", "https://www.csail.mit.edu/news"],
  ["stanford-cs229", "Stanford CS229", "https://cs229.stanford.edu/"],
  ["harvard-cs50ai", "Harvard CS50 AI", "https://cs50.harvard.edu/ai/"],
  ["deeplearning-courses", "DeepLearning.AI 课程", "https://www.deeplearning.ai/courses/"],
  ["baai", "北京智源研究院", "https://www.baai.ac.cn/"],
  ["pku-ai", "北大人工智能研究院", "https://www.ai.pku.edu.cn/"],
  ["reuters", "Reuters Technology", "https://www.reuters.com/technology/"],
  ["ft", "Financial Times Technology", "https://www.ft.com/technology"],
  ["mit-tr", "MIT Technology Review", "https://www.technologyreview.com/topic/artificial-intelligence/"],
  ["techcrunch", "TechCrunch AI", "https://techcrunch.com/category/emerging-tech/artificial-intelligence/"],
  ["bloomberg", "Bloomberg Technology", "https://www.bloomberg.com/technology/"],
  ["wired", "WIRED AI", "https://www.wired.com/category/business/artificial-intelligence/"],
  ["verge", "The Verge AI", "https://www.theverge.com/ai-artificial-intelligence"],
  ["cnbc", "CNBC Technology", "https://www.cnbc.com/technology/"],
  ["ap", "AP Artificial Intelligence", "https://apnews.com/hub/artificial-intelligence"],
  ["nvidia-blog", "NVIDIA 技术博客", "https://blogs.nvidia.com/"],
  ["nvidia-investors", "NVIDIA Investor Relations", "https://investor.nvidia.com/"],
  ["stanford-vision", "Stanford Vision Lab", "https://vision.stanford.edu/"],
  ["deepseek-api", "DeepSeek API 更新", "https://api-docs.deepseek.com/updates"],
  ["venturebeat-ai", "VentureBeat AI", "https://venturebeat.com/category/ai/", "https://venturebeat.com/category/ai/feed/"],
  ["ai-business", "AI Business", "https://aibusiness.com/", "https://aibusiness.com/rss.xml"],
  ["the-rundown", "The Rundown AI", "https://www.therundown.ai/news"],
  ["the-neuron", "The Neuron", "https://www.theneuron.ai/", "https://www.theneuron.ai/feed/"],
  ["aihot", "AIHot 精选与热点", "https://aihot.news/", "https://aihot.news/feed.xml"],
  ["ainews", "AiNews", "https://www.ainews.com/"],
] as const;
const excluded = new Set(["nature-mi", "reuters", "ft", "mit-tr", "bloomberg", "wired"]);
// Discovery routing only: a publisher's category never classifies the
// documents it publishes. document_classify requires actual original quotes.
export const sourceRules = [
  { category: "papers", ids: ["openreview", "arxiv-ai", "arxiv-cl", "arxiv-lg", "hf-papers", "acl", "neurips", "icml", "iclr", "aaai", "nature-mi"], lenses: ["researcher", "developer"], discoveryOnly: true, question: "研究条件、方法与结论是否改变了原有认识？", require: "读取完整论文及实验限制，会议、摘要和论文目录只提供线索。" },
  { category: "engineering", ids: ["anthropic-engineering", "simon-willison", "chip-huyen", "eugene-yan", "vllm", "langchain-releases", "sglang-releases", "vllm-releases", "cursor-changelog", "zai-docs", "vercel-blog", "deepseek-api"], lenses: ["developer", "product", "ceo"], discoveryOnly: false, question: "能力变成实际可用产品还差哪些成本、约束和工作？", require: "具体变更、版本和适用条件；开发者声明不能代替独立效果验证。" },
  { category: "business", ids: ["sequoia-stories", "a16z", "mollick", "nvidia-investors", "venturebeat-ai", "ai-business"], lenses: ["investor", "ceo", "product"], discoveryOnly: false, question: "谁承担成本、谁获得收入，普通人的选择如何变化？", require: "区分投资观点、厂商口径和经营数据，缺少数据明确列为缺口。" },
  { category: "education", ids: ["karpathy", "hf-learn", "distill", "stanford-cs229", "harvard-cs50ai", "deeplearning-courses", "stanford-vision"], lenses: ["educator", "enthusiast", "researcher"], discoveryOnly: true, question: "哪个机制能解释读者遇到的现实问题？", require: "课程首页、日程和视频目录只用于发现；引用公开文字章节或讲义原文。" },
  { category: "policy", ids: ["nist", "cac", "stanford-hai"], lenses: ["ceo", "researcher", "educator", "enthusiast"], discoveryOnly: false, question: "政策和社会影响具体改变了哪些人的处境？", require: "核对原文生效时间、地区和适用对象，区分建议与已生效规定。" },
  { category: "community", ids: ["aihot", "ainews", "hacker-news", "tldr-ai", "the-batch", "the-rundown", "the-neuron", "qbitai", "latent-space", "interconnects", "reuters", "ft", "mit-tr", "techcrunch", "bloomberg", "wired", "verge", "cnbc", "ap"], lenses: ["enthusiast", "product", "investor", "educator"], discoveryOnly: false, question: "讨论中的判断能否找到独立原文支持或反证？", require: "聚合和评论作为线索，免费完整文章才可归档；转载不增加独立证据数。" },
  { category: "primary", ids: ["hf-blog", "artificial-analysis", "deepseek-projects", "qwen-blog", "moonshot-projects", "anthropic-research", "openai-news", "anthropic-news", "deepmind", "meta-ai", "nvidia", "world-labs", "lilian-weng", "raschka", "deepseek-models", "qwen-research", "landing-ai", "microsoft-research", "google-research", "mit-csail", "baai", "pku-ai", "nvidia-blog"], lenses: ["researcher", "product", "investor", "developer", "ceo", "educator", "enthusiast"], discoveryOnly: false, question: "哪些实际变化值得解释，哪些仍只是发布方的主张？", require: "读取具体技术报告、模型卡或正文，保留归属、时间、限制与反证。" },
] as const;
export const sourceCatalog = entries.map(([id, title, url, ...rest]) => {
  const rule = sourceRules.find(rule => (rule.ids as readonly string[]).includes(id));
  if (!rule) throw new Error(`Source routing rule missing: ${id}`);
  if (!sourcePolicy(id)) throw new Error(`Source crawl policy missing: ${id}`);
  return { id, data: { title, url, ...(rest[0] ? { feedUrl: rest[0] } : {}), type: rest[0] ? "rss" : url.includes("github.com") ? "github" : "web", category: rule.category, lenses: [...rule.lenses], discoveryOnly: Boolean(sourcePolicy(id)?.discoveryOnly), status: excluded.has(id) ? "rejected" : "pending", enabled: false, ...(excluded.has(id) ? { failureCode: "SOURCE_EXCLUDED", reason: "混合收费或非公开正文，当前没有已核实的独立免费栏目；移出可用目录，保留复核依据。" } : {}), catalogVersion: sourcePolicyVersion, researchRef: "SOURCE_RESEARCH / SOURCE_CRAWL_RULES" } as SourceFeed };
});
export function seedCatalog(repo: StudioRepository) {
  for (const item of sourceCatalog) {
    if (repo.isDeleted("source_feed", item.id)) continue;
    const old = repo.get<SourceFeed>("source_feed", item.id);
    if (!old) {
      // A manually added column may already represent this catalog entry.
      // Match the canonical column, not its whole host (distinct columns matter).
      const identity = (url: string) => canonicalUrl(url).replace(/\/(?=\?|$)/, "");
      const duplicate = [...repo.scan<SourceFeed>("source_feed")].find(feed => identity(feed.data.url) === identity(item.data.url));
      if (duplicate) {
        if (!duplicate.data.category || !duplicate.data.lenses) repo.put<SourceFeed>("source_feed", duplicate.id, { ...duplicate.data, category: duplicate.data.category ?? item.data.category, lenses: duplicate.data.lenses ?? item.data.lenses }, duplicate.revision);
        continue;
      }
      repo.put("source_feed", item.id, item.data, 0);
    }
    else if (old.data.catalogVersion !== item.data.catalogVersion || old.data.discoveryOnly !== item.data.discoveryOnly) repo.put("source_feed", item.id, { ...old.data, catalogVersion: item.data.catalogVersion, researchRef: item.data.researchRef, category: item.data.category, lenses: item.data.lenses, discoveryOnly: item.data.discoveryOnly,
      ...(old.data.status === "rejected" && item.data.status !== "rejected" ? { status: "degraded", enabled: false, failureCode: "LEGACY_VALIDATION_FAILED" } : {}),
      ...(old.data.status === "verified" && old.data.verifiedPolicyVersion !== sourcePolicyVersion ? { status: "pending", enabled: false, reason: "逐站知识抓取规则已更新，原样本需按新规则复核后才能自动采集。", failureCode: "CRAWL_POLICY_CHANGED" } : {}),
      // Upgrade routing without re-enabling disabled feeds. Newly excluded
      // sources are disabled, while archived originals remain intact.
      ...(item.data.status === "rejected" ? { enabled: false, status: "rejected", failureCode: "SOURCE_EXCLUDED", reason: item.data.reason } : {}) }, old.revision);
  }
}
export function privateAddress(address: string): boolean {
  const host = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(host) === 4) { const n = host.split(".").map(Number); return n[0] === 0 || n[0] === 10 || n[0] === 127 || n[0] >= 224 || n[0] === 100 && n[1] >= 64 && n[1] <= 127 || n[0] === 169 && n[1] === 254 || n[0] === 172 && n[1] >= 16 && n[1] <= 31 || n[0] === 192 && (n[1] === 168 || n[1] === 0); }
  // Public IPv6 global-unicast space only; reject mapped, link-local,
  // unspecified and translation addresses instead of resolving them again.
  return isIP(host) !== 6 || !/^[23][0-9a-f]{3}:/.test(host) || host.startsWith("2001:db8:");
}
export async function publicFetch(raw: string, signal?: AbortSignal) {
  const bounded = signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000);
  return retryPublicGet(() => publicFetchOnce(raw, bounded), bounded);
}
async function publicFetchOnce(raw: string, signal: AbortSignal) {
  let url = new URL(canonicalUrl(raw));
  for (let redirects = 0; redirects <= 4; redirects++) {
    await pacePublicHost(url.hostname, signal);
    if (url.hostname === "localhost" || url.hostname.endsWith(".local")) throw new StudioError("PRIVATE_URL", "只能读取公开网络资料。", 422);
    const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ""), { all: true });
    if (!addresses.length || addresses.some(item => privateAddress(item.address))) throw new StudioError("PRIVATE_URL", "不能读取本机或私有地址。", 422);
    const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
      const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
        // Pin the validated answer for the actual connection; a second DNS
        // lookup must not turn a public URL into a private service request.
        lookup: ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family)) as import("node:net").LookupFunction,
        headers: { "user-agent": "DraftStudio/0.1 public research", accept: "text/html,application/pdf,text/plain,application/json,application/xml", "accept-encoding": "gzip, deflate" },
      }, resolve); request.on("error", reject); request.end();
    });
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400) { const location = response.headers.location; response.destroy(); if (!location) throw new Error("重定向缺少地址。"); const next = new URL(location, url); if (url.protocol === "https:" && next.protocol !== "https:") throw new Error("拒绝不安全重定向。"); url = new URL(canonicalUrl(next.href)); continue; }
    if (status < 200 || status >= 300) { response.destroy(); throw new PublicHttpError(status, response.headers["retry-after"]); }
    const encoding = response.headers["content-encoding"];
    if (encoding && !["gzip", "deflate", "identity"].includes(encoding)) { response.destroy(); throw new Error("不支持的正文压缩格式。"); }
    const stream = encoding === "gzip" || encoding === "deflate" ? response.pipe(createUnzip()) : response;
    const chunks: Uint8Array[] = []; let bytes = 0;
    try { for await (const chunk of stream) { bytes += chunk.length; if (bytes > 12 * 1024 * 1024) throw new Error("资料超过 12MB 读取上限。"); chunks.push(chunk); } } finally { stream.destroy(); response.destroy(); }
    return { url: url.href, contentType: response.headers["content-type"] ?? "", bytes: Buffer.concat(chunks) };
  }
  throw new Error("重定向次数过多。");
}
export function plainHtml(html: string) {
  return html.replace(/<(script|style|nav|footer|header|form|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, "").replace(/<\/(?:p|div|section|h[1-6]|li|blockquote)>/gi, "\n\n").replace(/<br\s*\/?\s*>/gi, "\n").replace(/<(?:[^"'<>]|"[^"]*"|'[^']*')*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/[ \t]+/g, " ").replace(/\n\s*\n/g, "\n\n").trim();
}
function articleBodies(raw: string, hostname?: string) {
  const result: string[] = [];
  // Balanced elements avoid truncating a div-based body at its first nested div.
  // Quoted attributes may contain >, including Tailwind selectors and JSON
  // with encoded HTML. Do not leak their remainder into the source text.
  const tags = /<\/?([a-z][\w:-]*)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  const stack: { tag: string; start: number; body: boolean }[] = [];
  const safe = raw.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, match => " ".repeat(match.length));
  for (const match of safe.matchAll(tags)) {
    const tag = match[1].toLowerCase(), closing = match[0].startsWith("</");
    if (["script", "style"].includes(tag)) continue;
    if (closing) {
      const index = stack.map(item => item.tag).lastIndexOf(tag);
      if (index < 0) continue;
      const opened = stack[index]; stack.splice(index);
      if (opened.body) result.push(raw.slice(opened.start, match.index));
    } else if (!/\/$/.test(match[0].slice(0, -1)) && !["img", "br", "hr", "meta", "link", "input", "source", "wbr"].includes(tag)) {
      const classes = match[0].match(/class=["']([^"']*)["']/i)?.[1]?.split(/\s+/) ?? [];
      stack.push({ tag, start: match.index! + match[0].length, body: tag === "d-article" || /\bitemprop=["']articleBody["']/i.test(match[0]) || classes.some(name => ["article-body", "article-content", "entry-content", "post-content", "blogmark-body", "ArticleBase-BodyContent", "ltx_document", "notebody", "nist-page__region--content"].includes(name)) || tag === "div" && classes.includes("article") || hostname === "ai.meta.com" && classes.includes("_7h8s") || hostname === "www.ainews.com" && classes.includes("dream-post-content-doc") });
    }
  }
  return result;
}
export function extractPublicHtml(raw: string, url?: string) {
  // Beehiiv serializes unused login/paywall translation strings in scripts.
  // Check visible markup for access prompts, while retaining explicit structured paywall declarations.
  const accessMarkup = url && new URL(url).hostname === 'www.ainews.com' ? raw.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '') : raw;
  if (/"isAccessibleForFree"\s*:\s*(?:false|"false")/i.test(raw) || /class=["'][^"']*(?:paywall|subscription-wall)|sign in to (?:read|continue)|subscribe to (?:read|continue)|登录后阅读|付费阅读|订阅后阅读/i.test(accessMarkup)) throw new StudioError("NOT_PUBLIC", "原文受付费或登录限制，不能作为证据。", 422);
  // Some publishers use <article> for related model/repository cards inside a
  // larger <main>. The first card must not replace the complete article body.
  const bodies = articleBodies(raw, url ? new URL(url).hostname : undefined).map(html => ({ html, text: plainHtml(html) })).filter(item => item.text.length >= 400).sort((a, b) => b.text.length - a.text.length);
  const candidates = [...raw.matchAll(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(match => ({ html: match[2], text: plainHtml(match[2]) }));
  const selected = candidates.sort((a, b) => b.text.length - a.text.length)[0];
  const articles = [...raw.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map(match => ({ html: match[1], text: plainHtml(match[1]) })).sort((a, b) => b.text.length - a.text.length);
  // A full article nested inside main is the body, not a related-card list.
  const article = articles[0]?.text.length >= 400 && articles[0].text.length > (selected?.text.length ?? 0) * 0.6 ? articles[0] : undefined;
  const text = bodies[0]?.text ?? article?.text ?? selected?.text ?? plainHtml(raw);
  const body = bodies[0]?.html ?? article?.html ?? selected?.html ?? raw;
  const linkCharacters = [...body.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].reduce((total, match) => total + plainHtml(match[1]).length, 0);
  // Count the portion occupied by related article cards, not their count.
  // A complete research post can legitimately embed four short model cards.
  const cardCharacters = [...body.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].reduce((sum, match) => sum + plainHtml(match[1]).length, 0);
  if (/"@type"\s*:\s*"(?:CollectionPage|SearchResultsPage|ItemList)"/i.test(raw) && !/"@type"\s*:\s*"(?:NewsArticle|BlogPosting|Article|TechArticle)"/i.test(raw) || linkCharacters > text.length * 0.45 || cardCharacters > text.length * 0.6) throw new StudioError("DISCOVERY_NOT_EVIDENCE", "这是目录、聚合或链接列表，请读取其中具体文章的完整正文。", 422);
  if (text.length < 400 || !selected && !bodies.length && (raw.match(/<a\b/gi)?.length ?? 0) > 30) throw new StudioError("NO_FULL_TEXT", "页面缺少足够正文，列表和搜索摘要不能作为原文。", 422);
  return text;
}
export async function readPublicDocument(url: string, signal?: AbortSignal, fetchPublic = publicFetch): Promise<{ url: string; title: string; publisher: string; text: string; pageTexts?: string[]; author?: string; publishedAt?: string; modifiedAt?: string }> {
  const irrelevant = irrelevantPage(url); if (irrelevant) throw new StudioError("IRRELEVANT_DOCUMENT", irrelevant, 422);
  const parsedUrl = new URL(canonicalUrl(url));
  const discoveryReason = discoveryPageReason(parsedUrl.href);
  if (discoveryReason) throw new StudioError("DISCOVERY_NOT_EVIDENCE", discoveryReason, 422);
  const githubFile = parsedUrl.hostname === "github.com" && parsedUrl.pathname.match(/^\/([^/]+)\/([^/]+?)(?:\/blob\/([^/]+)\/(.+))?\/?$/);
  if (githubFile) {
    const [, owner, repository, branch, file] = githubFile;
    const endpoint = branch ? `contents/${file.split("/").map(segment => encodeURIComponent(decodeURIComponent(segment))).join("/")}?ref=${encodeURIComponent(decodeURIComponent(branch))}` : "readme";
    const result = await fetchPublic(`https://api.github.com/repos/${owner}/${repository}/${endpoint}`, signal);
    const document = JSON.parse(result.bytes.toString("utf8")) as { content?: string; encoding?: string; name?: string; html_url?: string; type?: string };
    if (document.type !== "file" || document.encoding !== "base64" || !document.content || !/\.(?:md|mdx|rst|txt)$/i.test(document.name ?? "")) throw new StudioError("NO_FULL_TEXT", "仓库入口未提供可读取的公开完整文档。", 422);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(document.content, "base64"));
    if (text.trim().length < 100) throw new StudioError("NO_FULL_TEXT", "仓库文档缺少足够正文。", 422);
    return { url: canonicalUrl(document.html_url ?? url), title: `${owner}/${repository} · ${document.name}`, publisher: owner, text };
  }
  // These API records contain abstracts/model metadata, not complete papers.
  // Follow the public original instead of treating their JSON as evidence.
  if (parsedUrl.hostname === "openreview.net" && parsedUrl.pathname === "/forum" && parsedUrl.searchParams.get("id")) return readPublicDocument(`https://openreview.net/pdf?id=${encodeURIComponent(parsedUrl.searchParams.get("id")!)}`, signal, fetchPublic);
  if (parsedUrl.hostname === "aclanthology.org" && /^\/(?:\d{4}\.[a-z0-9-]+\.\d+|[A-Z]\d{2}-\d{4})\/?$/.test(parsedUrl.pathname)) return readPublicDocument(`https://aclanthology.org${parsedUrl.pathname.replace(/\/$/, "")}.pdf`, signal, fetchPublic);
  if (parsedUrl.hostname === "arxiv.org" && parsedUrl.pathname.startsWith("/abs/")) {
    const id = parsedUrl.pathname.slice(5);
    try { return await readPublicDocument(`https://arxiv.org/pdf/${id}`, signal, fetchPublic); }
    catch (pdfError) {
      signal?.throwIfAborted();
      // HTML is an official full-paper representation, never the abstract page.
      // Access denials and throttling must not trigger more requests to the site.
      if (pdfError instanceof PublicHttpError && [401, 403, 429].includes(pdfError.httpStatus)) throw pdfError;
      try { return await readPublicDocument(`https://arxiv.org/html/${id}`, signal, fetchPublic); }
      catch (htmlError) {
        signal?.throwIfAborted();
        throw new StudioError("PAPER_FULLTEXT_FAILED", `论文 PDF 提取失败：${pdfError instanceof Error ? pdfError.message : "未知错误"}；官方 HTML 全文也不可用：${htmlError instanceof Error ? htmlError.message : "未知错误"}`, 422);
      }
    }
  }
  if (parsedUrl.hostname === "huggingface.co" && /^\/[^/]+\/[^/]+\/?$/.test(parsedUrl.pathname) && !/^\/(?:blog|learn|docs|spaces|datasets)\//.test(parsedUrl.pathname)) {
    const original = await fetchPublic(`https://huggingface.co${parsedUrl.pathname.replace(/\/$/, "")}/raw/main/README.md`, signal);
    const text = original.bytes.toString("utf8");
    if (text.trim().length < 400 || /^\s*(?:<!doctype|<html)/i.test(text)) throw new StudioError("NO_FULL_TEXT", "模型卡没有可读取的公开完整正文。", 422);
    return { url: original.url, title: `${parsedUrl.pathname.slice(1)} · Model Card`, publisher: parsedUrl.pathname.split("/")[1], text };
  }
  const github = new URL(url).hostname === "github.com" && new URL(url).pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/tag\/(.+)$/);
  if (github) {
    const result = await fetchPublic(`https://api.github.com/repos/${github[1]}/${github[2]}/releases/tags/${encodeURIComponent(decodeURIComponent(github[3]))}`, signal);
    const release = JSON.parse(result.bytes.toString("utf8")) as { html_url: string; name: string; tag_name: string; body: string; draft: boolean; published_at?: string; author?: { login: string } };
    if (release.draft || !release.body?.trim()) throw new StudioError("NO_FULL_TEXT", "该版本没有公开完整发布说明。", 422);
    return { url: release.html_url, title: release.name || release.tag_name, publisher: github[1], text: `版本：${release.tag_name}\n\n${release.body}`, publishedAt: release.published_at, author: release.author?.login };
  }
  const result = await fetchPublic(url, signal);
  if (result.contentType.includes("pdf") || result.bytes.subarray(0, 4).toString() === "%PDF") {
    const pageTexts = await extractPdfText(result.bytes, signal);
    return { url: result.url, title: new URL(result.url).pathname.split("/").pop() ?? "PDF", text: pageTexts.join("\n\n"), pageTexts, publisher: new URL(result.url).hostname };
  }
  const raw = result.bytes.toString("utf8");
  if (/json|xml/i.test(result.contentType)) throw new StudioError("METADATA_NOT_EVIDENCE", "该入口返回元数据或发现列表，请读取对应的完整正文或 PDF。", 422);
  const html = /html/i.test(result.contentType);
  const text = html ? extractPublicHtml(raw, result.url) : raw;
  if (text.trim().length < 400) throw new StudioError("NO_FULL_TEXT", "页面缺少足够正文，列表和搜索摘要不能作为原文。", 422);
  return { url: result.url, title: plainHtml(raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? new URL(result.url).hostname), text, publisher: new URL(result.url).hostname, ...(html ? publicMetadata(raw) : {}) };
}
export function discoveryPageReason(raw: string) {
  const url = new URL(canonicalUrl(raw)), pathname = url.pathname;
  if (/\/(?:privacy|legal|terms|careers|portfolio|bios|search)(?:\/|$)|\/page\/\d+\/?$/i.test(pathname)
    || url.hostname === "arxiv.org" && /^\/list\//.test(pathname)
    || url.hostname === "openreview.net" && !/^\/(?:forum|pdf)$/.test(pathname)
    || /^(?:neurips|icml|iclr)\.cc$/.test(url.hostname) && !/\.pdf$/i.test(pathname)
    || url.hostname === "cs229.stanford.edu" && /index\.html$/i.test(pathname)) return "这是目录、服务条款或导航页面，只能用于发现，不能作为研究正文。";
  if (url.hostname !== "github.com" && (/\/(?:tags?|category|categories|archives?|team)(?:\/|$)/i.test(pathname) || /\/(?:announcements|llms\.txt|launch-ai-demo|trends)\/?$/i.test(pathname))) return "栏目、团队、归档或索引入口只能发现线索，不能作为具体正文证据。";
  if (/^(?:neurips|icml|iclr)\.cc$/.test(url.hostname) && /\/(?:virtual|Conferences)\/\d{4}\/(?:index\.html)?$/i.test(pathname)
    || url.hostname === "cs229.stanford.edu" && /\/(?:\d{4}_)?index\.html$/i.test(pathname)
    || url.hostname === "karpathy.ai" && pathname === "/zero-to-hero.html"
    || url.hostname === "cs50.harvard.edu" && /\/weeks\/\d+\/?$/i.test(pathname)
    || url.hostname === "api-docs.deepseek.com" && /^\/updates\/?$/.test(pathname)) return "会议、课程或更新目录只能发现线索，请继续读取论文、讲义或具体更新正文。";
  return undefined;
}
export function sourceForUrl(url: string, feeds: { id: string; data: SourceFeed }[]) {
  const target = new URL(canonicalUrl(url));
  return feeds.filter(feed => {
    const origin = new URL(canonicalUrl(feed.data.url));
    // Explicit publisher routes, never a blanket same-domain permission.
    const routed = origin.hostname === "openai.com" && origin.pathname.replace(/\/$/, "") === "/news" && target.hostname === "openai.com" && target.protocol === "https:" && target.pathname.startsWith("/index/")
      || origin.hostname === "huyenchip.com" && origin.pathname === "/blog/" && target.hostname === origin.hostname && /^\/+\d{4}\/\d{2}\/\d{2}\//.test(target.pathname)
      || origin.hostname === "blog.vllm.ai" && target.origin === "https://vllm.ai" && target.pathname.startsWith("/blog/")
      || origin.hostname === "arxiv.org" && /^\/list\/cs\.(AI|CL|LG)\/recent\/?$/.test(origin.pathname) && target.origin === origin.origin && /^\/(abs|pdf|html)\//.test(target.pathname);
    return routed || target.origin === origin.origin && [...origin.searchParams].every(([key, value]) => target.searchParams.getAll(key).includes(value)) && (target.pathname === origin.pathname || target.pathname.startsWith(origin.pathname.replace(/\/$/, "") + "/"));
  }).sort((a, b) => b.data.url.length - a.data.url.length)[0];
}
/** Sibling article paths are allowed only when actually discovered from this
 * column, never merely because another section shares the publisher domain. */
export function discoveredArticleUrl(feed: SourceFeed, raw: string) {
  const target = new URL(canonicalUrl(raw)), origin = new URL(feed.url);
  if (target.href === canonicalUrl(feed.url) || discoveryPageReason(target.href)) return false;
  const known = sourceCatalog.find(item => canonicalUrl(item.data.url) === canonicalUrl(feed.url));
  if (known) return policyUrlAllowed(effectiveSourcePolicy(known.id, feed)!, feed, target.href);
  if (feed.smartPolicy && !policyUrlAllowed(feed.smartPolicy, feed, target.href)) return false;
  // Re-registering a publisher under a custom ID/column cannot bypass its rules.
  const inherited = catalogPolicyForUrl(target.href, sourceCatalog);
  if (inherited.known && !inherited.policy) return false;
  if (irrelevantPage(target.href)) return false;
  if (origin.hostname === "api-docs.deepseek.com" && /^\/updates\/?$/.test(origin.pathname)) return target.origin === origin.origin && /^\/(?:news\/news\d+|updates\/[^/]+)\/?$/.test(target.pathname);
  if (sourceForUrl(target.href, [{ id: "source", data: feed }])) return true;
  if (origin.hostname === "news.ycombinator.com" && feed.feedUrl && target.protocol === "https:" && target.hostname !== origin.hostname) return true;
  const same = target.origin === origin.origin;
  return same && (
    origin.hostname === "www.anthropic.com" && origin.pathname === "/engineering" && /^\/research\/[^/]+\/?$/.test(target.pathname)
    ||
    origin.hostname === "sequoiacap.com" && origin.pathname.startsWith("/stories") && /^\/article\/[^/]+\/?$/.test(target.pathname)
    || origin.hostname === "techcrunch.com" && origin.pathname.startsWith("/category/") && /^\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/?$/.test(target.pathname)
    || origin.hostname === "www.cnbc.com" && origin.pathname === "/technology/" && /^\/\d{4}\/\d{2}\/\d{2}\/[^/]+\.html$/.test(target.pathname)
    || origin.hostname === "a16z.com" && origin.pathname === "/ai/" && /^\/[^/]+\/?$/.test(target.pathname)
    || origin.hostname === "api-docs.deepseek.com" && /^\/updates\/?$/.test(origin.pathname) && /^\/(?:news\/news\d+|updates\/[^/]+)\/?$/.test(target.pathname)
  ) || origin.hostname === "deepmind.google" && target.origin === "https://blog.google" && target.pathname.startsWith("/innovation-and-ai/");
}
export function saveDiscoveredCandidates(repo: StudioRepository, sourceId: string, items: { title: string; url: string }[]) {
  repo.assertActive("source_feed", sourceId);
  return repo.transaction(() => {
    const feed = repo.get<SourceFeed>("source_feed", sourceId);
    if (!feed) throw new StudioError("NOT_FOUND", "信源不存在。", 404);
    const accepted: string[] = [];
    for (const item of items) {
      let url: string;
      try { url = canonicalUrl(item.url); if (!discoveredArticleUrl(feed.data, url)) continue; } catch { continue; }
      const id = digest({ sourceId, url });
      accepted.push(url);
      if (!repo.get("source_candidate", id)) repo.put("source_candidate", id, { sourceId, title: item.title, url, discoveredFrom: feed.data.feedUrl ?? feed.data.url, status: "pending" }, 0);
    }
    repo.put("source_feed", sourceId, { ...feed.data, cursor: { checkedAt: new Date().toISOString(), seen: [...new Set([...accepted, ...(feed.data.cursor?.seen ?? [])])].slice(0, 2000) } }, feed.revision);
    return repo.list("source_candidate", { status: "pending", equals: { sourceId }, limit: 50 });
  });
}
export async function verifyFeed(repo: StudioRepository, id: string, sampleUrl: string, signal?: AbortSignal, read = readPublicDocument) {
  signal?.throwIfAborted();
  const feed = repo.get<SourceFeed>("source_feed", id); if (!feed) throw new StudioError("NOT_FOUND", "信源不存在。", 404);
  const excluded = sourceCatalog.find(item => item.id === id && item.data.status === "rejected");
  if (excluded) throw new StudioError("SOURCE_EXCLUDED", excluded.data.reason ?? "该来源不符合免费公开正文要求。", 422);
  const belongs = (url: string) => Boolean(discoveredArticleUrl(feed.data, url) && (sourceForUrl(url, [{ id, data: feed.data }]) ||
    repo.list("source_candidate", { equals: { sourceId: id, url: canonicalUrl(url), discoveredFrom: feed.data.feedUrl ?? feed.data.url }, limit: 1 }).total));
  if (!belongs(sampleUrl)) throw new StudioError("WRONG_SOURCE", "样本不属于该信源栏目，或尚未由该栏目发现。", 422);
  const started = repo.put("source_feed", id, { ...feed.data, status: "verifying", enabled: false, lastAttemptAt: new Date().toISOString() }, feed.revision);
  try {
    const document = await read(sampleUrl, signal);
    signal?.throwIfAborted();
    if (canonicalUrl(document.url) === canonicalUrl(feed.data.url)) throw new Error("主页成功不能替代具体文章正文验证。");
    if (!belongs(document.url)) throw new StudioError("WRONG_SOURCE", "原文重定向到了该信源栏目之外。", 422);
    const policy = effectiveSourcePolicy(id, feed.data) ?? catalogPolicyForUrl(document.url, sourceCatalog).policy;
    const reason = knowledgeDocumentReason(document, policy ?? { id: "manual-source", method: "用户添加", collect: "AI 知识", paths: [], topicRequired: true, extract: "完整正文" });
    if (reason) throw new StudioError("IRRELEVANT_DOCUMENT", reason, 422);
    return repo.transaction(() => {
      signal?.throwIfAborted();
      const latest = repo.get<SourceFeed>("source_feed", id)!;
      if (latest.revision !== started.revision) throw new StudioError("SOURCE_VERIFY_SUPERSEDED", "验证期间信源设置已改变，已停止归档并保留新的启停状态。", 409);
      const archived = archiveDocument(repo, document);
      return repo.put<SourceFeed>("source_feed", id, { ...latest.data, status: "verified", enabled: !feed.data.disabledByUser && feed.data.status !== "disabled", verifiedDocument: archived.id, verifiedPolicyVersion: sourcePolicyVersion, lastVerifiedAt: new Date().toISOString(), failureCode: undefined, reason: undefined }, latest.revision);
    });
  } catch (error) {
    const latest = repo.get<SourceFeed>("source_feed", id)!;
    if (latest.revision !== started.revision) throw new StudioError("SOURCE_VERIFY_SUPERSEDED", "验证期间信源设置已改变，已保留用户设置。", 409);
    if (signal?.aborted) {
      repo.put("source_feed", id, { ...feed.data, lastAttemptAt: started.data.lastAttemptAt }, latest.revision);
      throw error;
    }
    // A late success/failure may not re-enable a disabled source or overwrite
    // another verification's verdict. The archived original remains valid.
    const retained = feed.data.status === "verified" && feed.data.verifiedPolicyVersion === sourcePolicyVersion && feed.data.verifiedDocument && repo.get("document_version", feed.data.verifiedDocument);
    if (latest.revision === started.revision) repo.put("source_feed", id, { ...latest.data, status: retained ? "verified" : "degraded", enabled: retained ? feed.data.enabled : false, failureCode: error instanceof StudioError ? error.code : "SOURCE_READ_FAILED", reason: error instanceof Error ? error.message : "正文验证失败。" }, latest.revision);
    throw error;
  }
}
export async function discoverFeed(feed: SourceFeed, signal?: AbortSignal, fetchPublic = publicFetch) {
  const github = feed.type === "github" && new URL(feed.url).pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/?$/);
  if (github) {
    const result = await fetchPublic(`https://api.github.com/repos/${github[1]}/${github[2]}/releases?per_page=30`, signal);
    const releases = JSON.parse(result.bytes.toString("utf8")) as { html_url: string; name: string; tag_name: string; draft: boolean; body?: string }[];
    return releases.filter(item => !item.draft && item.body?.trim()).map(item => ({ title: item.name || item.tag_name, url: canonicalUrl(item.html_url) }));
  }
  try {
    const result = await fetchPublic(feed.feedUrl ?? feed.url, signal), raw = result.bytes.toString("utf8");
    if (new URL(feed.url).hostname === "aclanthology.org" && new URL(feed.url).pathname === "/") {
      // The homepage lists venues, not papers. Read at most two recent event
      // tables; never recursively crawl the complete anthology.
      const events = [...new Set([...raw.matchAll(/\shref\s*=\s*["']?(\/events\/[a-z0-9-]+-\d{4}\/)/gi)].map(match => match[1]))]
        .sort((a, b) => Number(b.match(/(\d{4})\/$/)![1]) - Number(a.match(/(\d{4})\/$/)![1])).slice(0, 2);
      const papers: { url: string; title: string }[] = [];
      for (const event of events) {
        signal?.throwIfAborted();
        const page = await fetchPublic(new URL(event, result.url).href, signal);
        papers.push(...parseDiscovery({ ...feed, feedUrl: undefined }, page.bytes.toString("utf8"), page.url).filter(link => discoveredArticleUrl(feed, link.url)));
      }
      return normalizeDiscovered(papers);
    }
    const items = parseDiscovery(feed, raw, result.url);
    if (items.length || !feed.feedUrl) return normalizeDiscovered(items);
  } catch (error) { if (!feed.feedUrl || signal?.aborted) throw error; }
  // A broken RSS endpoint does not imply the public column is unavailable.
  const page = await fetchPublic(feed.url, signal);
  return normalizeDiscovered(parseDiscovery({ ...feed, feedUrl: undefined }, page.bytes.toString("utf8"), page.url));
}
function normalizeDiscovered(items: { url: string; title: string }[]) {
  const unique = new Map<string, { url: string; title: string }>();
  for (const item of items) {
    const url = new URL(item.url);
    // arXiv feeds still emit HTTP identifiers; use its public HTTPS full-paper
    // resolver and collapse abs/pdf/html links to one candidate per version.
    if (url.hostname === "arxiv.org" && /^\/(?:abs|pdf|html)\//.test(url.pathname)) {
      url.protocol = "https:";
      url.pathname = url.pathname.replace(/^\/(?:pdf|html)\//, "/abs/").replace(/\.pdf$/, "");
    }
    const key = canonicalUrl(url.href);
    if (!unique.has(key)) unique.set(key, { ...item, url: key });
  }
  return [...unique.values()];
}
export function parseDiscovery(feed: SourceFeed, raw: string, baseUrl = feed.url) {
  if (feed.feedUrl) {
    const parsed = new XMLParser({ ignoreAttributes: false }).parse(raw);
    const values = parsed.rss?.channel?.item ?? parsed.feed?.entry ?? [];
    return (Array.isArray(values) ? values : [values]).flatMap((entry: Record<string, unknown>) => {
      const links = Array.isArray(entry.link) ? entry.link : [entry.link];
      const link = links.find(item => typeof item === "string" || item && (!item["@_rel"] || item["@_rel"] === "alternate"));
      const href = typeof link === "string" ? link : link?.["@_href"];
      if (typeof href !== "string" || !href.trim()) return [];
      const title = typeof entry.title === "object" ? (entry.title as Record<string, string>)["#text"] : entry.title;
      try { return [{ title: String(title ?? ""), url: canonicalUrl(new URL(String(href), baseUrl).href) }]; } catch { return []; }
    });
  }
  const content = raw.replace(/<(script|style|nav|header|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  return [...content.matchAll(/<a\b[^>]*?\s+href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi)].flatMap(match => {
    try {
      const href = (match[1] ?? match[2] ?? match[3]).replace(/&amp;/g, "&");
      // Modern card grids use empty overlay anchors with accessible labels.
      const label = match[0].match(/\baria-label\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
      const item = { url: canonicalUrl(new URL(href, baseUrl).href), title: plainHtml(match[4]) || plainHtml(label?.[1] ?? label?.[2] ?? "") };
      const articlePath = /\/(?:abs|pdf|releases\/tag)\//.test(new URL(item.url).pathname);
      return (item.title.length > 8 || articlePath && item.title.length > 0) && item.url !== canonicalUrl(feed.url) ? [item] : [];
    } catch { return []; }
  }).sort((a, b) => {
    const date = (raw: string) => new URL(raw).pathname.match(/\/(\d{4})[/-](\d{2})(?:[/-](\d{2}))?(?:[/-]|$)/)?.slice(1).map(part => part ?? "00").join("");
    const aDate = date(a.url), bDate = date(b.url);
    return aDate && bDate ? bDate.localeCompare(aDate) : discoveryRank(b.url) - discoveryRank(a.url);
  });
}
function discoveryRank(raw: string) {
  const url = new URL(raw), pathname = url.pathname;
  if (/\/(?:tags?|category|categories|archives?|team)(?:\/|$)|\/(?:llms\.txt|announcements)\/?$/i.test(pathname)) return -10;
  return /\/(?:p|posts|articles|releases\/tag)\//.test(pathname) || /\d{4}[/-]\d{2}/.test(pathname) || /\.(?:pdf|html?)$/.test(pathname) ? 10 : pathname.split("/").filter(Boolean).length;
}

/** Only publisher-supplied metadata; crawl time is never a publication date. */
function publicMetadata(html: string) {
  const meta = new Map<string, string>();
  for (const match of html.matchAll(/<meta\b([^>]+)>/gi)) {
    const attrs = new Map([...match[1].matchAll(/([\w:-]+)=["']([^"']*)["']/g)].map(item => [item[1].toLowerCase(), item[2]]));
    const name = attrs.get("property") ?? attrs.get("name"); if (name && attrs.get("content")) meta.set(name.toLowerCase(), plainHtml(attrs.get("content")!));
  }
  const date = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined;
  return { author: meta.get("author"), publishedAt: date(meta.get("article:published_time") ?? meta.get("datepublished")), modifiedAt: date(meta.get("article:modified_time") ?? meta.get("datemodified")) };
}
