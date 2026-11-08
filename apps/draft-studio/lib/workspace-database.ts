import { DatabaseSync } from "node:sqlite";
import type { Workspace } from "./types";

const collections = ["sources", "topics", "drafts", "sites", "runs", "topicRuns", "entities", "relations"] as const;
type RecordValue = { id: string; [key: string]: unknown };
const encode = (value: unknown) => JSON.stringify(value);

/** Business data only. WeKnora/Kuzu own rebuildable indexes, media stays on disk. */
export class WorkspaceDatabase {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    const version = Number((this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    if (version > 2) { this.db.close(); throw new Error("业务数据库版本高于当前程序，请使用更新的 Draft Studio。"); }
    this.db.exec("PRAGMA busy_timeout=10000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;");
    if (version === 2) return;
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS storage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_records (
        collection TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
        title TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
        PRIMARY KEY(collection,id)
      );
      CREATE INDEX IF NOT EXISTS records_order ON workspace_records(collection,position);
      CREATE INDEX IF NOT EXISTS records_status ON workspace_records(collection,status,updated_at);
      CREATE INDEX IF NOT EXISTS records_date ON workspace_records(collection,created_at,id);
      CREATE TABLE IF NOT EXISTS conversation_messages (
        project_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
        created_at TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
        PRIMARY KEY(project_id,id)
      );
      CREATE INDEX IF NOT EXISTS messages_order ON conversation_messages(project_id,position);
      CREATE TABLE IF NOT EXISTS tool_events (
        project_id TEXT NOT NULL, message_id TEXT NOT NULL, id TEXT NOT NULL,
        position INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
        PRIMARY KEY(project_id,message_id,id)
      );
      CREATE TABLE IF NOT EXISTS article_versions (
        project_id TEXT NOT NULL, revision INTEGER NOT NULL, saved_at TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload)), PRIMARY KEY(project_id,revision)
      );
      CREATE TABLE IF NOT EXISTS media_files (
        project_id TEXT NOT NULL, file_name TEXT NOT NULL, PRIMARY KEY(project_id,file_name)
      );
      CREATE INDEX IF NOT EXISTS media_lookup ON media_files(file_name);
      CREATE TABLE IF NOT EXISTS artifact_locations (
        collection TEXT NOT NULL, file_name TEXT NOT NULL, relative_path TEXT NOT NULL,
        created_at TEXT NOT NULL, PRIMARY KEY(collection,file_name), UNIQUE(collection,relative_path)
      );
      CREATE TABLE IF NOT EXISTS knowledge_sync (
        generation_id TEXT NOT NULL, source_id TEXT NOT NULL, content_hash TEXT NOT NULL,
        knowledge_id TEXT NOT NULL, synced_at TEXT NOT NULL, PRIMARY KEY(generation_id,source_id)
      );
      PRAGMA user_version=2;
      COMMIT;
    `);
  }

  private meta(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM storage_meta WHERE key=?").get(key) as { value: string } | undefined)?.value;
  }

  get initialized(): boolean { return this.meta("initialized") === "1"; }
  get revision(): number { return Number(this.meta("revision") ?? 0); }

  artifactLocation(collection: string, name: string): string | undefined {
    return (this.db.prepare("SELECT relative_path FROM artifact_locations WHERE collection=? AND file_name=?").get(collection, name) as { relative_path: string } | undefined)?.relative_path;
  }

  registerArtifact(collection: string, name: string, relativePath: string): string {
    this.db.prepare("INSERT OR IGNORE INTO artifact_locations VALUES (?,?,?,?)").run(collection, name, relativePath, new Date().toISOString());
    return this.artifactLocation(collection, name)!;
  }

  knowledgeSync(generation: string, source: string): { content_hash: string; knowledge_id: string } | undefined {
    return this.db.prepare("SELECT content_hash,knowledge_id FROM knowledge_sync WHERE generation_id=? AND source_id=?").get(generation, source) as { content_hash: string; knowledge_id: string } | undefined;
  }

  saveKnowledgeSync(generation: string, source: string, hash: string, knowledge: string): void {
    this.db.prepare(`INSERT INTO knowledge_sync VALUES (?,?,?,?,?) ON CONFLICT(generation_id,source_id) DO UPDATE SET
      content_hash=excluded.content_hash,knowledge_id=excluded.knowledge_id,synced_at=excluded.synced_at`).run(generation, source, hash, knowledge, new Date().toISOString());
  }

  knowledgeSyncEntries(generation: string): { source_id: string; knowledge_id: string }[] {
    return this.db.prepare("SELECT source_id,knowledge_id FROM knowledge_sync WHERE generation_id=?").all(generation) as { source_id: string; knowledge_id: string }[];
  }

  removeKnowledgeSync(generation: string, source: string): void {
    this.db.prepare("DELETE FROM knowledge_sync WHERE generation_id=? AND source_id=?").run(generation, source);
  }

  initialize(workspace: Workspace, migration: { backup?: string; sha256?: string } = {}): void {
    if (this.initialized) return;
    this.save(workspace, 0, migration);
  }

  /** A read transaction prevents mixed snapshots across independent processes. */
  read(transaction = true): { workspace: Workspace; revision: number } {
    if (transaction) this.db.exec("BEGIN");
    try {
      if (!this.initialized) throw new Error("业务数据库尚未完成初始化。");
      const workspace = { version: 2, settings: JSON.parse(this.meta("settings") ?? "{}") } as Workspace;
      for (const collection of collections) {
        const rows = this.db.prepare("SELECT payload FROM workspace_records WHERE collection=? ORDER BY position").all(collection) as { payload: string }[];
        (workspace[collection] as unknown[]) = rows.map(row => JSON.parse(row.payload));
      }
      const drafts = new Map(workspace.drafts.map(draft => [draft.id, draft]));
      const messages = new Map<string, Workspace["drafts"][number]["copilotMessages"][number]>();
      for (const row of this.db.prepare("SELECT project_id,id,payload FROM conversation_messages ORDER BY project_id,position").all() as { project_id: string; id: string; payload: string }[]) {
        const message = JSON.parse(row.payload);
        message.toolEvents = [];
        drafts.get(row.project_id)?.copilotMessages.push(message);
        messages.set(encode([row.project_id, row.id]), message);
      }
      for (const row of this.db.prepare("SELECT project_id,message_id,payload FROM tool_events ORDER BY project_id,message_id,position").all() as { project_id: string; message_id: string; payload: string }[]) {
        messages.get(encode([row.project_id, row.message_id]))?.toolEvents?.push(JSON.parse(row.payload));
      }
      const revision = this.revision;
      if (transaction) this.db.exec("COMMIT");
      return { workspace, revision };
    } catch (error) { if (transaction) this.db.exec("ROLLBACK"); throw error; }
  }

  /** Callbacks run outside SQLite transactions; only changed records are written. */
  save(workspace: Workspace, expectedRevision: number, migration?: { backup?: string; sha256?: string }): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.revision !== expectedRevision) throw new Error("工作区已被另一个进程修改，请重试。");
      const previous = this.db.prepare("SELECT collection,id,position,payload FROM workspace_records").all() as { collection: string; id: string; position: number; payload: string }[];
      const old = new Map(previous.map(row => [encode([row.collection, row.id]), row]));
      const upsert = this.db.prepare(`INSERT INTO workspace_records VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(collection,id) DO UPDATE SET position=excluded.position,title=excluded.title,
        status=excluded.status,created_at=excluded.created_at,updated_at=excluded.updated_at,payload=excluded.payload`);
      const revision = expectedRevision + 1;
      const savedAt = new Date().toISOString();
      for (const collection of collections) {
        const seen = new Set<string>();
        for (const [position, item] of workspace[collection].entries()) {
          if (!item.id || seen.has(item.id)) throw new Error(`工作区 ${collection} 存在空 ID 或重复 ID，拒绝保存。`);
          seen.add(item.id);
          const value = { ...item } as RecordValue;
          if (collection === "drafts") value.copilotMessages = [];
          const payload = encode(value);
          const key = encode([collection, item.id]);
          const existing = old.get(key);
          if (existing?.payload !== payload || existing.position !== position) {
            upsert.run(collection, item.id, position, String(value.title ?? value.name ?? ""), String(value.status ?? ""), String(value.createdAt ?? value.capturedAt ?? value.startedAt ?? ""), String(value.updatedAt ?? value.finishedAt ?? ""), payload);
          }
          if (collection === "drafts" && (!existing || articleContent(JSON.parse(existing.payload)) !== articleContent(value))) {
            this.db.prepare("INSERT INTO article_versions VALUES (?,?,?,?)").run(item.id, revision, savedAt, articleContent(value));
          }
          old.delete(key);
        }
      }
      for (const row of old.values()) {
        this.db.prepare("DELETE FROM workspace_records WHERE collection=? AND id=?").run(row.collection, row.id);
        if (row.collection === "drafts") {
          for (const table of ["conversation_messages", "tool_events", "media_files", "article_versions"])
            this.db.prepare(`DELETE FROM ${table} WHERE project_id=?`).run(row.id);
        }
      }
      this.saveMessages(workspace);
      this.saveMedia(workspace);
      const putMeta = this.db.prepare("INSERT INTO storage_meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
      putMeta.run("settings", encode(workspace.settings));
      putMeta.run("revision", String(revision));
      putMeta.run("initialized", "1");
      if (migration) putMeta.run("migration", encode({ ...migration, completedAt: savedAt, counts: Object.fromEntries(collections.map(key => [key, workspace[key].length])) }));
      if (migration && canonical(this.read(false).workspace) !== canonical(workspace))
        throw new Error("业务数据库导入校验失败，事务已回滚。");
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  private saveMessages(workspace: Workspace): void {
    const oldMessages = new Set((this.db.prepare("SELECT project_id,id FROM conversation_messages").all() as { project_id: string; id: string }[]).map(row => encode([row.project_id, row.id])));
    const oldEvents = new Set((this.db.prepare("SELECT project_id,message_id,id FROM tool_events").all() as { project_id: string; message_id: string; id: string }[]).map(row => encode([row.project_id, row.message_id, row.id])));
    const messageStatement = this.db.prepare(`INSERT INTO conversation_messages VALUES (?,?,?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET
      position=excluded.position,created_at=excluded.created_at,status=excluded.status,payload=excluded.payload
      WHERE position<>excluded.position OR payload<>excluded.payload`);
    const eventStatement = this.db.prepare(`INSERT INTO tool_events VALUES (?,?,?,?,?) ON CONFLICT(project_id,message_id,id) DO UPDATE SET
      position=excluded.position,payload=excluded.payload WHERE position<>excluded.position OR payload<>excluded.payload`);
    for (const draft of workspace.drafts) {
      const seen = new Set<string>();
      for (const [position, message] of draft.copilotMessages.entries()) {
        if (!message.id || seen.has(message.id)) throw new Error("会话存在空 ID 或重复消息 ID。");
        seen.add(message.id);
        const { toolEvents = [], ...value } = message;
        messageStatement.run(draft.id, message.id, position, message.createdAt, message.status, encode(value));
        oldMessages.delete(encode([draft.id, message.id]));
        const eventIds = new Set<string>();
        for (const [eventPosition, event] of toolEvents.entries()) {
          if (!event.id || eventIds.has(event.id)) throw new Error("会话存在空 ID 或重复工具事件 ID。");
          eventIds.add(event.id);
          eventStatement.run(draft.id, message.id, event.id, eventPosition, encode(event));
          oldEvents.delete(encode([draft.id, message.id, event.id]));
        }
      }
    }
    for (const key of oldMessages) this.db.prepare("DELETE FROM conversation_messages WHERE project_id=? AND id=?").run(...JSON.parse(key));
    for (const key of oldEvents) this.db.prepare("DELETE FROM tool_events WHERE project_id=? AND message_id=? AND id=?").run(...JSON.parse(key));
  }

  private saveMedia(workspace: Workspace): void {
    const old = new Set((this.db.prepare("SELECT project_id,file_name FROM media_files").all() as { project_id: string; file_name: string }[]).map(row => encode([row.project_id, row.file_name])));
    for (const draft of workspace.drafts) {
      const files = new Set<string>();
      collectMedia(draft, files);
      for (const file of files) {
        this.db.prepare("INSERT OR IGNORE INTO media_files VALUES (?,?)").run(draft.id, file);
        old.delete(encode([draft.id, file]));
      }
    }
    for (const key of old) this.db.prepare("DELETE FROM media_files WHERE project_id=? AND file_name=?").run(...JSON.parse(key));
  }

  status() {
    const counts = this.db.prepare("SELECT collection,COUNT(*) AS count FROM workspace_records GROUP BY collection").all();
    return { engine: "SQLite", schemaVersion: 2, revision: this.revision, journalMode: "wal", counts, migration: JSON.parse(this.meta("migration") ?? "null"), annualPartitioning: "deferred" };
  }

  close(): void { this.db.close(); }
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && !Array.isArray(item) && typeof item === "object"
    ? Object.fromEntries(Object.entries(item).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a.localeCompare(b)))
    : item);
}

function articleContent(draft: RecordValue): string {
  // Progress and chat updates must not duplicate the full article in version history.
  const { generationRun, visualRun, videoRun, copilotMessages, updatedAt, ...content } = draft;
  void generationRun; void visualRun; void videoRun; void copilotMessages; void updatedAt;
  return encode(content);
}

function collectMedia(value: unknown, files: Set<string>): void {
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (["fileName", "imageFile", "subtitleFile", "planFile", "projectFile"].includes(key) && typeof item === "string") files.add(item);
    else if (typeof item === "object" && key !== "copilotMessages") collectMedia(item, files);
  }
}
