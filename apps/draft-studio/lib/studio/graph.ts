import type { Workspace, Source, KnowledgeEntity, KnowledgeRelation } from "../types";
import type { DocumentVersion, EvidenceRef } from "./domain";
import { StudioRepository } from "./repository";
import type { KnowledgeBackend } from "./knowledge";
import { matchedEntities } from "./knowledge-terms";
import { supportedEntitySummary, validEntityEvidence } from "./entity-catalog";
// Keep the module lazy: a host that never used graph recall has no worker to
// initialize or stop during shutdown.
let loadedGraph: Promise<typeof import("../knowledge-graph")> | undefined;

export function graphWorkspace(repo: StudioRepository): Workspace {
  const sources: Source[] = [...repo.scan<DocumentVersion>("document_version")].map(record => ({
    id: record.id, title: record.data.title, url: record.data.url, publisher: record.data.publisher, publishedAt: record.data.publishedAt ?? "",
    capturedAt: record.data.fetchedAt, eventDate: "", kind: "资料摘录", direction: "科研", excerpt: record.data.text, facts: "", interpretation: "", unknowns: "", verification: "已核对",
  }));
  const entities: KnowledgeEntity[] = [...repo.scan<{ name: string; aliases: string[]; summary?: string; type: string; evidence: EvidenceRef[] }>("knowledge_entity")].map(record => ({
    id: record.id, name: record.data.name, type: record.data.type, summary: supportedEntitySummary(repo, record.data), aliases: record.data.aliases, sourceIds: [...new Set(validEntityEvidence(repo, record.data.evidence).map(ref => `${ref.documentId}:${ref.documentVersion}`))], updatedAt: record.updatedAt,
  })).filter(entity => entity.sourceIds.length > 0);
  const relations: KnowledgeRelation[] = [...repo.scan<{ fromId: string; toId: string; predicate: string; explanation: string; evidence: EvidenceRef[] }>("knowledge_relation")].map(record => ({
    id: record.id, fromId: record.data.fromId, toId: record.data.toId, label: `${record.data.predicate}：${record.data.explanation}`, sourceIds: [...new Set(validEntityEvidence(repo, record.data.evidence).map(ref => `${ref.documentId}:${ref.documentVersion}`))],
  })).filter(relation => relation.sourceIds.length > 0 && entities.some(entity => entity.id === relation.fromId) && entities.some(entity => entity.id === relation.toId));
  return { sources, entities, relations, topics: [], drafts: [], sites: [], runs: [], topicRuns: [], settings: { frequencyHours: 24, topicsPerRun: 6, topicMix: { frontier: 0, company: 0, industry: 0, humanities: 0 }, autoCollect: false } } as unknown as Workspace;
}
export class StudioGraph implements KnowledgeBackend {
  readonly name = "kuzu";
  constructor(private repo: StudioRepository) {}
  async inspect(query: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { queryKnowledgeGraph } = await (loadedGraph ??= import("../knowledge-graph"));
    const aliases = matchedEntities(this.repo, query).map(entity => (JSON.parse(entity.data) as { name: string }).name);
    const result = await queryKnowledgeGraph(graphWorkspace(this.repo), aliases[0] ?? query);
    signal?.throwIfAborted(); return result;
  }
  async search(query: string, signal?: AbortSignal) {
    const graph = await this.inspect(query, signal);
    signal?.throwIfAborted();
    const ids = new Set([...graph.sources.map(source => source.id), ...graph.entities.flatMap(entity => entity.sources.map(source => source.id))]);
    return { references: [...ids].flatMap(id => { const document = this.repo.get<DocumentVersion>("document_version", id); return document ? [{ documentId: document.data.documentId, documentVersion: document.data.version }] : []; }) };
  }
  async inspectLegacy(query: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const workspace = { sources: [], entities: [], relations: [], topics: [], drafts: [], sites: [], runs: [], topicRuns: [], settings: {} } as unknown as Workspace;
    if (this.repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_records'").get()) {
      for (const collection of ["sources", "entities", "relations"] as const) {
        const rows = this.repo.db.prepare("SELECT payload FROM workspace_records WHERE collection=? ORDER BY position,id").all(collection) as { payload: string }[];
        (workspace[collection] as unknown[]) = rows.map(row => JSON.parse(row.payload));
      }
    }
    const { queryKnowledgeGraph } = await (loadedGraph ??= import("../knowledge-graph"));
    const result = await queryKnowledgeGraph(workspace, query);
    signal?.throwIfAborted(); return { ...result, provenance: "legacy_unverified" as const };
  }
  static async close() { if (loadedGraph) await (await loadedGraph).closeKnowledgeGraph(); }
}
