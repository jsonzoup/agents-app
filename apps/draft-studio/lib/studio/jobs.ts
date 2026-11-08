import { randomUUID } from "node:crypto";
import { digest } from "./domain";
import { StudioRepository, StudioError, type StudioJob, type RecordEntry } from "./repository";
import { StudioEffects } from './effects';
export type JobContext = { signal: AbortSignal; savedCheckpoint?: unknown; remoteId?: string; checkpoint: (data: unknown, remoteId?: string) => void; submitting: () => void };
type Handler = (input: unknown, context: JobContext) => Promise<unknown>;
const terminal = new Set(["succeeded", "failed", "cancelled", "interrupted"]);
export class StudioJobs {
  private handlers = new Map<string, Handler>();
  private resumable = new Set<string>();
  private localResumable = new Set<string>();
  private active = new Map<string, AbortController>();
  private draining = false;
  private recovering = false;
  private holder = randomUUID();
  private effects: StudioEffects;
  private waiters = new Map<string, Set<() => void>>();
  private tasks = new Set<Promise<unknown>>();
  private closed = false;
  constructor(readonly repo: StudioRepository, readonly concurrency = 2, private onSettled?: (job: RecordEntry<StudioJob>) => Promise<void>, private kindConcurrency?: Readonly<Record<string, number>>) {
    this.effects = new StudioEffects(repo);
    if (this.onSettled) this.effects.handle<{ outboxId: string }>('job-result', async ({ outboxId }) => {
      const entry = repo.get<{ jobId: string; status: string; job?: RecordEntry<StudioJob> }>('job_outbox', outboxId);
      if (!entry || entry.data.status !== 'pending' || !this.onSettled || this.closed) return;
      await this.onSettled(entry.data.job ?? this.read(entry.data.jobId));
      if (!repo.db.isOpen) return;
      const current = repo.get('job_outbox', outboxId);
      if (current?.revision === entry.revision) repo.put('job_outbox', outboxId, { ...entry.data, status: 'delivered' }, entry.revision);
    });
  }
  register(kind: string, handler: Handler, options: { resumeRemote?: boolean; resumeLocal?: boolean } = {}) { this.handlers.set(kind, handler); if (options.resumeRemote) this.resumable.add(kind); if (options.resumeLocal) this.localResumable.add(kind); queueMicrotask(() => void this.drain()); }
  submit(job: Omit<StudioJob, "state">, key: string): RecordEntry<StudioJob> {
    return this.repo.once(`job:${job.ownerType}:${job.ownerId}`, key, digest(job), () => this.enqueue(job));
  }
  /** Caller owns the transaction/idempotency when charging a shared budget. */
  enqueue(job: Omit<StudioJob, "state">): RecordEntry<StudioJob> {
    if (this.repo.isDeleted(job.ownerType, job.ownerId)) throw new StudioError("OWNER_DELETED", "作品已删除，不能创建任务。", 410);
    if (this.closed) throw new StudioError("HOST_CLOSING", "执行宿主正在停止，未受理新任务。", 503);
    const saved = this.repo.put("job", randomUUID(), { ...job, state: "queued" as const }, 0);
    this.repo.afterCommit(() => { queueMicrotask(() => void this.drain()); }); return saved;
  }
  update(id: string, patch: Partial<StudioJob>) {
    return this.repo.transaction(() => {
      const old = this.read(id); const saved = this.repo.put("job", id, { ...old.data, ...patch }, old.revision);
      if (saved.data.conversationId) {
        this.repo.append(saved.data.conversationId, "job", { jobId: id, state: saved.data.state, kind: saved.data.kind });
        if (terminal.has(saved.data.state) || saved.data.state === "interrupted") {
          const outboxId = `${id}:${saved.data.state}${saved.data.attempt ? `:${saved.data.attempt}` : ""}`;
          if (!this.repo.get("job_outbox", outboxId)) {
            this.repo.put("job_outbox", outboxId, { jobId: id, status: "pending", job: saved }, 0);
            if (this.onSettled) this.effects.enqueue('job-result', outboxId, { outboxId });
          }
        }
      }
      this.repo.afterCommit(() => { for (const wake of [...(this.waiters.get(id) ?? [])]) wake(); });
      return saved;
    });
  }
  /** The terminal state and outbox commit together. Delivery can be replayed;
   * the receiver must durably deduplicate the stable job-result key. */
  deliver(): Promise<void> {
    if (!this.onSettled || this.closed) return Promise.resolve();
    this.effects.kick();
    const task = this.effects.idle();
    this.tasks.add(task); void task.finally(() => this.tasks.delete(task)).catch(() => undefined);
    return task;
  }
  read(id: string) { const job = this.repo.get<StudioJob>("job", id); if (!job) throw new StudioError("JOB_NOT_FOUND", "任务不存在。", 404); return job; }
  async drain() {
    if (this.draining || this.recovering || this.closed || !this.repo.db.isOpen || !this.handlers.size) return; this.draining = true;
    try {
      const kinds = [...this.handlers.keys()];
      const counts = new Map<string, number>();
      for (const id of this.active.keys()) { const kind = this.read(id).data.kind; counts.set(kind, (counts.get(kind) ?? 0) + 1); }
      const queued = (this.repo.db.prepare(`WITH ready AS (
        SELECT id,created_at,row_number() OVER (PARTITION BY json_extract(data,'$.kind') ORDER BY CASE WHEN json_extract(data,'$.kind')='image_generate' AND json_extract(data,'$.input.format') IN ('cover_portrait','cover_landscape','cover_toutiao','cover_toutiao_list') THEN 0 ELSE 1 END,created_at,id) position
        FROM studio_records j WHERE kind='job' AND status='queued' AND json_extract(data,'$.kind') IN (${kinds.map(() => "?").join(",")}) AND NOT EXISTS(SELECT 1 FROM studio_records predecessor WHERE predecessor.kind='job' AND predecessor.id=json_extract(j.data,'$.input.previousJobId') AND predecessor.status IN ('queued','running','waiting','cancelling'))
      ) SELECT ready.id FROM ready JOIN studio_records ranked ON ranked.id=ready.id AND ranked.kind='job' WHERE position<=100 ORDER BY CASE WHEN json_extract(ranked.data,'$.kind') IN ('quality_review','research_review','voice_generate') THEN 0 WHEN json_extract(ranked.data,'$.kind') IN ('image_generate','video_render') THEN 1 WHEN json_extract(ranked.data,'$.kind') IN ('knowledge_build','entity_profile','knowledge_sync') THEN 3 ELSE 2 END,position,ready.created_at,ready.id`).all(...kinds) as { id: string }[]).map(row => this.read(row.id));
      for (const job of queued) {
        if (this.repo.isDeleted(job.data.ownerType, job.data.ownerId)) { this.cancel(job.id); continue; }
        if (this.active.size >= this.concurrency) break;
        // Slow image polling must not occupy every slot ahead of speech or
        // rendering. Covers unblock delivery before optional illustrations;
        // retain FIFO within each priority and bound provider pressure.
        const kind = job.data.kind;
        if (this.kindConcurrency && (counts.get(kind) ?? 0) >= (this.kindConcurrency[kind] ?? 2)) continue;
        const handler = this.handlers.get(job.data.kind); if (!handler) continue;
        if (!this.repo.acquire(`job:${job.id}`, this.holder)) continue;
        if (this.read(job.id).data.state !== "queued") { this.repo.release(`job:${job.id}`, this.holder); continue; }
        const controller = new AbortController(); this.active.set(job.id, controller); this.update(job.id, { state: "running" });
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
        const ownedUpdate = (patch: Partial<StudioJob>) => this.repo.transaction(() => {
          if (!this.repo.owns(`job:${job.id}`, this.holder)) { controller.abort(); throw new StudioError("JOB_LEASE_LOST", "任务执行租约已失效，停止写入并保留原检查点。", 409); }
          return this.update(job.id, patch);
        });
        const heartbeat = setInterval(() => { if (["cancelling", "cancelled"].includes(this.read(job.id).data.state) || !this.repo.acquire(`job:${job.id}`, this.holder)) controller.abort(); }, 1000); heartbeat.unref();
        const execution = Promise.resolve().then(() => handler(job.data.input, { signal: controller.signal, savedCheckpoint: job.data.checkpoint, remoteId: job.data.remoteId, submitting: () => { ownedUpdate({ submission: "unknown" }); }, checkpoint: (checkpoint, remoteId) => { ownedUpdate({ checkpoint, ...(remoteId ? { remoteId, submission: "submitted" } : {}) }); } }))
          .then(result => ownedUpdate({ result, state: this.read(job.id).data.state === "cancelling" ? "cancelled" : controller.signal.aborted ? this.closed ? "interrupted" : "cancelled" : "succeeded", ...(controller.signal.aborted && this.closed && this.read(job.id).data.state !== "cancelling" ? { errorCode: "HOST_SUSPENDED" } : {}) }))
          .catch(error => {
            // A former executor must never overwrite a successor's checkpoint or verdict.
            if (!this.repo.owns(`job:${job.id}`, this.holder)) return;
            const suspended = controller.signal.aborted && this.closed && this.read(job.id).data.state !== "cancelling";
            return ownedUpdate({ errorCode: suspended ? "HOST_SUSPENDED" : controller.signal.aborted ? "JOB_CANCELLED" : error instanceof StudioError ? error.code : "JOB_FAILED", error: suspended ? "宿主已停止，保留原任务和检查点，重启后按安全条件恢复。" : controller.signal.aborted ? "已停止任务，已提交远端操作的状态需继续核实。" : error instanceof StudioError ? error.message : "任务执行失败，已保留检查点。", state: suspended ? "interrupted" : controller.signal.aborted ? "cancelled" : "failed" });
          })
          .finally(async () => { clearInterval(heartbeat); if (this.repo.db.isOpen) this.repo.release(`job:${job.id}`, this.holder); this.active.delete(job.id); await this.deliver(); void this.drain(); });
        this.tasks.add(execution); void execution.finally(() => this.tasks.delete(execution)).catch(() => undefined);
      }
    } finally { this.draining = false; }
  }
  cancel(id: string) {
    const job = this.read(id); if (terminal.has(job.data.state)) return job;
    this.repo.afterCommit(() => this.active.get(id)?.abort());
    const saved = this.update(id, { state: ["running", "waiting", "cancelling"].includes(job.data.state) ? "cancelling" : "cancelled" });
    if (saved.data.state === "cancelled") this.repo.afterCommit(() => { queueMicrotask(() => void this.deliver()); });
    return saved;
  }
  retryStatus(job: RecordEntry<StudioJob>) {
    const stopped = ["failed", "interrupted", "cancelled"].includes(job.data.state);
    const remote = job.data.submission === "submitted" && !!job.data.remoteId && this.resumable.has(job.data.kind);
    const local = this.localResumable.has(job.data.kind) && !!job.data.checkpoint && !job.data.submission;
    const unstarted = job.data.state === "cancelled" && !job.data.submission && !job.data.checkpoint && !job.data.remoteId && !job.data.error;
    const allowed = stopped && (remote || local || unstarted);
    return { allowed, action: allowed ? "job_retry" : "none", reason: allowed ? "可安全续接原任务。" : job.data.submission === "unknown" ? "远端状态未知；不要重复调用job_retry或重新提交。其他可执行任务可继续。" : "任务当前不可续接。" };
  }
  retry(id: string, idempotencyKey: string) {
    if (this.closed) throw new StudioError("HOST_CLOSING", "执行宿主正在停止，未受理重试。", 503);
    return this.repo.once(`job-retry:${id}`, idempotencyKey, digest(id), () => {
      const job = this.read(id);
      if (!["failed", "interrupted", "cancelled"].includes(job.data.state)) throw new StudioError("JOB_NOT_RETRYABLE", "任务仍在运行或已经成功，不能重复执行。", 422);
      const remoteResume = job.data.submission === "submitted" && job.data.remoteId && this.resumable.has(job.data.kind);
      const localResume = this.localResumable.has(job.data.kind) && job.data.checkpoint && !job.data.submission;
      const neverStarted = job.data.state === "cancelled" && !job.data.submission && !job.data.checkpoint && !job.data.remoteId && !job.data.error;
      if (!remoteResume && !localResume && !neverStarted) throw new StudioError("REMOTE_STATUS_UNKNOWN", "无法确认重复执行是否安全，已保留原任务；不能盲目重试。", 422);
      const saved = this.update(id, { state: "queued", attempt: (job.data.attempt ?? 0) + 1, error: undefined, errorCode: undefined, result: undefined });
      this.repo.afterCommit(() => { queueMicrotask(() => void this.drain()); }); return saved;
    });
  }
  async wait(id: string, timeoutMs = 5000, signal?: AbortSignal) {
    if (terminal.has(this.read(id).data.state) || timeoutMs <= 0 || signal?.aborted || this.closed) return this.read(id);
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); listeners.delete(check); if (!listeners.size) this.waiters.delete(id); resolve(); };
      const check = () => { if (this.closed || terminal.has(this.read(id).data.state)) finish(); };
      const listeners = this.waiters.get(id) ?? new Set<() => void>();
      this.waiters.set(id, listeners); listeners.add(check);
      const timer = setTimeout(finish, Math.min(55_000, Math.max(0, timeoutMs)));
      signal?.addEventListener('abort', finish, { once: true });
      if (signal?.aborted) finish(); else check();
    });
    return this.read(id);
  }
  recover() {
    if (this.closed) return;
    this.recovering = true;
    try { for (const job of this.repo.scan<StudioJob>("job")) {
      if (this.repo.isDeleted(job.data.ownerType, job.data.ownerId)) { this.cancel(job.id); continue; }
      if ((["running", "waiting", "cancelling"].includes(job.data.state) || job.data.state === "interrupted" && job.data.errorCode === "HOST_SUSPENDED") && !this.active.has(job.id) && this.repo.acquire(`job:${job.id}`, this.holder)) {
        if (job.data.state === "cancelling") {
          this.update(job.id, { state: "cancelled", errorCode: "JOB_CANCELLED", error: "停止请求已保留；已提交远端操作的状态仍需核实，不会自动重提。" });
          this.repo.release(`job:${job.id}`, this.holder); continue;
        }
        const safeResume = job.data.submission === "submitted" && job.data.remoteId && this.resumable.has(job.data.kind) || !job.data.submission && job.data.checkpoint && this.localResumable.has(job.data.kind);
        this.update(job.id, { state: safeResume ? "queued" : "interrupted", errorCode: safeResume ? undefined : "RECOVERY_REQUIRED", error: safeResume ? undefined : job.data.submission === "unknown" ? "远端提交状态不确定，禁止自动重提。" : "宿主已重启，任务保留检查点等待安全恢复。" });
        this.repo.release(`job:${job.id}`, this.holder);
      }
    } } finally { this.recovering = false; }
    // One startup migration of legacy pending receipts, never scan delivered history per completion.
    if (this.onSettled) for (const entry of this.repo.scan('job_outbox', { status: 'pending' })) {
      if (!this.repo.db.prepare('SELECT 1 FROM studio_effects WHERE kind=? AND key=?').get('job-result', entry.id)) this.effects.enqueue('job-result', entry.id, { outboxId: entry.id });
    }
    void this.deliver(); void this.drain();
  }
  /** Flush cancellation/checkpoints before the repository or Context closes.
   * Queued work remains durable; shutdown never resubmits remote work. */
  async close() {
    this.closed = true;
    for (const listeners of [...this.waiters.values()]) for (const wake of [...listeners]) wake();
    for (const controller of this.active.values()) controller.abort();
    await this.effects.close();
    await Promise.allSettled([...this.tasks]);
  }
}
