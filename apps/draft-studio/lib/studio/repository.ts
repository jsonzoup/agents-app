import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { assetCategorySQL, categoryKeys, type AssetCategory, type AssetCollection } from "./asset-categories";

export type OwnerType = "project" | "research";
export type Conversation = { id: string; ownerType: OwnerType; ownerId: string; sessionId: string; state: "new" | "ready" | "interrupted"; createdAt: string };
export type RecordEntry<T = Record<string, unknown>> = { id: string; revision: number; createdAt: string; updatedAt: string; data: T };
export type EventEntry = { seq: number; id: string; conversationId: string; kind: string; data: unknown; createdAt: string };
export type JobState = "queued" | "running" | "waiting" | "cancelling" | "cancelled" | "succeeded" | "failed" | "interrupted";
export type StudioJob = { kind: string; ownerType: OwnerType; ownerId: string; conversationId?: string; state: JobState; attempt?: number; input: unknown; result?: unknown; error?: string; errorCode?: string; checkpoint?: unknown; remoteId?: string; submission?: "not_submitted" | "submitted" | "unknown"; config: unknown };
export class StudioError extends Error {
  constructor(public code: string, message: string, public status = 409, public issues: {path:string;code:string;message:string;actual?:string;expected?:string}[] = []) { super(message); }
}

/** Record-level authority for the new workflow; shares the business database, never scans Home. */
export class StudioRepository {
  private recordListeners = new Set<(kind:string,record:RecordEntry<any>)=>void>();
  onRecord(listener:(kind:string,record:RecordEntry<any>)=>void){this.recordListeners.add(listener);return()=>{this.recordListeners.delete(listener);};}
  readonly db: DatabaseSync;
  private transactionDepth = 0;
  private committed: (() => void)[][] = [];
  readonly postCommitErrors: unknown[] = [];
  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS studio_records (
        kind TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,title TEXT NOT NULL,status TEXT NOT NULL,
        created_at TEXT NOT NULL,updated_at TEXT NOT NULL,data TEXT NOT NULL CHECK(json_valid(data)),PRIMARY KEY(kind,id));
      CREATE INDEX IF NOT EXISTS studio_records_query ON studio_records(kind,status,created_at DESC,id);
      CREATE TABLE IF NOT EXISTS studio_record_versions (
        kind TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,created_at TEXT NOT NULL,data TEXT NOT NULL CHECK(json_valid(data)),PRIMARY KEY(kind,id,revision));
      INSERT OR IGNORE INTO studio_record_versions SELECT kind,id,revision,updated_at,data FROM studio_records;
      CREATE INDEX IF NOT EXISTS studio_records_owner ON studio_records(kind,json_extract(data,'$.ownerId'));
      CREATE INDEX IF NOT EXISTS studio_records_research ON studio_records(kind,json_extract(data,'$.researchRunId'));
      CREATE INDEX IF NOT EXISTS studio_records_topic ON studio_records(kind,json_extract(data,'$.topicId'));
      CREATE INDEX IF NOT EXISTS studio_records_conversation ON studio_records(kind,json_extract(data,'$.conversationId'));
      CREATE INDEX IF NOT EXISTS studio_records_project ON studio_records(kind,json_extract(data,'$.projectId'),created_at DESC,id);
      CREATE INDEX IF NOT EXISTS studio_records_writer_session ON studio_records(kind,json_extract(data,'$.writerSessionId'),created_at DESC,id);
      CREATE INDEX IF NOT EXISTS studio_source_candidates ON studio_records(kind,status,json_extract(data,'$.sourceId'),created_at);
      CREATE INDEX IF NOT EXISTS studio_source_candidate_url ON studio_records(kind,json_extract(data,'$.url'));
      CREATE INDEX IF NOT EXISTS studio_claim_timeline ON studio_records(kind,json_extract(data,'$.occurredAt'),id);
      CREATE TABLE IF NOT EXISTS studio_conversations (
        id TEXT PRIMARY KEY,owner_type TEXT NOT NULL,owner_id TEXT NOT NULL,session_id TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS studio_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL,conversation_id TEXT NOT NULL REFERENCES studio_conversations(id),
        kind TEXT NOT NULL,data TEXT NOT NULL CHECK(json_valid(data)),created_at TEXT NOT NULL,UNIQUE(conversation_id,id));
      CREATE INDEX IF NOT EXISTS studio_event_replay ON studio_events(conversation_id,seq);
      CREATE INDEX IF NOT EXISTS studio_event_kind ON studio_events(conversation_id,kind,seq DESC);
      CREATE INDEX IF NOT EXISTS studio_event_analytics ON studio_events(kind,json_extract(data,'$.type'),seq);
      CREATE INDEX IF NOT EXISTS studio_event_message_window ON studio_events(conversation_id,json_extract(data,'$.type'),seq) WHERE kind='harness.event';
      CREATE INDEX IF NOT EXISTS studio_intent_conversation ON studio_records(kind,status,json_extract(data,'$.conversation.id'));
      CREATE INDEX IF NOT EXISTS studio_intent_message ON studio_records(kind,json_extract(data,'$.conversation.id'),json_extract(data,'$.message.id'));
      CREATE TABLE IF NOT EXISTS studio_operations (
        scope TEXT NOT NULL,key TEXT NOT NULL,fingerprint TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(scope,key));
      CREATE TABLE IF NOT EXISTS studio_leases (resource TEXT PRIMARY KEY,holder TEXT NOT NULL,expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS studio_budget (run_id TEXT NOT NULL,resource TEXT NOT NULL,used INTEGER NOT NULL,PRIMARY KEY(run_id,resource));
      COMMIT;`);
    const schema = this.db.prepare("SELECT sql FROM sqlite_master WHERE name='studio_conversations'").get() as { sql: string };
    if (/UNIQUE\s*\(owner_type,owner_id\)/i.test(schema.sql)) {
      this.db.exec('PRAGMA foreign_keys=OFF');
      try { this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE studio_conversations_v2(id TEXT PRIMARY KEY,owner_type TEXT NOT NULL,owner_id TEXT NOT NULL,session_id TEXT NOT NULL UNIQUE,state TEXT NOT NULL,created_at TEXT NOT NULL);
        INSERT INTO studio_conversations_v2 SELECT * FROM studio_conversations;
        DROP TABLE studio_conversations;
        ALTER TABLE studio_conversations_v2 RENAME TO studio_conversations;
        COMMIT;`); }
      catch(error) { if(this.db.isTransaction) this.db.exec('ROLLBACK'); throw error; }
      finally { this.db.exec('PRAGMA foreign_keys=ON'); }
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS studio_conversation_owner ON studio_conversations(owner_type,owner_id,created_at DESC)");
  }
  transaction<T>(fn: () => T, mode: "immediate" | "deferred" = "immediate"): T {
    const level = this.transactionDepth, savepoint = `studio_${level}`;
    this.db.exec(level ? `SAVEPOINT ${savepoint}` : mode === "deferred" ? "BEGIN" : "BEGIN IMMEDIATE");
    this.transactionDepth++;
    this.committed[level] = [];
    let result: T;
    try { result = fn(); this.db.exec(level ? `RELEASE SAVEPOINT ${savepoint}` : "COMMIT"); }
    catch (error) { this.committed.splice(level); this.db.exec(level ? `ROLLBACK TO SAVEPOINT ${savepoint}` : "ROLLBACK"); if (level) this.db.exec(`RELEASE SAVEPOINT ${savepoint}`); throw error; }
    finally { this.transactionDepth--; }
    const actions = this.committed.splice(level)[0];
    if (level) this.committed[level - 1].push(...actions);
    else for (const action of actions) this.runCommitted(action);
    return result;
  }
  /** In-memory wakeups happen only after the outer commit. Durable work stays in SQLite. */
  afterCommit(action: () => void) {
    if (this.transactionDepth) this.committed[this.transactionDepth - 1].push(action);
    else this.runCommitted(action);
  }
  /** Recover queued inputs individually, but reconcile an already-admitted session only once.
   * Native persistence owns its entire inbox/history; replaying every accepted input is unnecessary. */
  recoveryIntents<T>(): RecordEntry<T>[] {
    const rows = this.db.prepare(`WITH work AS (
      SELECT *,row_number() OVER (PARTITION BY json_extract(data,'$.conversation.id'),status ORDER BY created_at DESC,id DESC) AS rank
      FROM studio_records WHERE kind='intent' AND status IN ('queued','dispatching','accepted'))
      SELECT * FROM work w WHERE (status!='accepted' OR rank=1)
        AND NOT EXISTS(SELECT 1 FROM studio_records b WHERE b.kind='execution_budget' AND b.id=json_extract(w.data,'$.conversation.id') AND b.status='settled')
        AND NOT EXISTS(SELECT 1 FROM studio_records a WHERE a.kind='conversation_archive' AND a.id=json_extract(w.data,'$.conversation.id'))
      ORDER BY CASE status WHEN 'accepted' THEN 1 ELSE 0 END,created_at,id`).all() as Record<string, unknown>[];
    return rows.map(row => this.decode<T>(row));
  }
  private runCommitted(action: () => void) {
    try { action(); } catch (error) {
      // A failed wakeup must not make a committed command look rolled back.
      this.postCommitErrors.push(error); if (this.postCommitErrors.length > 20) this.postCommitErrors.shift();
    }
  }
  get<T = Record<string, unknown>>(kind: string, id: string): RecordEntry<T> | undefined {
    const row = this.db.prepare("SELECT * FROM studio_records WHERE kind=? AND id=?").get(kind, id) as Record<string, unknown> | undefined;
    return row ? this.decode<T>(row) : undefined;
  }
  private decode<T>(row: Record<string, unknown>): RecordEntry<T> {
    return { id: String(row.id), revision: Number(row.revision), createdAt: String(row.created_at), updatedAt: String(row.updated_at), data: JSON.parse(String(row.data)) as T };
  }
  /** Keyset iteration is for recovery/maintenance, never a capped UI listing. */
  *scan<T = Record<string, unknown>>(kind: string, equals: Record<string, string | boolean | number> = {}): Generator<RecordEntry<T>> {
    const clauses = ["kind=?", this.visibleRecord(kind)], args: (string | number)[] = [kind];
    for (const [key, value] of Object.entries(equals)) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) throw new StudioError("BAD_FILTER", "筛选字段无效。", 400);
      // Validated field names are literals so SQLite can use expression indexes.
      clauses.push(`json_extract(data,'$.${key}')=?`); args.push(typeof value === "boolean" ? Number(value) : value);
    }
    let after = "";
    while (true) {
      const rows = this.db.prepare(`SELECT * FROM studio_records WHERE ${clauses.join(" AND ")} AND id>? ORDER BY id LIMIT 100`).all(...args, after) as Record<string, unknown>[];
      if (!rows.length) return;
      for (const row of rows) yield this.decode<T>(row);
      after = String(rows.at(-1)!.id);
    }
  }
  put<T extends object>(kind: string, id: string, data: T, expectedRevision: number): RecordEntry<T> {
    return this.transaction(() => {
      const value = data as Record<string, unknown>;
      if (["topic", "source_feed", "document"].includes(kind)) this.assertActive(kind, id);
      if (typeof value.documentId === "string") this.assertActive("document", value.documentId);
      if (typeof value.sourceId === "string") this.assertActive("source_feed", value.sourceId);
      const projectId = kind === "project" || ["creative_brief", "visual_spec", "video_script", "scene"].includes(kind) ? id : typeof value.projectId === "string" ? value.projectId : value.ownerType === "project" ? String(value.ownerId) : undefined;
      if (projectId && this.isDeleted("project", projectId) && !["deleted_owner", "job"].includes(kind)) throw new StudioError("OWNER_DELETED", "作品已删除，拒绝后台写入。", 410);
      return this.write(kind, id, data, expectedRevision);
    });
  }
  isDeleted(type: string, id: string) { return Boolean(this.get("deleted_owner", `${type}:${id}`)); }
  assertActive(kind: string, id: string) { if (this.isDeleted(kind, id)) throw new StudioError("RECORD_DELETED", "记录已删除，不能继续读取或写入。", 410); }
  private visibleRecord(kind: string) {
    if (["project", "research", "topic", "source_feed", "document"].includes(kind)) return `NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='${kind}:'||studio_records.id)`;
    if (kind === "document_version") return "NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='document:'||json_extract(studio_records.data,'$.documentId'))";
    if (kind === "source_candidate") return "NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='source_feed:'||json_extract(studio_records.data,'$.sourceId'))";
    return "1=1";
  }
  remove(kind: "topic" | "source_feed" | "document", id: string, expectedRevision: number) {
    return this.transaction(() => {
      const old = this.get(kind, id);
      if (!old) throw new StudioError("NOT_FOUND", "记录不存在。", 404);
      const deleted = this.get("deleted_owner", `${kind}:${id}`);
      if (deleted) {
        if (deleted.data.expectedRevision !== expectedRevision) throw new StudioError("VERSION_CONFLICT", "记录已更新，请刷新后删除。");
        return { removed: id, retainedForRecovery: true };
      }
      if (old.revision !== expectedRevision) throw new StudioError("VERSION_CONFLICT", "记录已更新，请刷新后删除。");
      this.put(kind, id, { ...old.data, status: "deleted", ...(kind === "source_feed" ? { enabled: false } : {}) }, expectedRevision);
      this.put("deleted_owner", `${kind}:${id}`, { ownerType: kind, ownerId: id, expectedRevision, deletedAt: new Date().toISOString() }, 0);
      return { removed: id, retainedForRecovery: true };
    });
  }
  version<T = Record<string, unknown>>(kind: string, id: string, revision: number): RecordEntry<T> | undefined {
    const row = this.db.prepare("SELECT * FROM studio_record_versions WHERE kind=? AND id=? AND revision=?").get(kind, id, revision) as Record<string, unknown> | undefined;
    return row ? { id, revision, createdAt: String(row.created_at), updatedAt: String(row.created_at), data: JSON.parse(String(row.data)) as T } : undefined;
  }
  private write<T extends object>(kind: string, id: string, data: T, expectedRevision: number): RecordEntry<T> {
    const at = new Date().toISOString();
    const values = data as Record<string, unknown>;
    if (expectedRevision === 0) {
      try { this.db.prepare("INSERT INTO studio_records VALUES (?,?,1,?,?,?,?,?)").run(kind, id, String(values.title ?? values.question ?? ""), String(values.status ?? values.state ?? ""), at, at, JSON.stringify(data)); }
      catch (error) { if (this.get(kind, id)) throw new StudioError("VERSION_CONFLICT", "记录已存在，请读取最新版本。"); throw error; }
    } else {
      const result = this.db.prepare("UPDATE studio_records SET revision=revision+1,title=?,status=?,updated_at=?,data=? WHERE kind=? AND id=? AND revision=?")
        .run(String(values.title ?? values.question ?? ""), String(values.status ?? values.state ?? ""), at, JSON.stringify(data), kind, id, expectedRevision);
      if (!result.changes) {
        const current = this.get(kind, id);
        throw new StudioError("VERSION_CONFLICT", `内容已更新，请读取最新版本后重试。记录 ${kind}/${id}：expectedRevision=${expectedRevision}，currentRevision=${current?.revision ?? 0}。不要反复提交旧版本。`);
      }
    }
    const saved = this.get<T>(kind, id)!;
    this.db.prepare("INSERT INTO studio_record_versions VALUES (?,?,?,?,?)").run(kind, id, saved.revision, at, JSON.stringify(data));
    for(const listener of this.recordListeners)listener(kind,saved);
    return saved;
  }
  list<T = Record<string, unknown>>(kind: string, query: { q?: string; status?: string; from?: string; to?: string; offset?: number; limit?: number; equals?: Record<string, string | boolean | number> } = {}) {
    const clauses = ["kind= ?"], args: (string | number)[] = [kind];
    clauses.push(this.visibleRecord(kind));
    if (["job", "asset"].includes(kind)) clauses.push("NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id=json_extract(studio_records.data,'$.ownerType')||':'||json_extract(studio_records.data,'$.ownerId'))");
    if (query.q) { clauses.push("(title LIKE ? ESCAPE '\\' OR data LIKE ? ESCAPE '\\')"); const term = `%${query.q.replace(/[\\%_]/g, "\\$&")}%`; args.push(term, term); }
    if (query.status) { clauses.push("status=?"); args.push(query.status); }
    if (query.from) { clauses.push("created_at>=?"); args.push(query.from); }
    if (query.to) { clauses.push("created_at<=?"); args.push(query.to); }
    for (const [key, value] of Object.entries(query.equals ?? {})) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) throw new StudioError("BAD_FILTER", "筛选字段无效。", 400);
      clauses.push(`json_extract(data,'$.${key}')=?`); args.push(typeof value === "boolean" ? Number(value) : value);
    }
    const where = clauses.join(" AND ");
    const total = Number((this.db.prepare(`SELECT count(*) n FROM studio_records WHERE ${where}`).get(...args) as { n: number }).n);
    const rows = this.db.prepare(`SELECT * FROM studio_records WHERE ${where} ORDER BY created_at DESC,id LIMIT ? OFFSET ?`)
      .all(...args, Math.max(1, Math.min(100, query.limit ?? 30)), Math.max(0, query.offset ?? 0)) as Record<string, unknown>[];
    return { items: rows.map(row => this.decode<T>(row)), total };
  }
  conversation(ownerType: OwnerType, ownerId: string): Conversation {
    return this.transaction(()=>{
    const selected = this.get<{ conversationId: string }>('conversation_selection', `${ownerType}:${ownerId}`)?.data.conversationId;
    const row = (selected ? this.db.prepare("SELECT * FROM studio_conversations WHERE id=? AND owner_type=? AND owner_id=?").get(selected, ownerType, ownerId) : this.db.prepare("SELECT * FROM studio_conversations WHERE owner_type=? AND owner_id=? ORDER BY created_at DESC,id LIMIT 1").get(ownerType, ownerId)) as Record<string, string> | undefined;
    if (!row) return this.newConversation(ownerType, ownerId);
    return { id: row.id, ownerType: row.owner_type as OwnerType, ownerId: row.owner_id, sessionId: row.session_id, state: row.state as Conversation["state"], createdAt: row.created_at };
    });
  }
  conversationById(id: string): Conversation | undefined {
    const row = this.db.prepare('SELECT * FROM studio_conversations WHERE id=?').get(id) as Record<string,string> | undefined;
    return row && { id: row.id, ownerType: row.owner_type as OwnerType, ownerId: row.owner_id, sessionId: row.session_id, state: row.state as Conversation['state'], createdAt: row.created_at };
  }
  newConversation(ownerType: OwnerType, ownerId: string) {
    return this.transaction(() => {
      const id = randomUUID(), sessionId = `draft-${randomUUID()}`;
      this.db.prepare('INSERT INTO studio_conversations VALUES (?,?,?,?,?,?)').run(id,ownerType,ownerId,sessionId,'new',new Date().toISOString());
      this.selectConversation(ownerType,ownerId,id);
      return this.conversationById(id)!;
    });
  }
  selectConversation(ownerType: OwnerType, ownerId: string, id: string) {
    const chat = this.conversationById(id);
    if (!chat || chat.ownerType !== ownerType || chat.ownerId !== ownerId) throw new StudioError('FORBIDDEN','对话不属于这篇作品。',403);
    if (this.get('conversation_archive',id)) throw new StudioError('SESSION_ARCHIVED','此对话已归档，请新建对话。');
    const key = `${ownerType}:${ownerId}`, old = this.get('conversation_selection',key);
    this.put('conversation_selection',key,{conversationId:id},old?.revision??0);
    return chat;
  }
  conversations(ownerType: OwnerType, ownerId: string) {
    return (this.db.prepare('SELECT id FROM studio_conversations WHERE owner_type=? AND owner_id=? ORDER BY created_at DESC,id').all(ownerType,ownerId) as {id:string}[]).map(row=>({...this.conversationById(row.id)!,archived:Boolean(this.get('conversation_archive',row.id))}));
  }
  claims(query: { q?: string; kind?: "claim" | "event"; from?: string; to?: string; entityId?: string; offset?: number; limit?: number } = {}) {
    const clauses = ["kind='knowledge_claim'"], args: (string | number)[] = [];
    if (query.q) { clauses.push("title LIKE ? ESCAPE '\\'"); args.push(`%${query.q.replace(/[\\%_]/g, "\\$&")}%`); }
    if (query.kind) { clauses.push("json_extract(data,'$.kind')=?"); args.push(query.kind); }
    if (query.from) { clauses.push("json_extract(data,'$.occurredAt')>=?"); args.push(query.from); }
    if (query.to) { clauses.push("json_extract(data,'$.occurredAt')<=?"); args.push(query.to); }
    if (query.entityId) { clauses.push("EXISTS(SELECT 1 FROM json_each(data,'$.entityIds') WHERE value=?)"); args.push(query.entityId); }
    const where = clauses.join(" AND ");
    const total = Number((this.db.prepare(`SELECT count(*) n FROM studio_records WHERE ${where}`).get(...args) as { n: number }).n);
    const items = (this.db.prepare(`SELECT * FROM studio_records WHERE ${where} ORDER BY json_extract(data,'$.occurredAt') DESC,created_at DESC,id LIMIT ? OFFSET ?`).all(...args, Math.max(1, Math.min(100, query.limit ?? 30)), Math.max(0, query.offset ?? 0)) as Record<string, unknown>[]).map(row => this.decode(row));
    return { total, items };
  }
  sessionState(id: string, state: Conversation["state"]) { this.db.prepare("UPDATE studio_conversations SET state=? WHERE id=?").run(state, id); }
  append(conversationId: string, kind: string, data: unknown, eventId: string = randomUUID()): EventEntry {
    this.db.prepare("INSERT OR IGNORE INTO studio_events(id,conversation_id,kind,data,created_at) VALUES (?,?,?,?,?)").run(eventId, conversationId, kind, JSON.stringify(data), new Date().toISOString());
    const row = this.db.prepare("SELECT * FROM studio_events WHERE conversation_id=? AND id=?").get(conversationId, eventId) as Record<string, unknown>;
    return this.event(row);
  }
  private event(row: Record<string, unknown>): EventEntry { return { seq: Number(row.seq), id: String(row.id), conversationId: String(row.conversation_id), kind: String(row.kind), data: JSON.parse(String(row.data)), createdAt: String(row.created_at) }; }
  events(conversationId: string, after = 0, limit = 200): EventEntry[] {
    return (this.db.prepare("SELECT * FROM studio_events WHERE conversation_id=? AND seq>? ORDER BY seq LIMIT ?").all(conversationId, after, Math.min(500, Math.max(1, limit))) as Record<string, unknown>[]).map(row => this.event(row));
  }
  cursor(conversationId: string): number { return Number((this.db.prepare("SELECT coalesce(max(seq),0) n FROM studio_events WHERE conversation_id=?").get(conversationId) as { n: number }).n); }
  /** Page committed conversation messages, never token chunks. Native step/turn
   * boundaries are included so DSH can project a partial history window. */
  history(conversationId: string, before?: number, limit = 100) {
    return this.transaction(() => {
      const latestCursor = this.cursor(conversationId), ceiling = before ?? latestCursor + 1;
      const anchors = this.db.prepare(`SELECT seq FROM studio_events WHERE conversation_id=? AND seq<? AND kind='harness.event' AND
        (json_extract(data,'$.type')='assistant/message' OR (json_extract(data,'$.type')='user/message' AND json_extract(data,'$.data.source.kind')='user' AND NOT EXISTS(SELECT 1 FROM studio_records i WHERE i.kind='intent' AND json_extract(i.data,'$.conversation.id')=studio_events.conversation_id AND json_extract(i.data,'$.message.id')=json_extract(studio_events.data,'$.data.id') AND json_extract(i.data,'$.source')='job') AND NOT EXISTS(SELECT 1 FROM studio_records r WHERE r.kind='session_recovery' AND json_extract(r.data,'$.message.id')=json_extract(studio_events.data,'$.data.id'))))
        ORDER BY seq DESC LIMIT ?`).all(conversationId, ceiling, Math.max(1, Math.min(100, limit)) + 1) as { seq: number }[];
      const hasMore = anchors.length > limit, first = anchors.slice(0, limit).at(-1)?.seq ?? 0;
      const rows = this.db.prepare(`SELECT * FROM studio_events WHERE conversation_id=? AND seq>=? AND seq<? AND
        (kind IN ('harness.status','input.accepted','input.cancelled','input.error') OR kind='harness.event' AND json_extract(data,'$.type') IN
        ('user/message','assistant/message','turn/start','turn/end','step/start','step/end','tool/call','tool/result','tool/ptc-dispatch-start','tool/ptc-dispatch','todo/write','llm/retry','llm/retry-started','compaction/start','compaction/end','compaction/summary')) ORDER BY seq`).all(conversationId, first, ceiling) as Record<string, unknown>[];
      const records = rows.map(row => this.event(row));
      // A page may start at assistant/message in the middle of a turn.
      const steps = new Map<string, { turn: unknown; step: unknown }>(), turns = new Set<unknown>();
      for (const record of records) if (record.kind === 'harness.event') {
        const data = (record.data as { data: { turn?: unknown; step?: unknown } }).data;
        if (data.turn !== undefined) turns.add(data.turn);
        if (data.step !== undefined) steps.set(`${data.turn}:${data.step}`, { turn: data.turn, step: data.step });
      }
      const boundary = (type: string, turn: unknown, step?: unknown) => {
        const row = this.db.prepare(`SELECT * FROM studio_events WHERE conversation_id=? AND seq<? AND kind='harness.event' AND json_extract(data,'$.type')=? AND json_extract(data,'$.data.turn')=? ${step === undefined ? '' : "AND json_extract(data,'$.data.step')=?"} ORDER BY seq DESC LIMIT 1`).get(conversationId, first, type, turn as string, ...(step === undefined ? [] : [step as string])) as Record<string, unknown> | undefined;
        if (row) records.push(this.event(row));
      };
      for (const turn of turns) boundary('turn/start', turn);
      for (const { turn, step } of steps.values()) boundary('step/start', turn, step);
      // Preserve tool ancestry when the page starts with the reply/result from
      // that step. These are supporting events, not extra conversation messages.
      const head = records.find(record => record.seq === first);
      const location = head?.kind === 'harness.event' ? (head.data as { data: { turn?: number; step?: number } }).data : undefined;
      if (location?.step !== undefined) {
        const calls = this.db.prepare(`SELECT * FROM studio_events WHERE conversation_id=? AND seq<? AND kind='harness.event' AND json_extract(data,'$.type') IN ('tool/call','tool/ptc-dispatch-start','tool/result','tool/ptc-dispatch') AND json_extract(data,'$.data.turn')=? AND json_extract(data,'$.data.step')=? ORDER BY seq`).all(conversationId, first, location.turn!, location.step) as Record<string, unknown>[];
        records.push(...calls.map(row => this.event(row)));
      }
      // Only replay the current unfinished stream; committed responses already
      // contain their full text and reasoning. A reopened page skips old chunks.
      if (before === undefined) {
        const last = this.db.prepare(`SELECT coalesce(max(seq),0) seq FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type') IN ('assistant/message','step/end','turn/end')`).get(conversationId) as { seq: number };
        const stream = this.db.prepare("SELECT * FROM studio_events WHERE conversation_id=? AND kind='harness.stream' AND seq>? AND seq<=? ORDER BY seq").all(conversationId, last.seq, latestCursor) as Record<string, unknown>[];
        records.push(...stream.map(row => this.event(row)));
      }
      return { events: [...new Map(records.map(row => [row.seq, row])).values()].sort((a, b) => a.seq - b.seq), before: first, hasMore, cursor: latestCursor, latestCursor };
    }, 'deferred');
  }
  latestMessage(conversationId: string) {
    const row = this.db.prepare(`SELECT data FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='assistant/message' ORDER BY seq DESC LIMIT 1`).get(conversationId) as { data: string } | undefined;
    if (!row) return undefined;
    const event = JSON.parse(row.data) as { data?: { message?: { content?: { type: string; text?: string }[] } } };
    return event.data?.message?.content?.filter(block => block.type === "text").map(block => block.text).join("\n").slice(0, 500);
  }
  runningTasks(query: { offset?: number; limit?: number } = {}) {
    // Pending HTTP inputs and the latest native Agent status are independent
    // of the project status; projects remain "draft" while the agent works.
    const cte = `WITH active AS (
      SELECT 'job:'||id id,json_extract(data,'$.ownerType') owner_type,json_extract(data,'$.ownerId') owner_id,status,updated_at
      FROM studio_records j WHERE kind='job' AND status IN ('queued','running','waiting','cancelling') AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id=json_extract(j.data,'$.ownerType')||':'||json_extract(j.data,'$.ownerId'))
      UNION ALL
      SELECT 'chat:'||c.id,c.owner_type,c.owner_id,
        CASE WHEN EXISTS (SELECT 1 FROM studio_records i WHERE i.kind='intent' AND i.status IN ('queued','dispatching') AND json_extract(i.data,'$.conversation.id')=c.id) THEN 'queued'
          WHEN (SELECT json_extract(e.data,'$.waitingForUser') FROM studio_events e WHERE e.conversation_id=c.id AND e.kind='harness.status' ORDER BY e.seq DESC LIMIT 1)=1 THEN 'waiting' ELSE 'running' END,
        coalesce((SELECT e.created_at FROM studio_events e WHERE e.conversation_id=c.id ORDER BY e.seq DESC LIMIT 1),c.created_at)
      FROM studio_conversations c WHERE c.owner_id NOT LIKE 'review:%' AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id=c.owner_type||':'||c.owner_id) AND (
        EXISTS (SELECT 1 FROM studio_records i WHERE i.kind='intent' AND i.status IN ('queued','dispatching') AND json_extract(i.data,'$.conversation.id')=c.id)
        OR ((SELECT json_extract(e.data,'$.waitingForUser') FROM studio_events e WHERE e.conversation_id=c.id AND e.kind='harness.status' ORDER BY e.seq DESC LIMIT 1)=1 AND NOT ((EXISTS (SELECT 1 FROM studio_records s WHERE s.kind='source_recognition' AND s.id=c.owner_id AND s.status IN ('completed','needs_adapter','excluded','cancelled','failed')) OR (c.owner_type='research' AND EXISTS (SELECT 1 FROM studio_records r WHERE r.kind='research' AND r.id=c.owner_id AND json_extract(r.data,'$.finishedAt') IS NOT NULL))) AND (SELECT json_extract(e.data,'$.status') FROM studio_events e WHERE e.conversation_id=c.id AND e.kind='harness.status' ORDER BY e.seq DESC LIMIT 1)='idle' AND NOT EXISTS (SELECT 1 FROM studio_records j WHERE j.kind='job' AND json_extract(j.data,'$.ownerId')=c.owner_id AND j.status IN ('queued','running','waiting','cancelling'))))
        OR (SELECT json_extract(e.data,'$.status') FROM studio_events e WHERE e.conversation_id=c.id AND e.kind='harness.status' ORDER BY e.seq DESC LIMIT 1)='running')
    ), grouped AS (
      SELECT owner_type,owner_id,max(updated_at) updated_at,
        CASE WHEN max(status='running') THEN 'running' WHEN max(status='cancelling') THEN 'cancelling' WHEN max(status='queued') THEN 'queued' ELSE 'waiting' END status
      FROM active GROUP BY owner_type,owner_id
    )`;
    const total = Number((this.db.prepare(`${cte} SELECT count(*) n FROM grouped`).get() as { n: number }).n);
    const rows = this.db.prepare(`${cte} SELECT owner_type||':'||owner_id id,owner_type,owner_id,status,updated_at FROM grouped ORDER BY updated_at DESC,id LIMIT ? OFFSET ?`).all(Math.max(1, Math.min(100, query.limit ?? 30)), Math.max(0, query.offset ?? 0)) as Record<string, string>[];
    return { total, items: rows.map(row => ({ id: row.id, ownerType: row.owner_type as OwnerType, ownerId: row.owner_id, status: row.status, updatedAt: row.updated_at })) };
  }
  executionStatus(ownerType: OwnerType, ownerId: string): "queued" | "running" | "waiting" | "idle" | "unknown" {
    const chats = this.conversations(ownerType,ownerId).filter(chat=>!chat.archived);
    if (chats.some(chat=>this.db.prepare("SELECT 1 FROM studio_records WHERE kind='intent' AND status IN ('queued','dispatching') AND json_extract(data,'$.conversation.id')=? LIMIT 1").get(chat.id))) return "queued";
    const job = this.db.prepare("SELECT status FROM studio_records WHERE kind='job' AND status IN ('queued','running','waiting','cancelling') AND json_extract(data,'$.ownerType')=? AND json_extract(data,'$.ownerId')=? ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'cancelling' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END LIMIT 1").get(ownerType, ownerId) as { status: string } | undefined;
    const statuses=chats.map(chat=>this.db.prepare("SELECT data FROM studio_events WHERE conversation_id=? AND kind='harness.status' ORDER BY seq DESC LIMIT 1").get(chat.id) as {data:string}|undefined).filter(Boolean).map(row=>JSON.parse(row!.data) as {status:string;waitingForUser?:boolean});
    const terminalSource = ownerType === 'research' && ['completed','needs_adapter','excluded','cancelled','failed'].includes(String(this.get('source_recognition', ownerId)?.data.status ?? ''));
    // A finished research cannot keep an old idle question alive. New admissions
    // are checked above, and dispatch clears finishedAt before resuming work.
    const terminalResearch = ownerType === 'research' && Boolean(this.get('research', ownerId)?.data.finishedAt);
    const status=statuses.find(item=>item.status==='running'&&!item.waitingForUser)??statuses.find(item=>item.waitingForUser && !((terminalSource || terminalResearch) && item.status==='idle' && !job));
    if (status?.waitingForUser && !job) return "waiting";
    if (job || status?.status === "running") {
      // Persisted running events from a dead host are not proof of live work.
      if (!this.db.prepare("SELECT 1 FROM studio_leases WHERE resource='studio-host' AND expires_at>?").get(Date.now())) return "unknown";
      return job?.status === "queued" ? "queued" : job?.status === "waiting" ? "waiting" : "running";
    }
    return "idle";
  }
  projectAssets(projectId: string, query: { view?: string; category?: AssetCategory; collection?: AssetCollection; offset?: number; limit?: number; scope?: "current" | "history"; revision?: number } = {}) {
    this.assertActive("project", projectId);
    const project = this.get("project", projectId);
    if (!project) throw new StudioError("NOT_FOUND", "作品不存在。", 404);
    const filters: Record<string, string> = {
      images: "json_extract(data,'$.mime') LIKE 'image/%'",
      video: "(json_extract(data,'$.mime') LIKE 'video/%' OR json_extract(data,'$.mime') LIKE 'audio/%')",
      files: "(json_extract(data,'$.mime') NOT LIKE 'image/%' AND json_extract(data,'$.mime') NOT LIKE 'video/%' AND json_extract(data,'$.mime') NOT LIKE 'audio/%')",
    };
    const categories = assetCategorySQL();
    const categoryFilter = query.category && categoryKeys.includes(query.category) ? ` AND ((${categories.main})='${query.category}' OR (${categories.cover})='${query.category}')` : query.collection === "video" ? ` AND ((${categories.main}) IN ('voice','voice_files','landscape_video','landscape_files','landscape_frames','portrait_video','portrait_files','portrait_frames','video_other') OR (${categories.cover}) IS NOT NULL)` : query.collection === "article" ? ` AND (${categories.main}) IN ('cards','rich_article','article_covers','article_files')` : "";
    const base = `kind='asset' AND json_extract(data,'$.ownerType')='project' AND json_extract(data,'$.ownerId')=?${categoryFilter}${filters[query.view ?? ""] ? ` AND ${filters[query.view!]}` : ""}`;
    const current = `coalesce(json_extract(data,'$.stale'),0)=0 AND coalesce(json_extract(data,'$.sourceRevision'),-1)=${project.revision}`;
    const where = base + (query.scope === "current" ? ` AND (${current})` : query.scope === "history" ? ` AND NOT (${current})` : "") + (query.revision !== undefined ? ` AND coalesce(json_extract(data,'$.sourceRevision'),0)=${query.revision}` : "");
    const historyVersions = this.db.prepare(`SELECT coalesce(json_extract(data,'$.sourceRevision'),0) revision,count(*) total FROM studio_records WHERE ${base} AND NOT (${current}) GROUP BY coalesce(json_extract(data,'$.sourceRevision'),0) ORDER BY revision DESC`).all(projectId) as {revision:number;total:number}[];
    const total = Number((this.db.prepare(`SELECT count(*) n FROM studio_records WHERE ${where}`).get(projectId) as { n: number }).n);
    // Use the frozen script that produced the audio, never the latest edited script.
    // Order before LIMIT so scene order also holds across pages and parallel generation.
    const rows = this.db.prepare(`WITH assets AS (SELECT *,(${categories.main}) asset_category,(${categories.cover}) cover_category FROM studio_records WHERE ${where})
      SELECT a.*,json_extract(p.data,'$.sceneId') narration_scene,
        coalesce(json_extract(p.data,'$.sequence'),CAST(s.key AS INTEGER)+1) narration_sequence,
        coalesce(json_extract(p.data,'$.narration'),json_extract(s.value,'$.narration')) narration_text
      FROM assets a LEFT JOIN studio_records p ON p.kind='media_provenance' AND p.id='voice:'||a.id AND json_extract(p.data,'$.projectId')=json_extract(a.data,'$.ownerId')
      LEFT JOIN studio_record_versions v ON v.kind='video_script' AND v.id=json_extract(p.data,'$.projectId') AND v.revision=json_extract(p.data,'$.scriptRevision')
      LEFT JOIN json_each(v.data,'$.scenes') s ON json_extract(s.value,'$.id')=json_extract(p.data,'$.sceneId')
      ORDER BY json_extract(a.data,'$.stale') ASC, CASE WHEN json_extract(a.data,'$.mime') LIKE 'video/%' THEN 0 WHEN json_extract(a.data,'$.mime') LIKE 'image/%' THEN 1 WHEN json_extract(a.data,'$.mime') LIKE 'audio/%' THEN 2 ELSE 3 END,
        CASE WHEN json_extract(a.data,'$.mime') LIKE 'audio/%' THEN coalesce(narration_sequence,2147483647) END,a.created_at DESC,a.id
      LIMIT ? OFFSET ?`).all(projectId, Math.max(1, Math.min(100, query.limit ?? 30)), Math.max(0, query.offset ?? 0)) as Record<string, unknown>[];
    return { total, currentRevision: project.revision, historyVersions, items: rows.map(row => {
      const entry = this.decode<Record<string, unknown>>(row);
      entry.data.categories = [row.asset_category, row.cover_category].filter(Boolean);
      if (String(entry.data.mime).startsWith('audio/') && row.narration_scene) entry.data.narration = { sceneId: String(row.narration_scene), sequence: row.narration_sequence === null ? null : Number(row.narration_sequence), text: row.narration_text === null ? null : String(row.narration_text) };
      return entry;
    }) };
  }
  researchHistory(query: { q?: string; offset?: number; limit?: number; pinnedId?: string } = {}) {
    const where = ["r.kind='research'", "NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='research:'||r.id)", "NOT EXISTS(SELECT 1 FROM studio_records m WHERE m.id=r.id AND m.kind IN ('source_recognition','skill_maintenance'))"];
    const args: (string | number)[] = [];
    if (query.q?.trim()) { where.push("(r.id=? OR r.title LIKE ? ESCAPE '\\')"); args.push(query.q.trim(), `%${query.q.trim().replace(/[\\%_]/g, "\\$&")}%`); }
    const filter = where.join(" AND ");
    const total = Number((this.db.prepare(`SELECT count(*) n FROM studio_records r WHERE ${filter}`).get(...args) as { n: number }).n);
    const rows = this.db.prepare(`SELECT r.*, (SELECT count(*) FROM studio_records t WHERE t.kind='topic' AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='topic:'||t.id) AND (json_extract(t.data,'$.researchRunId')=r.id OR EXISTS(SELECT 1 FROM studio_records l WHERE l.kind='topic_research' AND json_extract(l.data,'$.topicId')=t.id AND json_extract(l.data,'$.researchRunId')=r.id))) topic_count FROM studio_records r WHERE ${filter} ORDER BY CASE WHEN r.id=? THEN 0 ELSE 1 END,r.created_at DESC,r.id LIMIT ? OFFSET ?`).all(...args, query.pinnedId ?? "", Math.max(1, Math.min(100, query.limit ?? 20)), Math.max(0, query.offset ?? 0)) as Record<string, unknown>[];
    return { items: rows.map(row => ({ ...this.decode(row), topicCount: Number(row.topic_count), executionStatus: this.executionStatus("research", String(row.id)) })), total };
  }
  topics(query: { q?: string; status?: string; from?: string; to?: string; offset?: number; limit?: number; researchRunId?: string; lens?: string; subject?: string } = {}) {
    const where = ["t.kind='topic'", "NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='topic:'||t.id)"], args: (string | number)[] = [];
    if (query.q) { where.push("(t.title LIKE ? ESCAPE '\\' OR t.data LIKE ? ESCAPE '\\')"); const term = `%${query.q.replace(/[\\%_]/g, "\\$&")}%`; args.push(term, term); }
    const linked = (extra = "") => `EXISTS(SELECT 1 FROM studio_records p WHERE p.kind='project' AND json_extract(p.data,'$.topicId')=t.id AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='project:'||p.id) ${extra})`;
    const written = linked("AND length(trim(coalesce(json_extract(p.data,'$.body'),'')))>0"), delivered = linked("AND p.status='delivered'");
    const adoption = `CASE WHEN ${delivered} THEN 'delivered' WHEN ${written} THEN 'written' WHEN ${linked()} THEN 'creating' ELSE 'unused' END`;
    if (query.status) { if (query.status === "adopted") where.push(linked()); else if (["unused", "creating", "written", "delivered"].includes(query.status)) { where.push(`(${adoption})=?`); args.push(query.status); } else { where.push("t.status=?"); args.push(query.status); } }
    if (query.from) { where.push("t.created_at>=?"); args.push(query.from); }
    if (query.to) { where.push("t.created_at<=?"); args.push(query.to); }
    if (query.lens) { where.push("EXISTS (SELECT 1 FROM json_each(t.data,'$.lenses') WHERE value=?)"); args.push(query.lens); }
    if (query.subject) { where.push("EXISTS (SELECT 1 FROM json_each(t.data,'$.topics') WHERE value=? OR value LIKE ? ESCAPE '\\')"); args.push(query.subject, `${query.subject.replace(/[\\%_]/g, "\\$&")}/%`); }
    if (query.researchRunId) {
      where.push("(json_extract(t.data,'$.researchRunId')=? OR EXISTS (SELECT 1 FROM studio_records r WHERE r.kind='topic_research' AND json_extract(r.data,'$.topicId')=t.id AND json_extract(r.data,'$.researchRunId')=?))"); args.push(query.researchRunId, query.researchRunId);
    }
    const condition = where.join(" AND ");
    const total = Number((this.db.prepare(`SELECT count(*) n FROM studio_records t WHERE ${condition}`).get(...args) as { n: number }).n);
    const rows = this.db.prepare(`SELECT t.*,${adoption} adoption FROM studio_records t WHERE ${condition} ORDER BY t.created_at DESC,t.id LIMIT ? OFFSET ?`).all(...args, Math.min(100, Math.max(1, query.limit ?? 30)), Math.max(0, query.offset ?? 0)) as Record<string, unknown>[];
    const projects = this.db.prepare(`SELECT id,title,updated_at FROM studio_records p WHERE p.kind='project' AND json_extract(p.data,'$.topicId')=? AND length(trim(coalesce(json_extract(p.data,'$.body'),'')))>0 AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='project:'||p.id) ORDER BY p.updated_at DESC,p.id`);
    return { total, items: rows.map(row => ({ ...this.decode(row), adoption: String(row.adoption), articles: (projects.all(String(row.id)) as { id: string; title: string; updated_at: string }[]).map(item => ({ id: item.id, title: item.title, updatedAt: item.updated_at })) })) };
  }
  topicArticles(id: string) {
    this.assertActive("topic", id);
    if (!this.get("topic", id)) throw new StudioError("NOT_FOUND", "选题不存在。", 404);
    const rows = this.db.prepare(`SELECT id,title,updated_at FROM studio_records p WHERE p.kind='project' AND json_extract(p.data,'$.topicId')=? AND length(trim(coalesce(json_extract(p.data,'$.body'),'')))>0 AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id='project:'||p.id) ORDER BY p.updated_at DESC,p.id`).all(id) as { id: string; title: string; updated_at: string }[];
    return rows.map(item => ({ id: item.id, title: item.title, updatedAt: item.updated_at }));
  }
  topicLocation(id: string) {
    this.assertActive("topic", id);
    const topic = this.get("topic", id); if (!topic) throw new StudioError("NOT_FOUND", "选题不存在。", 404);
    const preceding = Number((this.db.prepare(`SELECT count(*) n FROM studio_records WHERE kind='topic' AND ${this.visibleRecord("topic")} AND (created_at>? OR (created_at=? AND id<?))`).get(topic.createdAt, topic.createdAt, id) as { n: number }).n);
    return { topic, offset: Math.floor(preceding / 30) * 30 };
  }
  once<T>(scope: string, key: string, fingerprint: string, operation: () => T): T {
    if (!key || key.length > 200) throw new StudioError("IDEMPOTENCY_REQUIRED", "需要有效的幂等键。", 400);
    return this.transaction(() => {
      const old = this.db.prepare("SELECT fingerprint,result FROM studio_operations WHERE scope=? AND key=?").get(scope, key) as { fingerprint: string; result: string } | undefined;
      if (old) { if (old.fingerprint !== fingerprint) throw new StudioError("IDEMPOTENCY_CONFLICT", "同一幂等键不能用于不同输入。"); return JSON.parse(old.result) as T; }
      const result = operation();
      this.db.prepare("INSERT INTO studio_operations VALUES (?,?,?,?)").run(scope, key, fingerprint, JSON.stringify(result));
      return result;
    });
  }
  operation<T>(scope: string, key: string, fingerprint: string): T | undefined {
    const row = this.db.prepare("SELECT fingerprint,result FROM studio_operations WHERE scope=? AND key=?").get(scope, key) as { fingerprint: string; result: string } | undefined;
    if (!row) return undefined;
    if (row.fingerprint !== fingerprint) throw new StudioError("IDEMPOTENCY_CONFLICT", "同一幂等键不能用于不同输入。");
    return JSON.parse(row.result) as T;
  }
  acquire(resource: string, holder: string, ttl = 30_000): boolean {
    const at = Date.now();
    return Boolean(this.db.prepare(`INSERT INTO studio_leases VALUES (?,?,?) ON CONFLICT(resource) DO UPDATE SET holder=excluded.holder,expires_at=excluded.expires_at
      WHERE studio_leases.expires_at<=? OR studio_leases.holder=excluded.holder`).run(resource, holder, at + ttl, at).changes);
  }
  release(resource: string, holder: string) { this.db.prepare("DELETE FROM studio_leases WHERE resource=? AND holder=?").run(resource, holder); }
  owns(resource: string, holder: string) { return Boolean(this.db.prepare("SELECT 1 FROM studio_leases WHERE resource=? AND holder=? AND expires_at>?").get(resource, holder, Date.now())); }
  consume(runId: string, resource: string, maximum: number, count = 1): number {
    if (!Number.isSafeInteger(maximum) || maximum < 0 || !Number.isSafeInteger(count) || count < 1) throw new StudioError("BAD_BUDGET", "预算无效。", 400);
    const row = this.db.prepare(`INSERT INTO studio_budget VALUES (?,?,?) ON CONFLICT(run_id,resource) DO UPDATE SET used=used+excluded.used WHERE used+excluded.used<=? RETURNING used`)
      .get(runId, resource, count, maximum) as { used: number } | undefined;
    if (!row || row.used > maximum) {
      if (row) this.db.prepare("UPDATE studio_budget SET used=used-? WHERE run_id=? AND resource=?").run(count, runId, resource);
      const used = (this.db.prepare("SELECT used FROM studio_budget WHERE run_id=? AND resource=?").get(runId, resource) as { used: number } | undefined)?.used ?? 0;
      const label = resource.startsWith("searches:") ? `问题「${resource.slice(9)}」的搜索次数` : resource.startsWith("reads:") ? `问题「${resource.slice(6)}」的正文阅读次数` : resource === "documents" ? "本轮正文阅读额度" : resource === "questions" ? "本轮研究问题数" : resource === "topics" ? "本轮选题数" : resource;
      throw new StudioError("BUDGET_EXHAUSTED", `研究预算中${label}已达上限（${used}/${maximum}），不代表其他额度耗尽。用 project_read 或 progress_read 查看剩余额度；复用已保存搜索线索和知识库原文，不换问题 ID 绕过上限。证据仍不足则保存简报与缺口，以 needs_research 收尾，不要求用户重置预算。`);
    }
    return row.used;
  }
  /** A question cannot evade round limits by inventing another question ID. */
  question(runId: string, questionId: string, maximum: number) {
    const resource = `question:${questionId}`;
    if (!this.db.prepare("SELECT 1 FROM studio_budget WHERE run_id=? AND resource=?").get(runId, resource)) {
      this.consume(runId, "questions", maximum);
      this.consume(runId, resource, 1);
    }
  }
  usage(runId: string) { return this.db.prepare("SELECT resource,used FROM studio_budget WHERE run_id=?").all(runId); }
  /** Preserve the previous round's counters before renewing user-authorized work. */
  resetUsage(runId: string, roundId: string) {
    const usage=this.usage(runId);
    this.put('budget_round_history',roundId,{ownerId:runId,usage},0);
    this.db.prepare('DELETE FROM studio_budget WHERE run_id=?').run(runId);
  }
  refund(runId: string, resource: string) {
    this.db.prepare("UPDATE studio_budget SET used=max(0,used-1) WHERE run_id=? AND resource=?").run(runId, resource);
  }
  /** One ordered query across both record types; paging each type separately
   * would skip and duplicate activities at the combined page boundary. */
  activities(query: { type?: string; category?: string; q?: string; offset?: number; limit?: number } = {}) {
    const types = query.type === "project" || query.type === "research" ? [query.type] : ["project", "research"];
    const linked = (kind: string) => `EXISTS(SELECT 1 FROM studio_records x WHERE x.kind='${kind}' AND x.id=studio_records.id)`;
    const category = ({ project: "kind='project'", hotspot: `kind='research' AND ${linked("hotspot_run")}`, source: `kind='research' AND ${linked("source_recognition")}`, knowledge: `kind='research' AND (${linked("knowledge_build_batch")} OR json_extract(data,'$.purpose') IN ('entity-profile','knowledge-build'))`, maintenance: `kind='research' AND ${linked("skill_maintenance")}`, topic: `kind='research' AND NOT ${linked("hotspot_run")} AND NOT ${linked("source_recognition")} AND NOT ${linked("knowledge_build_batch")} AND NOT ${linked("skill_maintenance")} AND coalesce(json_extract(data,'$.purpose'),'') NOT IN ('entity-profile','knowledge-build')` } as Record<string,string>)[query.category ?? ""];
    const where = `kind IN (${types.map(() => "?").join(",")}) AND id NOT LIKE 'review:%' AND NOT EXISTS(SELECT 1 FROM studio_records d WHERE d.kind='deleted_owner' AND d.id=studio_records.kind||':'||studio_records.id)${category ? ` AND (${category})` : ""}${query.q ? " AND title LIKE ? ESCAPE '\\'" : ""}`;
    const args = query.q ? [...types, `%${query.q.replace(/[\\%_]/g, "\\$&")}%`] : types;
    const total = Number((this.db.prepare(`SELECT count(*) n FROM studio_records WHERE ${where}`).get(...args) as { n: number }).n);
    const rows = this.db.prepare(`SELECT * FROM studio_records WHERE ${where} ORDER BY updated_at DESC,kind,id LIMIT ? OFFSET ?`)
      .all(...args, Math.max(1, Math.min(100, query.limit ?? 30)), Math.max(0, query.offset ?? 0)) as Record<string, unknown>[];
    return { items: rows.map(row => ({ ...this.decode<Record<string, unknown>>(row), type: String(row.kind) as OwnerType })), total };
  }
  close() { this.db.close(); }
}
