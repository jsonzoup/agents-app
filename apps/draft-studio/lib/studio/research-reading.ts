import { digest, type DocumentVersion, type EvidenceRef } from "./domain";
import { StudioError, type Conversation, type StudioRepository } from "./repository";

/** A receipt covers exactly the paragraphs returned by a tool, never the entire archive. */
export function recordDocumentReading(repo: StudioRepository, conversation: Conversation, document: DocumentVersion, paragraphs: DocumentVersion["paragraphs"], via: "web_read" | "document_read") {
  if (!paragraphs.length) return;
  const paragraphIds = paragraphs.map(p => p.id);
  const id = digest({ conversationId: conversation.id, documentId: document.documentId, version: document.version, paragraphIds });
  const old = repo.get("research_read", id);
  if (!old) repo.put("research_read", id, { ownerId: conversation.ownerId, conversationId: conversation.id, documentId: document.documentId, version: document.version, hash: document.hash, paragraphIds, via }, 0);
}

export function requirePlanningReads(repo: StudioRepository, researchId: string, refs: EvidenceRef[]) {
  const reads = [...repo.scan<{ documentId: string; version: number; paragraphIds?: string[] }>("research_read", { ownerId: researchId })];
  const missing = refs.filter(ref => !reads.some(read => read.data.documentId === ref.documentId && read.data.version === ref.documentVersion && read.data.paragraphIds?.includes(ref.paragraphId)));
  if (missing.length) throw new StudioError("SERIES_MATERIAL_NOT_READ", "材料原句存在，但本规划尚未读取对应段落。先 document_read 传 documentId、version 和 paragraphIds 精读以下定位，再保存；无需重搜全文。", 422,
    missing.slice(0, 8).map(ref => ({ path: "learning.materials.evidence", code: "paragraph_not_read", message: JSON.stringify({ documentId: ref.documentId, version: ref.documentVersion, paragraphIds: [ref.paragraphId] }) })));
}

export function planningResearchTrail(repo: StudioRepository, researchId: string) {
  const count = (kind: string) => Number((repo.db.prepare("SELECT count(*) n FROM studio_records WHERE kind=? AND json_extract(data,'$.ownerId')=?").get(kind, researchId) as { n: number }).n);
  const sourceReads = Number((repo.db.prepare("SELECT count(*) n FROM studio_records WHERE kind='research_read' AND json_extract(data,'$.ownerId')=? AND json_array_length(json_extract(data,'$.paragraphIds'))>0").get(researchId) as { n: number }).n);
  return { researchId, searches: count("research_search"), sourceReads, knowledgeSearches: count("knowledge_search_receipt"), wikiReads: count("wiki_read_receipt"), note: "次数只表示实际工具回执，不等于资料权威性或完整理解；原文阅读只计实际返回段落，不把归档登记当作精读。具体引用以归档原文为准。" };
}
