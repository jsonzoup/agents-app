import path from "node:path";
import { stat, open, unlink } from "node:fs/promises";
import { StudioRepository, StudioError } from "../lib/studio/repository";
import { createOfflineStudioBackup, verifyStudioBackup, restoreStudioBackup, storageDiagnostics } from "../lib/studio/backup";
import { migrateLegacyStudio } from "../lib/studio/migration";

const [command, ...args] = process.argv.slice(2);
const option = (name: string) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const absolute = (name: string) => { const value = option(name); if (!value || !path.isAbsolute(value)) throw new StudioError("ARGUMENT", `${name} 必须显式填写绝对路径。`, 422); return path.resolve(value); };
let repo: StudioRepository | undefined, lock: Awaited<ReturnType<typeof open>> | undefined, lockPath: string | undefined;
try {
  if (command === "verify") {
    const manifest = await verifyStudioBackup(absolute("--backup"));
    console.log(JSON.stringify({ verified: true, scope: manifest.scope, complete: manifest.complete, files: manifest.files.length }, null, 2));
  } else if (command === "restore") {
    console.log(JSON.stringify(await restoreStudioBackup(absolute("--backup"), absolute("--destination")), null, 2));
  } else if (["diagnostics", "backup", "migrate"].includes(command)) {
    const home = absolute("--home"), database = path.join(home, "db", "workspace.sqlite");
    if (!(await stat(database)).isFile()) throw new StudioError("DATABASE_MISSING", "指定 Home 没有现有业务数据库，不会新建空库。", 422);
    if (command !== "diagnostics") {
      if (!args.includes("--offline")) throw new StudioError("OFFLINE_REQUIRED", "先停止应用，再使用 --offline 执行；任务未结束时不会备份或迁移。", 422);
      lockPath = path.join(home, "db", "studio-maintenance.lock");
      lock = await open(lockPath, "wx", 0o600); await lock.writeFile(String(process.pid));
    }
    repo = new StudioRepository(database);
    if (command === "diagnostics") console.log(JSON.stringify(storageDiagnostics(repo), null, 2));
    else {
      const captured = await createOfflineStudioBackup(home, repo);
      // Migration never starts without a verified recovery point. Keep the
      // previous workflow's records; changed source rows cannot overwrite it.
      const result = command === "migrate" ? await migrateLegacyStudio(home, repo) : undefined;
      console.log(JSON.stringify({ backup: captured.directory, complete: captured.manifest.complete, ...(result ? { migration: result } : {}) }, null, 2));
    }
  } else throw new StudioError("USAGE", "用法：diagnostics --home <绝对路径> | backup|migrate --home <绝对路径> --offline | verify --backup <绝对路径> | restore --backup <绝对路径> --destination <不存在的绝对路径>", 422);
} catch (error) {
  // Configuration and remote errors may contain secrets; only publish our
  // own bounded diagnostics, never raw exception objects.
  console.error(error instanceof StudioError ? `${error.code}: ${error.message}` : "维护未完成，已保留原数据和备份；检查路径、文件权限及维护锁。"); process.exitCode = 1;
} finally { repo?.close(); if (lock) { await lock.close(); await unlink(lockPath!); } }
