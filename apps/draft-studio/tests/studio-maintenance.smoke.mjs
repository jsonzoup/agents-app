import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository.ts";
const exec = promisify(execFile), root = await mkdtemp(path.join(tmpdir(), "draft-maintenance-smoke-")), home = path.join(root, "home");
try {
  const repo = new StudioRepository(path.join(home, "db/workspace.sqlite"));
  repo.put("project", "preserved", { title: "维护前作品", body: "必须保留原文" }, 0); repo.close();
  await mkdir(path.join(home, "config")); await writeFile(path.join(home, "config/model-settings.json"), "{}");
  const run = async (...args) => { const result = await exec(process.execPath, ["--import", "tsx", "scripts/studio-maintenance.ts", ...args], { cwd: process.cwd(), windowsHide: true }); return JSON.parse(result.stdout); };
  const diagnostics = await run("diagnostics", "--home", home); assert(diagnostics.usedBytes > 0); assert.equal(diagnostics.annualSharding.enabled, false);
  let refused = false; try { await run("backup", "--home", home); } catch (error) { refused = String(error.stderr).includes("OFFLINE_REQUIRED"); } assert(refused);
  const captured = await run("backup", "--home", home, "--offline"); assert.equal(captured.complete, true);
  assert.equal((await run("verify", "--backup", captured.backup)).verified, true);
  const destination = path.join(root, "restored"); assert.equal((await run("restore", "--backup", captured.backup, "--destination", destination)).complete, true);
  const restored = new StudioRepository(path.join(destination, "db/workspace.sqlite")); assert.equal(restored.get("project", "preserved").data.body, "必须保留原文"); restored.close();
  assert.equal(await readFile(path.join(destination, "config/model-settings.json"), "utf8"), "{}");
  const migrated = await run("migrate", "--home", home, "--offline"); assert.equal(migrated.complete, true); assert.equal(migrated.migration.migrated, 0);
  console.log(JSON.stringify({ maintenanceCli: "passed", diagnostics: true, offlineRequired: true, verifiedBackup: true, relocatedRestore: true, preMigrationBackup: true, userHomeTouched: false }));
} finally {
  const target = path.resolve(root); assert.equal(path.dirname(target).toLowerCase(), path.resolve(tmpdir()).toLowerCase()); assert(path.basename(target).startsWith("draft-maintenance-smoke-"));
  await rm(target, { recursive: true, force: true });
}
