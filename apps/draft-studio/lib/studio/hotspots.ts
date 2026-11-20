import type { TaskPrompt } from "./task-prompt";
import { z } from "zod";
import { XMLParser } from "fast-xml-parser";
import { StudioRepository, StudioError, type Conversation, type RecordEntry } from "./repository";
import { canonicalUrl, digest, type DocumentVersion, type archiveDocument } from "./domain";
import { nextDailyOccurrence, validTimeZone } from "./schedule-time";
import { publicFetch, type SourceFeed } from "./sources";
import { addSource } from "./source-management";

import { defaultHotspotDirection } from "./hotspot-defaults";
export const hotspotSettingsSchema = z.object({ direction: z.string().trim().min(1, "请填写关注方向").max(300).default(defaultHotspotDirection), enabled: z.boolean(), mode: z.enum(["daily", "interval"]).default("daily"), intervalHours: z.number().min(1).max(8760).optional(), times: z.array(z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)).min(1).max(24).transform(v => [...new Set(v)].sort()).optional(), timeZone: z.string().trim().min(1).max(100).refine(validTimeZone, "请选择有效时区").default("Asia/Shanghai"), promotionThreshold: z.number().int().min(3).max(100).default(10) }).strict().superRefine((value, ctx) => { if (value.mode === "daily" && !value.times?.length) ctx.addIssue({ code: "custom", path: ["times"], message: "至少设置一个时间点。" }); if (value.mode === "interval" && value.intervalHours === undefined) ctx.addIssue({ code: "custom", path: ["intervalHours"], message: "请设置间隔。" }); });
export type HotspotSettings = z.infer<typeof hotspotSettingsSchema> & { title: string; nextAt: string; lastRunId?: string; lastAt?: string };
const hotspotTiming = (value: Pick<HotspotSettings, "mode" | "times" | "timeZone" | "intervalHours">) => value.mode === "interval" ? JSON.stringify(["interval", value.intervalHours]) : JSON.stringify(["daily", value.timeZone || "Asia/Shanghai", value.times]);
const hotspotNext = (value: Pick<HotspotSettings, "mode" | "times" | "timeZone" | "intervalHours">, now: number) => new Date(value.mode === "interval" ? now + value.intervalHours! * 3600000 : nextDailyOccurrence(value.times!, value.timeZone || "Asia/Shanghai", now)).toISOString();
export type HotLead = { id: string; title: string; url: string; board: string; rank: number; points?: number; comments?: number; publishedAt?: string; observedAt: string };
export type HotTopic = { id: string; title: string; keywords: string[]; reason: string; leadIds: string[] };
export const hotTopicsSchema = z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,64}$/), title: z.string().min(4).max(200), keywords: z.array(z.string().min(1).max(80)).min(1).max(8), reason: z.string().min(10).max(1200), leadIds: z.array(z.string()).min(1).max(20) }).strict()).min(1).max(5);
const ai = /\b(?:AI|LLM|GPT|Claude|OpenAI|Anthropic|DeepSeek|Gemini|Qwen|Llama|Nvidia|agentic|agents|machine learning|artificial intelligence)\b|人工智能|大模型|智能体|生成式|算力|英伟达|机器人/i;
const clean = (text: string) => text.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim();
const publicLink = (url: string) => { const value = new URL(canonicalUrl(url)); if (value.protocol !== "https:" || /^(?:localhost|127\.|10\.|192\.168\.)/.test(value.hostname)) throw new Error("非公开入口"); return value.href; };
const hostname = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, "");
/** Rankings are discovery signals, never full text or proof of a factual claim. */
export async function collectHotBoards(signal: AbortSignal, get = publicFetch) {
  const leads: HotLead[] = [], errors: { board: string; reason: string }[] = [];
  const observedAt = new Date().toISOString();
  const sources = [
    { name: "AIHot 热点 Top 10", url: "https://aihot.news/api/v1/hot-topics", kind: "aihot" },
    { name: "Hacker News 首页", url: "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=50", kind: "hn" },
    { name: "Google News AI（中文）", url: "https://news.google.com/rss/search?q=人工智能+OR+大模型+when:2d&hl=zh-CN&gl=CN&ceid=CN:zh-Hans", kind: "rss" },
    { name: "Google News AI（英文）", url: "https://news.google.com/rss/search?q=artificial+intelligence+when:2d&hl=en-US&gl=US&ceid=US:en", kind: "rss" },
  ];
  const results = await Promise.allSettled(sources.map(async source => {
    const response = await get(source.url, AbortSignal.any([signal, AbortSignal.timeout(25000)]));
    const raw = response.bytes.toString("utf8"), items: HotLead[] = [];
    if (source.kind === "aihot") {
      const data = JSON.parse(raw) as { items?: { title: string; rank: number; links?: { story?: string; aihot?: string } }[] };
      for (const item of (data.items ?? []).slice(0, 10)) {
        try {
          const url = publicLink(item.links?.story ?? item.links?.aihot ?? "");
          if (!item.title || !Number.isInteger(item.rank) || item.rank < 1 || item.rank > 10 || new URL(url).hostname !== 'aihot.news') continue;
          items.push({ id: digest([source.name, url]), board: source.name, title: item.title, url, rank: item.rank, observedAt });
        } catch {}
      }
    } else if (source.kind === "hn") {
      const hits = (JSON.parse(raw).hits ?? []) as { title?: string; url?: string; points?: number; num_comments?: number; created_at?: string }[];
      hits.forEach((hit, index) => { if (hit.title && hit.url && ai.test(hit.title)) { try { const url = publicLink(hit.url); items.push({ id: digest([source.name, url]), board: source.name, rank: index + 1, title: hit.title, url, points: hit.points, comments: hit.num_comments, publishedAt: hit.created_at, observedAt }); } catch {} } });
    } else {
      const parsed = new XMLParser({ ignoreAttributes: false }).parse(raw), entries = parsed.rss?.channel?.item;
      for (const [index, item] of (Array.isArray(entries) ? entries : entries ? [entries] : []).slice(0, 30).entries()) {
        const title = clean(String(item.title ?? "")); if (!ai.test(title)) continue;
        try { const url = publicLink(String(item.link)), date = Date.parse(item.pubDate); items.push({ id: digest([source.name, url]), title, url, board: source.name, rank: index + 1, ...(Number.isFinite(date) ? { publishedAt: new Date(date).toISOString() } : {}), observedAt }); } catch {}
      }
    }
    if (!items.length) throw new Error("未发现 AI 相关榜单条目或入口结构已变化");
    return items;
  }));
  signal.throwIfAborted();
  results.forEach((result, index) => { if (result.status === "fulfilled") leads.push(...result.value); else errors.push({ board: sources[index].name, reason: String(result.reason?.message ?? "读取失败").slice(0, 300) }); });
  return { leads, errors, observedAt, scope: "AIHot Top10事件名次、HN首页讨论与Google News两日新闻聚合；各榜口径不同，不提供统一热度或搜索量。" };
}
export class StudioHotspots {
  constructor(readonly repo: StudioRepository, private callbacks: {
    create: (key: string) => { run: { id: string }; conversation: Conversation };
    accept: (c: Conversation, text: string, key: string, task?: TaskPrompt) => unknown;
    store: (doc: DocumentVersion) => Promise<RecordEntry<DocumentVersion>>;
    recognize: (ids: string[], key: string) => unknown;
  }) {}
  settings(now = Date.now()) {
    const old = this.repo.get<HotspotSettings>("hotspot_schedule", "default");
    if (!old) return this.save({ enabled: true, times: ["08:00", "18:00"], promotionThreshold: 10 }, 0, now);
    // Older releases stored a blank direction to mean global AI coverage.
    if (!old.data.direction?.trim()) return this.repo.put<HotspotSettings>("hotspot_schedule", "default", { ...old.data, direction: defaultHotspotDirection }, old.revision);
    return old;
  }
  save(raw: unknown, revision: number, now = Date.now(), id = "default") {
    const old = this.repo.get<HotspotSettings>("hotspot_schedule", id);
    const value = hotspotSettingsSchema.parse({ direction: old?.data.direction?.trim() || defaultHotspotDirection, ...(raw as object) });
    return this.repo.put<HotspotSettings>("hotspot_schedule", id, { ...value, title: id === "default" ? "AI 热点嗅探" : value.direction, nextAt: old?.data.enabled && value.enabled && hotspotTiming(old.data) === hotspotTiming(value) ? old.data.nextAt : hotspotNext(value, now), lastAt: old?.data.lastAt, lastRunId: old?.data.lastRunId }, revision);
  }
  run(key: string, now = Date.now(), id = "default") {
    return this.repo.once(id === "default" ? "hotspot-run" : `hotspot-run:${id}`, key, key, () => this.repo.transaction(() => {
      const schedule = id === "default" ? this.settings(now) : this.repo.get<HotspotSettings>("hotspot_schedule", id);
      if (!schedule) throw new StudioError("HOTSPOT_SCHEDULE_NOT_FOUND", "嗅探任务不存在。", 404);
      const previous = schedule.data.lastRunId && this.repo.get("research", schedule.data.lastRunId);
      if (previous && !previous.data.finishedAt && ["queued", "running"].includes(String(previous.data.status))) return { run: previous, conversation: this.repo.conversation("research", previous.id) };
      const target = this.callbacks.create(`hotspot:${digest([id, key])}`);
      const research = this.repo.get("research", target.run.id);
      if (research && schedule.data.direction) this.repo.put("research", research.id, { ...research.data, title: `热点嗅探：${schedule.data.direction}` }, research.revision);
      this.repo.put("hotspot_run", target.run.id, { title: schedule.data.title, scheduleId: id, direction: schedule.data.direction, status: "queued", promotionThreshold: schedule.data.promotionThreshold }, 0);
      this.repo.put("hotspot_schedule", id, { ...schedule.data, lastRunId: target.run.id, lastAt: new Date(now).toISOString() }, schedule.revision);
      this.callbacks.accept(target.conversation, "嗅探 AI 热点，筛选 Top 5，并收集每个热点最多 3 篇有用的公开原文。", `hotspot:${digest([id, key])}:intent`, { kind: "hotspots", version: 1, instructions: `本轮方向：${schedule.data.direction || "AI 全局热点"}。只选择与该方向相关的榜单线索；没有足够结果时如实留空。
本轮是热点嗅探，不写文章，不生成选题简报。先调用hotspot_boards读取真实榜单，再按AI相关性、发布时间、讨论信号与跨入口重复聚类选Top5，hotspot_topics_save保存，不能编造热度。每个热点用web_search找最有信息量的Top3公开原文，优先原始发布、独立报道、数据/机制；Google News跳转只当线索，搜原站全文。web_read仅暂存阅读，不自动入知识库；阅读全文后调用hotspot_article_save逐篇判定useful，给出原句quote和知识价值reason，只有有用全文才能入库；每题最多3篇、全轮最多15篇。转载和重复不增加网站贡献。用同一topicId作questionId，搜索每题最多2次，正文最多5次；失败不反复重试。热点不足5个/全文不足3篇如实留缺口，不凑数。调用research_finish保存总结，说明选到几题、归档几篇和失败原因；普通搜集完全自主，不询问用户。以10分钟内完成为目标，8分钟收尾、30分钟硬截止，先覆盖5题再补到3篇。` });
      return target;
    }));
  }
  tick(now = Date.now()) {
    this.settings(now);
    const due = this.repo.db.prepare("SELECT id FROM studio_records WHERE kind='hotspot_schedule' AND json_extract(data,'$.enabled')=1 AND json_extract(data,'$.nextAt')<=? ORDER BY json_extract(data,'$.nextAt'),id LIMIT 10").all(new Date(now).toISOString()) as { id: string }[];
    const ids = due.map(({id}) => this.repo.transaction(() => {
      const s = this.repo.get<HotspotSettings>("hotspot_schedule", id)!;
      if (!s.data.enabled || Date.parse(s.data.nextAt) > now) return undefined;
      const target = this.run(`scheduled:${s.data.nextAt}`, now, id), latest = this.repo.get<HotspotSettings>("hotspot_schedule", id)!;
      this.repo.put("hotspot_schedule", id, { ...latest.data, nextAt: hotspotNext(latest.data, now) }, latest.revision);
      return target.run.id;
    })).filter(Boolean);
    return ids[0];
  }
  binding(id: string) { const run = this.repo.get("hotspot_run", id); if (!run) throw new StudioError("HOTSPOT_SCOPE", "此工具仅用于当前热点嗅探会话。", 403); return run; }
  assertTopic(id: string, topicId: string) {
    this.binding(id);
    if (!this.repo.get<{ topics: HotTopic[] }>("hotspot_topics", id)?.data.topics.some(topic => topic.id === topicId)) throw new StudioError("HOTSPOT_TOPIC_UNKNOWN", "先保存本轮热点，搜索和阅读使用同一topicId。", 422);
  }
  stage(id: string, input: Parameters<typeof archiveDocument>[1], requestedUrl: string) {
    this.binding(id);
    const url = canonicalUrl(input.url), documentId = digest(url).slice(0, 24), hash = digest(input.text);
    this.repo.assertActive("document", documentId);
    const previous = this.repo.get<{ latest: number; hash: string }>("document", documentId);
    const key = `${id}:${digest(canonicalUrl(requestedUrl))}`, old = this.repo.get("hotspot_document", key);
    const paragraphs: DocumentVersion["paragraphs"] = [];
    for (const [page, text] of (input.pageTexts ?? [input.text]).entries()) for (const [index, paragraph] of text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).entries()) paragraphs.push({ id: `p${page + 1}-${index + 1}-${digest(paragraph).slice(0, 10)}`, text: paragraph, ...(input.pageTexts ? { page: page + 1 } : {}) });
    const document: DocumentVersion & { ownerId: string } = { ownerId: id, documentId, version: previous?.data.hash === hash ? previous.data.latest : (previous?.data.latest ?? 0) + 1, title: input.title, url, canonicalUrl: url, publisher: input.publisher, hash, independenceKey: input.originalUrl ? digest(canonicalUrl(input.originalUrl)) : digest(input.text.normalize("NFKC").replace(/\s+/g, " ").trim()), text: input.text, paragraphs, fetchedAt: new Date().toISOString(), visibility: "public", ...(input.publishedAt ? { publishedAt: input.publishedAt } : {}), ...(input.originalUrl ? { originalUrl: input.originalUrl } : {}) };
    return this.repo.put("hotspot_document", key, document, old?.revision ?? 0);
  }
  detail(id: string) {
    return { run: this.binding(id), research: this.repo.get("research", id), topics: this.repo.get<{ topics: HotTopic[] }>("hotspot_topics", id)?.data.topics ?? [], board: this.repo.get("hotspot_boards", id), articles: this.repo.list("hotspot_article", { equals: { ownerId: id }, limit: 100 }).items };
  }
  async boards(id: string, signal: AbortSignal) {
    this.binding(id); const old = this.repo.get("hotspot_boards", id); if (old) return old;
    const result = await collectHotBoards(signal); signal.throwIfAborted();
    if (!result.leads.length) throw new StudioError("HOTSPOT_BOARDS_UNAVAILABLE", "热点入口均不可用，不能把普通搜索伪装成榜单。", 502);
    return this.repo.put("hotspot_boards", id, result, 0);
  }
  topics(id: string, raw: unknown, expectedRevision: number) {
    this.binding(id); const topics = hotTopicsSchema.parse(raw), board = this.repo.get<{ leads: HotLead[] }>("hotspot_boards", id);
    if (!board || new Set(topics.map(t => t.id)).size !== topics.length || topics.some(t => t.leadIds.some(lead => !board.data.leads.some(l => l.id === lead)))) throw new StudioError("HOTSPOT_EVIDENCE_REQUIRED", "每个热点须关联本轮真实榜单条目，ID不能重复。", 422);
    const previous = this.repo.get<{ topics: HotTopic[] }>("hotspot_topics", id);
    if (previous && this.repo.list("hotspot_article", { equals: { ownerId: id }, limit: 1 }).total && digest(topics) !== digest(previous.data.topics)) throw new StudioError("HOTSPOT_TOPICS_FROZEN", "已收集文章，不能改换本轮热点。", 409);
    return this.repo.put("hotspot_topics", id, { topics }, expectedRevision);
  }
  async article(id: string, topicId: string, document: DocumentVersion, input: { useful: boolean; reason: string; quote: string }) {
    const run = this.binding(id), topics = this.repo.get<{ topics: HotTopic[] }>("hotspot_topics", id);
    if (!topics?.data.topics.some(t => t.id === topicId)) throw new StudioError("HOTSPOT_TOPIC_UNKNOWN", "先保存本轮热点，沿用topicId。", 422);
    const receiptId = digest([id, topicId, document.independenceKey]), previous = this.repo.get("hotspot_article", receiptId);
    if (previous) { if (previous.data.useful) this.promote(hostname(document.url), Number(run.data.promotionThreshold)); return previous; }
    if (input.useful && (!input.quote.trim() || !document.text.includes(input.quote))) throw new StudioError("HOTSPOT_QUOTE_INVALID", "有用知识须给出全文中的连续原句。", 422);
    const admission = this.repo.transaction(() => {
      const old = this.repo.get<{ duplicate: boolean; input: unknown }>("hotspot_admission", receiptId);
      if (old) { if (digest(old.data.input) !== digest(input)) throw new StudioError("HOTSPOT_DECISION_CONFLICT", "原文已有判定，恢复时须沿用原判定。", 409); return old; }
      const equivalent = this.repo.db.prepare("SELECT id FROM studio_records WHERE kind='document_version' AND (json_extract(data,'$.independenceKey')=? OR json_extract(data,'$.hash')=?) LIMIT 1").get(document.independenceKey, document.hash) as { id: string } | undefined;
      const knownUrl = this.repo.get("document", document.documentId);
      if (input.useful && this.repo.list("hotspot_admission", { equals: { ownerId: id, topicId, useful: true }, limit: 1 }).total >= 3) throw new StudioError("HOTSPOT_TOPIC_LIMIT", "此热点已收录或正在保存3篇，不继续抓取。", 422);
      return this.repo.put("hotspot_admission", receiptId, { ownerId: id, topicId, useful: input.useful, duplicate: Boolean(equivalent || knownUrl), existingId: equivalent?.id, input }, 0);
    });
    const already = admission.data.duplicate;
    let saved: RecordEntry<DocumentVersion> | undefined;
    if (input.useful && this.repo.list("hotspot_article", { equals: { ownerId: id, topicId, useful: true }, limit: 1 }).total >= 3) throw new StudioError("HOTSPOT_TOPIC_LIMIT", "此热点已收录3篇，不继续抓取。", 422);
    if (input.useful) {
      const existingId = (admission.data as { existingId?: string }).existingId;
      const existing = existingId && this.repo.get<DocumentVersion>("document_version", existingId);
      if (existing) { this.repo.assertActive("document", existing.data.documentId); saved = existing; }
      else saved = await this.callbacks.store(document);
    }
    const receipt = this.repo.transaction(() => {
      const replay = this.repo.get("hotspot_article", receiptId); if (replay) return replay;
      if (input.useful && this.repo.list("hotspot_article", { equals: { ownerId: id, topicId, useful: true }, limit: 1 }).total >= 3) throw new StudioError("HOTSPOT_TOPIC_LIMIT", "此热点已收录3篇。", 422);
      const value = this.repo.put("hotspot_article", receiptId, { ownerId: id, topicId, title: document.title, url: document.canonicalUrl, hash: document.hash, ...input, duplicate: Boolean(already), ...(saved ? { documentId: saved.data.documentId, documentVersion: saved.data.version } : {}) }, 0);
      if (input.useful && !already && !this.repo.get("hotspot_contribution", document.independenceKey)) this.repo.put("hotspot_contribution", document.independenceKey, { host: hostname(document.url), documentId: saved!.data.documentId, hash: document.hash, url: document.url, ownerId: id }, 0);
      return value;
    });
    if (input.useful) this.promote(hostname(document.url), Number(run.data.promotionThreshold));
    return receipt;
  }
  promote(host: string, threshold: number) {
    const contributions = this.repo.list<{ url: string }>("hotspot_contribution", { equals: { host }, limit: 100 }); if (contributions.total < threshold) return;
    const prior = this.repo.get<{ sourceId: string }>("hotspot_promotion", host);
    if (prior) { const source = this.repo.get<SourceFeed>("source_feed", prior.data.sourceId); if (source && !source.data.disabledByUser && !this.repo.isDeleted("source_feed", source.id)) this.callbacks.recognize([source.id], `hotspot-promote:${host}`); return; }
    // Include tombstones: a deliberately deleted/disabled source is never re-added.
    const known = this.repo.db.prepare("SELECT data FROM studio_records WHERE kind='source_feed'").all() as { data: string }[];
    if (known.some(row => hostname(JSON.parse(row.data).url) === host)) return;
    const feed = addSource(this.repo, { title: host, url: `https://${host}/`, type: "web" });
    this.repo.put<SourceFeed>("source_feed", feed.id, { ...feed.data, researchRef: `热点嗅探贡献 ${contributions.total} 篇独立有效原文，等待智能识别` }, feed.revision);
    this.repo.put("hotspot_promotion", host, { sourceId: feed.id, contributions: contributions.total }, 0);
    this.callbacks.recognize([feed.id], `hotspot-promote:${host}`);
  }
  finish(id: string, summary: string, status: string) {
    const run = this.binding(id), detail = this.detail(id);
    const coverage = { expectedTopics: 5, actualTopics: detail.topics.length, expectedArticlesPerTopic: 3, perTopic: detail.topics.map(topic => ({ id: topic.id, archived: detail.articles.filter(article => article.data.topicId === topic.id && article.data.useful).length })), rejected: detail.articles.filter(article => !article.data.useful).length };
    const complete = coverage.actualTopics === 5 && coverage.perTopic.every(topic => topic.archived === 3);
    return this.repo.put("hotspot_run", id, { ...run.data, status: status === "completed" && !complete ? "partial" : status, coverage, summary, finishedAt: new Date().toISOString() }, run.revision);
  }
}
