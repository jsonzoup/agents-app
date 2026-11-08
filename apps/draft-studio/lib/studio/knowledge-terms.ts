import type { StudioRepository } from "./repository";

export function matchedEntities(repo: StudioRepository, query: string) {
  // SQL resolves explicit registered aliases. No full entity JSON projection
  // in the HTTP process, and no file discovery or model-dependent alias guess.
  return repo.db.prepare(`SELECT DISTINCT r.id,r.data FROM studio_records r
    WHERE r.kind='knowledge_entity' AND (
      length(json_extract(r.data,'$.name'))>0 AND instr(?,lower(json_extract(r.data,'$.name')))>0
      OR EXISTS(SELECT 1 FROM json_each(r.data,'$.aliases') a WHERE a.type='text' AND length(a.value)>0 AND instr(?,lower(a.value))>0))
    ORDER BY length(json_extract(r.data,'$.name')) DESC,r.id LIMIT 20`).all(query.normalize("NFKC").toLowerCase(), query.normalize("NFKC").toLowerCase()) as { id: string; data: string }[];
}

export function knowledgeTerms(repo: StudioRepository, query: string) {
  const normalized = query.normalize("NFKC").toLowerCase();
  const terms = new Set(normalized.match(/[\p{L}\p{N}]+/gu) ?? []);
  const entities = matchedEntities(repo, query).map(row => JSON.parse(row.data) as { name: string; aliases: string[] });
  for (const entity of entities) for (const alias of [entity.name, ...entity.aliases]) if (alias.trim()) terms.add(alias.normalize("NFKC").toLowerCase());
  // FTS trigram tokenization does not segment a natural Chinese question.
  // Retain the full phrase and explicit aliases first, then bounded character
  // n-grams so "普通人为何要关注推理成本" can recall "推理成本下降".
  const chunks = normalized.match(/\p{Script=Han}{3,}/gu) ?? [];
  for (const size of [3, 2]) for (const chunk of chunks) {
    const chars = Array.from(chunk);
    for (let i = 0; i <= chars.length - size && terms.size < 40; i++) terms.add(chars.slice(i, i + size).join(""));
  }
  return [...terms].filter(Boolean).slice(0, 40);
}
