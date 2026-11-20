import type { StudioRepository } from "./repository";
import { StudioError } from "./repository";
import { entityCatalog, entityIdentity, supportedEntitySummary, validEntityEvidence, type CatalogEntity } from "./entity-catalog";
import type { KnowledgeGraphResult } from "../types";
import type { DocumentVersion, EvidenceRef } from "./domain";

/** Lightweight index: no document reads or graph construction. */
export function knowledgeEntries(repo: StudioRepository, query: string, offset: number, limit: number) {
  const rows = repo.db.prepare(`SELECT id, coalesce(json_extract(data,'$.name'),id) name, coalesce(json_extract(data,'$.type'),'') type, coalesce(json_extract(data,'$.aliases'),'[]') aliases, json_array_length(coalesce(json_extract(data,'$.evidence'),'[]')) has_source FROM studio_records WHERE kind='knowledge_entity' ORDER BY created_at,id`).all() as {id:string;name:string;type:string;aliases:string;has_source:number}[];
  const groups = new Map<string, { id:string; name:string; type:string; aliases:string[]; hasSource:boolean }>();
  for (const row of rows) { const identity=entityIdentity(row.name || row.id); const aliases=JSON.parse(row.aliases) as string[]; const current=groups.get(identity); if(current) { current.aliases.push(...aliases,row.name); current.hasSource ||= Boolean(row.has_source); } else groups.set(identity,{id:row.id,name:row.name,type:row.type,aliases,hasSource:Boolean(row.has_source)}); }
  const q=query.normalize("NFKC").trim().toLocaleLowerCase();
  const items=[...groups.values()].filter(item=>!q||[item.name,...item.aliases].some(value=>value.normalize("NFKC").toLocaleLowerCase().includes(q))).sort((a,b)=>a.name.localeCompare(b.name,"zh-CN")||a.id.localeCompare(b.id));
  return {total:items.length,items:items.slice(offset,offset+limit).map(({id,name,type,hasSource})=>({id,name,type,hasSource})),offset,limit};
}

/** Details validate only this entry's sources and its directly connected relations. */
export function knowledgeEntry(repo: StudioRepository, id: string) {
  const target=repo.get<CatalogEntity>("knowledge_entity",id); if(!target) throw new StudioError("NOT_FOUND","知识词条不存在。",404);
  const identity=entityIdentity(target.data.name||target.id);
  const related=[...repo.scan<CatalogEntity>("knowledge_entity")].filter(row=>entityIdentity(row.data.name||row.id)===identity);
  const ids=new Set(related.map(row=>row.id));
  const sources=new Map<string,{id:string;title:string;url:string;summary:string;category:string;quotes:string[]}>();
  for(const row of related) for(const ref of validEntityEvidence(repo,row.data.evidence)) {const doc=repo.get<DocumentVersion>("document_version",`${ref.documentId}:${ref.documentVersion}`)?.data;if(doc){const key=`${ref.documentId}:${ref.documentVersion}`,existing=sources.get(key);if(existing){if(!existing.quotes.includes(ref.quote))existing.quotes.push(ref.quote);}else sources.set(key,{id:key,title:doc.title,url:doc.url,summary:"",category:doc.publisher,quotes:[ref.quote]});}}
  const relations=[...repo.scan<{fromId:string;toId:string;predicate:string;explanation:string;relationType?:string;alternatives?:string[];evidence:EvidenceRef[]}>("knowledge_relation")].filter(row=>ids.has(row.data.fromId)||ids.has(row.data.toId)).flatMap(row=>{
    const refs=validEntityEvidence(repo,row.data.evidence),from=repo.get<CatalogEntity>("knowledge_entity",row.data.fromId),to=repo.get<CatalogEntity>("knowledge_entity",row.data.toId);
    if(!refs.length||!from||!to)return [];
    const evidence=refs.flatMap(ref=>{const doc=repo.get<DocumentVersion>("document_version",`${ref.documentId}:${ref.documentVersion}`)?.data;return doc?[{id:`${ref.documentId}:${ref.documentVersion}`,title:doc.title,url:doc.url,summary:"",category:doc.publisher,quote:ref.quote}]:[];});
    return [{fromId:ids.has(from.id)?target.id:from.id,fromName:from.data.name,toId:ids.has(to.id)?target.id:to.id,toName:to.data.name,predicate:row.data.predicate,explanation:row.data.explanation,relationType:row.data.relationType,alternatives:row.data.alternatives??[],evidence}];
  });
  const summary = supportedEntitySummary(repo, target.data) || related.map(row => supportedEntitySummary(repo, row.data)).find(Boolean) || "";
  return {id:target.id,name:target.data.name,type:target.data.type,revision:target.revision,updatedAt:target.updatedAt,aliases:[...new Set(related.flatMap(row=>row.data.aliases??[]))].filter(name=>entityIdentity(name)!==identity),summary,sources:[...sources.values()],relations};
}

/** Wiki nodes use persisted entry IDs, including duplicate-name aliases. No
 * synthetic analysis-graph IDs may escape into article navigation. */
export function knowledgeWikiGraph(repo: StudioRepository, query = "", focus = "") {
  const catalog = entityCatalog(repo).filter(group => group.evidence.length > 0);
  const records = new Map([...repo.scan<CatalogEntity>("knowledge_entity")].map(row => [row.id, row]));
  const canonical = new Map(catalog.flatMap(group => group.ids.map(id => [id, group.ids[0]] as const)));
  const neighbors = new Map(catalog.map(group => [group.ids[0], new Set<string>()]));
  const relations = [...repo.scan<{fromId:string;toId:string;predicate:string;explanation:string;evidence:EvidenceRef[]}>("knowledge_relation")].flatMap(row => {
    const fromId = canonical.get(row.data.fromId), toId = canonical.get(row.data.toId);
    if (!fromId || !toId || fromId === toId || !validEntityEvidence(repo, row.data.evidence).length) return [];
    neighbors.get(fromId)!.add(toId); neighbors.get(toId)!.add(fromId);
    return [{ fromId, toId, fromName: records.get(fromId)!.data.name, toName: records.get(toId)!.data.name, predicate: row.data.predicate, explanation: row.data.explanation }];
  });
  const focusId = canonical.get(focus), term = query.normalize("NFKC").trim().toLocaleLowerCase();
  if (focus && !focusId) throw new StudioError("NOT_FOUND", "该词条暂无有效依据，无法展开邻居。", 404);
  const matches = new Set(catalog.filter(group => !term || group.ids.some(id => {
    const item = records.get(id)!.data;
    return [item.name, ...(item.aliases ?? [])].some(text => text.normalize("NFKC").toLocaleLowerCase().includes(term));
  })).map(group => group.ids[0]));
  const candidate = focusId ? new Set([focusId, ...neighbors.get(focusId)!]) : term ? new Set([...matches, ...[...matches].flatMap(id => [...neighbors.get(id)!])]) : matches;
  const ordered = catalog.filter(group => candidate.has(group.ids[0])).sort((a, b) => Number(b.ids[0] === focusId) - Number(a.ids[0] === focusId) || Number(matches.has(b.ids[0])) - Number(matches.has(a.ids[0])) || neighbors.get(b.ids[0])!.size - neighbors.get(a.ids[0])!.size || a.name.localeCompare(b.name, "zh-CN"));
  const visible = ordered.slice(0, 250), ids = new Set(visible.map(group => group.ids[0]));
  const sourceIds = new Set(catalog.flatMap(group => group.evidence.map(ref => `${ref.documentId}:${ref.documentVersion}`)));
  const result: Omit<KnowledgeGraphResult, "engine"> & { engine: "SQLite"; matched: number; truncated: boolean; focusId: string; neighborTotal: number } = {
    engine: "SQLite", version: "wiki-v1", indexedAt: "", query,
    counts: { entities: catalog.length, relations: relations.length, sources: sourceIds.size, structuredSources: sourceIds.size, topics: 0, mentions: 0 },
    normalization: { rawEntities: records.size, canonicalEntities: catalog.length, rawRelations: relations.length, canonicalRelations: relations.length, entityTypes: [], sourceCategories: [] },
    sources: [], relations: relations.filter(row => ids.has(row.fromId) && ids.has(row.toId)),
    entities: visible.map(group => {
      const sources = [...new Set(group.evidence.map(ref => `${ref.documentId}:${ref.documentVersion}`))].flatMap(id => {
        const doc = repo.get<DocumentVersion>("document_version", id)?.data;
        return doc ? [{id, title:doc.title, url:doc.url, summary:"", category:doc.publisher}] : [];
      });
      return { id: group.ids[0], name: group.name, type: group.type, summary: group.ids.map(id => supportedEntitySummary(repo, records.get(id)!.data)).find(Boolean) || "", degree: neighbors.get(group.ids[0])!.size, sourceCount: sources.length, sources: sources.slice(0, 5) };
    }),
    matched: ordered.length, truncated: ordered.length > visible.length, focusId: focusId ?? "", neighborTotal: focusId ? neighbors.get(focusId)!.size : 0,
  };
  return result;
}
