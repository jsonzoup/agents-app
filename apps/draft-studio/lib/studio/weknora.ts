import { digest, type DocumentVersion } from "./domain";
import { StudioRepository, StudioError } from "./repository";
import type { KnowledgeBackend } from "./knowledge";
import type { JobContext } from "./jobs";

export type WeKnoraConnection = { baseUrl: string; apiKey: string; mode: "builtin" | "external"; tenantId?: string; knowledgeBaseIds: string[]; enabled: boolean; semantic: boolean };
/** Remote IDs are unique only within their service and tenant. No credentials
 * enter the persisted namespace; built-in IDs retain their existing mapping. */
export function weKnoraConnectionId(config: Pick<WeKnoraConnection, "mode" | "baseUrl" | "tenantId">) {
  return config.mode === "external" ? digest({ baseUrl: config.baseUrl.trim().replace(/\/+$/, "").replace(/\/api\/v1$/, ""), tenantId: config.tenantId ?? "" }) : undefined;
}
export function indexDocuments(repo: StudioRepository) {
  return (repo.db.prepare("SELECT v.id,json_extract(v.data,'$.hash') hash FROM studio_records v WHERE v.kind='document_version' AND NOT EXISTS (SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='document:'||json_extract(v.data,'$.documentId')) ORDER BY v.id").all() as { id: string; hash: string }[]);
}
/** Uses the inherited WeKnora service, but maps results to the new immutable
 * original store. Foreign/unregistered hits never become evidence. */
export class StudioWeKnora implements KnowledgeBackend {
  readonly name = "weknora";
  constructor(private repo: StudioRepository, private connection: () => Promise<WeKnoraConnection>, private staging?: { connection: () => Promise<WeKnoraConnection>; activate: (id: string) => Promise<void> }) {}
  private async request<T>(config: WeKnoraConnection, path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
    const base = config.baseUrl.replace(/\/$/, "").replace(/(?:\/api\/v1)?$/, "/api/v1");
    const response = await fetch(`${base}${path}`, { ...init, redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000), headers: { "content-type": "application/json", ...(config.mode === "builtin" ? { authorization: `Bearer ${config.apiKey}` } : { "x-api-key": config.apiKey }), ...(config.tenantId ? { "x-tenant-id": config.tenantId } : {}) } });
    if (!response.ok) throw new StudioError("WEKNORA_REQUEST_FAILED", `知识引擎返回 HTTP ${response.status}。`, 502);
    return await response.json() as T;
  }
  async search(query: string, signal?: AbortSignal) {
    const config = await this.connection();
    if (!config.enabled || !config.baseUrl || !config.knowledgeBaseIds.length) throw new StudioError("WEKNORA_NOT_READY", "知识引擎尚未启用。", 503);
    const warnings: string[] = [];
    const request = (semantic: boolean) => this.request<{ data?: { knowledge_id?: string; content?: string }[] }>(config, "/knowledge-search", { method: "POST", body: JSON.stringify({ query, knowledge_base_ids: config.knowledgeBaseIds, match_count: 20, rerank: { enabled: false }, disable_vector_match: !semantic }) }, signal);
    let result;
    try { result = await request(config.semantic); }
    catch (error) { if (!config.semantic) throw error; result = await request(false); warnings.push("语义服务不可用，WeKnora 已降级为关键词检索。"); }
    const references: { documentId: string; documentVersion: number; paragraphId?: string }[] = [];
    for (const hit of result.data ?? []) {
      if (!hit.knowledge_id) continue;
      const connectionId = weKnoraConnectionId(config);
      const mapping = this.repo.get<{ documentId: string; version: number; knowledgeBaseId: string }>("weknora_document", connectionId ? `${connectionId}:${hit.knowledge_id}` : hit.knowledge_id);
      if (!mapping || !config.knowledgeBaseIds.includes(mapping.data.knowledgeBaseId)) continue;
      if (this.repo.isDeleted("document", mapping.data.documentId)) continue;
      const document = this.repo.get<DocumentVersion>("document_version", `${mapping.data.documentId}:${mapping.data.version}`)?.data;
      for (const paragraph of document?.paragraphs ?? []) {
        if (hit.content && (hit.content.includes(paragraph.text) || paragraph.text.includes(hit.content))) references.push({ documentId: document!.documentId, documentVersion: document!.version, paragraphId: paragraph.id });
      }
    }
    // Readiness has its own actionable status panel; normal keyless keyword
    // mode is not a query error. Runtime failures still surface as warnings.
    return { references, warnings };
  }
  /** Full immutable versions only; ambiguous remote submission requires inspection.
   * No automatic resubmission after an unknown remote outcome. */
  async sync(document: DocumentVersion, signal?: AbortSignal, target?: WeKnoraConnection, part?: number): Promise<import("./repository").RecordEntry<Record<string, unknown>>> {
    this.repo.assertActive("document", document.documentId);
    const config = target ?? await this.connection(), knowledgeBaseId = config.knowledgeBaseIds[0];
    if (!config.enabled || !knowledgeBaseId) throw new StudioError("WEKNORA_NOT_READY", "知识引擎尚未启用。", 503);
    // WeKnora manual originals are limited to 200k characters. Partition only
    // the retrieval projection; every part still resolves to the exact original.
    if (part === undefined && document.text.length > 180000) {
      let last: import("./repository").RecordEntry<Record<string, unknown>> | undefined, complete = true;
      for (let start = 0, index = 0; start < document.text.length; index++) {
        let end = Math.min(start + 170000, document.text.length);
        if (end < document.text.length && /[\uD800-\uDBFF]/.test(document.text[end - 1])) end--;
        const result = await this.sync({ ...document, title: `${document.title.slice(0, 220)} · ${index + 1}`, text: document.text.slice(start, end) }, signal, config, index);
        last = result; complete = complete && result.data.status === "indexed"; start = end;
      }
      return { ...last!, data: { ...last!.data, status: complete ? "indexed" : "indexing" } };
    }
    const connectionId = weKnoraConnectionId(config);
    const id = digest({ ...(connectionId ? { connectionId } : {}), knowledgeBaseId, documentId: document.documentId, version: document.version, ...(part === undefined ? {} : { part, partitionVersion: 1 }) });
    if (connectionId && this.repo.get("weknora_sync", digest({ knowledgeBaseId, documentId: document.documentId, version: document.version, ...(part === undefined ? {} : { part, partitionVersion: 1 }) }))) throw new StudioError("INDEX_CONNECTION_UNVERIFIED", "历史同步记录没有服务归属，请先核实原连接；不会向新服务自动重复提交。", 409);
    const previous = this.repo.get<{ status: string; remoteId?: string }>("weknora_sync", id);
    if (previous?.data.status === "indexed") return previous;
    if (previous && !previous.data.remoteId) throw new StudioError("REMOTE_STATUS_UNKNOWN", "上次提交状态不确定，请核实远端，禁止盲目重提。");
    let remoteId = previous?.data.remoteId;
    if (!remoteId) {
      const pending = this.repo.put("weknora_sync", id, { status: "submitting", ...(connectionId ? { connectionId } : {}), knowledgeBaseId, documentId: document.documentId, version: document.version, hash: document.hash, ...(part === undefined ? {} : { part }) }, 0);
      const response = await this.request<{ data?: { id?: string } }>(config, `/knowledge-bases/${encodeURIComponent(knowledgeBaseId)}/knowledge/manual`, { method: "POST", body: JSON.stringify({ title: document.title, content: document.text, status: "publish" }) }, signal);
      remoteId = response.data?.id; if (!remoteId) throw new StudioError("REMOTE_STATUS_UNKNOWN", "远端未返回文档标识，请核实提交状态。");
      this.repo.transaction(() => {
        this.repo.put("weknora_sync", id, { ...pending.data, status: "indexing", remoteId }, pending.revision);
        this.repo.put("weknora_document", connectionId ? `${connectionId}:${remoteId}` : remoteId!, { knowledgeBaseId, documentId: document.documentId, version: document.version, hash: document.hash }, 0);
      });
    }
    const result = await this.request<{ data?: { parse_status?: string; error_message?: string } }>(config, `/knowledge/${encodeURIComponent(remoteId)}`, {}, signal);
    const current = this.repo.get("weknora_sync", id)!;
    if (result.data?.parse_status === "failed") {
      // Explicit interrupted parse is a known outcome. Reparse the existing
      // remote ID once; persist before the request so a lost response cannot
      // trigger duplicate retries after restart.
      if (config.mode === "builtin" && result.data.error_message === "Task interrupted due to application restart" && !current.data.reparseRequestedAt) {
        const repairing = this.repo.put("weknora_sync", id, { ...current.data, reparseRequestedAt: new Date().toISOString(), status: "indexing" }, current.revision);
        await this.request(config, `/knowledge/${encodeURIComponent(remoteId)}/reparse`, { method: "POST", body: "{}" }, signal);
        return repairing;
      }
      throw new StudioError("INDEX_FAILED", "原文索引失败，权威资料和旧检索索引保留。", 422);
    }
    return this.repo.put("weknora_sync", id, { ...current.data, status: result.data?.parse_status === "completed" ? "indexed" : "indexing" }, current.revision);
  }
  /** Snapshots all registered immutable versions. Activation is permitted only
   * after parsing, actual paragraph recall and a final source-set check. */
  async syncAll(context: JobContext) {
    const config = await (this.staging?.connection() ?? this.connection()), knowledgeBaseId = config.knowledgeBaseIds[0];
    if (!config.enabled || !knowledgeBaseId) throw new StudioError("WEKNORA_NOT_READY", "知识引擎尚未启用。", 503);
    const connectionId = weKnoraConnectionId(config);
    const checkpoint = context.savedCheckpoint as { knowledgeBaseId: string; connectionId?: string; documents: { id: string; hash: string }[] } | undefined;
    if (checkpoint && (checkpoint.knowledgeBaseId !== knowledgeBaseId || checkpoint.connectionId !== connectionId)) throw new StudioError("INDEX_TARGET_CHANGED", "索引目标已改变，保留旧索引与同步检查点，未切换。", 422);
    const documents = checkpoint?.documents ?? indexDocuments(this.repo);
    if (!documents.length) throw new StudioError("INDEX_EMPTY", "没有已登记全文，不能以空索引替换当前索引。", 422);
    const generationId = digest({ knowledgeBaseId, documents });
    const state = () => ({ knowledgeBaseId, documents, generationId, ...(connectionId ? { connectionId } : {}) });
    context.checkpoint(state(), knowledgeBaseId);
    for (const entry of documents) {
      context.signal.throwIfAborted();
      const document = this.repo.get<DocumentVersion>("document_version", entry.id);
      if (!document || document.data.hash !== entry.hash) throw new StudioError("INDEX_INPUT_CHANGED", "冻结的原文版本发生变化，未切换索引。", 422);
      let indexed = false;
      const deadline = Date.now() + 5 * 60_000;
      while (!indexed && Date.now() < deadline) {
        context.signal.throwIfAborted();
        const result = await this.sync(document.data, context.signal, config);
        indexed = result.data.status === "indexed";
        if (!indexed) await new Promise<void>(resolve => { const timer = setTimeout(done, 1000); function done() { clearTimeout(timer); context.signal.removeEventListener("abort", done); resolve(); } context.signal.addEventListener("abort", done, { once: true }); });
      }
      if (!indexed) throw new StudioError("INDEX_PENDING", "原文索引尚未完成，检查点已保存，当前索引保留。", 422);
      context.checkpoint({ ...state(), indexedDocumentId: entry.id }, knowledgeBaseId);
    }
    // Probe first, middle and last originals. Validate actual returned chunk
    // text and its registered remote mapping, not merely a nonempty response.
    const probes = [...new Set([0, Math.floor(documents.length / 2), documents.length - 1])];
    for (const index of probes) {
      const document = this.repo.get<DocumentVersion>("document_version", documents[index].id)!.data;
      const result = await this.request<{ data?: { knowledge_id?: string; content?: string }[] }>(config, "/knowledge-search", { method: "POST", body: JSON.stringify({ query: document.title.slice(0, 120), knowledge_base_ids: [knowledgeBaseId], match_count: 20, rerank: { enabled: false }, disable_vector_match: !config.semantic }) }, context.signal);
      if (!result.data?.some(hit => {
        const mapping = hit.knowledge_id && this.repo.get<{ knowledgeBaseId: string; documentId: string; version: number }>("weknora_document", connectionId ? `${connectionId}:${hit.knowledge_id}` : hit.knowledge_id);
        return mapping && mapping.data.knowledgeBaseId === knowledgeBaseId && mapping.data.documentId === document.documentId && mapping.data.version === document.version && hit.content?.trim() && document.text.includes(hit.content.trim());
      })) throw new StudioError("INDEX_RECALL_FAILED", "新索引未召回指定版本的原文片段，保留当前索引。", 422);
    }
    const current = indexDocuments(this.repo);
    if (digest(current) !== digest(documents)) throw new StudioError("INDEX_SOURCE_SET_CHANGED", "同步期间新增或更新了原文，请再次同步；旧索引保留。", 422);
    context.signal.throwIfAborted();
    await this.staging?.activate(knowledgeBaseId);
    const old = this.repo.get("knowledge_generation", "active");
    return this.repo.put("knowledge_generation", "active", { ...state(), probes: probes.map(index => documents[index].id), activatedAt: new Date().toISOString(), semantic: config.semantic }, old?.revision ?? 0);
  }
}
