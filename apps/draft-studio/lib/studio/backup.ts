import { DatabaseSync, backup } from "node:sqlite";
import { mkdir, copyFile, readFile, writeFile, realpath, stat, lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { StudioRepository, StudioError } from "./repository";
import { StudioArtifacts, type StudioAsset } from "./artifacts";
import { digest } from "./domain";
import { z } from "zod";

/** SQLite capacity is measured, not inferred from record counts. Sharding stays
 * a capacity-triggered future migration, behind the repository boundary. */
export function storageDiagnostics(repo: StudioRepository) {
  const scalar = (pragma: string) => Number(Object.values(repo.db.prepare(`PRAGMA ${pragma}`).get()!)[0]);
  const pageSize = scalar("page_size"), pageCount = scalar("page_count"), freePages = scalar("freelist_count"), maxPages = scalar("max_page_count");
  return { pageSize, pageCount, freePages, databaseBytes: pageSize * pageCount, usedBytes: pageSize * (pageCount - freePages), configuredMaxBytes: pageSize * maxPages,
    records: repo.db.prepare("SELECT kind,count(*) count FROM studio_records GROUP BY kind ORDER BY kind").all(),
    journal: "WAL", annualSharding: { enabled: false, boundary: "repository", reason: "容量触发后实施，当前按索引、分页和容量诊断优化。" } };
}
type ManifestFile = { path: string; sha256: string; bytes: number };
export type BackupManifest = { version: 1; createdAt: string; database: ManifestFile; files: ManifestFile[]; scope: string; complete: boolean };
const fileSchema = z.object({ path: z.string().min(1).refine(value => !path.isAbsolute(value) && !/^[a-z]:/i.test(value) && !value.split(/[\\/]/).some(part => part === ".." || !part)), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().nonnegative() }).strict();
const manifestSchema = z.object({ version: z.literal(1), createdAt: z.string().datetime(), database: fileSchema, files: z.array(fileSchema), scope: z.string(), complete: z.boolean() }).strict();
async function confined(root: string, relative: string) {
  const base = await realpath(root), file = path.resolve(base, relative), relativeFile = path.relative(base, file);
  if (!relativeFile || relativeFile.startsWith("..") || path.isAbsolute(relativeFile)) throw new StudioError("BACKUP_PATH", "备份记录路径无效。", 422);
  const actual = await realpath(file);
  if (!actual.startsWith(base + path.sep)) throw new StudioError("BACKUP_PATH", "备份文件越出目录。", 422);
  return actual;
}
/** Captures a consistent DB snapshot, then copies exactly the immutable assets
 * referenced by that snapshot. It never enumerates user directories. */
export async function createStudioBackup(home: string, repo: StudioRepository) {
  const id = randomUUID(), directory = path.join(home, "backups", id); await mkdir(directory, { recursive: true });
  const databasePath = path.join(directory, "db", "workspace.sqlite"); await mkdir(path.dirname(databasePath), { recursive: true });
  await backup(repo.db, databasePath);
  const snapshot = new StudioRepository(databasePath), artifacts = new StudioArtifacts(home, snapshot), files: ManifestFile[] = [];
  try {
    for (const asset of snapshot.scan<StudioAsset>("asset")) {
      const { bytes } = await artifacts.read(asset.id), destination = path.join(directory, asset.data.relativePath);
      await mkdir(path.dirname(destination), { recursive: true }); await writeFile(destination, bytes, { flag: "wx", mode: 0o600 });
      files.push({ path: asset.data.relativePath, bytes: bytes.length, sha256: digest(bytes) });
    }
    // Session headers and JSONL files are owned by Harness, so this scoped
    // backup deliberately does not claim to be a full Home backup yet.
  } finally { snapshot.close(); }
  const bytes = await readFile(databasePath);
  const manifest: BackupManifest = { version: 1, createdAt: new Date().toISOString(), database: { path: "db/workspace.sqlite", bytes: bytes.length, sha256: digest(bytes) }, files, scope: "studio_database_and_registered_assets", complete: false };
  await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600, flag: "wx" });
  return { id, directory, manifest };
}
export async function verifyStudioBackup(directory: string) {
  const parsed = manifestSchema.safeParse(JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")));
  if (!parsed.success) throw new StudioError("BACKUP_INVALID", "备份清单无效。", 422);
  const manifest = parsed.data;
  const paths = [manifest.database, ...manifest.files].map(entry => entry.path.replaceAll("\\", "/").toLowerCase());
  if (new Set(paths).size !== paths.length) throw new StudioError("BACKUP_INVALID", "备份清单含重复路径。", 422);
  for (const entry of [manifest.database, ...manifest.files]) {
    const bytes = await readFile(await confined(directory, entry.path));
    if (bytes.length !== entry.bytes || digest(bytes) !== entry.sha256) throw new StudioError("BACKUP_INTEGRITY", "备份完整性校验失败。", 422);
  }
  const database = new DatabaseSync(await confined(directory, manifest.database.path), { readOnly: true });
  try { if (Object.values(database.prepare("PRAGMA integrity_check").get()!)[0] !== "ok") throw new StudioError("BACKUP_DATABASE", "备份数据库校验失败。", 422); }
  finally { database.close(); }
  return manifest;
}
/** Restore only into a newly created directory. Never replace a live Home. */
export async function restoreStudioBackup(directory: string, destination: string) {
  const manifest = await verifyStudioBackup(directory);
  try { await stat(destination); throw new StudioError("RESTORE_DESTINATION_EXISTS", "恢复目标已经存在，不能覆盖。", 422); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  await mkdir(destination);
  for (const entry of [manifest.database, ...manifest.files]) {
    const file = path.resolve(destination, entry.path); await mkdir(path.dirname(file), { recursive: true });
    await copyFile(await confined(directory, entry.path), file, 1);
  }
  return { destination, scope: manifest.scope, complete: manifest.complete };
}

function assertOffline(repo: StudioRepository) {
  if (repo.db.prepare("SELECT 1 FROM studio_leases WHERE expires_at>? LIMIT 1").get(Date.now())) throw new StudioError("BACKUP_BUSY", "执行宿主仍持有会话或任务，请先停止服务再备份。", 422);
  if (repo.db.prepare("SELECT 1 FROM studio_records WHERE kind='job' AND status IN ('queued','running','waiting','cancelling') LIMIT 1").get()) throw new StudioError("BACKUP_BUSY", "仍有待执行或运行任务，不能创建停机完整备份。", 422);
  if (repo.db.prepare("SELECT 1 FROM studio_records WHERE kind='intent' AND status IN ('queued','dispatching') LIMIT 1").get()) throw new StudioError("BACKUP_BUSY", "仍有未确认受理的会话输入，不能创建停机完整备份。", 422);
  const legacy = repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_records'").get();
  if (legacy) {
    const rows = repo.db.prepare("SELECT payload FROM workspace_records WHERE collection IN ('drafts','runs','topicRuns')").all() as { payload: string }[];
    if (rows.some(row => { const data = JSON.parse(row.payload); return [data, data.generationRun, data.visualRun, data.videoRun].some(run => run?.status === "运行中"); })) throw new StudioError("BACKUP_BUSY", "历史工作流仍有运行任务，请先完成或安全停止。", 422);
  }
}
/** Explicit offline backup of application authority. Only registered paths and
 * application-owned config/session directories are read. Derived engine data
 * is rebuildable and excluded; no arbitrary Home traversal is performed. */
export async function createOfflineStudioBackup(home: string, repo: StudioRepository) {
  assertOffline(repo);
  const before = Number((repo.db.prepare("SELECT total_changes() n").get() as { n: number }).n);
  const externalBefore = Number(Object.values(repo.db.prepare("PRAGMA data_version").get()!)[0]);
  const captured = await createStudioBackup(home, repo), files = new Map(captured.manifest.files.map(file => [file.path, file]));
  const copy = async (relative: string, optional = false) => {
    if (files.has(relative)) return;
    let source: string;
    try { source = await confined(home, relative); }
    catch (error) { if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    const info = await lstat(path.join(home, relative));
    if (info.isSymbolicLink() || !info.isFile()) throw new StudioError("BACKUP_PATH", "登记的备份对象不是普通文件，已停止。", 422);
    const bytes = await readFile(source), target = path.join(captured.directory, relative); await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: "wx", mode: 0o600 }); files.set(relative, { path: relative, bytes: bytes.length, sha256: digest(bytes) });
  };
  const tree = async (relative: string, preserveAllFiles = false) => {
    const root = path.join(home, relative);
    let info;
    try { info = await lstat(root); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new StudioError("BACKUP_PATH", "应用备份目录包含符号链接，已停止。", 422);
    await confined(home, relative);
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new StudioError("BACKUP_PATH", "应用备份目录包含符号链接，已停止。", 422);
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) await tree(child, preserveAllFiles); else if (entry.isFile() && (preserveAllFiles || !entry.name.endsWith(".tmp") && !entry.name.endsWith(".lock"))) await copy(child);
    }
  };
  await tree("config"); await tree("runtime/harness/sessions"); await tree("skills", true);
  // Resume requires the frozen local render inputs and hash checkpoints.
  // Only explicitly registered operation directories belong in this backup.
  for (const job of repo.scan<{ input: { operationId?: string } }>("job", { kind: "video_render" })) {
    const operation = job.data.input?.operationId;
    if (typeof operation !== "string" || !/^[a-f0-9]{64}$/.test(operation)) throw new StudioError("BACKUP_JOB_PATH", "视频任务登记的检查点目录标识无效。", 422);
    await tree(`runtime/jobs/${operation}`);
  }
  for (const relative of ["plugin-settings.json", "runtime/weknora/runtime.json", "workspace.json"]) await copy(relative, true);
  const has = (table: string) => Boolean(repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
  if (has("artifact_locations")) for (const row of repo.db.prepare("SELECT collection,relative_path FROM artifact_locations").all() as { collection: string; relative_path: string }[]) {
    if (!["archive", "media", "exports"].includes(row.collection)) throw new StudioError("BACKUP_PATH", "历史素材分类无效。", 422);
    await copy(`${row.collection}/${row.relative_path.replaceAll("\\", "/")}`);
  }
  if (has("media_files")) for (const row of repo.db.prepare("SELECT DISTINCT file_name FROM media_files").all() as { file_name: string }[]) {
    const location = has("artifact_locations") ? (repo.db.prepare("SELECT relative_path FROM artifact_locations WHERE collection='media' AND file_name=?").get(row.file_name) as { relative_path: string } | undefined)?.relative_path : undefined;
    await copy(`media/${location ?? row.file_name}`);
  }
  if (has("workspace_records")) for (const row of repo.db.prepare("SELECT payload FROM workspace_records WHERE collection='sources'").all() as { payload: string }[]) {
    const data = JSON.parse(row.payload);
    for (const name of new Set([data.contentFile, data.fileName].filter((value): value is string => typeof value === "string" && Boolean(value)))) {
      const location = has("artifact_locations") ? (repo.db.prepare("SELECT relative_path FROM artifact_locations WHERE collection='archive' AND file_name=?").get(name) as { relative_path: string } | undefined)?.relative_path : undefined;
      await copy(`archive/${location ?? name}`);
    }
  }
  assertOffline(repo);
  if (Number((repo.db.prepare("SELECT total_changes() n").get() as { n: number }).n) !== before || Number(Object.values(repo.db.prepare("PRAGMA data_version").get()!)[0]) !== externalBefore) throw new StudioError("BACKUP_CHANGED", "备份期间业务数据发生修改，备份未标记完整。", 422);
  // All copied mutable app files must still have their captured bytes.
  for (const file of files.values()) if (digest(await readFile(await confined(home, file.path))) !== file.sha256) throw new StudioError("BACKUP_CHANGED", "备份期间会话、配置或素材变化，备份未标记完整。", 422);
  const manifest: BackupManifest = { ...captured.manifest, files: [...files.values()], scope: "offline_application_authority_sessions_and_config", complete: true };
  await writeFile(path.join(captured.directory, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  await verifyStudioBackup(captured.directory);
  return { ...captured, manifest };
}
