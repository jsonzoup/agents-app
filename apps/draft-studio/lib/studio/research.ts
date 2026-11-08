import { randomUUID } from "node:crypto";
import { z } from "zod";
import { canonicalUrl, digest, researchBudget, type DocumentVersion } from "./domain";
import { StudioRepository, StudioError, type RecordEntry } from "./repository";

export const researchBudgetSchema = z.object({
  documents: z.number().int().min(1).max(600), questions: z.number().int().min(1).max(80),
  searchesPerQuestion: z.number().int().min(1).max(60), readsPerQuestion: z.number().int().min(1).max(80),
  topics: z.number().int().min(1).max(60), concurrency: z.number().int().min(1).max(2),
  supplementalReserve: z.number().int().min(0).max(600),
}).strict().refine(value => value.supplementalReserve < value.documents, "补研预留须少于总阅读额度。");
export class StudioResearch {
  private searches = new Map<string, Promise<unknown>>();
  constructor(private repo: StudioRepository) {
    repo.db.exec(`CREATE TABLE IF NOT EXISTS studio_question_slots(
      token TEXT PRIMARY KEY,owner_id TEXT NOT NULL,question_id TEXT NOT NULL,expires_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS studio_question_slots_owner ON studio_question_slots(owner_id,expires_at);`);
  }
  /** Record IDs include the owner prefix; tool calls may use either form.
   * They must share one quota and cache, including runs saved before this fix. */
  private questionId(ownerId: string, input: string) {
    const id = input.startsWith(`${ownerId}:`) ? input.slice(ownerId.length + 1) : input;
    if (!id) throw new StudioError("QUESTION_INVALID", "研究问题 ID 不能为空。", 422);
    const alias = `${ownerId}:${id}`;
    this.repo.transaction(() => {
      const rows = this.repo.usage(ownerId) as { resource: string; used: number }[];
      for (const prefix of ["question:", "searches:", "reads:"]) {
        const old = rows.find(row => row.resource === prefix + alias);
        if (!old) continue;
        const current = rows.find(row => row.resource === prefix + id);
        const used = prefix === "question:" ? 1 : old.used + (current?.used ?? 0);
        this.repo.db.prepare("INSERT INTO studio_budget(run_id,resource,used) VALUES(?,?,?) ON CONFLICT(run_id,resource) DO UPDATE SET used=excluded.used").run(ownerId, prefix + id, used);
        this.repo.db.prepare("DELETE FROM studio_budget WHERE run_id=? AND resource=?").run(ownerId, prefix + alias);
        if (prefix === "question:" && current) this.repo.refund(ownerId, "questions");
      }
    });
    return id;
  }
  budget(ownerId: string) {
    return researchBudgetSchema.parse(this.repo.get<{ budget?: unknown }>("research", ownerId)?.data.budget ?? researchBudget);
  }
  status(ownerId: string) {
    const limits = this.budget(ownerId), usage = this.repo.usage(ownerId) as { resource: string; used: number }[];
    const used = (resource: string) => usage.find(item => item.resource === resource)?.used ?? 0;
    const quota = (resource: string, limit: number) => ({ used: used(resource), limit, remaining: Math.max(0, limit - used(resource)) });
    return { limits, documents: quota("documents", limits.documents), initialReadingRemaining: Math.max(0, limits.documents - limits.supplementalReserve - used("documents")), questions: quota("questions", limits.questions), topics: quota("topics", limits.topics), perQuestion: usage.filter(item => item.resource.startsWith("question:")).map(item => { const id = item.resource.slice(9); return { id, searches: quota(`searches:${id}`, limits.searchesPerQuestion), reads: quota(`reads:${id}`, limits.readsPerQuestion) }; }), guidance: "搜索按问题计数，失败的外部请求也计数；重复成功查询可复用。单项触顶不代表整轮耗尽。沿用原问题 ID，读取已有搜索线索、候选和知识库；supplementalReserve 只预留正文阅读，不增加搜索次数。不足则保存缺口并 needs_research 收尾，不请求重置或反复重试。分析至少两个独立来源；以 topic_submit 的实际 issues 为准，不自行增加第三来源门槛。" };
  }
  async search<T>(ownerId: string, questionId: string, identity: unknown, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    questionId = this.questionId(ownerId, questionId);
    const id = digest({ ownerId, questionId, identity });
    const cached = this.repo.get<{ result: T }>("research_search_cache", id) ?? this.repo.get<{ result: T }>("research_search_cache", digest({ ownerId, questionId: `${ownerId}:${questionId}`, identity }));
    if (cached) return cached.data.result;
    const pending = this.searches.get(id); if (pending) return pending as Promise<T>;
    const work = this.question(ownerId, questionId, async () => {
      this.repo.consume(ownerId, `searches:${questionId}`, this.budget(ownerId).searchesPerQuestion);
      const result = await operation(); signal.throwIfAborted();
      this.repo.put("research_search_cache", id, { ownerId, questionId, result }, 0);
      return result;
    });
    this.searches.set(id, work);
    try { return await work; } finally { this.searches.delete(id); }
  }
  async question<T>(ownerId: string, questionId: string, operation: () => Promise<T>) {
    questionId = this.questionId(ownerId, questionId);
    const token = randomUUID(), budget = this.budget(ownerId);
    this.repo.transaction(() => {
      const now = Date.now(); this.repo.db.prepare("DELETE FROM studio_question_slots WHERE expires_at<=?").run(now);
      const active = this.repo.db.prepare("SELECT DISTINCT question_id FROM studio_question_slots WHERE owner_id=?").all(ownerId) as { question_id: string }[];
      if (!active.some(row => row.question_id === questionId) && active.length >= budget.concurrency) throw new StudioError("RESEARCH_CONCURRENCY", "已有两个问题正在探索，请等待其中一个完成。");
      this.repo.question(ownerId, questionId, budget.questions);
      this.repo.db.prepare("INSERT INTO studio_question_slots VALUES(?,?,?,?)").run(token, ownerId, questionId, now + 45000);
    });
    const heartbeat = setInterval(() => this.repo.db.prepare("UPDATE studio_question_slots SET expires_at=? WHERE token=?").run(Date.now() + 45000, token), 10000); heartbeat.unref();
    try { return await operation(); }
    finally { clearInterval(heartbeat); this.repo.db.prepare("DELETE FROM studio_question_slots WHERE token=?").run(token); }
  }
  /** A reservation prevents concurrent reads from exceeding the round. Exact
   * versions already read are refunded; cached reads do not consume budget. */
  async read(ownerId: string, questionId: string, url: string, supplemental: boolean, refresh: boolean, fetchDocument: () => Promise<RecordEntry<DocumentVersion>>, validate?: (document: DocumentVersion) => void) {
    questionId = this.questionId(ownerId, questionId);
    return this.question(ownerId, questionId, async () => {
      const budget = this.budget(ownerId), id = digest({ ownerId, url: canonicalUrl(url) });
      this.repo.assertActive("document", digest(canonicalUrl(url)).slice(0, 24));
      const previous = this.repo.get<{ documentId: string; version: number }>("research_read_cache", id);
      if (previous && !refresh) {
        const cached = this.repo.get<DocumentVersion>("document_version", `${previous.data.documentId}:${previous.data.version}`);
        if (cached) { this.repo.assertActive("document", cached.data.documentId); validate?.(cached.data); return cached; }
      }
      if (!refresh) {
        const documentId = digest(canonicalUrl(url)).slice(0, 24), known = this.repo.get<{ latest: number }>("document", documentId);
        const cached = known && this.repo.get<DocumentVersion>("document_version", `${documentId}:${known.data.latest}`);
        if (cached) {
          validate?.(cached.data);
          const current = this.repo.get("research_read_cache", id);
          this.repo.put("research_read_cache", id, { ownerId, documentId, version: cached.data.version }, current?.revision ?? 0);
          const versionKey = digest({ ownerId, documentId, version: cached.data.version });
          if (!this.repo.get("research_read_version", versionKey)) this.repo.put("research_read_version", versionKey, { ownerId, documentId, version: cached.data.version }, 0);
          return cached;
        }
      }
      this.repo.transaction(() => {
        this.repo.consume(ownerId, "documents", supplemental ? budget.documents : budget.documents - budget.supplementalReserve);
        this.repo.consume(ownerId, `reads:${questionId}`, budget.readsPerQuestion);
      });
      let document;
      try { document = await fetchDocument(); validate?.(document.data); }
      catch (error) { this.repo.transaction(() => { this.repo.refund(ownerId, "documents"); this.repo.refund(ownerId, `reads:${questionId}`); }); throw error; }
      this.repo.transaction(() => {
        const versionKey = digest({ ownerId, documentId: document.data.documentId, version: document.data.version });
        if (this.repo.get("research_read_version", versionKey)) {
          this.repo.refund(ownerId, "documents"); this.repo.refund(ownerId, `reads:${questionId}`);
        } else this.repo.put("research_read_version", versionKey, { ownerId, documentId: document.data.documentId, version: document.data.version }, 0);
        const current = this.repo.get("research_read_cache", id);
        this.repo.put("research_read_cache", id, { ownerId, documentId: document.data.documentId, version: document.data.version }, current?.revision ?? 0);
      });
      return document;
    });
  }
}
