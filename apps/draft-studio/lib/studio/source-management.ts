import { z } from "zod";
import { randomUUID } from "node:crypto";
import { canonicalUrl, digest, validateEvidence, type EvidenceRef } from "./domain";
import { privateAddress, sourceForUrl, discoveredArticleUrl, discoverFeed, sourceCatalog, saveDiscoveredCandidates, discoveryPageReason, type SourceFeed } from "./sources";
import { StudioRepository, StudioError, type RecordEntry } from "./repository";
import type { JobContext } from "./jobs";
import previousAudit from "../../SOURCE_VALIDATION.json";
import { sourcePolicy, sourcePolicyVersion } from "./source-policy";

const publicUrl = z.string().url().max(2048).transform(canonicalUrl).refine(value => {
  const host = new URL(value).hostname;
  return host !== "localhost" && !host.endsWith(".local") && !host.endsWith(".localhost") && (!/^[\d.]+$|:/.test(host) || !privateAddress(host));
}, "请填写公开网站地址。");
export const addSourceSchema = z.object({ title: z.string().trim().min(1).max(200), url: publicUrl, feedUrl: publicUrl.optional(), type: z.enum(["web", "rss", "github", "api"]).default("web") }).strict();
export function addSource(repo: StudioRepository, raw: unknown) {
  const input = addSourceSchema.parse(raw);
  if (repo.list("source_feed", { equals: { url: input.url } }).total) throw new StudioError("SOURCE_EXISTS", "这个栏目已经添加。", 409);
  return repo.put<SourceFeed>("source_feed", `custom-${randomUUID()}`, { ...input, status: "pending", enabled: false, catalogVersion: "custom-v1", researchRef: "用户明确添加" }, 0);
}
/** A reviewed reading can nominate a precise publisher or column, never enable it. */
export function nominateSource(repo: StudioRepository, raw: { title: string; url: string; evidence: EvidenceRef; reason: string }, conversationId: string) {
  const input = addSourceSchema.parse({ title: raw.title, url: raw.url, type: "web" });
  const ref = validateEvidence(repo, raw.evidence);
  if (repo.isDeleted("document", ref.documentId)) throw new StudioError("INVALID_EVIDENCE", "来源原文已删除。", 422);
  const document = repo.get<{ url: string }>("document_version", `${ref.documentId}:${ref.documentVersion}`);
  const reading = [...repo.scan<{ conversationId: string; documentId: string; version: number }>("research_read", { conversationId })].some(row => row.data.documentId === ref.documentId && row.data.version === ref.documentVersion);
  if (!document || !reading) throw new StudioError("SOURCE_EVIDENCE_SCOPE", "请先在当前工作中实际阅读并归档该原文。", 422);
  const source = new URL(input.url), article = new URL(document.data.url);
  const prefix = source.pathname.endsWith("/") ? source.pathname : source.pathname + "/";
  if (source.origin !== article.origin || !(article.pathname === source.pathname || article.pathname.startsWith(prefix))) throw new StudioError("SOURCE_EVIDENCE_SCOPE", "候选地址须与已读原文同源，且包含该原文路径；不要猜测栏目。", 422);
  return repo.transaction(() => {
    const id = `custom-${digest(input.url).slice(0, 32)}`;
    const old = repo.get<SourceFeed>("source_feed", id) ?? repo.list<SourceFeed>("source_feed", { equals: { url: input.url }, limit: 1 }).items[0];
    if (old) return { feed: old, created: false };
    if (repo.isDeleted("source_feed", id)) throw new StudioError("SOURCE_DELETED", "此候选已被移除，不自动重新添加。", 409);
    const feed = repo.put<SourceFeed>("source_feed", id, { ...input, status: "pending", enabled: false, catalogVersion: "research-candidate-v1", researchRef: `调研发现：${raw.reason}`,
      discoveryEvidence: ref, discoveryConversationId: conversationId } as SourceFeed, 0);
    return { feed, created: true };
  });
}
export function sourceEnablement(repo: StudioRepository, id: string, feed: SourceFeed) {
  const policy = sourcePolicy(id);
  const reason = policy?.blocked || (policy?.discoveryOnly || (!policy && feed.discoveryOnly) ? "此入口仅提供线索，不能作为全文信源启用。" : undefined)
    || (!["verified", "disabled"].includes(feed.status) || feed.verifiedPolicyVersion !== sourcePolicyVersion || !feed.verifiedDocument || !repo.get("document_version", feed.verifiedDocument) ? "请先智能识别或验证公开正文，通过后才能启用。" : undefined);
  return { canEnable: !reason, reason };
}
export function setSourceEnabled(repo: StudioRepository, id: string, raw: unknown) {
  const input = z.object({ enabled: z.boolean(), expectedRevision: z.number().int().positive() }).strict().parse(raw);
  return repo.transaction(() => {
    repo.assertActive("source_feed", id);
    const old = repo.get<SourceFeed>("source_feed", id);
    if (!old) throw new StudioError("NOT_FOUND", "来源不存在。", 404);
    if (old.revision !== input.expectedRevision) throw new StudioError("VERSION_CONFLICT", "信源已更新，请刷新后重试。", 409);
    if (input.enabled) {
      const eligibility = sourceEnablement(repo, id, old.data);
      if (!eligibility.canEnable) throw new StudioError("SOURCE_NOT_VERIFIED", eligibility.reason!, 422);
    }
    return repo.put<SourceFeed>("source_feed", id, { ...old.data, enabled: input.enabled, disabledByUser: !input.enabled,
      ...(!input.enabled && old.data.status === "verifying" ? { status: sourceEnablement(repo, id, { ...old.data, status: "verified" }).canEnable ? "verified" : "pending" } : {}),
      ...(input.enabled && old.data.status === "disabled" ? { status: "verified" } : {}) }, old.revision);
  });
}
export const editSourceSchema = addSourceSchema.extend({ feedUrl: publicUrl.nullable().optional(), expectedRevision: z.number().int().positive() });
export function editSource(repo: StudioRepository, id: string, raw: unknown) {
  const input = editSourceSchema.parse(raw);
  return repo.transaction(() => {
    repo.assertActive("source_feed", id);
    const old = repo.get<SourceFeed>("source_feed", id);
    if (!old) throw new StudioError("NOT_FOUND", "信源不存在。", 404);
    if (old.revision !== input.expectedRevision) throw new StudioError("VERSION_CONFLICT", "信源已更新，请重新打开后合并修改。", 409);
    if ([...repo.scan<SourceFeed>("source_feed", { url: input.url })].some(item => item.id !== id)) throw new StudioError("SOURCE_EXISTS", "这个栏目已经添加。", 409);
    // Built-in policies are tied to their site identity; changing hosts would
    // make those rules apply to a different publisher.
    if (!id.startsWith("custom-") && new URL(input.url).hostname !== new URL(old.data.url).hostname) throw new StudioError("SOURCE_HOST_CHANGED", "内置信源只能修改同站栏目；其他网站请新建信源。", 422);
    const changed = input.url !== old.data.url || (input.feedUrl ?? undefined) !== old.data.feedUrl || input.type !== old.data.type;
    return repo.put<SourceFeed>("source_feed", id, { ...old.data, title: input.title, url: input.url, type: input.type, feedUrl: input.feedUrl ?? undefined,
      ...(changed ? { status: "pending", enabled: false, smartPolicy: undefined, smartRuleId: undefined, cursor: undefined, verifiedDocument: undefined, verifiedPolicyVersion: undefined, lastVerifiedAt: undefined, reason: "抓取入口已修改，请重新智能识别或验证正文。", failureCode: undefined } : {}) }, old.revision);
  });
}
type Outcome = { id: string; title: string; status: string; reason?: string; sample?: string; attempts?: { url: string; reason?: string }[]; discovered?: number };
/** Bounded, resumable public validation. It does not create research or model work. */
export async function validateSources(repo: StudioRepository, input: { ids: string[] }, context: JobContext,
  verify: (id: string, sample: string, signal: AbortSignal) => Promise<RecordEntry<SourceFeed>>,
  discover = discoverFeed) {
  const completed = [...((context.savedCheckpoint as { completed?: Outcome[] } | undefined)?.completed ?? [])];
  const ids = [...new Set(input.ids)];
  const pending = ids.filter(id => !completed.some(item => item.id === id));
  const save = () => context.checkpoint({ total: ids.length, completed });
  save();
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (pending.length && !context.signal.aborted) {
      const id = pending.shift()!, feed = repo.get<SourceFeed>("source_feed", id);
      if (!feed || repo.isDeleted("source_feed", id)) { completed.push({ id, title: id, status: "missing" }); save(); continue; }
      const excluded = sourceCatalog.find(item => item.id === id && item.data.status === "rejected");
      if (excluded) { completed.push({ id, title: feed.data.title, status: "excluded", reason: excluded.data.reason }); save(); continue; }
      if (sourcePolicy(id)?.discoveryOnly) {
        completed.push({ id, title: feed.data.title, status: "discovery_only", reason: "此站只提供论文、课程或外链线索；需按本站规则读取目标正文，不能用入口验证为全文信源。" }); save(); continue;
      }
      let outcome: Outcome = { id, title: feed.data.title, status: "degraded", reason: "本次没有发现可验证正文，可重新检查；不代表整个网站不可用。", attempts: [] };
      const previousVerified = feed.data.status === "verified" && feed.data.verifiedPolicyVersion === sourcePolicyVersion && feed.data.verifiedDocument && repo.get("document_version", feed.data.verifiedDocument);
      try {
        const signal = AbortSignal.any([context.signal, AbortSignal.timeout(75000)]);
        // Saved URLs are hints only: every one is fetched and checked again.
        const hint = previousAudit.results.find(item => item.id === id && item.status === "sample_verified")?.sample;
        const archived = feed.data.verifiedDocument && repo.get<{ url: string }>("document_version", feed.data.verifiedDocument)?.data.url;
        let links: { url: string; title: string }[] = [];
        try { links = await discover(feed.data, signal); } catch (error) { if (!hint && !archived) throw error; }
        signal.throwIfAborted();
        if (repo.get<SourceFeed>("source_feed", id)?.revision !== feed.revision) { completed.push({ ...outcome, reason: "验证期间信源设置已改变，已保留用户设置。" }); save(); continue; }
        const candidates = links.filter(link => { try { return discoveredArticleUrl(feed.data, link.url); } catch { return false; } });
        saveDiscoveredCandidates(repo, id, candidates);
        feed.revision = repo.get<SourceFeed>("source_feed", id)!.revision;
        outcome.discovered = candidates.length;
        const eligible = [archived, hint, ...candidates.map(link => link.url)].filter((url): url is string => Boolean(url && url !== feed.data.url &&
          discoveredArticleUrl(feed.data, url) && (sourceForUrl(url, [feed]) || candidates.some(link => link.url === url)) && !discoveryPageReason(url)));
        const samples = [...new Set(eligible)].slice(0, 6);
        for (const sample of samples) {
          signal.throwIfAborted();
          // A user pause/edit during discovery takes precedence over this batch.
          if (repo.get<SourceFeed>("source_feed", id)?.revision !== feed.revision) { outcome.reason = "验证期间信源设置已改变，已保留用户设置。"; break; }
          try { await verify(id, sample, signal); outcome.attempts!.push({ url: sample }); outcome = { ...outcome, status: "verified", sample, reason: undefined }; break; }
          catch (error) {
            if (error instanceof StudioError && error.code === "SOURCE_VERIFY_SUPERSEDED") { outcome.reason = error.message; break; }
            outcome.reason = error instanceof Error ? error.message.slice(0, 300) : "正文读取失败。";
            outcome.attempts!.push({ url: sample, reason: outcome.reason });
            // Verification updates status; subsequent samples still belong to this attempt.
            feed.revision = repo.get<SourceFeed>("source_feed", id)!.revision;
          }
        }
      } catch (error) { outcome.reason = error instanceof Error ? error.message.slice(0, 300) : "入口读取失败。"; }
      if (context.signal.aborted) return;
      if (repo.isDeleted("source_feed", id)) { completed.push({ ...outcome, status: "deleted", reason: "信源已删除。" }); save(); continue; }
      const current = repo.get<SourceFeed>("source_feed", id)!;
      if (outcome.status !== "verified" && current.revision === feed.revision) {
        repo.put("source_feed", id, { ...current.data, status: previousVerified ? "verified" : "degraded", enabled: previousVerified ? feed.data.enabled : false,
          lastAttemptAt: new Date().toISOString(), reason: previousVerified ? `本次复检未通过，保留此前正文验证与订阅设置。${outcome.reason}` : outcome.reason }, current.revision);
        if (previousVerified) outcome.status = "retained";
      }
      completed.push(outcome); save();
    }
  }));
  context.signal.throwIfAborted();
  return { total: ids.length, verified: completed.filter(item => item.status === "verified").length, completed };
}
