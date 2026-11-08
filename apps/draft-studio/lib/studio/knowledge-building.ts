import { digest, type DocumentVersion, type EvidenceRef } from "./domain";
import { StudioError, type StudioRepository } from "./repository";
import type { StudioJobs } from "./jobs";
import { validEntityEvidence } from "./entity-catalog";

export type BuildItem = { documentId: string; version: number; hash: string; status: string; attempt?: number; runId?: string; entityIds?: string[]; relationIds?: string[]; reason?: string };
export const buildKey = (doc: DocumentVersion) => `${doc.documentId}:${doc.version}`;
const heads = `d.kind='document' AND NOT EXISTS(SELECT 1 FROM studio_records x WHERE x.kind='deleted_owner' AND x.id='document:'||d.id)`;
export function knowledgeBuildCoverage(repo: StudioRepository) {
  const rows = repo.db.prepare(`SELECT coalesce(json_extract(b.data,'$.status'),'pending') status,count(*) n FROM studio_records d LEFT JOIN studio_records b ON b.kind='knowledge_build' AND b.id=d.id||':'||json_extract(d.data,'$.latest') WHERE ${heads} GROUP BY 1`).all() as { status: string; n: number }[];
  const n = (status: string) => rows.find(row => row.status === status)?.n ?? 0;
  const recent = repo.list<{ items: string[] }>("knowledge_build_batch", { limit: 5 }).items.map(batch => ({ id: batch.id, at: batch.createdAt,
    status: repo.get("research", batch.id)?.data.status ?? "unknown", documents: batch.data.items.length,
    completed: batch.data.items.filter(id => repo.get<BuildItem>("knowledge_build", id)?.data.status === "completed").length,
    reasons: batch.data.items.flatMap(id => { const item = repo.get<BuildItem>("knowledge_build", id); return item?.data.reason ? [item.data.reason] : []; }) }));
  return { total: rows.reduce((sum, row) => sum + row.n, 0), completed: n("completed"), pending: n("pending"), running: n("running"), failed: n("failed"), enabled: repo.get("knowledge_build_settings", "default")?.data.enabled !== false, batchSize: 3, recent };
}
/** Durable per-version receipts. The worker schedules only; Harness extracts knowledge. */
export class KnowledgeBuilding {
  constructor(readonly repo: StudioRepository, readonly jobs: StudioJobs, private create: (title: string, key: string) => { run: { id: string } }) {}
  track(doc: DocumentVersion) {
    const id = buildKey(doc);
    if (!this.repo.get("knowledge_build", id)) this.repo.put<BuildItem>("knowledge_build", id, { documentId: doc.documentId, version: doc.version, hash: doc.hash, status: "pending" }, 0);
  }
  setEnabled(enabled: boolean) { const old = this.repo.get("knowledge_build_settings", "default"); return this.repo.put("knowledge_build_settings", "default", { enabled }, old?.revision ?? 0); }
  retryFailed() {
    return this.repo.transaction(() => {
      const items = this.repo.list<BuildItem>("knowledge_build", { status: "failed", limit: 3 }).items;
      for (const item of items) if (!this.repo.isDeleted("document", item.data.documentId)) this.repo.put("knowledge_build", item.id, { ...item.data, status: "pending", attempt: (item.data.attempt ?? 0) + 1, reason: undefined }, item.revision);
      return items.length;
    });
  }
  tick() {
    if (!knowledgeBuildCoverage(this.repo).enabled) return;
    return this.repo.transaction(() => {
      // Foreground creation and exploration take priority over backlog enrichment.
      if (this.repo.db.prepare("SELECT 1 FROM studio_records i WHERE i.kind='intent' AND i.status IN ('queued','dispatching') LIMIT 1").get()) return;
      if (this.repo.db.prepare("SELECT 1 FROM studio_records WHERE kind='job' AND json_extract(data,'$.kind')='knowledge_build' AND status IN ('queued','running','waiting','cancelling') LIMIT 1").get()) return;
      const rows = this.repo.db.prepare(`SELECT v.data FROM studio_records d JOIN studio_records v ON v.kind='document_version' AND v.id=d.id||':'||json_extract(d.data,'$.latest') LEFT JOIN studio_records b ON b.kind='knowledge_build' AND b.id=v.id WHERE ${heads} AND (b.id IS NULL OR b.status='pending') ORDER BY d.created_at DESC,d.id LIMIT 3`).all() as { data: string }[];
      if (!rows.length) return;
      const docs = rows.map(row => JSON.parse(row.data) as DocumentVersion);
      docs.forEach(doc => this.track(doc));
      const fingerprint = digest(docs.map(doc => [buildKey(doc), doc.hash, this.repo.get<BuildItem>("knowledge_build", buildKey(doc))?.data.attempt ?? 0]));
      const target = this.create(`知识构建 · ${docs.length} 篇原文`, `knowledge-build:${fingerprint}`);
      const owner = this.repo.get("research", target.run.id)!;
      this.repo.put("research", owner.id, { ...owner.data, purpose: "knowledge-build" }, owner.revision);
      const items = docs.map(buildKey);
      this.repo.put("knowledge_build_batch", owner.id, { items }, 0);
      for (const id of items) { const item = this.repo.get<BuildItem>("knowledge_build", id)!; this.repo.put("knowledge_build", id, { ...item.data, status: "running", runId: owner.id }, item.revision); }
      return this.jobs.submit({ kind: "knowledge_build", ownerType: "research", ownerId: owner.id, input: { runId: owner.id }, config: { versions: items, maxMinutes: 5 } }, fingerprint);
    });
  }
  status(runId: string) {
    const batch = this.repo.get<{ items: string[] }>("knowledge_build_batch", runId);
    if (!batch) throw new StudioError("KNOWLEDGE_BUILD_SCOPE", "当前不是知识构建任务。", 403);
    return batch.data.items.map(id => ({ id, ...this.repo.get<BuildItem>("knowledge_build", id)!.data, document: this.repo.get<DocumentVersion>("document_version", id)?.data.title }));
  }
  finishDocument(runId: string, documentId: string, version: number, entityIds: string[], relationIds: string[], reason: string) {
    return this.repo.transaction(() => {
      const item = this.status(runId).find(item => item.documentId === documentId && item.version === version);
      if (!item || item.status === "failed" || this.repo.isDeleted("document", documentId)) throw new StudioError("KNOWLEDGE_BUILD_SCOPE", "资料不属于当前任务、任务已关闭或资料已删除。", 403);
      const hasEvidence = (refs: EvidenceRef[]) => validEntityEvidence(this.repo, refs).some(ref => ref.documentId === documentId && ref.documentVersion === version);
      for (const id of entityIds) { const entity = this.repo.get<{ evidence: EvidenceRef[] }>("knowledge_entity", id); if (!entity || !hasEvidence(entity.data.evidence)) throw new StudioError("BUILD_EVIDENCE_REQUIRED", "实体须有当前原文版本的有效引用。", 422); }
      for (const id of relationIds) { const relation = this.repo.get<{ evidence: EvidenceRef[] }>("knowledge_relation", id); if (!relation || !hasEvidence(relation.data.evidence)) throw new StudioError("BUILD_EVIDENCE_REQUIRED", "关系须有当前原文版本的有效引用。", 422); }
      if (!reason.trim()) throw new StudioError("BUILD_REASON_REQUIRED", "请说明提取结果或没有可提取知识的原因。", 422);
      const old = this.repo.get<BuildItem>("knowledge_build", item.id)!;
      if (old.data.status === "completed") return old;
      return this.repo.put("knowledge_build", item.id, { ...old.data, status: "completed", entityIds: [...new Set(entityIds)], relationIds: [...new Set(relationIds)], reason }, old.revision);
    });
  }
  fail(runId: string, reason: string) {
    for (const item of this.status(runId)) if (item.status !== "completed") { const old = this.repo.get<BuildItem>("knowledge_build", item.id)!; this.repo.put("knowledge_build", old.id, { ...old.data, status: "failed", reason }, old.revision); }
  }
}
