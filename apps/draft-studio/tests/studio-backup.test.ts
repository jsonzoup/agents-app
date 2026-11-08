import { test, expect } from "bun:test";
import { mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioArtifacts } from "../lib/studio/artifacts";
import { createStudioBackup, createOfflineStudioBackup, verifyStudioBackup, restoreStudioBackup, storageDiagnostics } from "../lib/studio/backup";
import { StudioRuntime } from "../lib/studio/runtime";
import { StudioSettings } from "../lib/studio/settings";
import { LlmAdapter, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { digest } from "../lib/studio/domain";

class Echo extends LlmAdapter {
  seen: GenerateOptions[] = [];
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.seen.push(options);
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "block-end", index: 0, block: { type: "text", text: "已保留会话" } };
    yield { type: "finish", reason: { kind: "stop" } };
  }
}

test("consistent SQLite and registered-asset backup restores into fresh Home and rejects corruption or overwrite", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "draft-backup-")), home = path.join(root, "original"), repo = new StudioRepository(path.join(home, "db/workspace.sqlite"));
  try {
    repo.put("project", "preserved", { title: "备份时版本" }, 0);
    const asset = await new StudioArtifacts(home, repo).save({ ownerId: "preserved", ownerType: "project", bytes: Buffer.from("evidence"), extension: "txt", role: "source", mime: "text/plain", title: "资料" });
    const captured = await createStudioBackup(home, repo);
    repo.put("project", "preserved", { title: "备份后的修改" }, 1);
    expect((await verifyStudioBackup(captured.directory)).files).toHaveLength(1);
    const destination = path.join(root, "restored"); await restoreStudioBackup(captured.directory, destination);
    const restored = new StudioRepository(path.join(destination, "db/workspace.sqlite"));
    try { expect(restored.get("project", "preserved")?.data.title).toBe("备份时版本"); expect((await new StudioArtifacts(destination, restored).read(asset.id)).bytes.toString()).toBe("evidence"); }
    finally { restored.close(); }
    expect(storageDiagnostics(repo).usedBytes).toBeGreaterThan(0);
    await expect(restoreStudioBackup(captured.directory, destination)).rejects.toThrow("已经存在");
    await writeFile(path.join(captured.directory, asset.data.relativePath), "corrupted");
    await expect(verifyStudioBackup(captured.directory)).rejects.toThrow("完整性");
    expect(repo.get("project", "preserved")?.data.title).toBe("备份后的修改");
  } finally { repo.close(); await rm(root, { recursive: true, force: true }); }
});

test("offline authority backup restores private config and the exact Harness session into relocated Home", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "draft-offline-backup-")), home = path.join(root, "original"), repo = new StudioRepository(path.join(home, "db/workspace.sqlite"));
  const adapter = new Echo(); let runtime: StudioRuntime | undefined;
  try {
    repo.put("project", "p", { title: "保留作品" }, 0);
    const chat = repo.conversation("project", "p");
    const settings = new StudioSettings(home); await settings.save({ chat: { model: "test", apiKey: "private-fixture", url: "https://example.com" } }); await settings.bindSession(chat.sessionId);
    runtime = await StudioRuntime.create({ home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [] });
    await runtime.prompt(chat, "备份前的唯一消息"); await (await runtime.get(chat)).agent.whenIdle();
    await expect(createOfflineStudioBackup(home, repo)).rejects.toThrow("仍持有");
    await runtime.close(); runtime = undefined;
    const operationId = digest("offline-video-checkpoint"), relative = `runtime/jobs/${operationId}`;
    await mkdir(path.join(home, relative, "fonts"), { recursive: true });
    await writeFile(path.join(home, relative, "silent.mp4"), "registered local checkpoint");
    await writeFile(path.join(home, relative, "fonts/caption-font.ttf"), "frozen font");
    const unrelated = path.join(home, "runtime/jobs/unregistered"); await mkdir(unrelated, { recursive: true }); await writeFile(path.join(unrelated, "private.txt"), "do not discover");
    repo.put("job", "video", { kind: "video_render", state: "interrupted", input: { operationId } }, 0);
    const backup = await createOfflineStudioBackup(home, repo);
    expect(backup.manifest.complete).toBe(true);
    expect(backup.manifest.files.some(file => file.path.startsWith("runtime/harness/sessions/"))).toBe(true);
    expect(backup.manifest.files.some(file => file.path === `${relative}/silent.mp4`)).toBe(true);
    expect(backup.manifest.files.some(file => file.path.includes("unregistered"))).toBe(false);
    const destination = path.join(root, "relocated"); await restoreStudioBackup(backup.directory, destination);
    expect(await readFile(path.join(destination, relative, "fonts/caption-font.ttf"), "utf8")).toBe("frozen font");
    const restored = new StudioRepository(path.join(destination, "db/workspace.sqlite"));
    try {
      const original = restored.conversation("project", "p"); expect(original.sessionId).toBe(chat.sessionId);
      expect((await new StudioSettings(destination).bindSession(chat.sessionId)).chat.apiKey).toBe("private-fixture");
      runtime = await StudioRuntime.create({ home: destination, repository: restored, adapter, provider: "test", model: "test", skillRoots: [] });
      await runtime.prompt(original, "迁移后继续"); await (await runtime.get(original)).agent.whenIdle();
      expect(JSON.stringify(adapter.seen.at(-1)?.messages)).toContain("备份前的唯一消息");
      await runtime.close(); runtime = undefined;
    } finally { restored.close(); }
  } finally { await runtime?.close(); repo.close(); await rm(root, { recursive: true, force: true }); }
}, 30000);
