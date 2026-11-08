import { test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, unlink, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { createOfflineStudioBackup } from "../lib/studio/backup";

test("concurrent first requests initialize one Context and shutdown blocks new work", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-context-race-")), repo = new StudioRepository(path.join(home, "db/workspace.sqlite"));
  const service = new StudioService(home, repo);
  const snapshot = service.settings.snapshot.bind(service.settings);
  let reads = 0, proceed!: () => void;
  const barrier = new Promise<void>(resolve => { proceed = resolve; });
  service.settings.snapshot = async () => { reads++; await barrier; return snapshot(); };
  try {
    const requests = Array.from({ length: 12 }, () => service.getRuntime());
    expect(reads).toBe(1);
    proceed();
    const contexts = await Promise.all(requests);
    expect(new Set(contexts).size).toBe(1);
    expect(new Set(contexts.map(runtime => runtime.ctx)).size).toBe(1);
    await service.close();
    await expect(service.getRuntime()).rejects.toThrow("正在停止");
    expect(() => service.createProject("late", "article", "late")).toThrow("正在停止");
    expect(() => service.createResearch("late", "late")).toThrow("正在停止");
    expect(repo.list("project").total).toBe(0);
    expect(repo.list("research").total).toBe(0);
  } finally { proceed(); await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("one host owns Home, idle host blocks offline backup, and maintenance lock prevents startup", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-host-")), file = path.join(home, "db/workspace.sqlite");
  const repo = new StudioRepository(file), other = new StudioRepository(file); let service: StudioService | undefined;
  try {
    service = new StudioService(home, repo);
    expect(() => new StudioService(home, other)).toThrow("已有执行宿主");
    await expect(createOfflineStudioBackup(home, other)).rejects.toThrow("仍持有");
    await service.close(); service = undefined;
    service = new StudioService(home, other); await service.close(); service = undefined;
    const lock = path.join(home, "db/studio-maintenance.lock"); await writeFile(lock, "fixture");
    expect(() => new StudioService(home, repo)).toThrow("维护");
    await unlink(lock);
    expect((await createOfflineStudioBackup(home, repo)).manifest.complete).toBe(true);
  } finally { await service?.close(); other.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
