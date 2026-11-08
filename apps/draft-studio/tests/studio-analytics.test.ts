import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { DatabaseSync } from "node:sqlite";
import { studioAnalytics, entityCategory } from "../lib/studio/analytics";

async function fixture(run: (repo: StudioRepository) => void) {
  const home = await mkdtemp(path.join(tmpdir(), "studio-analytics-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try { run(repo); } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
}
const now = new Date("2026-11-01T15:00:00.000Z");
function at(repo: StudioRepository, kind: string, id: string, time: string) {
  repo.db.prepare("UPDATE studio_records SET created_at=?,updated_at=? WHERE kind=? AND id=?").run(time, time, kind, id);
  repo.db.prepare("UPDATE studio_record_versions SET created_at=? WHERE kind=? AND id=?").run(time, kind, id);
}

test("analytics aggregates beyond page limits, excludes blank/deleted content, deduplicates topic conversion and original versions", () => fixture(repo => {
  for (let i = 0; i < 125; i++) { repo.put("topic", `t${i}`, { title: `选题 ${i}`, thesis: "有证据的判断", status: "accepted" }, 0); at(repo, "topic", `t${i}`, "2026-10-31T23:30:00.000Z"); }
  repo.put("topic", "rejected", { title: "未通过", status: "rejected" }, 0);
  repo.put("project", "draft", { title: "空白", body: " \n ", topicId: "t0" }, 0);
  repo.put("project", "written", { body: "正文", channel: "article", topicId: "t0", status: "delivered" }, 0);
  repo.put("project", "direct", { body: "直接创作正文", channel: "xiaohongshu", status: "needs_review" }, 0);
  repo.put("project", "movie-script", { body: "", status: "draft" }, 0);
  repo.put("project", "deleted", { body: "不计入", topicId: "t1" }, 0);
  repo.put("deleted_owner", "project:deleted", { ownerType: "project", ownerId: "deleted" }, 0);
  repo.put("document", "doc", { latest: 2 }, 0); repo.put("document_version", "doc:1", { text: "一版" }, 0); repo.put("document_version", "doc:2", { text: "二版" }, 0);
  const result = studioAnalytics(repo, 7, now);
  expect(result.totals).toEqual({ topics: 125, articles: 2, documents: 1, images: 0, videos: 0, sniffs: 0, sniffDocuments: 0, researches: 0, adoptedTopics: 1 });
  expect(result.pipeline).toMatchObject({ projects: 4, usedTopics: 1, unusedTopics: 124, delivered: 1, awaitingReview: 1 });
  expect(result.topics).toHaveLength(4); expect(result.topics.every(topic => topic.id !== "t0")).toBe(true);
  expect(result.recent.topics).toBe(125); expect(result.daily.find(row => row.date === "2026-10-31")!.topics).toBe(125);
}));

test("generated assets require provenance, historical imports stay separate and stale generated versions remain counted", () => fixture(repo => {
  for (const [id, role, mime] of [["generated", "cover", "image/png"], ["attachment", "cover", "image/png"], ["frame", "frame-1.png", "image/png"], ["movie", "video", "video/mp4"], ["scene", "scene", "video/mp4"], ["removed", "video", "video/mp4"]]) {
    repo.put("asset", id, { ownerType: "project", ownerId: id === "removed" ? "gone" : "p", role, mime, stale: true }, 0);
  }
  repo.put("media_provenance", "image:generated", { assetId: "generated" }, 0);
  repo.put("deleted_owner", "project:gone", {}, 0);
  repo.put("knowledge_entity", "one", { type: "AI_product", evidence: [{}] }, 0);
  repo.put("knowledge_entity", "two", { type: "公司", evidence: [] }, 0);
  repo.put("knowledge_entity", "three", { type: "new-unknown-type" }, 0);
  repo.put("legacy_entities", "old", { type: "公司" }, 0); repo.put("legacy_topic", "old-topic", {}, 0);
  repo.db.exec("CREATE TABLE workspace_records(collection TEXT,id TEXT,payload TEXT)");
  repo.db.prepare("INSERT INTO workspace_records VALUES ('entities',?,?)").run("old", "{}");
  repo.db.prepare("INSERT INTO workspace_records VALUES ('entities',?,?)").run("unmigrated", "{}");
  const result = studioAnalytics(repo, 7, now);
  expect(result.totals.images).toBe(1); expect(result.totals.videos).toBe(1);
  expect(result.entities).toMatchObject({ total: 3, evidenceLinked: 0, historical: 2 });
  expect(result.entities.categories.find(row => row.label === "AI 产品")!.count).toBe(1);
  expect(result.entities.categories.find(row => row.label === "其他")!.count).toBe(1);
  expect(entityCategory("open-source_project")).toBe("开源项目");
  expect(result.pipeline.historicalTopics).toBe(1);
}));

test("daily series uses first body date, fills zero days and compares preceding nonoverlapping period", () => fixture(repo => {
  repo.put("project", "p", { body: "" }, 0); at(repo, "project", "p", "2026-09-01T00:00:00.000Z");
  repo.put("project", "p", { body: "首次正文" }, 1);
  repo.db.prepare("UPDATE studio_record_versions SET created_at=? WHERE kind='project' AND revision=2").run("2026-10-30T23:59:59.000Z");
  repo.put("document", "before", {}, 0); at(repo, "document", "before", "2026-10-20T12:00:00.000Z");
  repo.put("document", "boundary", {}, 0); at(repo, "document", "boundary", "2026-10-26T00:00:00.000Z");
  const result = studioAnalytics(repo, 7, now);
  expect(result.daily).toHaveLength(7); expect(result.daily[0].date).toBe("2026-10-26");
  expect(result.previous.documents).toBe(1); expect(result.recent.documents).toBe(1);
  expect(result.recent.articles).toBe(1); expect(result.daily.find(day => day.date === "2026-10-30")!.articles).toBe(1);
  expect(result.daily.at(-1)!.documents).toBe(0);
}));

test("unified composition counts one article regardless of preview formats", () => fixture(repo => {
  repo.put("project", "p", { body: "written text" }, 0);
  repo.put("composition", "p", { projectId: "p", value: { cards: ["card"], videos: { landscape: {assetId:"movie",coverAssetId:"cover"} } } }, 0);
  expect(studioAnalytics(repo).totals.articles).toBe(1);
}));

test("analytics uses a consistent read snapshot without taking the writer lock", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-analytics-lock-")), file = path.join(home, "db.sqlite"), repo = new StudioRepository(file), writer = new DatabaseSync(file);
  try {
    repo.put("document", "before", {}, 0);
    writer.exec("BEGIN IMMEDIATE; UPDATE studio_records SET title='uncommitted' WHERE kind='document'");
    expect(studioAnalytics(repo).totals.documents).toBe(1);
  } finally { writer.exec("ROLLBACK"); writer.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("tokens reuse native complete-turn accounting, count retries once and retain deleted project consumption", () => fixture(repo => {
  const chat = repo.conversation("project", "p");
  const event = (type: string, data: object) => repo.append(chat.id, "harness.event", { type, data });
  const stream = (inputTokens: number, outputTokens: number) => [{ type: "chunk", time: 0, chunk: { type: "usage", usage: { inputTokens, outputTokens, cacheReadTokens: 5, cacheWriteTokens: 0 } } }];
  const message = { source: { provider: "test", model: "test" } };
  event("turn/start", { turn: 1 }); event("step/start", { turn: 1, step: 1 });
  event("assistant/message", { turn: 1, step: 1, message, stream: stream(10, 4) });
  event("step/end", { turn: 1, step: 1 }); event("turn/end", { turn: 1 });
  event("turn/start", { turn: 2 }); event("step/start", { turn: 2, step: 1 });
  event("assistant/attempt", { turn: 2, step: 1, stream: stream(20, 3) });
  event("llm/retry", { turn: 2, step: 1 }); event("llm/retry-started", { turn: 2, step: 1 });
  event("assistant/message", { turn: 2, step: 1, message, stream: stream(30, 6) });
  event("step/end", { turn: 2, step: 1 }); event("turn/end", { turn: 2 });
  repo.append(chat.id, "harness.stream", { type: "usage", inputTokens: 10000, outputTokens: 10000 });
  repo.put("deleted_owner", "project:p", {}, 0);
  const result = studioAnalytics(repo, 7);
  expect(result.tokens).toMatchObject({ input: 75, output: 13, cachedInput: 15, exactTurns: 2, partialTurns: 0 });
}));

test("partial token coverage replaces same attempt settlements, adds retry, rejects contradictory totals and reports missing usage", () => fixture(repo => {
  const chat = repo.conversation("research", "r");
  const event = (type: string, turn: number, usage?: object) => repo.append(chat.id, "harness.event", { type, data: { turn, step: 1, stream: [], ...(usage ? { usage } : {}) } });
  event("assistant/message", 1, { inputTokens: 10, outputTokens: 2 });
  event("assistant/message", 1, { inputTokens: 12, outputTokens: 3 });
  event("llm/retry-started", 1); event("assistant/message", 1, { inputTokens: 20, outputTokens: 4, totalTokens: 34 });
  event("assistant/message", 2); event("assistant/message", 3, { inputTokens: 2, outputTokens: 3, totalTokens: 1 });
  const result = studioAnalytics(repo, 7);
  expect(result.tokens).toMatchObject({ input: 42, output: 7, exactTurns: 0, partialTurns: 3, unreportedAttempts: 2, incompleteSamples: 1 });
  expect(JSON.stringify(result)).not.toContain("system");
  event("assistant/message", 4, { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 });
  expect(studioAnalytics(repo, 90).tokens).toMatchObject({ input: 43, output: 9 });
}));
