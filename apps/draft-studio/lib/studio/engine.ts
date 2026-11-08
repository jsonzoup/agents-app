import { z } from "zod";
import { randomUUID } from "node:crypto";
import { StudioRepository, StudioError, type StudioJob, type Conversation } from "./repository";
import { StudioJobs } from "./jobs";
import { digest } from "./domain";
import type { WeKnoraPluginPublicConfig } from "../knowledge-plugins";
import type { BuiltinWeKnoraState } from "../weknora-runtime";
import { knowledgeStatus } from "./knowledge-status";
import { indexDocuments, weKnoraConnectionId } from "./weknora";

export const engineConfigSchema = z.object({
  mode: z.enum(["builtin", "external"]), enabled: z.boolean(), baseUrl: z.string().max(2048),
  apiKey: z.string().max(4096).optional(), clearApiKey: z.boolean().optional(), tenantId: z.string().max(200),
  knowledgeBaseIds: z.array(z.string().min(1).max(200)).max(100), expectedUpdatedAt: z.string().optional(),
}).strict();
type Config = z.infer<typeof engineConfigSchema>;
type Dependencies = {
  embeddingConfigured?: () => Promise<boolean>;
  config: () => Promise<WeKnoraPluginPublicConfig>;
  save: (value: Config) => Promise<WeKnoraPluginPublicConfig>;
  state: () => BuiltinWeKnoraState;
  start: (port: number, options: { force: boolean }) => Promise<BuiltinWeKnoraState>;
  stop: () => Promise<BuiltinWeKnoraState>;
};
const live = {
  embeddingConfigured: async () => Boolean(await (await import("../embeddings")).configuredEmbeddingConfig()),
  config: async () => (await import("../knowledge-plugins")).weKnoraPluginPublicConfig(),
  save: async value => (await import("../knowledge-plugins")).saveWeKnoraPluginConfig(value),
  start: async (port, options) => (await import("../weknora-runtime")).ensureBuiltinWeKnora(port, options),
  stop: async () => (await import("../weknora-runtime")).stopBuiltinWeKnora(),
} satisfies Omit<Dependencies, "state">;

/** UI and Harness share one lifecycle gate. A queued sync already owns its
 * target: configuration cannot change between acceptance and execution. */
export class StudioEngine {
  private ticking = false;
  constructor(private repo: StudioRepository, private jobs: StudioJobs, private dependencies?: Dependencies) {}
  private async providers(): Promise<Dependencies> { return this.dependencies ?? { ...live, state: (await import("../weknora-runtime")).builtinWeKnoraState }; }
  private assertIdle() {
    const active = this.repo.db.prepare("SELECT id FROM studio_records WHERE kind='job' AND json_extract(data,'$.kind')='knowledge_sync' AND status IN ('queued','running','waiting','cancelling') LIMIT 1").get();
    if (active) throw new StudioError("KNOWLEDGE_SYNC_ACTIVE", "资料同步尚未结束，暂时不能修改或停止知识引擎。", 409);
  }
  async control<T>(action: () => Promise<T>): Promise<T> {
    const holder = randomUUID();
    if (!this.repo.acquire("knowledge-control", holder, 30000)) throw new StudioError("KNOWLEDGE_CONTROL_BUSY", "知识引擎正在调整，请稍后重试。", 409);
    // Installation/start may exceed the initial lease; do not allow another
    // request to change the connection while this operation is still running.
    const heartbeat = setInterval(() => this.repo.acquire("knowledge-control", holder, 30000), 10000); heartbeat.unref();
    try { this.assertIdle(); return await action(); } finally { clearInterval(heartbeat); this.repo.release("knowledge-control", holder); }
  }
  async status() {
    const deps = await this.providers();
    const config = await deps.config(), runtime = deps.state();
    const embeddingConfigured = await deps.embeddingConfigured?.() ?? false;
    const active = this.repo.get<{ knowledgeBaseId: string; connectionId?: string; semantic: boolean }>("knowledge_generation", "active")?.data;
    return { config, runtime, automation: { enabled: config.enabled && !this.paused(), last: this.repo.get("knowledge_auto_sync", "latest")?.data }, readiness: knowledgeStatus({ enabled: config.enabled, mode: config.mode, status: runtime.status, embeddingConfigured, semanticAvailable: config.mode === "external" ? Boolean(active?.semantic && active.connectionId === weKnoraConnectionId(config) && config.knowledgeBaseIds.includes(active.knowledgeBaseId)) : Boolean(runtime.semanticAvailable), pending: config.mode === "builtin" && Boolean(runtime.pendingKnowledgeBaseId) }), jobs: this.repo.list<StudioJob>("job", { equals: { kind: "knowledge_sync" }, limit: 10 }) };
  }
  async save(raw: unknown) {
    const input = engineConfigSchema.parse(raw);
    return this.control(async () => {
      const deps = await this.providers(), current = await deps.config();
      if (current.updatedAt !== input.expectedUpdatedAt) throw new StudioError("VERSION_CONFLICT", "知识引擎配置已更新，请重新载入后保存。", 409);
      if (deps.state().status === "preparing" || deps.state().status === "starting") throw new StudioError("KNOWLEDGE_STARTING", "引擎正在准备，请等待完成后修改配置。", 409);
      // Changing an active built-in connection requires an explicit stop, so
      // an in-flight retrieval cannot silently start using another service.
      if (deps.state().status === "running" && (input.mode !== current.mode || input.enabled !== current.enabled)) throw new StudioError("KNOWLEDGE_RUNNING", "请先停止本机引擎，再修改连接方式或启用状态。", 409);
      const saved = await deps.save(input);
      this.setPaused(!input.enabled);
      return { config: saved, runtime: deps.state() };
    });
  }
  async start(port: number) {
    return this.control(async () => {
      const deps = await this.providers(), config = await deps.config();
      if (!config.enabled || config.mode !== "builtin") throw new StudioError("KNOWLEDGE_NOT_BUILTIN", "请先启用本机知识引擎。", 409);
      this.setPaused(false);
      return { runtime: await deps.start(port, { force: true }) };
    });
  }
  async restore(port: number) {
    const deps = await this.providers(), config = await deps.config();
    if (config.enabled && config.mode === "builtin" && !this.paused()) return deps.start(port, { force: false });
  }
  async stop() {
    return this.control(async () => {
      const deps = await this.providers(), config = await deps.config();
      if (config.mode !== "builtin") throw new StudioError("KNOWLEDGE_NOT_BUILTIN", "当前使用外部知识引擎。", 409);
      const runtime = await deps.stop(); this.setPaused(true);
      return { runtime };
    });
  }
  private paused() { return this.repo.get("knowledge_automation", "default")?.data.paused === true; }
  private setPaused(paused: boolean) {
    const old = this.repo.get("knowledge_automation", "default");
    this.repo.put("knowledge_automation", "default", { paused }, old?.revision ?? 0);
  }
  /** Accepted syncs wait for the same runtime; startup never races the worker. */
  async ready(port: number, signal: AbortSignal) {
    const deps = await this.providers(), config = await deps.config();
    if (!config.enabled || this.paused()) throw new StudioError("KNOWLEDGE_DISABLED", "知识引擎已手动停用。", 409);
    if (config.mode !== "builtin") return;
    await this.restore(port);
    const deadline = Date.now() + 20 * 60_000;
    while (deps.state().status !== "running") {
      signal.throwIfAborted();
      if (deps.state().status === "error") throw new StudioError("KNOWLEDGE_START_FAILED", deps.state().detail, 503);
      if (Date.now() >= deadline) throw new StudioError("KNOWLEDGE_START_TIMEOUT", "知识引擎准备超时，原资料与同步检查点保留。", 503);
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
        const timer = setTimeout(done, 500); signal.addEventListener("abort", done, { once: true });
        if (signal.aborted) done();
      });
    }
    signal.throwIfAborted();
  }
  /** Change-driven, durable scheduling. Only known remote checkpoints can
   * retry; new documents cannot hide an uncertain write to the same target. */
  async tick(port: number) {
    if (this.ticking) return; this.ticking = true;
    try {
      await this.control(async () => {
        const deps = await this.providers(), config = await deps.config();
        if (!config.enabled || this.paused()) return;
        await this.restore(port);
        const runtime = deps.state();
        if (config.mode === "builtin" && runtime.status !== "running") return;
        const documents = indexDocuments(this.repo);
        if (!documents.length) return;
        // Built-in v0.8.3 rejects >200k Unicode characters before any write.
        // Legacy unsplit payloads therefore cannot have been accepted; new
        // partition keys are safe. Every genuinely uncertain write still blocks.
        const targets = config.mode === "builtin" ? [runtime.pendingKnowledgeBaseId ?? runtime.knowledgeBaseId].filter(Boolean) as string[] : config.knowledgeBaseIds;
        if (!targets.length) return;
        const connectionId = weKnoraConnectionId(config);
        if (this.repo.db.prepare(`SELECT 1 FROM studio_records s LEFT JOIN studio_records v ON v.kind='document_version' AND v.id=json_extract(s.data,'$.documentId')||':'||json_extract(s.data,'$.version') WHERE s.kind='weknora_sync' AND json_extract(s.data,'$.knowledgeBaseId') IN (${targets.map(() => "?").join(",")}) AND (json_extract(s.data,'$.connectionId') IS NULL OR json_extract(s.data,'$.connectionId')=?) AND json_extract(s.data,'$.status')='submitting' AND json_extract(s.data,'$.remoteId') IS NULL AND (?<>'builtin' OR v.id IS NULL OR length(json_extract(v.data,'$.text'))<=200000 OR json_extract(s.data,'$.part') IS NOT NULL) LIMIT 1`).get(...targets, connectionId ?? "", config.mode)) return;
        const signature = digest({ documents, mode: config.mode, updatedAt: config.updatedAt, target: runtime.pendingKnowledgeBaseId ?? runtime.knowledgeBaseId, model: runtime.embeddingModelId });
        const last = this.repo.get("knowledge_auto_sync", "latest");
        if (last?.data.signature === signature) {
          const job = this.repo.get<StudioJob>("job", String(last.data.jobId));
          // Retry only safe checkpoints: downloads/status/probes, never an
          // uncertain submission, explicit cancellation or failed validation.
          if (job?.data.state === "failed" && job.data.submission === "submitted" && ["WEKNORA_REQUEST_FAILED", "INDEX_PENDING", "KNOWLEDGE_START_FAILED", "KNOWLEDGE_START_TIMEOUT", "JOB_FAILED"].includes(job.data.errorCode ?? "") && job.data.checkpoint && job.data.remoteId && (job.data.attempt ?? 0) < 3 && Date.now() - Date.parse(job.updatedAt) >= 60_000 * 2 ** (job.data.attempt ?? 0)) {
            this.jobs.retry(job.id, `auto-sync-retry:${job.id}:${job.data.attempt ?? 0}`);
          }
          return;
        }
        const generation = this.repo.get<{ documents: { id: string; hash: string }[]; knowledgeBaseId: string }>("knowledge_generation", "active");
        if (config.mode === "builtin" && !runtime.pendingKnowledgeBaseId && generation && digest(generation.data.documents) === digest(documents) && generation.data.knowledgeBaseId === runtime.knowledgeBaseId) return;
        // control owns the lease: enqueue directly instead of reacquiring it.
        const job = this.jobs.submit({ kind: "knowledge_sync", ownerType: "research", ownerId: "knowledge-maintenance", input: {}, config: { originalsOnly: true, verifiedActivation: true } }, `auto-sync:${signature}`);
        this.repo.put("knowledge_auto_sync", "latest", { signature, jobId: job.id, scheduledAt: new Date().toISOString(), documents: documents.length }, last?.revision ?? 0);
      });
    } catch (error) {
      if (!(error instanceof StudioError && ["KNOWLEDGE_CONTROL_BUSY", "KNOWLEDGE_SYNC_ACTIVE"].includes(error.code))) throw error;
    } finally { this.ticking = false; }
  }
  sync(key: string, conversation?: Conversation) {
    const holder = randomUUID();
    if (!this.repo.acquire("knowledge-control", holder, 30000)) throw new StudioError("KNOWLEDGE_CONTROL_BUSY", "知识引擎正在调整，暂未受理同步。", 409);
    try {
      const ownerType = conversation?.ownerType ?? "research", ownerId = conversation?.ownerId ?? "knowledge-maintenance";
      const existing = this.repo.operation(`job:${ownerType}:${ownerId}`, key, digest({ kind: "knowledge_sync", ownerType, ownerId, ...(conversation ? { conversationId: conversation.id } : {}), input: {}, config: { originalsOnly: true, verifiedActivation: true } }));
      if (existing) return existing;
      this.assertIdle();
      return this.jobs.submit({ kind: "knowledge_sync", ownerType, ownerId, ...(conversation ? { conversationId: conversation.id } : {}), input: {}, config: { originalsOnly: true, verifiedActivation: true } }, key);
    } finally { this.repo.release("knowledge-control", holder); }
  }
}
