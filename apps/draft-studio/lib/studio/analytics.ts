import { deriveTurnTokenUsage } from "@deepseek-ai/dsh-token-meter/client";
import type { SessionEvent } from "@deepseek-ai/dsh-session/types";
import type { StudioRepository } from "./repository";
import { entityCatalog, entityCategories, entityCategory } from "./entity-catalog";
import { knowledgeBuildCoverage } from "./knowledge-building";
export { entityCategory } from "./entity-catalog";

const dayMs = 86_400_000;
export const analyticsDays = [7, 30, 90] as const;
export type MetricKey = "topics" | "articles" | "documents" | "images" | "videos" | "sniffs" | "sniffDocuments" | "researches" | "adoptedTopics";
export type Counts = Record<MetricKey, number>;
const empty = (): Counts => ({ topics: 0, articles: 0, documents: 0, images: 0, videos: 0, sniffs: 0, sniffDocuments: 0, researches: 0, adoptedTopics: 0 });
const activeProject = (id: string) => `NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='project:'||${id})`;
const activeAsset = `NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id=json_extract(r.data,'$.ownerType')||':'||json_extract(r.data,'$.ownerId'))`;
const nonemptyBody = (data: string) => `length(trim(coalesce(json_extract(${data},'$.body'),''),char(9)||char(10)||char(13)||char(32)||char(160)||char(12288)))>0`;
const body = nonemptyBody("r.data");
const article = body;

type Usage = { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; totalTokens?: number };
type UsageEvent = { seq: number; conversation: string; at: string; type: string; turn: number; step: number; usage: Usage | null; streamUsage: string | null; source: string | null };
type Sample = { at: string; input: number; output: number; cached: number; complete: boolean };
const usageTypes = "('turn/start','turn/end','step/start','step/end','llm/retry','llm/retry-started','assistant/message','assistant/attempt')";
const usageCache = new WeakMap<StudioRepository, { cursor: number; result: ReturnType<typeof collectUsage> }>();
function recordedUsage(repo: StudioRepository) {
  const cursor = Number((repo.db.prepare(`SELECT coalesce(max(seq),0) n FROM studio_events WHERE kind='harness.event' AND json_extract(data,'$.type') IN ${usageTypes}`).get() as { n: number }).n);
  const cached = usageCache.get(repo); if (cached?.cursor === cursor) return cached.result;
  const result = collectUsage(repo); usageCache.set(repo, { cursor, result }); return result;
}
// Public native fold proves complete turn accounting. For older/incomplete turns,
// expose only provider-reported buckets, explicitly labelled as partial coverage.
function collectUsage(repo: StudioRepository) {
  const rows = repo.db.prepare(`SELECT seq,conversation_id conversation,created_at at,json_extract(data,'$.type') type,
    json_extract(data,'$.data.turn') turn,json_extract(data,'$.data.step') step,
    json_extract(data,'$.data.usage') usage,json_extract(data,'$.data.message.source') source,
    CASE WHEN json_extract(data,'$.data.usage') IS NULL AND json_extract(data,'$.type') IN ('assistant/message','assistant/attempt')
      THEN (SELECT json_extract(j.value,'$.chunk.usage') FROM json_each(studio_events.data,'$.data.stream') j
        WHERE json_extract(j.value,'$.chunk.type')='usage' ORDER BY CAST(j.key AS INTEGER) DESC LIMIT 1) END streamUsage
    FROM studio_events WHERE kind='harness.event' AND json_extract(data,'$.type') IN ${usageTypes} ORDER BY seq`).all() as unknown as UsageEvent[];
  const turns = new Map<string, UsageEvent[]>();
  for (const row of rows) { const key = `${row.conversation}:${row.turn}`; const group = turns.get(key) ?? []; group.push(row); turns.set(key, group); }
  const samples: Sample[] = []; let unreportedAttempts = 0, exactTurns = 0, partialTurns = 0;
  const valid = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  for (const group of turns.values()) {
    const native = group.map(row => {
      const usage = row.usage ? JSON.parse(String(row.usage)) as Usage : row.streamUsage ? JSON.parse(row.streamUsage) as Usage : undefined;
      return { type: row.type, seq: row.seq, data: { turn: row.turn, step: row.step, ...(usage ? { usage } : {}),
        stream: usage ? [{ type: "chunk", time: 0, chunk: { type: "usage", usage } }] : [],
        message: { source: row.source ? JSON.parse(row.source) : { provider: "", model: "" } } } };
    }) as unknown as SessionEvent[];
    let exact: ReturnType<typeof deriveTurnTokenUsage>;
    try { exact = deriveTurnTokenUsage(native); } catch { /* Legacy malformed attribution cannot prove exact usage. */ }
    if (exact) {
      exactTurns++;
      samples.push({ at: group.at(-1)!.at, input: exact.totalTokens - exact.outputTokens, output: exact.outputTokens, cached: (exact.cacheReadTokens ?? 0) + (exact.cacheWriteTokens ?? 0), complete: true });
      continue;
    }
    if (!group.some(row => row.type.startsWith("assistant/"))) continue;
    partialTurns++;
    let slot: { turn: number; step: number; index: number } | undefined;
    for (const row of group) {
      if (row.type === "llm/retry-started") { slot = undefined; continue; }
      if (!row.type.startsWith("assistant/")) continue;
      const usage = row.usage ? JSON.parse(String(row.usage)) as Usage : row.streamUsage ? JSON.parse(row.streamUsage) as Usage : undefined;
      if (!usage || !valid(usage.inputTokens) || !valid(usage.outputTokens) ||
        [usage.cacheReadTokens, usage.cacheWriteTokens, usage.totalTokens].some(n => n !== undefined && !valid(n))) { unreportedAttempts++; continue; }
      const cached = (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0), known = usage.inputTokens + cached;
      const exactInput = usage.totalTokens === undefined ? undefined : usage.totalTokens - usage.outputTokens;
      if (exactInput !== undefined && (exactInput < known || !valid(exactInput) || (usage.cacheReadTokens !== undefined && usage.cacheWriteTokens !== undefined && exactInput !== known))) { unreportedAttempts++; continue; }
      const sample = { at: row.at, input: exactInput ?? known, output: usage.outputTokens, cached,
        complete: exactInput !== undefined || (usage.cacheReadTokens !== undefined && usage.cacheWriteTokens !== undefined) };
      if (slot && slot.turn === row.turn && slot.step === row.step) samples[slot.index] = sample;
      else { samples.push(sample); slot = { turn: row.turn, step: row.step, index: samples.length - 1 }; }
    }
  }
  return { samples, unreportedAttempts, exactTurns, partialTurns, firstRecordedAt: rows[0]?.at ?? null };
}

export function studioAnalytics(repo: StudioRepository, days: 7 | 30 | 90 = 30, now = new Date()) {
  return repo.transaction(() => {
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + dayMs);
    const start = new Date(end.getTime() - days * dayMs), previousStart = new Date(start.getTime() - days * dayMs);
    const count = (sql: string) => Number((repo.db.prepare(sql).get() as { n: number }).n);
    const projectWhere = `r.kind='project' AND ${activeProject("r.id")}`;
    const topicWhere = `r.kind='topic' AND r.status='accepted' AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='topic:'||r.id)`;
    const documentWhere = `r.kind='document' AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='document:'||r.id)`;
    const usedTopic = `EXISTS(SELECT 1 FROM studio_records p WHERE p.kind='project' AND json_extract(p.data,'$.topicId')=r.id AND ${activeProject("p.id")})`;
    const generatedImage = `r.kind='asset' AND ${activeAsset} AND json_extract(r.data,'$.mime') LIKE 'image/%' AND EXISTS(SELECT 1 FROM studio_records p WHERE p.kind='media_provenance' AND p.id='image:'||r.id)`;
    const video = `r.kind='asset' AND ${activeAsset} AND json_extract(r.data,'$.role')='video' AND json_extract(r.data,'$.mime') LIKE 'video/%'`;
    const sniffWhere = "r.kind='hotspot_run' AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='research:'||r.id)";
    const researchWhere = "r.kind='research' AND coalesce(json_extract(r.data,'$.purpose'),'') NOT IN ('entity-profile','knowledge-build') AND r.title NOT LIKE '知识条目补全：%' AND r.id NOT LIKE 'review:%' AND NOT EXISTS(SELECT 1 FROM studio_records m WHERE m.id=r.id AND m.kind IN ('hotspot_run','source_recognition','skill_maintenance')) AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='research:'||r.id)";
    const sniffDocWhere = `${documentWhere} AND EXISTS(SELECT 1 FROM studio_records h WHERE h.kind='hotspot_article' AND json_extract(h.data,'$.documentId')=r.id AND json_extract(h.data,'$.useful')=1 AND EXISTS(SELECT 1 FROM studio_records run WHERE run.kind='hotspot_run' AND run.id=json_extract(h.data,'$.ownerId') AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='research:'||run.id)))`;
    const totals = {
      sniffs: count(`SELECT count(*) n FROM studio_records r WHERE ${sniffWhere}`),
      sniffDocuments: count(`SELECT count(*) n FROM studio_records r WHERE ${sniffDocWhere}`),
      researches: count(`SELECT count(*) n FROM studio_records r WHERE ${researchWhere}`),
      adoptedTopics: count(`SELECT count(*) n FROM studio_records r WHERE ${topicWhere} AND ${usedTopic}`),
      topics: count(`SELECT count(*) n FROM studio_records r WHERE ${topicWhere}`),
      articles: count(`SELECT count(*) n FROM studio_records r WHERE ${projectWhere} AND ${article}`),
      documents: count(`SELECT count(*) n FROM studio_records r WHERE ${documentWhere}`),
      images: count(`SELECT count(*) n FROM studio_records r WHERE ${generatedImage}`),
      videos: count(`SELECT count(*) n FROM studio_records r WHERE ${video}`),
    };
    const topicUsed = count(`SELECT count(*) n FROM studio_records r WHERE ${topicWhere} AND ${usedTopic}`);
    const projects = count(`SELECT count(*) n FROM studio_records r WHERE ${projectWhere}`);
    const delivered = count(`SELECT count(*) n FROM studio_records r WHERE ${projectWhere} AND r.status='delivered'`);
    const awaitingReview = count(`SELECT count(*) n FROM studio_records r WHERE ${projectWhere} AND ${body} AND r.status!='delivered'`);
    const legacyCount = (kind: string, collection: string) => {
      const migrated = Number((repo.db.prepare("SELECT count(*) n FROM studio_records WHERE kind=?").get(kind) as { n: number }).n);
      const exists = repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_records'").get();
      const additional = exists ? Number((repo.db.prepare(`SELECT count(*) n FROM workspace_records w WHERE collection=? AND NOT EXISTS(SELECT 1 FROM studio_records r WHERE r.kind=? AND r.id=w.id)`).get(collection, kind) as { n: number }).n) : 0;
      return migrated + additional;
    };
    const catalog = entityCatalog(repo);
    const entityRows = catalog.map(entity => ({ type: entity.type, n: 1, linked: Number(entity.evidence.length > 0) }));
    const categorize = (rows: { type: string; n: number }[]) => {
      const result = entityCategories.map(label => ({ label, count: 0 }));
      for (const row of rows) result.find(item => item.label === entityCategory(row.type))!.count += row.n;
      return result;
    };
    const categories = categorize(entityRows);
    const historicalRows = repo.db.prepare(`SELECT coalesce(json_extract(data,'$.type'),'') type,count(*) n FROM studio_records WHERE kind='legacy_entities' GROUP BY 1`).all() as { type: string; n: number }[];
    if (repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_records'").get()) {
      historicalRows.push(...repo.db.prepare(`SELECT coalesce(json_extract(w.payload,'$.type'),'') type,count(*) n FROM workspace_records w WHERE w.collection='entities'
        AND NOT EXISTS(SELECT 1 FROM studio_records r WHERE r.kind='legacy_entities' AND r.id=w.id) GROUP BY 1`).all() as { type: string; n: number }[]);
    }
    const entities = { total: entityRows.reduce((n, row) => n + row.n, 0), evidenceLinked: entityRows.reduce((n, row) => n + row.linked, 0),
      historical: legacyCount("legacy_entities", "entities"), categories, historicalCategories: categorize(historicalRows),
      duplicates: count("SELECT count(*) n FROM studio_records WHERE kind='knowledge_entity'") - catalog.length,
      relations: count("SELECT count(*) n FROM studio_records WHERE kind='knowledge_relation'") };
    const recent = empty(), previous = empty();
    const daily = Array.from({ length: days }, (_, i) => ({ date: new Date(start.getTime() + i * dayMs).toISOString().slice(0, 10), ...empty(), inputTokens: 0, outputTokens: 0 }));
    const byDate = new Map(daily.map(day => [day.date, day]));
    // Written article date is its first non-empty saved body, not draft creation.
    const firstArticle = `(SELECT min(v.created_at) FROM studio_record_versions v WHERE v.kind='project' AND v.id=r.id AND ${nonemptyBody("v.data")})`;
    const series: [MetricKey, string, string][] = [["topics", topicWhere, "r.created_at"], ["articles", `${projectWhere} AND ${article}`, firstArticle],
      ["documents", documentWhere, "r.created_at"], ["images", generatedImage, "r.created_at"], ["videos", video, "r.created_at"],
      ["sniffs", sniffWhere, "r.created_at"], ["researches", researchWhere, "r.created_at"],
      ["sniffDocuments", sniffDocWhere, "(SELECT min(h.created_at) FROM studio_records h WHERE h.kind='hotspot_article' AND json_extract(h.data,'$.documentId')=r.id AND json_extract(h.data,'$.useful')=1)"],
      ["adoptedTopics", `${topicWhere} AND ${usedTopic}`, `(SELECT min(p.created_at) FROM studio_records p WHERE p.kind='project' AND json_extract(p.data,'$.topicId')=r.id AND ${activeProject("p.id")})`]];
    for (const [key, where, timestamp] of series) {
      const rows = repo.db.prepare(`SELECT substr(${timestamp},1,10) date,count(*) n FROM studio_records r WHERE ${where} AND ${timestamp}>=? AND ${timestamp}<? GROUP BY 1`).all(previousStart.toISOString(), end.toISOString()) as { date: string; n: number }[];
      for (const row of rows) { if (row.date >= start.toISOString().slice(0, 10)) { recent[key] += row.n; const bucket = byDate.get(row.date); if (bucket) bucket[key] += row.n; } else previous[key] += row.n; }
    }
    const usage = recordedUsage(repo), tokens = { input: 0, output: 0, cachedInput: 0, recentInput: 0, recentOutput: 0, previousInput: 0, previousOutput: 0,
      exactTurns: usage.exactTurns, partialTurns: usage.partialTurns, unreportedAttempts: usage.unreportedAttempts, firstRecordedAt: usage.firstRecordedAt,
      incompleteSamples: usage.samples.filter(sample => !sample.complete).length };
    for (const sample of usage.samples) {
      tokens.input += sample.input; tokens.output += sample.output; tokens.cachedInput += sample.cached;
      const bucket = byDate.get(sample.at.slice(0, 10)); if (bucket) { bucket.inputTokens += sample.input; bucket.outputTokens += sample.output; }
      if (sample.at >= start.toISOString() && sample.at < end.toISOString()) { tokens.recentInput += sample.input; tokens.recentOutput += sample.output; }
      else if (sample.at >= previousStart.toISOString() && sample.at < start.toISOString()) { tokens.previousInput += sample.input; tokens.previousOutput += sample.output; }
    }
    const topics = (repo.db.prepare(`SELECT r.id,r.title,json_extract(r.data,'$.thesis') thesis,r.created_at createdAt FROM studio_records r WHERE ${topicWhere} AND NOT ${usedTopic} ORDER BY r.created_at DESC,r.id LIMIT 4`).all() as { id: string; title: string; thesis: string; createdAt: string }[]);
    return { generatedAt: now.toISOString(), days, timezone: "UTC", range: { start: start.toISOString(), end: end.toISOString(), previousStart: previousStart.toISOString() },
      totals, recent, previous, daily, entities, tokens, topics, knowledgeBuilding: knowledgeBuildCoverage(repo),
      research: { completed: count(`SELECT count(*) n FROM studio_records r WHERE ${researchWhere} AND r.status='completed'`), withTopics: count(`SELECT count(*) n FROM studio_records r WHERE ${researchWhere} AND EXISTS(SELECT 1 FROM studio_records t WHERE t.kind='topic' AND t.status='accepted' AND json_extract(t.data,'$.researchRunId')=r.id AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='topic:'||t.id))`) },
      pipeline: { projects, delivered, awaitingReview,
        writtenTopics: count(`SELECT count(*) n FROM studio_records r WHERE ${topicWhere} AND EXISTS(SELECT 1 FROM studio_records p WHERE p.kind='project' AND json_extract(p.data,'$.topicId')=r.id AND ${activeProject("p.id")} AND ${nonemptyBody("p.data")})`),
        deliveredTopics: count(`SELECT count(*) n FROM studio_records r WHERE ${topicWhere} AND EXISTS(SELECT 1 FROM studio_records p WHERE p.kind='project' AND json_extract(p.data,'$.topicId')=r.id AND ${activeProject("p.id")} AND p.status='delivered')`),
        usedTopics: topicUsed, unusedTopics: totals.topics - topicUsed, historicalTopics: legacyCount("legacy_topic", "topics") },
      notes: ["嗅探、研究次数含未成功的保留任务，研究不包括嗅探、审校与维护。嗅探收录按原文ID去重，包含复用旧资料。采纳以当前作品关联为准。","内容统计为当前保留的数据；Token 保留已删除作品的历史消耗。", "文章按存在非空图文正文的作品计数，同作品多渠道预览只计一篇；生成素材含旧版本，不含导入附件和检查截图。", "网页按登记原文计数，全文版本不重复计篇；PDF 也计为一篇资料。", "趋势按 UTC 日期，文章计入首次保存正文的日期。", "Token 仅汇总持久事件中的服务商用量；缺失记录不估算，重试计入消耗，推理 Token 不与输出重复相加。", "未接入外部传播数据和服务商账单，不推算阅读量、传播力或金额。"] };
  }, "deferred");
}
export type StudioAnalytics = ReturnType<typeof studioAnalytics>;
