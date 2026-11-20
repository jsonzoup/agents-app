import { StudioRepository } from "./repository";
import type { DocumentVersion, EvidenceRef } from "./domain";
import { knowledgeTerms } from "./knowledge-terms";

export type KnowledgeHit = EvidenceRef & { title: string; url: string; independenceKey: string; score: number; modes: string[]; latestVersion: number; isLatest: boolean; fetchedAt: string; publishedAt?: string; modifiedAt?: string };
export type KnowledgeBackend = { name: string; search(query: string, signal?: AbortSignal): Promise<{ references: { documentId: string; documentVersion: number; paragraphId?: string }[]; warnings?: string[] }> };
/** Rebuildable paragraph projection. Original documents remain authoritative. */
export class StudioKnowledge {
  constructor(readonly repo: StudioRepository, private backends: KnowledgeBackend[] = []) {
    repo.db.exec(`CREATE TABLE IF NOT EXISTS studio_paragraphs (
      id INTEGER PRIMARY KEY, document_id TEXT NOT NULL,version INTEGER NOT NULL,paragraph_id TEXT NOT NULL,
      title TEXT NOT NULL,text TEXT NOT NULL,page INTEGER,UNIQUE(document_id,version,paragraph_id));
      CREATE VIRTUAL TABLE IF NOT EXISTS studio_paragraph_fts USING fts5(title,text,content='studio_paragraphs',content_rowid='id',tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS studio_paragraph_ai AFTER INSERT ON studio_paragraphs BEGIN
        INSERT INTO studio_paragraph_fts(rowid,title,text) VALUES(new.id,new.title,new.text); END;
      CREATE TRIGGER IF NOT EXISTS studio_paragraph_ad AFTER DELETE ON studio_paragraphs BEGIN
        INSERT INTO studio_paragraph_fts(studio_paragraph_fts,rowid,title,text) VALUES('delete',old.id,old.title,old.text); END;
      CREATE TABLE IF NOT EXISTS studio_document_projections(document_id TEXT NOT NULL,version INTEGER NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(document_id,version));`);
  }
  index(document: DocumentVersion) {
    if (this.repo.isDeleted("document", document.documentId)) return;
    if (this.repo.db.prepare("SELECT 1 FROM studio_document_projections WHERE document_id=? AND version=? AND hash=?").get(document.documentId, document.version, document.hash)) return;
    this.repo.transaction(() => {
      const insert = this.repo.db.prepare("INSERT OR IGNORE INTO studio_paragraphs(document_id,version,paragraph_id,title,text,page) VALUES(?,?,?,?,?,?)");
      for (const paragraph of document.paragraphs) insert.run(document.documentId, document.version, paragraph.id, document.title, paragraph.text, paragraph.page ?? null);
      this.repo.db.prepare("INSERT INTO studio_document_projections VALUES(?,?,?) ON CONFLICT(document_id,version) DO UPDATE SET hash=excluded.hash").run(document.documentId, document.version, document.hash);
    });
  }
  unindex(documentId: string) {
    this.repo.db.prepare("DELETE FROM studio_paragraphs WHERE document_id=?").run(documentId);
    this.repo.db.prepare("DELETE FROM studio_document_projections WHERE document_id=?").run(documentId);
  }
  rebuild() {
    // Process only missing/outdated projections; avoid decoding every original
    // on every host startup. Keyset pages remain bounded for large libraries.
    let after = "";
    while (true) {
      const rows = this.repo.db.prepare(`SELECT r.id,r.data FROM studio_records r LEFT JOIN studio_document_projections p
        ON p.document_id=json_extract(r.data,'$.documentId') AND p.version=json_extract(r.data,'$.version')
        WHERE r.kind='document_version' AND r.id>? AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='document:'||json_extract(r.data,'$.documentId')) AND (p.hash IS NULL OR p.hash!=json_extract(r.data,'$.hash')) ORDER BY r.id LIMIT 100`).all(after) as { id: string; data: string }[];
      if (!rows.length) return;
      for (const row of rows) this.index(JSON.parse(row.data));
      after = rows.at(-1)!.id;
    }
  }
  private terms(query: string) {
    return knowledgeTerms(this.repo, query);
  }
  async search(query: string, limit: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const terms = this.terms(query), candidates = new Map<string, KnowledgeHit>(), warnings: string[] = [];
    const add = (documentId: string, version: number, paragraphId: string, mode: string, score: number) => {
      if (this.repo.isDeleted("document", documentId)) return;
      const document = this.repo.get<DocumentVersion>("document_version", `${documentId}:${version}`)?.data;
      const paragraph = document?.paragraphs.find(item => item.id === paragraphId); if (!document || !paragraph) return;
      const id = `${documentId}:${version}:${paragraphId}`, existing = candidates.get(id);
      if (existing) { if (!existing.modes.includes(mode)) { existing.modes.push(mode); existing.score += score; } return; }
      const latestVersion = this.repo.get<{latest: number}>("document", documentId)?.data.latest ?? version;
      candidates.set(id, { documentId, documentVersion: version, paragraphId, quote: paragraph.text, page: paragraph.page, title: document.title, url: document.url, independenceKey: document.independenceKey, score, modes: [mode], latestVersion, isLatest: version === latestVersion, fetchedAt: document.fetchedAt, publishedAt: document.publishedAt, modifiedAt: document.modifiedAt });
    };
    const full = terms.filter(term => term.length >= 3), short = terms.filter(term => term.length < 3);
    if (full.length) {
      const rows = this.repo.db.prepare(`SELECT p.document_id,p.version,p.paragraph_id,bm25(studio_paragraph_fts) AS rank
        FROM studio_paragraph_fts JOIN studio_paragraphs p ON p.id=studio_paragraph_fts.rowid
        WHERE studio_paragraph_fts MATCH ? ORDER BY rank LIMIT 100`).all(full.map(term => `"${term.replaceAll('"', '""')}"`).join(" OR ")) as { document_id: string; version: number; paragraph_id: string }[];
      rows.forEach((row, index) => add(row.document_id, row.version, row.paragraph_id, "keyword", 1 / (60 + index)));
    }
    if (short.length) {
      const rows = this.repo.db.prepare(`SELECT document_id,version,paragraph_id FROM studio_paragraphs WHERE ${short.map(() => "(text LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')").join(" OR ")} ORDER BY version DESC,id LIMIT 100`)
        .all(...short.flatMap(term => { const pattern = `%${term.replace(/[\\%_]/g, "\\$&")}%`; return [pattern, pattern]; })) as { document_id: string; version: number; paragraph_id: string }[];
      rows.forEach((row, index) => add(row.document_id, row.version, row.paragraph_id, "keyword", 1 / (60 + index)));
    }
    // A slow semantic/graph worker must not hold the authoritative keyword
    // results indefinitely. Race the deadline even if a backend ignores abort.
    const settled = await Promise.allSettled(this.backends.map(async backend => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined;
      const deadline = new Promise<never>((_resolve, reject) => {
        abort = () => { controller.abort(signal?.reason); reject(signal?.reason ?? new Error("检索已取消。")); };
        timer = setTimeout(() => { controller.abort(); reject(new Error("知识检索后端响应超时。")); }, 12_000);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
      try { return await Promise.race([deadline, Promise.resolve().then(() => { controller.signal.throwIfAborted(); return backend.search(query, controller.signal); })]); }
      finally { clearTimeout(timer); if (abort) signal?.removeEventListener("abort", abort); }
    }));
    signal?.throwIfAborted();
    for (const [index, result] of settled.entries()) {
      const name = this.backends[index].name;
      if (result.status === "rejected") { warnings.push(`${name}暂不可用，保留原文关键词检索。`); continue; }
      warnings.push(...(result.value.warnings ?? []));
      result.value.references.forEach((ref, rank) => {
        const document = this.repo.get<DocumentVersion>("document_version", `${ref.documentId}:${ref.documentVersion}`)?.data;
        // Graph/document hits must resolve back to immutable paragraphs.
        const matched = document?.paragraphs.filter(p => terms.some(term => p.text.toLowerCase().includes(term))) ?? [];
        const paragraphs = ref.paragraphId ? document?.paragraphs.filter(p => p.id === ref.paragraphId) : matched.length ? matched : document?.paragraphs.slice(0, 3);
        for (const paragraph of paragraphs ?? []) add(ref.documentId, ref.documentVersion, paragraph.id, name, 1 / (60 + rank));
      });
    }
    if (!this.backends.some(backend => backend.name === "weknora")) warnings.push("WeKnora 语义检索未连接；本次使用原文关键词索引。");
    const ranked = [...candidates.values()].filter(hit => !this.repo.isDeleted("document", hit.documentId)).sort((a, b) => b.score - a.score || b.documentVersion - a.documentVersion);
    // Give originals and different versions a first opportunity before extra
    // paragraphs or syndicated copies consume the whole result page.
    const seen = new Set<string>(), primary: KnowledgeHit[] = [], rest: KnowledgeHit[] = [];
    for (const hit of ranked) {
      const key = `${hit.independenceKey}:${hit.documentVersion}`;
      if (seen.has(key)) rest.push(hit); else { seen.add(key); primary.push(hit); }
    }
    const hits = [...primary, ...rest].slice(0, Math.max(1, Math.min(30, limit)));
    return { hits, modes: [...new Set(hits.flatMap(hit => hit.modes))], warnings };
  }
}
