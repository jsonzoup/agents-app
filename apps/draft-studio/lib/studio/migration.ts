import path from "node:path";
import { readFile, realpath } from "node:fs/promises";
import { StudioRepository, StudioError } from "./repository";
import { StudioArtifacts } from "./artifacts";
import { archiveDocument, digest } from "./domain";

/** One-way, explicit offline projection. Original tables remain intact as
 * historical authority; summaries and old chats never become fabricated
 * full-text evidence or native Harness messages. */
export async function migrateLegacyStudio(home: string, repo: StudioRepository) {
  const exists = (name: string) => Boolean(repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  if (!exists("workspace_records")) return { migrated: 0, warnings: ["没有历史 SQLite 数据。旧 JSON 应先使用既有校验迁移器导入。"] };
  if (repo.db.prepare("SELECT 1 FROM studio_leases WHERE expires_at>? LIMIT 1").get(Date.now())) throw new StudioError("MIGRATION_BUSY", "执行宿主仍在使用数据，迁移必须停机执行。", 422);
  const legacyRows = repo.db.prepare("SELECT collection,id,payload FROM workspace_records ORDER BY collection,id").all() as { collection: string; id: string; payload: string }[];
  if (legacyRows.some(row => { const data = JSON.parse(row.payload); return [data, data.generationRun, data.visualRun, data.videoRun].some(run => run?.status === "运行中"); })) throw new StudioError("MIGRATION_BUSY", "历史任务仍在运行，未开始迁移。", 422);
  const artifacts = new StudioArtifacts(home, repo), warnings: string[] = []; let migrated = 0;
  const root = await realpath(home);
  const file = async (collection: string, name: string) => {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name) || name === "." || name === "..") throw new StudioError("MIGRATION_FILE", "历史素材文件名无效。", 422);
    const location = exists("artifact_locations") ? (repo.db.prepare("SELECT relative_path FROM artifact_locations WHERE collection=? AND file_name=?").get(collection, name) as { relative_path: string } | undefined)?.relative_path : undefined;
    const actual = await realpath(path.resolve(root, collection, location ?? name));
    if (!actual.startsWith(root + path.sep)) throw new StudioError("MIGRATION_FILE", "历史素材越出应用 Home。", 422);
    return readFile(actual);
  };
  const checkpoint = (scope: string, id: string, fingerprint: string, operation: () => void) => {
    const key = `${scope}:${id}`, old = repo.get<{ fingerprint: string }>("legacy_migration", key);
    if (old) { if (old.data.fingerprint !== fingerprint) throw new StudioError("MIGRATION_SOURCE_CHANGED", "历史数据在迁移后又被旧工作流修改，已停止，不能覆盖新版本。", 422); return; }
    repo.transaction(() => { operation(); repo.put("legacy_migration", key, { fingerprint, migratedAt: new Date().toISOString() }, 0); }); migrated++;
  };
  for (const row of legacyRows) {
    const data = JSON.parse(row.payload) as Record<string, unknown>;
    if (row.collection === "sources") {
      let original: Awaited<ReturnType<typeof archiveDocument>> | undefined;
      if (typeof data.contentFile === "string" && data.contentFile) {
        const bytes = await file("archive", data.contentFile);
        // Earlier .txt archives represent actual fetched text. Arbitrary PDFs,
        // binaries and old excerpt fields require explicit re-import instead.
        if (/\.(?:txt|md)$/i.test(data.contentFile)) {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (text.trim() && typeof data.url === "string" && /^https?:/.test(data.url)) original = archiveDocument(repo, { url: data.url, title: String(data.title ?? "历史原文"), publisher: String(data.publisher ?? "未知"), text });
        } else warnings.push(`${row.id} 的附件原样保留，尚未作为可定位全文。`);
        await artifacts.save({ ownerType: "research", ownerId: row.id, title: String(data.title ?? "历史附件"), bytes, extension: path.extname(data.contentFile).slice(1).toLowerCase() || "bin", mime: "application/octet-stream", role: "legacy_source_attachment", area: "archive", idempotencyKey: `legacy-source:${row.id}:${digest(bytes)}` });
      }
      checkpoint("source", row.id, digest(data), () => repo.put("legacy_source", row.id, { ...data, migratedDocumentId: original?.data.documentId, migratedDocumentVersion: original?.data.version, fullText: Boolean(original), provenance: "legacy_import", evidenceEligible: Boolean(original) }, 0));
    } else if (row.collection === "drafts") {
      checkpoint("project", row.id, digest(data), () => {
        if (repo.get("project", row.id)) throw new StudioError("MIGRATION_ID_CONFLICT", "历史作品 ID 与现有作品冲突，未覆盖。", 422);
        const title = String(data.title ?? "历史作品"), body = String(data.body ?? "");
        repo.put("project", row.id, { title, body, channel: String(data.channel ?? "article"), status: "needs_review", contentHash: digest({ title, body }), legacy: data, legacyTopicId: data.topicId, provenance: "legacy_import", researchHistory: "unavailable" }, 0);
        const conversation = repo.conversation("project", row.id);
        // These are read-only historical records, deliberately not native
        // user/message or tool/result events in the new session.
        if (exists("conversation_messages")) for (const message of repo.db.prepare("SELECT id,payload FROM conversation_messages WHERE project_id=? ORDER BY position").all(row.id) as { id: string; payload: string }[]) {
          const events = exists("tool_events") ? repo.db.prepare("SELECT payload FROM tool_events WHERE project_id=? AND message_id=? ORDER BY position").all(row.id, message.id) as { payload: string }[] : [];
          repo.put("legacy_message", `${row.id}:${message.id}`, { projectId: row.id, ...JSON.parse(message.payload), toolEvents: events.map(event => JSON.parse(event.payload)) }, 0);
        }
        repo.append(conversation.id, "legacy.imported", { message: "历史作品已保留。此前聊天仅作为历史资料，不作为新研究或 Harness 执行记录。" });
        if (exists("article_versions")) for (const version of repo.db.prepare("SELECT revision,saved_at,payload FROM article_versions WHERE project_id=? ORDER BY revision").all(row.id) as { revision: number; saved_at: string; payload: string }[]) repo.put("legacy_article_version", `${row.id}:${version.revision}`, { projectId: row.id, revision: version.revision, savedAt: version.saved_at, value: JSON.parse(version.payload) }, 0);
        for (const [channel, value] of Object.entries(data.channelVariants as Record<string, { title?: string; body?: string }> ?? {})) {
          repo.put("channel_version", `${row.id}:${channel}`, { projectId: row.id, channel, ...value, stale: true, provenance: "legacy_import" }, 0);
          if (["article", "video", "wechat", "xiaohongshu"].includes(channel)) {
            const variantTitle = String(value.title ?? title), variantBody = String(value.body ?? "");
            repo.put("content_variant", `${row.id}:${channel}`, { projectId: row.id, channel, title: variantTitle, body: variantBody, contentHash: digest({ title: variantTitle, body: variantBody }), sourceRevision: 1, stale: true, provenance: "legacy_import" }, 0);
          }
        }
      });
      if (exists("media_files")) for (const entry of repo.db.prepare("SELECT file_name FROM media_files WHERE project_id=?").all(row.id) as { file_name: string }[]) {
        const bytes = await file("media", entry.file_name), extension = path.extname(entry.file_name).slice(1).toLowerCase() || "bin";
        const mime = ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", mp4: "video/mp4", wav: "audio/wav", mp3: "audio/mpeg", srt: "application/x-subrip", zip: "application/zip", json: "application/json" } as Record<string, string>)[extension] ?? "application/octet-stream";
        const asset = await artifacts.save({ ownerType: "project", ownerId: row.id, title: entry.file_name, bytes, extension, mime, role: "legacy_media", sourceRevision: 1, idempotencyKey: `legacy-media:${entry.file_name}` });
        if (!asset.data.stale) repo.put("asset", asset.id, { ...asset.data, stale: true, reason: "历史素材未经过新标准审校" }, asset.revision);
      }
    } else if (row.collection === "topics") checkpoint("topic", row.id, digest(data), () => repo.put("legacy_topic", row.id, { ...data, status: "needs_research", researchHistory: "unavailable" }, 0));
    else checkpoint(row.collection, row.id, digest(data), () => repo.put(`legacy_${row.collection}`, row.id, data, 0));
  }
  if (exists("storage_meta")) {
    const value = repo.db.prepare("SELECT value FROM storage_meta WHERE key='settings'").get() as { value: string } | undefined;
    if (value) checkpoint("settings", "workspace", digest(value.value), () => repo.put("legacy_settings", "workspace", JSON.parse(value.value), 0));
  }
  return { migrated, warnings, preservedLegacyRows: legacyRows.length, nativeResearchHistoryCreated: false };
}
