import type { StudioRepository } from "./repository";
import { validateEvidence, type EvidenceRef } from "./domain";

export const entityCategories = ["公司", "AI 产品", "AI 术语", "开源项目", "人物", "模型", "机构", "其他"] as const;
export function entityCategory(raw: string): string {
  const value = raw.normalize("NFKC").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (/公司|企业|company|companies|startup/.test(value)) return "公司";
  if (/开源|opensource|repository|^repo$/.test(value)) return "开源项目";
  if (/人物|person|founder|researcher|author|ceo/.test(value)) return "人物";
  if (/模型|model/.test(value)) return "模型";
  if (/机构|组织|大学|研究院|organization|institution|institute/.test(value)) return "机构";
  if (/产品|工具|软件|平台|product|software|platform|application/.test(value)) return "AI 产品";
  if (/术语|概念|技术|方法|框架|term|concept|framework|algorithm/.test(value)) return "AI 术语";
  return "其他";
}
export const entityIdentity = (name: string) => name.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
export type CatalogEntity = { name: string; aliases?: string[]; summary?: string; type: string; evidence?: EvidenceRef[] };
export function validEntityEvidence(repo: StudioRepository, refs: EvidenceRef[] = []) {
  return refs.filter(ref => {
    if (!ref || repo.isDeleted("document", ref.documentId)) return false;
    try { validateEvidence(repo, ref); return true; } catch { return false; }
  });
}
/** Mirrors Wiki name normalization without rewriting existing IDs or references. */
export function entityCatalog(repo: StudioRepository) {
  const groups = new Map<string, { ids: string[]; name: string; type: string; evidence: EvidenceRef[] }>();
  for (const record of repo.scan<CatalogEntity>("knowledge_entity")) {
    const identity = entityIdentity(record.data.name || record.id), previous = groups.get(identity);
    const evidence = validEntityEvidence(repo, record.data.evidence);
    if (previous) { previous.ids.push(record.id); previous.evidence.push(...evidence); if (entityCategory(previous.type) === "其他") previous.type = record.data.type; }
    else groups.set(identity, { ids: [record.id], name: record.data.name || record.id, type: record.data.type || "", evidence });
  }
  return [...groups.values()];
}
export function existingEntity(repo: StudioRepository, name: string) {
  const normalized = entityIdentity(name);
  return [...repo.scan<CatalogEntity>("knowledge_entity")].find(record => entityIdentity(record.data.name || record.id) === normalized);
}
