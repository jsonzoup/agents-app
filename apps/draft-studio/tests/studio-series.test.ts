import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioSeries, seriesSchema, type SeriesEpisode } from "../lib/studio/series";

const start = Date.parse("2026-11-17T00:00:00Z");
const value = { title: "从零学习 Transformer", goal: "让初学者逐步理解注意力机制", audience: "刚学会编程的读者", mode: "outline" as const, outline: ["注意力要解决什么问题", "自注意力怎样计算", "多头注意力的意义"], enabled: true, time: "09:00", timeZone: "Asia/Shanghai", generation: { channels: ["article" as const], outputs: ["title" as const, "text" as const], instruction: "每期一个例子" } };
function fixture() {
  const home = mkdtempSync(path.join(tmpdir(), "draft-series-")), file = path.join(home, "db.sqlite");
  let repo = new StudioRepository(file), admissions = 0, retries = 0, fail = false;
  const callbacks = {
    plan: (context: string, key: string) => { const research = repo.put("research", key, {title: "大纲研究", status: "queued", context}, 0); const chat = repo.conversation("research",research.id); repo.put("intent", key, {conversation:chat,state:"queued"},0); return {researchId:research.id}; },
    start: (text: string, key: string, generation: unknown, context: string) => {
      if (fail) throw new Error("admission unavailable");
      admissions++;
      const project = repo.put("project", key, { title: text, body: "", contentHash: "empty", status: "draft", generation, context }, 0);
      const chat = repo.conversation("project", project.id);
      repo.put("intent", key, { conversation: chat, state: "queued" }, 0);
      return { project };
    },
    retry: (episode: SeriesEpisode) => {
      retries++;
      const intent = repo.get<any>("intent", episode.projectId)!;
      repo.put("intent", intent.id, { ...intent.data, state: "queued" }, intent.revision);
    },
  };
  let series = new StudioSeries(repo, callbacks);
  return {
    get repo() { return repo; }, get series() { return series; }, get admissions() { return admissions; }, get retries() { return retries; },
    seed(id: string, input: unknown, revision = 0, now = start) {
      let saved = series.save(id, input, revision, now);
      if (saved.data.mode === "outline") {
        const plan = series.plan(id)!; const intent = repo.get<any>("intent", plan.data.researchId)!;
        repo.put("intent", intent.id, {...intent.data,state:"accepted"},intent.revision);
        saved = series.saveOutline(plan.data.researchId, (input as typeof value).outline, "可靠资料、先后依赖与范围说明", plan.revision, "initial");
        saved = series.approveOutline(id,saved.data.outline,saved.revision,series.plan(id)!.revision,now);
      }
      return saved;
    },
    fail(value: boolean) { fail = value; },
    restart() { repo.close(); repo = new StudioRepository(file); series = new StudioSeries(repo, callbacks); },
    idle(episode: SeriesEpisode) { const intent = repo.get<any>("intent", episode.projectId)!; repo.put("intent", intent.id, { ...intent.data, state: "accepted" }, intent.revision); },
    deliver(episode: SeriesEpisode, body = "本期解释注意力怎样处理上下文。") {
      this.idle(episode);
      const project = repo.get<any>("project", episode.projectId)!;
      const saved = repo.put("project", project.id, { ...project.data, title: episode.chapter, body, contentHash: body }, project.revision);
      repo.put("delivery", `delivery:${project.id}`, { projectId: project.id, title: saved.data.title, body, contentHash: body, contentRevision: saved.revision, status: "delivered", coverage: { text: true }, missingOutputs: [] }, 0);
    },
    close() { repo.close(); rmSync(home, { recursive: true, force: true }); },
  };
}
test("series schema accepts AI planning without a user outline and validates saved content scope and timezone", () => {
  assert(seriesSchema.safeParse(value).success);
  assert(seriesSchema.safeParse({ ...value, outline: [] }).success);
  assert(seriesSchema.safeParse({ ...value, mode: "ongoing", outline: [] }).success);
  assert(!seriesSchema.safeParse({ ...value, timeZone: "Mars/Olympus" }).success);
  assert(!seriesSchema.safeParse({ ...value, generation: { ...value.generation, outputs: [] } }).success);
});

test("ongoing episodes keep deduplication search and reading while remaining independent, including legacy frozen snapshots", () => {
  const f = fixture();
  try {
    f.seed("s", { ...value, mode: "ongoing", outline: [] });
    const first = f.series.runNow("s", "first", false, start).episode;
    f.deliver(first.data, "青色火车是用于解释注意力的独立案例。"); f.series.reconcile("s", start);
    const second = f.series.startNext("s", "next", 2, start).episode;
    const frozen = JSON.parse(second.data.context);
    assert.equal(frozen.mode, "ongoing"); assert.equal(frozen.historyPurpose, "deduplication_only");
    assert.match(frozen.contentInstructions, /每篇作品必须独立成篇/);
    // Simulate an old ongoing snapshot carrying obsolete outline guidance.
    delete frozen.contentInstructions; delete frozen.historyPurpose;
    frozen.outline = [{ sequence: 1, chapter: "旧的大纲" }];
    frozen.episodePlan = { bridge: "接着上一期" }; frozen.prerequisites = [{ chapter: "前一期" }];
    const legacy = JSON.stringify(frozen);
    f.repo.put("series_episode", second.id, { ...second.data, context: legacy }, second.revision);
    const snapshot = f.series.projectSnapshot(second.data.projectId)!;
    assert.deepEqual(snapshot.outline, []); assert.deepEqual(snapshot.prerequisites, []);
    assert.equal(snapshot.episodePlan, undefined);
    assert.match(snapshot.contentInstructions, /不得引用本系列其他期内容/);
    assert.equal(f.series.projectReviewContext(second.data.projectId)?.historyPurpose, "deduplication_only");
    const read = f.series.projectContext(second.data.projectId, "青色火车", 0, 1)!;
    assert.equal(read.history.total, 1); assert.match(read.reading!.body, /独立案例/);
    assert.equal(read.historyPurpose, "deduplication_only");
    assert.equal(f.repo.get<SeriesEpisode>("series_episode", second.id)!.data.context, legacy, "reading must not rewrite frozen user data");
  } finally { f.close(); }
});

test("outline episodes preserve chapter dependencies and continuity", () => {
  const f = fixture();
  try {
    f.seed("s", value);
    const first = f.series.runNow("s", "first", false, start).episode;
    const snapshot = f.series.projectSnapshot(first.data.projectId)!;
    assert.equal(snapshot.historyPurpose, "continuity_and_deduplication");
    assert.equal(snapshot.outline[0].chapter, value.outline[0]);
    assert.match(snapshot.contentInstructions, /按冻结大纲和本期策划/);
  } finally { f.close(); }
});

test("AI plans first, human approval gates manual and scheduled work, revisions and scopes survive restart", () => {
  const f = fixture();
  try {
    let saved = f.series.save("s", { ...value, outline: [], outlinePrompt: "少公式，多实例" }, 0, start);
    assert.equal(saved.data.outlineStatus, "planning"); assert.equal(f.admissions, 0);
    assert.equal(f.series.planningContext(f.series.plan("s")!.data.researchId)?.outlinePrompt, "少公式，多实例");
    f.series.tick(start + 86400000); assert.equal(f.admissions, 0);
    assert.throws(() => f.series.runNow("s", "blocked"), /用户确认大纲/);
    assert.throws(() => f.series.saveOutline("other", value.outline, "规划依据", 1, "x"), /当前会话/);
    const plan = f.series.plan("s")!;
    saved = f.series.saveOutline(plan.data.researchId, value.outline, "先掌握问题，再理解计算和多头机制。", plan.revision, "save");
    assert.equal(f.series.saveOutline(plan.data.researchId, value.outline, "先掌握问题，再理解计算和多头机制。", plan.revision, "save").revision, saved.revision);
    const previous = f.series.plan("s")!;
    const revisedOutline = ["先了解整体图景", "拆开注意力的难点", "回到整体理解多头机制"];
    saved = f.series.saveOutline(plan.data.researchId, revisedOutline, "按总分总重组，拆细难点并串联整体。", previous.revision, "again");
    assert.equal(saved.data.outlineStatus, "review"); assert.deepEqual(saved.data.outline, revisedOutline);
    assert.deepEqual(f.series.plan("s")!.data.outline, revisedOutline);
    assert.throws(() => f.series.approveOutline("s", value.outline, saved.revision, previous.revision), /重新审核/);
    assert.throws(() => f.series.saveOutline(plan.data.researchId, value.outline, "旧版本不能覆盖用户刚看到的新大纲。", previous.revision, "stale"), /重新读取/);
    f.restart(); f.series.tick(start + 86400000); assert.equal(f.admissions, 0);
    const approvedPlan = f.series.plan("s")!;
    assert.throws(() => f.series.approveOutline("s", value.outline, saved.revision - 1, approvedPlan.revision), /重新审核/);
    saved = f.series.approveOutline("s", [value.outline[0], "增加生活案例", value.outline[2]], saved.revision, approvedPlan.revision, start);
    assert.equal(saved.data.outlineStatus, "approved");
    const episode = f.series.runNow("s", "first", false, start).episode;
    assert.equal(episode.data.chapter, value.outline[0]);
    const researchIntent = f.repo.get<any>("intent", plan.data.researchId)!;
    f.repo.put("intent", researchIntent.id, { ...researchIntent.data, state: "accepted" }, researchIntent.revision);
    saved = f.series.requestOutline("s", f.series.get("s").revision, "增加实践部分", "adjust");
    const adjusted = f.series.plan("s")!;
    assert.equal(f.series.planningContext(adjusted.data.researchId)?.feedback, "增加实践部分");
    assert.equal(f.series.planningContext(plan.data.researchId), undefined);
    assert.throws(() => f.series.saveOutline(adjusted.data.researchId, ["改动已经开始的章节"], "新规划依据", adjusted.revision, "bad"), /章节不能改动/);
    f.series.saveOutline(adjusted.data.researchId, [value.outline[0], "实践练习"], "保留当前章节并调整未来章节。", adjusted.revision, "good");
    assert.equal(f.series.get("s").data.currentIndex, 0);
    assert.equal(f.series.get("s").data.currentEpisodeId, episode.id);
  } finally { f.close(); }
});

test("planning failure stays visible, never auto retries and can start a fresh isolated planning round", () => {
  const f = fixture();
  try {
    f.series.save("s", { ...value, outline: [] }, 0, start);
    const plan = f.series.plan("s")!, intent = f.repo.get<any>("intent", plan.data.researchId)!;
    f.repo.put("intent", intent.id, { ...intent.data, state: "accepted" }, intent.revision);
    f.series.tick(start + 86400000);
    assert.equal(f.series.get("s").data.outlineStatus, "failed");
    assert.match(f.series.plan("s")!.data.failureReason!, /未保存大纲/);
    f.series.tick(start + 2 * 86400000); assert.equal(f.admissions, 0);
    f.series.requestOutline("s", f.series.get("s").revision, "", "retry-plan");
    assert.notEqual(f.series.plan("s")!.data.researchId, plan.data.researchId);
  } finally { f.close(); }
});

test("finished planner's stale idle question does not block revision, while live work still does", () => {
  const f = fixture();
  try {
    f.repo.acquire("studio-host", "fixture");
    f.seed("s", value);
    const planner = f.series.plan("s")!.data.researchId;
    const chat = f.repo.conversation("research", planner);
    const run = f.repo.get("research", planner)!;
    const finished = f.repo.put("research", planner, { ...run.data, status: "completed", finishedAt: new Date().toISOString() }, run.revision);
    f.repo.append(chat.id, "harness.status", { status: "idle", waitingForUser: true });
    assert.equal(f.repo.executionStatus("research", planner), "idle");
    assert.equal(f.repo.runningTasks().total, 0);
    for (const state of ["queued", "dispatching"]) {
      const intent = f.repo.get<any>("intent", planner)!;
      f.repo.put("intent", intent.id, { ...intent.data, state }, intent.revision);
      assert.equal(f.repo.executionStatus("research", planner), "queued");
      assert.equal(f.repo.runningTasks().total, 1);
      assert.throws(() => f.series.requestOutline("s", f.series.get("s").revision, "补齐材料", "adjust"), /仍在进行/);
    }
    const intent = f.repo.get<any>("intent", planner)!;
    f.repo.put("intent", intent.id, { ...intent.data, state: "accepted" }, intent.revision);
    f.repo.put("job", "live", { ownerType: "research", ownerId: planner, state: "waiting" }, 0);
    assert.equal(f.repo.executionStatus("research", planner), "waiting");
    assert.equal(f.repo.runningTasks().total, 1);
    assert.throws(() => f.series.requestOutline("s", f.series.get("s").revision, "补齐材料", "adjust"), /仍在进行/);
    f.repo.put("job", "live", { ownerType: "research", ownerId: planner, state: "succeeded" }, 1);
    const resumed = f.repo.put("research", planner, { ...finished.data, status: "running", finishedAt: undefined }, finished.revision);
    assert.equal(f.repo.executionStatus("research", planner), "waiting");
    assert.equal(f.repo.runningTasks().total, 1);
    f.repo.put("research", planner, finished.data, resumed.revision);
    f.repo.append(chat.id, "harness.status", { status: "running", waitingForUser: true });
    assert.throws(() => f.series.requestOutline("s", f.series.get("s").revision, "补齐材料", "adjust"), /仍在进行/);
    f.repo.append(chat.id, "harness.status", { status: "idle", waitingForUser: true });
    f.series.requestOutline("s", f.series.get("s").revision, "补齐材料", "adjust");
    assert.notEqual(f.series.plan("s")!.data.researchId, planner);
    assert.equal(f.series.get("s").data.outlineStatus, "planning");
  } finally { f.close(); }
});

test("outline replacement preserves locked episodes and requires renewed approval before future work", () => {
  const f = fixture();
  try {
    f.seed("s", value, 0, start);
    const researchId = f.series.plan("s")!.data.researchId;
    const first = f.series.runNow("s", "first", false, start).episode;
    f.deliver(first.data); f.series.reconcile("s", start);
    const second = f.series.startNext("s", "second", 2, start).episode;
    const plan = f.series.plan("s")!, before = f.series.get("s");
    for (const index of [0, 1]) {
      const changed = [...value.outline]; changed[index] = "不能覆盖已完成或当前章节";
      assert.throws(() => f.series.saveOutline(researchId, changed, "保留锁定章节的规划依据。", plan.revision, `locked-${index}`), /章节不能改动/);
      assert.equal(f.series.plan("s")!.revision, plan.revision);
      assert.equal(f.series.get("s").revision, before.revision);
    }
    const outline = [value.outline[0], value.outline[1], "通过真实例子理解多头注意力", "回顾各部分如何连成整体"];
    const rationale = "按总分总安排后续内容，拆开难点，保留已开始章节。";
    const revised = f.series.saveOutline(researchId, outline, rationale, plan.revision, "replace-approved");
    assert.equal(revised.data.outlineStatus, "review"); assert.equal(f.series.plan("s")!.data.status, "review");
    assert.equal(revised.data.currentIndex, 1); assert.equal(revised.data.currentEpisodeId, second.id);
    assert.equal(f.repo.get<SeriesEpisode>("series_episode", second.id)!.data.context, second.data.context);
    assert.equal(f.series.saveOutline(researchId, outline, rationale, plan.revision, "replace-approved").revision, revised.revision);
    assert.throws(() => f.series.saveOutline(researchId, value.outline, rationale, plan.revision, "replace-approved"));
    f.deliver(second.data, "本期讲解自注意力的计算过程。"); f.series.reconcile("s", start);
    assert.throws(() => f.series.startNext("s", "blocked-third", 3, start), /用户确认大纲/);
    f.series.tick(start + 86400000); assert.equal(f.admissions, 2);
    f.restart();
    assert.deepEqual(f.series.get("s").data.outline, outline);
    assert.equal(f.series.get("s").data.outlineStatus, "review");
    f.series.approveOutline("s", outline, f.series.get("s").revision, f.series.plan("s")!.revision, start);
    const third = f.series.startNext("s", "third", 3, start).episode;
    assert.equal(third.data.chapter, outline[2]);
    const intent = f.repo.get<any>("intent", researchId)!;
    f.repo.put("intent", intent.id, { ...intent.data, state: "accepted" }, intent.revision);
    f.series.requestOutline("s", f.series.get("s").revision, "进一步拆分", "new-planner");
    assert.throws(() => f.series.saveOutline(researchId, outline, rationale, f.series.plan("s")!.revision, "obsolete-planner"), /当前会话/);
  } finally { f.close(); }
});

test("resumed current planning conversation can replace a failed outline without keeping the old failure", () => {
  const f = fixture();
  try {
    f.series.save("s", { ...value, outline: [] }, 0, start);
    const initial = f.series.plan("s")!, intent = f.repo.get<any>("intent", initial.data.researchId)!;
    f.repo.put("intent", intent.id, { ...intent.data, state: "accepted" }, intent.revision);
    f.series.reconcilePlan("s");
    const failed = f.series.plan("s")!;
    assert.equal(failed.data.status, "failed"); assert(failed.data.failureReason);
    f.series.saveOutline(failed.data.researchId, value.outline, "恢复后补齐资料并保存新的大纲。", failed.revision, "resumed");
    assert.equal(f.series.plan("s")!.data.status, "review");
    assert.equal(f.series.plan("s")!.data.failureReason, undefined);
    assert.equal(f.series.get("s").data.outlineStatus, "review");
    assert.equal(f.admissions, 0);
  } finally { f.close(); }
});
test("daily admission is atomic, idempotent, resumes after restart and does not replay missed days", () => {
  const f = fixture();
  try {
    const saved = f.seed("transformer", value, 0, start);
    const due = Date.parse(saved.data.nextAt);
    assert.equal(saved.data.nextAt, "2026-11-17T01:00:00.000Z");
    f.series.tick(start); assert.equal(f.admissions, 0);
    f.fail(true); f.series.tick(due); assert.equal(f.repo.list("project").total, 0); assert.equal(f.series.get("transformer").data.nextAt, saved.data.nextAt);
    f.fail(false); f.series.tick(due); assert.equal(f.admissions, 1);
    const current = f.series.runNow("transformer", "manual", false, due).episode;
    assert.deepEqual(current.data.generation.outputs, value.generation.outputs);
    assert.equal(JSON.parse(current.data.context).chapter, value.outline[0]);
    assert.equal(f.series.runNow("transformer", "manual", false, due).episode.id, current.id);
    f.restart(); f.series.tick(due + 7 * 86400000); assert.equal(f.admissions, 1);
    assert.equal(f.series.get("transformer").data.currentIndex, 0);
    f.deliver(current.data); f.series.tick(due + 7 * 86400000);
    assert.equal(f.series.get("transformer").data.currentIndex, 1);
    assert.equal(f.admissions, 1);
    const newDue = Date.parse(f.series.get("transformer").data.nextAt);
    f.series.tick(newDue); assert.equal(f.admissions, 2);
    const next = f.repo.get<SeriesEpisode>("series_episode", "transformer:2")!;
    assert.notEqual(next.data.projectId, current.data.projectId);
    assert.equal(JSON.parse(next.data.context).history.items[0].projectId, current.data.projectId);
  } finally { f.close(); }
});
test("failed episodes block progress and automatic retries; explicit continuation reuses the project and frozen scope", () => {
  const f = fixture();
  try {
    f.seed("s", value, 0, start);
    const episode = f.series.runNow("s", "first", false, start).episode;
    f.idle(episode.data); f.series.tick(start + 86400000);
    assert.equal(f.repo.get<SeriesEpisode>("series_episode", episode.id)?.data.status, "failed");
    assert.equal(f.admissions, 1); assert.equal(f.series.get("s").data.currentIndex, 0);
    assert.throws(() => f.series.runNow("s", "no-retry"), /上一期/);
    f.restart(); f.series.tick(start + 3 * 86400000); assert.equal(f.admissions, 1);
    const old = f.series.get("s"); f.series.save("s", { ...value, generation: { ...value.generation, outputs: ["title", "text", "cover_toutiao"] } }, old.revision, start);
    const retried = f.series.runNow("s", "retry", true, start).episode;
    assert.equal(retried.data.projectId, episode.data.projectId); assert.deepEqual(retried.data.generation.outputs, value.generation.outputs);
    f.series.runNow("s", "retry", true, start); assert.equal(f.retries, 1);
    f.deliver(retried.data); f.series.tick(start + 86400000);
    assert.equal(f.series.get("s").data.currentIndex, 1);
    assert.equal(f.repo.get<SeriesEpisode>("series_episode", episode.id)?.data.status, "completed");
  } finally { f.close(); }
});
test("partial or stale editions do not advance; completed chapters are locked and unchanged timing survives edits", () => {
  const f = fixture();
  try {
    const initial = f.seed("s", value, 0, start);
    const edited = f.series.save("s", { ...value, generation: { ...value.generation, instruction: "更易读" } }, initial.revision, start + 10000);
    assert.equal(initial.data.nextAt, edited.data.nextAt);
    assert.throws(() => f.series.save("s", value, initial.revision), /更新/);
    const episode = f.series.runNow("s", "a", false, start).episode;
    const preserved = f.series.save("s", { ...value, outline: ["改写当前期"] }, f.series.get("s").revision, start); assert.deepEqual(preserved.data.outline, value.outline);
    f.deliver(episode.data);
    const delivery = f.repo.get<any>("delivery", `delivery:${episode.data.projectId}`)!;
    f.repo.put("delivery", delivery.id, { ...delivery.data, status: "draft" }, delivery.revision);
    f.series.tick(start); assert.equal(f.series.get("s").data.currentIndex, 0);
    f.repo.put("delivery", delivery.id, { ...delivery.data, contentHash: "old" }, delivery.revision + 1);
    f.series.tick(start); assert.equal(f.series.get("s").data.currentIndex, 0);
    f.repo.put("delivery", delivery.id, delivery.data, delivery.revision + 2);
    f.series.tick(start); assert.equal(f.series.get("s").data.currentIndex, 1);
    const completed = f.series.get("s"); f.series.save("s", { ...value, enabled: false }, completed.revision, start);
    f.series.tick(start + 2 * 86400000); assert.equal(f.admissions, 1);
  } finally { f.close(); }
});
test("history searches full frozen editions, exposes scoped paginated reading and rejects exact duplicate episodes", () => {
  const f = fixture();
  try {
    f.series.save("s", { ...value, mode: "ongoing", outline: [] }, 0, start);
    const first = f.series.runNow("s", "a", false, start).episode;
    const body = "前面的内容。".repeat(1500) + "独特例子：青色火车。" + "尾部结论。".repeat(500);
    f.deliver(first.data, body); f.series.tick(start);
    const next = f.series.runNow("s", "b", false, start + 86400000).episode;
    assert.equal(f.series.history("s", "青色火车").total, 1);
    const context = f.series.projectContext(next.data.projectId, "青色火车", 0, 1)!;
    assert.equal(context.history.items[0].sequence, 1); assert.equal(context.reading?.nextCharacterOffset, 6000);
    assert.equal(f.series.projectContext(next.data.projectId, "", 0, 1, 6000)?.reading?.body, body.slice(6000, 12000));
    assert.equal(f.series.projectContext("unrelated"), undefined);
    assert.throws(() => f.series.projectContext(next.data.projectId, "", 0, 2), /尚未完成/);
    f.deliver(next.data, body); f.series.tick(start + 86400000);
    assert.equal(f.series.get("s").data.currentIndex, 1);
    assert.match(f.repo.get<SeriesEpisode>("series_episode", next.id)!.data.failureReason!, /完全重复/);
  } finally { f.close(); }
});
test("same-day automation and paused plans never create extra episodes, even after a manual completion", () => {
  const f = fixture();
  try {
    f.seed("s", value, 0, start);
    const first = f.series.runNow("s", "manual", false, start).episode;
    f.deliver(first.data); f.series.tick(start + 1000);
    f.series.tick(start + 3600000); assert.equal(f.admissions, 1);
    const next = Date.parse(f.series.get("s").data.nextAt);
    f.series.tick(next); assert.equal(f.admissions, 2);
    const second = f.repo.get<SeriesEpisode>("series_episode", "s:2")!;
    f.deliver(second.data, "第二期介绍自注意力的计算步骤。");
    const old = f.series.get("s"); f.series.save("s", { ...value, enabled: false }, old.revision, next);
    f.series.tick(next); assert.equal(f.series.get("s").data.currentIndex, 2);
    f.series.tick(next + 86400000); assert.equal(f.admissions, 2);
  } finally { f.close(); }
});
test("missing selected media prevents completion and completed outlines cannot starve due series", () => {
  const f = fixture();
  try {
    f.seed("with-cover", { ...value, generation: { ...value.generation, outputs: ["title", "text", "cover_toutiao"] } }, 0, start);
    const episode = f.series.runNow("with-cover", "manual", false, start).episode;
    f.deliver(episode.data); f.series.reconcile("with-cover", start);
    assert.equal(f.series.get("with-cover").data.currentIndex, 0);
    assert.match(f.repo.get<SeriesEpisode>("series_episode", episode.id)!.data.failureReason!, /头条文章封面/);
    for (let i = 0; i < 12; i++) {
      const saved = f.seed(`done-${i}`, { ...value, outline: ["完成的章节"] }, 0, start);
      f.repo.put("series", saved.id, { ...saved.data, currentIndex: 1 }, saved.revision);
    }
    const fresh = f.seed("fresh", value, 0, start + 1000);
    f.series.tick(Date.parse(fresh.data.nextAt));
    assert.equal(f.admissions, 2);
    assert(f.series.get("fresh").data.currentEpisodeId);
  } finally { f.close(); }
});
test("continuing a just-completed episode cannot accidentally start the next episode", () => {
  const f = fixture();
  try {
    f.seed("s", value, 0, start);
    const first = f.series.runNow("s", "manual", false, start).episode;
    f.deliver(first.data);
    const lateRetry = f.series.runNow("s", "late-retry", true, start + 1000);
    assert.equal(lateRetry.episode.id, first.id); assert.equal(lateRetry.episode.data.status, "completed");
    assert.equal(f.admissions, 1); assert.equal(f.retries, 0);
    assert.throws(() => f.series.runNow("s", "late-retry-2", true, start + 2000), /刷新后/);
  } finally { f.close(); }
});

test("explicit next action starts the requested episode only after delivery and rejects stale progress", () => {
  const f = fixture();
  try {
    f.seed("s", value, 0, start);
    const first = f.series.startNext("s", "first", 1, start).episode;
    assert.equal(first.data.sequence, 1);
    assert.throws(() => f.series.startNext("s", "blocked", 2, start), /仍在生成/);
    f.idle(first.data);
    assert.throws(() => f.series.startNext("s", "failed", 2, start), /尚未完成/);
    f.deliver(first.data);
    const second = f.series.startNext("s", "second", 2, start + 1000).episode;
    assert.equal(second.data.sequence, 2); assert.notEqual(second.data.projectId, first.data.projectId);
    assert.equal(f.series.startNext("s", "second", 2, start + 1000).episode.id, second.id);
    f.deliver(second.data, "第二期解释计算过程。");
    assert.throws(() => f.series.startNext("s", "stale", 2, start + 2000), /进度已更新/);
    assert.equal(f.admissions, 2);
    assert.equal(f.series.get("s").data.currentIndex, 2);
    const third = f.series.startNext("s", "third", 3, start + 3000).episode;
    f.deliver(third.data, "第三期解释多头机制。");
    assert.throws(() => f.series.startNext("s", "finished", 4, start + 4000), /大纲已经完成/);
  } finally { f.close(); }
});
test("short-text editions retain searchable history when no full article was selected", () => {
  const f = fixture();
  try {
    f.series.save("s", { ...value, mode: "ongoing", generation: { ...value.generation, outputs: ["title", "short_text"] } }, 0, start);
    const episode = f.series.runNow("s", "short", false, start).episode;
    f.idle(episode.data);
    const project = f.repo.get<any>("project", episode.data.projectId)!;
    const shortBody = "本期用咖啡杯解释注意力机制。";
    const saved = f.repo.put("project", project.id, { ...project.data, shortBody, contentHash: "short" }, project.revision);
    f.repo.put("delivery", "short-edition", { projectId: project.id, body: "", shortBody, contentRevision: saved.revision, contentHash: "short", status: "delivered", coverage: { text: true } }, 0);
    f.series.reconcile("s", start);
    assert.equal(f.series.get("s").data.currentIndex, 1);
    assert.equal(f.series.history("s", "咖啡杯").total, 1);
    assert.equal(f.series.projectContext(project.id, "", 0, 1)?.reading?.body, shortBody);
  } finally { f.close(); }
});
