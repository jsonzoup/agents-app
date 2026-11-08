import { randomUUID } from "node:crypto";
import { z } from "zod";
import { StudioRepository, StudioError, type RecordEntry, type StudioJob } from "./repository";
import { StudioJobs, type JobContext } from "./jobs";
import { canonicalUrl, digest, type DocumentVersion } from "./domain";
import { discoverFeed, discoveredArticleUrl, readPublicDocument, saveDiscoveredCandidates, sourceForUrl, sourceCatalog, type SourceFeed } from "./sources";
import { effectiveSourcePolicy, knowledgeDocumentReason, sourcePolicyVersion, catalogPolicyForUrl } from "./source-policy";
import { nextDailyOccurrence, validTimeZone } from "./schedule-time";

const limits = {
  sourceIds: z.array(z.string().min(1).max(200)).max(100).transform(ids => [...new Set(ids)]).default([]),
  perSource: z.number().int().min(1).max(50).default(3),
  totalLimit: z.number().int().min(1).max(200).default(30),
  refreshDays: z.number().int().min(1).max(365).default(7),
  sourceLimits: z.record(z.string().min(1).max(200), z.number().int().min(1).max(50)).refine(value => Object.keys(value).length <= 100).default({}),
};
export const collectionSettingsSchema = z.union([
  z.object({ ...limits, enabled: z.boolean(), mode: z.literal("daily"), times: z.array(z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)).min(1).max(24).transform(times => [...new Set(times)].sort()), timeZone: z.string().max(100).refine(validTimeZone) }).strict(),
  z.object({ ...limits, enabled: z.boolean(), mode: z.literal("interval"), intervalHours: z.number().min(1).max(8760) }).strict(),
]);
export type CollectionSettings = z.infer<typeof collectionSettingsSchema>;
type Schedule = CollectionSettings & { title: string; nextAt: string; lastAt?: string; lastJobId?: string };
type Article = { url: string; title: string; status: "archived" | "duplicate" | "failed" | "skipped"; reason?: string; documentId?: string };
type SourceProgress = { id: string; title: string; status: "pending" | "discovering" | "reading" | "completed" | "failed" | "skipped"; discovered: number; articles: Article[]; attempts?: number; reservedUrl?: string; reason?: string; currentUrl?: string; limit: number; policyHash?: string; candidates?: { url: string; title: string }[] };
export type CollectionProgress = { sources: SourceProgress[]; attempts: number; archived: number; duplicates: number; failed: number; startedAt: string; finishedAt?: string };
type Input = { runId: string; settings: CollectionSettings; sources: { id: string; title: string; policyHash: string }[] };
const activeStates = new Set(["queued", "running", "waiting", "cancelling"]);
function nextAt(value: CollectionSettings, now: number) { return new Date(value.mode === "daily" ? nextDailyOccurrence(value.times, value.timeZone, now) : now + value.intervalHours * 3600000).toISOString(); }
function fingerprint(feed: SourceFeed) { return digest({ url: feed.url, feedUrl: feed.feedUrl, type: feed.type, smartPolicy: feed.smartPolicy, enabled: feed.enabled, status: feed.status, verifiedPolicyVersion: feed.verifiedPolicyVersion }); }

/** Deterministic public collection executor. AI authors crawl rules through the
 * existing Harness source sessions; this executor cannot create content/topics. */
export class StudioCollection {
  constructor(readonly repo: StudioRepository, readonly jobs: StudioJobs, private store: (document: Awaited<ReturnType<typeof readPublicDocument>>) => Promise<RecordEntry<DocumentVersion>>,
    private network = { discover: discoverFeed, read: readPublicDocument }) {}
  settings() {
    const old = this.repo.get<Schedule>("collection_schedule", "default");
    return old ?? this.save({ enabled: false, mode: "daily", times: ["08:00"], timeZone: "Asia/Shanghai", sourceIds: [], perSource: 3, totalLimit: 30, sourceLimits: {} }, 0);
  }
  save(raw: unknown, expectedRevision: number, now = Date.now()) {
    const value = collectionSettingsSchema.parse(raw), old = this.repo.get<Schedule>("collection_schedule", "default");
    const timing = (item: CollectionSettings) => item.mode === "daily" ? [item.mode, item.times, item.timeZone] : [item.mode, item.intervalHours];
    return this.repo.put<Schedule>("collection_schedule", "default", { ...value, title: "知识库自动采集", nextAt: old?.data.enabled && value.enabled && digest(timing(old.data)) === digest(timing(value)) ? old.data.nextAt : nextAt(value, now), lastAt: old?.data.lastAt, lastJobId: old?.data.lastJobId }, expectedRevision);
  }
  active() { return [...this.repo.scan<StudioJob>("job", { kind: "source_collection" })].find(item => activeStates.has(item.data.state)); }
  run(key: string, now = Date.now()) {
    const replay = this.repo.get<{ jobId: string }>("collection_request", digest(key));
    if (replay) return this.jobs.read(replay.data.jobId);
    return this.repo.transaction(() => {
      const active = this.active();
      if (active) { this.repo.put("collection_request", digest(key), { jobId: active.id }, 0); return active; }
      const saved = this.settings();
      const settings = collectionSettingsSchema.parse(Object.fromEntries(Object.entries(saved.data).filter(([name]) => !["title", "nextAt", "lastAt", "lastJobId"].includes(name))));
      const chosen = new Set(settings.sourceIds);
      const sources = [...this.repo.scan<SourceFeed>("source_feed")].filter(item => !chosen.size || chosen.has(item.id))
        .map(item => ({ id: item.id, title: item.data.title, policyHash: fingerprint(item.data) }));
      const job = this.jobs.submit({ kind: "source_collection", ownerType: "research", ownerId: "knowledge-collection", input: { runId: randomUUID(), settings, sources } satisfies Input, config: { publicOnly: true, version: sourcePolicyVersion } }, key);
      this.repo.put("collection_request", digest(key), { jobId: job.id }, 0);
      this.repo.put("collection_schedule", "default", { ...saved.data, lastAt: new Date(now).toISOString(), lastJobId: job.id }, saved.revision);
      return job;
    });
  }
  tick(now = Date.now()) {
    return this.repo.transaction(() => {
      const schedule = this.settings();
      if (!schedule.data.enabled || Date.parse(schedule.data.nextAt) > now) return;
      const job = this.run(`collection:${schedule.data.nextAt}`, now);
      const latest = this.settings();
      this.repo.put("collection_schedule", "default", { ...latest.data, nextAt: nextAt(latest.data, now) }, latest.revision);
      return job.id;
    });
  }
  private admitted(id: string, hash?: string) {
    this.repo.assertActive("source_feed", id);
    const feed = this.repo.get<SourceFeed>("source_feed", id);
    if (!feed || !feed.data.enabled || feed.data.disabledByUser || feed.data.status !== "verified" || feed.data.verifiedPolicyVersion !== sourcePolicyVersion || !feed.data.verifiedDocument || !this.repo.get("document_version", feed.data.verifiedDocument)) throw new StudioError("SOURCE_NOT_READY", "信源未启用或尚未通过当前规则的全文验证。", 422);
    if (hash && fingerprint(feed.data) !== hash) throw new StudioError("SOURCE_CHANGED", "采集期间信源配置或启停状态已改变，停止该信源。", 409);
    const policy = effectiveSourcePolicy(id, feed.data);
    if (policy?.blocked || policy?.discoveryOnly) throw new StudioError("SOURCE_NOT_READY", policy.blocked ?? "此入口只提供线索。", 422);
    return feed;
  }
  async execute(raw: unknown, context: JobContext) {
    const input = raw as Input;
    // Every attempt (including failed pages) counts against the frozen budget.
    const progress: CollectionProgress = context.savedCheckpoint ? structuredClone(context.savedCheckpoint as CollectionProgress) : {
      sources: input.sources.map(item => ({ ...item, status: "pending", discovered: 0, articles: [], limit: input.settings.sourceLimits[item.id] ?? input.settings.perSource })),
      attempts: 0, archived: 0, duplicates: 0, failed: 0, startedAt: new Date().toISOString(),
    };
    const save = () => context.checkpoint(progress);
    save();
    for (const source of progress.sources) {
      context.signal.throwIfAborted();
      if (["completed", "failed", "skipped"].includes(source.status)) continue;
      if (progress.attempts >= input.settings.totalLimit && !source.reservedUrl) { source.status = "skipped"; source.reason = "已达到本轮正文读取上限。"; save(); continue; }
      try {
        let feed = this.admitted(source.id, source.policyHash);
        if (!source.candidates) {
          source.status = "discovering"; save();
          const links = await this.network.discover(feed.data, AbortSignal.any([context.signal, AbortSignal.timeout(90_000)]));
          context.signal.throwIfAborted(); feed = this.admitted(source.id, source.policyHash);
          const candidates = links.filter(link => discoveredArticleUrl(feed.data, link.url));
          saveDiscoveredCandidates(this.repo, source.id, candidates);
          source.discovered = candidates.length;
          source.candidates = [...new Map(candidates.map(item => [item.url, item])).values()].slice(0, 200);
          save();
        }
        source.status = "reading";
        for (const candidate of source.candidates) {
          context.signal.throwIfAborted(); feed = this.admitted(source.id, source.policyHash);
          if (source.articles.some(item => item.url === candidate.url)) continue;
          const reserved = source.reservedUrl === candidate.url;
          if (!reserved && (progress.attempts >= input.settings.totalLimit || (source.attempts ?? 0) >= source.limit)) break;
          source.currentUrl = candidate.url; save();
          const receiptId = digest({ sourceId: source.id, url: canonicalUrl(candidate.url) });
          const receipt = this.repo.get<{ documentVersionId: string }>("collection_receipt", receiptId);
          if (receipt && Date.now() - Date.parse(receipt.updatedAt) < input.settings.refreshDays * 86400_000 && this.repo.get("document_version", receipt.data.documentVersionId) && !this.repo.isDeleted("document", receipt.data.documentVersionId.split(":")[0])) {
            source.articles.push({ ...candidate, status: "duplicate" }); progress.duplicates++; source.reservedUrl = undefined; save(); continue;
          }
          // Reserve before the network call, and retain it across restart.
          if (!reserved) { progress.attempts++; source.attempts = (source.attempts ?? 0) + 1; source.reservedUrl = candidate.url; save(); }
          try {
            const document = await this.network.read(candidate.url, AbortSignal.any([context.signal, AbortSignal.timeout(90_000)]));
            context.signal.throwIfAborted(); feed = this.admitted(source.id, source.policyHash);
            if (!discoveredArticleUrl(feed.data, document.url) || !(sourceForUrl(document.url, [feed]) || this.repo.list("source_candidate", { equals: { sourceId: feed.id, url: canonicalUrl(document.url) }, limit: 1 }).total)) throw new StudioError("WRONG_SOURCE", "原文跳转到了当前栏目之外。", 422);
            const reason = knowledgeDocumentReason(document, effectiveSourcePolicy(feed.id, feed.data) ?? catalogPolicyForUrl(document.url, sourceCatalog).policy ?? { id: "manual", method: "已验证规则", collect: "AI 知识", paths: [], extract: "公开全文", topicRequired: true });
            if (reason) throw new StudioError("IRRELEVANT_DOCUMENT", reason, 422);
            const before = this.repo.get<{ hash: string }>("document", digest(canonicalUrl(document.url)).slice(0, 24));
            const equivalent = this.repo.db.prepare("SELECT id FROM studio_records v WHERE kind='document_version' AND json_extract(data,'$.hash')=? AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='document:'||json_extract(v.data,'$.documentId')) LIMIT 1").get(digest(document.text)) as { id: string } | undefined;
            const saved = equivalent ? this.repo.get<DocumentVersion>("document_version", equivalent.id)! : await this.store(document);
            context.signal.throwIfAborted(); this.admitted(source.id, source.policyHash);
            this.repo.transaction(() => {
              const old = this.repo.get("collection_receipt", receiptId);
              this.repo.put("collection_receipt", receiptId, { sourceId: source.id, url: candidate.url, documentVersionId: saved.id }, old?.revision ?? 0);
              for (const item of this.repo.scan("source_candidate", { sourceId: source.id, url: candidate.url })) this.repo.put("source_candidate", item.id, { ...item.data, status: "read", documentId: saved.data.documentId, documentVersion: saved.data.version }, item.revision);
            });
            const duplicate = Boolean(equivalent) || before?.data.hash === saved.data.hash;
            source.articles.push({ ...candidate, status: duplicate ? "duplicate" : "archived", documentId: saved.data.documentId });
            if (duplicate) progress.duplicates++; else progress.archived++;
          } catch (error) {
            context.signal.throwIfAborted();
            source.articles.push({ ...candidate, status: "failed", reason: error instanceof StudioError ? error.message : "正文读取失败，保留原资料，可稍后重试。" }); progress.failed++;
          }
          source.currentUrl = undefined; source.reservedUrl = undefined; save();
        }
        source.status = "completed"; source.currentUrl = undefined; source.reservedUrl = undefined;
        source.reason = source.candidates.length ? undefined : "本次未发现符合规则的公开正文。";
      } catch (error) {
        context.signal.throwIfAborted(); source.status = error instanceof StudioError && ["SOURCE_NOT_READY", "SOURCE_CHANGED", "OWNER_DELETED"].includes(error.code) ? "skipped" : "failed"; source.currentUrl = undefined;
        source.reason = error instanceof StudioError ? error.message : "发现入口暂时不可用，稍后可重试。";
      }
      save();
    }
    progress.finishedAt = new Date().toISOString(); save();
    return progress;
  }
}
