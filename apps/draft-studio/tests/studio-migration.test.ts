import { test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { WorkspaceDatabase } from "../lib/workspace-database";
import { migrateLegacyStudio } from "../lib/studio/migration";
import type { Workspace } from "../lib/types";

test("offline migration preserves IDs, content, variants, media, settings and old conversations without inventing research", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-domain-migration-")), repo = new StudioRepository(path.join(home, "db/workspace.sqlite"));
  const legacy = new WorkspaceDatabase(path.join(home, "db/workspace.sqlite"));
  try {
    await mkdir(path.join(home, "media")); await mkdir(path.join(home, "archive"));
    await writeFile(path.join(home, "media", "old.png"), "old-pixels");
    await writeFile(path.join(home, "archive", "original.txt"), "这是旧系统抓取并保存的完整原文。保留全文与出处。");
    const workspace = { version: 2, sources: [{ id: "summary", title: "只有摘要", url: "https://example.com/summary", excerpt: "这只是摘要" }, { id: "full", title: "原文", url: "https://example.com/full", contentFile: "original.txt" }], topics: [{ id: "topic", title: "旧选题" }], drafts: [{ id: "draft", title: "旧标题", body: "保留原正文", channel: "wechat", topicId: "topic", imageFile: "old.png", channelVariants: { xiaohongshu: { title: "小红书版本", body: "保留渠道正文" } }, copilotMessages: [{ id: "m", role: "assistant", text: "旧聊天", status: "完成", createdAt: "2026-01-01", toolEvents: [{ id: "t", action: "history" }] }] }], sites: [], runs: [], topicRuns: [], entities: [], relations: [], settings: { frequencyHours: 24, autoCollect: false } } as unknown as Workspace;
    legacy.initialize(workspace);
    const result = await migrateLegacyStudio(home, repo);
    expect(result.nativeResearchHistoryCreated).toBe(false);
    expect(repo.get("project", "draft")?.data.body).toBe("保留原正文");
    expect(repo.get("project", "draft")?.data.status).toBe("needs_review");
    expect(repo.get("channel_version", "draft:xiaohongshu")?.data.body).toBe("保留渠道正文");
    expect(repo.get("content_variant", "draft:xiaohongshu")?.data.body).toBe("保留渠道正文");
    expect(repo.get("content_variant", "draft:xiaohongshu")?.data.stale).toBe(true);
    expect(repo.get("legacy_source", "summary")?.data.fullText).toBe(false);
    expect(repo.get("legacy_source", "full")?.data.fullText).toBe(true);
    expect([...repo.scan("document_version")]).toHaveLength(1);
    expect(repo.get("legacy_message", "draft:m")?.data.text).toBe("旧聊天");
    expect([...repo.scan("legacy_article_version")]).toHaveLength(1);
    expect(repo.events(repo.conversation("project", "draft").id).some(event => event.kind === "harness.event")).toBe(false);
    expect([...repo.scan("asset")].filter(asset => asset.data.ownerId === "draft").every(asset => asset.data.stale)).toBe(true);
    expect((await migrateLegacyStudio(home, repo)).migrated).toBe(0);
    expect(await readFile(path.join(home, "media", "old.png"), "utf8")).toBe("old-pixels");
    expect(legacy.read().workspace.drafts[0].body).toBe("保留原正文");
    expect(repo.get("legacy_settings", "workspace")?.data.autoCollect).toBe(false);
    const changed = legacy.read(); changed.workspace.drafts[0].body = "旧流程又修改"; legacy.save(changed.workspace, changed.revision);
    await expect(migrateLegacyStudio(home, repo)).rejects.toThrow("不能覆盖新版本");
    expect(repo.get("project", "draft")?.data.body).toBe("保留原正文");
  } finally { legacy.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("interrupted migration resumes per record and refuses to replace current projects", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-migration-resume-")), repo = new StudioRepository(path.join(home, "db/workspace.sqlite"));
  try {
    repo.db.exec("CREATE TABLE workspace_records(collection TEXT,id TEXT,payload TEXT,PRIMARY KEY(collection,id))");
    const insert = repo.db.prepare("INSERT INTO workspace_records VALUES('drafts',?,?)");
    insert.run("a", JSON.stringify({ title: "先完成", body: "先完成的正文" }));
    insert.run("b", JSON.stringify({ title: "后完成", body: "后完成的正文" }));
    const original = repo.put.bind(repo);
    let interrupt = true;
    repo.put = ((kind, id, data, expectedRevision) => {
      if (interrupt && kind === "project" && id === "b") throw new Error("simulated process interruption before commit");
      return original(kind, id, data, expectedRevision);
    }) as typeof repo.put;
    await expect(migrateLegacyStudio(home, repo)).rejects.toThrow("interruption");
    expect(repo.get("legacy_migration", "project:a")).toBeDefined();
    expect(repo.get("project", "b")).toBeUndefined();
    expect(repo.get("legacy_migration", "project:b")).toBeUndefined();
    const first = repo.get("project", "a")!;
    original("project", "a", { ...first.data, body: "迁移后用户编辑" }, first.revision);
    interrupt = false; await migrateLegacyStudio(home, repo);
    expect(repo.get("project", "a")?.data.body).toBe("迁移后用户编辑");
    expect(repo.get("project", "b")?.data.body).toBe("后完成的正文");
    expect((await migrateLegacyStudio(home, repo)).migrated).toBe(0);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});
