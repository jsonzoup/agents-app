import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { StudioRepository } from "../lib/studio/repository";
import { StudioSeries, type SeriesEpisode } from "../lib/studio/series";
import { archiveDocument, digest } from "../lib/studio/domain";
import { validateSeriesLearning, type SeriesLearning } from "../lib/studio/series-learning";
import { StudioArtifacts } from "../lib/studio/artifacts";
import { diagramSvg, saveDiagram } from "../lib/studio/diagram";

const settings = { title: "一句话里的 AI", goal: "读懂注意力如何处理上下文", audience: "好奇但不熟悉数学的读者", mode: "outline", time: "09:00", timeZone: "Asia/Shanghai", enabled: false, generation: { channels: ["article"], outputs: ["title", "text"], instruction: "循序解释，保留专业深度" }, references: "开放教材", readerFeedback: "向量需要具体例子" };
function fixture() {
  const home = mkdtempSync(path.join(tmpdir(), "series-learning-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let number = 0;
  const series = new StudioSeries(repo, {
    plan: () => ({ researchId: `planning-${++number}` }),
    start: (title, key) => ({ project: repo.put("project", key, { title, body: "", contentHash: "", status: "draft" }, 0) }),
    retry: () => {},
  });
  const doc = archiveDocument(repo, { title: "Attention 原始资料", url: "https://example.org/attention", publisher: "原始作者", text: "注意力通过查询与键的关系分配权重。" });
  const ref = { documentId: doc.data.documentId, documentVersion: doc.data.version, paragraphId: doc.data.paragraphs[0].id, quote: doc.data.text };
  const outline = ["一句话里的关系", "把注意力算出来", "多头有什么不同"];
  const learning: SeriesLearning = { materials: [{ id: "primary", kind: "paper", purpose: "核对机制", location: "注意力定义段落", evidence: [ref] }], episodes: outline.map((chapter, i) => ({ chapter, question: `怎样理解${chapter}？`, outcome: "能用一个例子解释查询和键", prerequisites: i ? [outline[i - 1]] : [], concepts: ["查询", "键"], boundaries: ["不推导训练过程"], materialIds: ["primary"], example: "沿用同一句话追踪词之间的关系", depth: "给出维度和可复算的两个词示例", bridge: "本期理解关系，下期逐项计算", visuals: [{ question: "信息怎样流动", kind: "flow", caption: "解释性示意" }] })), gaps: ["远期章节还需核对多头示例"] };
  const save = () => { series.save("s", settings, 0); const plan = series.plan("s")!; return series.saveOutline(plan.data.researchId, outline, "从熟悉的问题逐步进入计算，保留条件和边界。", plan.revision, "save", learning); };
  const approve = () => { const current = series.get("s"), plan = series.plan("s")!; return series.approveOutline("s", current.data.outline, current.revision, plan.revision); };
  const deliver = (episode: SeriesEpisode, body: string) => {
    const old = repo.get("project", episode.projectId)!;
    const project = repo.put("project", old.id, { ...old.data, body, contentHash: digest(body) }, old.revision);
    repo.put("delivery", `delivery:${old.id}`, { projectId: old.id, body, contentHash: project.data.contentHash, contentRevision: project.revision, status: "delivered", coverage: { text: true } }, 0);
    return project;
  };
  return { home, repo, series, doc, ref, outline, learning, save, approve, deliver, close: () => { repo.close(); rmSync(home, { recursive: true, force: true }); } };
}

test("series source excerpts are exact, versioned and atomic; missing evidence cannot replace a valid plan", () => {
  const f = fixture();
  try {
    f.save();
    const before = f.series.plan("s")!;
    const invalid = structuredClone(f.learning); invalid.materials[0].evidence[0].quote = "未读原文中并不存在的说法";
    assert.throws(() => f.series.saveOutline(before.data.researchId, f.outline, "替换材料", before.revision, "bad", invalid), /引用不存在/);
    assert.equal(f.series.plan("s")!.revision, before.revision);
    assert.equal(f.series.get("s").data.outlineStatus, "review");
    const context = f.series.context("s");
    assert.equal(context.materials[0].sources[0].url, f.doc.data.url);
    assert.equal(context.materials[0].readingStatus, "verified_excerpt");
    assert.match(context.materialGuidance, /不代表整章/);
    assert.equal(context.readerFeedback, settings.readerFeedback);
    const wrongVersion = structuredClone(f.learning); wrongVersion.materials[0].evidence[0].documentVersion = 99;
    assert.throws(() => validateSeriesLearning(f.repo, f.outline, wrongVersion), /引用不存在/);
    const unknown = structuredClone(f.learning); unknown.episodes[0].materialIds = ["invented"];
    assert.throws(() => validateSeriesLearning(f.repo, f.outline, unknown), /资料 ID 不存在/);
    f.repo.put("deleted_owner", `document:${f.ref.documentId}`, { type: "document", id: f.ref.documentId }, 0);
    assert.throws(() => validateSeriesLearning(f.repo, f.outline, f.learning), /资料已删除/);
  } finally { f.close(); }
});

test("outline edits revalidate dependencies and identities instead of moving old metadata by index", () => {
  const f = fixture();
  try {
    f.save(); const current = f.series.get("s"), plan = f.series.plan("s")!;
    assert.throws(() => f.series.approveOutline("s", [f.outline[1], f.outline[0], f.outline[2]], current.revision, plan.revision), /前置章节/);
    assert.throws(() => f.series.approveOutline("s", ["新的主题", ...f.outline.slice(1)], current.revision, plan.revision), /同步调整/);
    assert.throws(() => f.series.approveOutline("s", f.outline.slice(1), current.revision, plan.revision), /前置章节/);
    f.approve(); const episode = f.series.runNow("s", "episode").episode;
    const frozen = f.series.projectSnapshot(episode.data.projectId);
    assert.equal(frozen.episodePlan.chapter, f.outline[0]);
    assert.equal(frozen.references, settings.references);
    const latest = f.series.plan("s")!, learning = structuredClone(f.learning);
    learning.episodes[1].example = "未来期改用另一组例子";
    f.series.saveOutline(latest.data.researchId, f.outline, "未来章节调整例子，当前章节保持已确认版本。", latest.revision, "future", learning);
    assert.deepEqual(f.series.projectSnapshot(episode.data.projectId), frozen);
    learning.episodes[0].outcome = "偷偷修改当前期";
    assert.throws(() => f.series.saveOutline(latest.data.researchId, f.outline, "不能覆盖已开始期次", f.series.plan("s")!.revision, "locked", learning), /策划不能改动/);
    const proposed = [f.outline[0], "用两个词重新计算关系", f.outline[2]];
    f.series.requestOutline("s", f.series.get("s").revision, "按编辑后的章节重新核对材料", "proposal", proposed);
    const planner = f.series.plan("s")!;
    assert.deepEqual(f.series.planningContext(planner.data.researchId)?.proposedOutline, proposed);
    assert.deepEqual(f.series.get("s").data.outline, f.outline, "user proposals remain pending AI planning and approval");
    assert.deepEqual(f.series.projectSnapshot(episode.data.projectId), frozen);
  } finally { f.close(); }
});

test("planning batches merge atomically, survive reopening and cannot be reviewed until explicitly complete", () => {
  const f = fixture();
  try {
    f.series.save("s", settings, 0);
    const initial = f.series.plan("s")!, id = initial.data.researchId;
    const first = { outline: f.outline, rationale: "分批核对材料并细化各期策划。", materials: f.learning.materials, episodes: f.learning.episodes.slice(0, 1) };
    const one = f.series.patchPlan(id, first, initial.revision, "one");
    assert.equal(one.status, "planning"); assert.equal(one.episodePlanCount, 1);
    assert.deepEqual(one.remainingChapters, f.outline.slice(1));
    assert.deepEqual(f.series.patchPlan(id, first, initial.revision, "one"), one);
    assert.throws(() => f.series.patchPlan(id, { gaps: [] }, initial.revision, "stale"), /已更新/);
    assert.throws(() => f.series.approveOutline("s", f.outline, f.series.get("s").revision, one.revision), /先等待/);
    assert.throws(() => f.series.patchPlan(id, { finalize: true }, one.revision, "early"), /尚未补齐/);
    assert.throws(() => f.series.saveOutline(id, f.outline, first.rationale, one.revision, "early-old"), /尚未补齐/);
    const bad = structuredClone(f.learning.episodes[1]); bad.prerequisites = ["章节简称"];
    assert.throws(() => f.series.patchPlan(id, { episodes: [bad] }, one.revision, "bad"), /前置章节/);
    assert.equal(f.series.plan("s")!.revision, one.revision);
    const two = f.series.patchPlan(id, { episodes: f.learning.episodes.slice(1) }, one.revision, "two");
    assert.equal(two.episodePlanCount, 3); assert.equal(two.status, "planning");
    const reopened = new StudioRepository(path.join(f.home, "db.sqlite"));
    try { assert.equal(reopened.get<any>("series_plan", "s")!.data.learning.episodes.length, 3); } finally { reopened.close(); }
    const final = f.series.patchPlan(id, { finalize: true }, two.revision, "final");
    assert.equal(final.status, "review"); assert.equal(f.series.get("s").data.outlineStatus, "review");
    f.approve(); const episode = f.series.runNow("s", "start").episode;
    const frozen = f.series.projectSnapshot(episode.data.projectId);
    const changed = structuredClone(f.learning.episodes[0]); changed.question = "不能改动当前期";
    assert.throws(() => f.series.patchPlan(id, { episodes: [changed] }, f.series.plan("s")!.revision, "locked"), /策划不能改动/);
    assert.deepEqual(f.series.projectSnapshot(episode.data.projectId), frozen);
  } finally { f.close(); }
});

test("continuity memory comes from delivered text, remains searchable and supplies prerequisite episodes", () => {
  const f = fixture();
  try {
    f.save(); f.approve(); const episode = f.series.runNow("s", "episode").episode;
    const body = "查询与键决定当前示意中的关系。这个例子还没有讨论训练。";
    const project = f.deliver(episode.data, body);
    const memory = { entries: [{ kind: "concept", name: "关系定位线索", description: "用查询与键解释关系，沿用一句话的例子", quote: "查询与键决定当前示意中的关系。" }] };
    assert.throws(() => f.series.saveMemory(project.id, { entries: [{ ...memory.entries[0], quote: "已经复现训练并通过验证" }] }, project.revision, "invalid"), /逐字来自当前正文/);
    f.series.saveMemory(project.id, memory, project.revision, "memory");
    assert.equal(f.series.history("s").total, 0, "draft memory is not history");
    f.series.reconcile("s");
    assert.equal(f.series.history("s", "关系定位线索").total, 1);
    assert.equal(f.series.context("s").prerequisites[0].memory?.entries[0].name, "关系定位线索");
    const next = f.series.startNext("s", "next", 2).episode;
    assert.equal(f.series.projectSnapshot(next.data.projectId).prerequisites[0].completed, true);
    assert.equal(f.series.projectContext(next.data.projectId, "", 0, 1)?.reading?.memory?.entries[0].quote, memory.entries[0].quote);
  } finally { f.close(); }
});

test("a fresh planner retains saved batches and cannot bypass incomplete planning", () => {
  const f = fixture();
  try {
    f.series.save("s", settings, 0);
    const old = f.series.plan("s")!;
    f.series.patchPlan(old.data.researchId, { outline: f.outline, rationale: "逐期增量保存后统一审核。", materials: f.learning.materials, episodes: f.learning.episodes.slice(0, 1) }, old.revision, "partial");
    f.series.requestOutline("s", f.series.get("s").revision, "继续完善", "fresh");
    const next = f.series.plan("s")!;
    assert.notEqual(next.data.researchId, old.data.researchId);
    assert.equal(next.data.learning?.episodes.length, 1);
    assert.equal(next.data.learningDraft, true);
    assert.throws(() => f.series.saveOutline(next.data.researchId, f.outline, "不允许半份策划进入审核", next.revision, "bypass"), /尚未补齐/);
    assert.throws(() => f.series.patchPlan(old.data.researchId, { gaps: [] }, next.revision, "old-writer"), /当前会话/);
  } finally { f.close(); }
});

test("article edits invalidate earlier memory even if the same project continues", () => {
  const f = fixture();
  try {
    f.save(); f.approve(); const episode = f.series.runNow("s", "episode").episode;
    const old = f.repo.get("project", episode.data.projectId)!;
    const draft = f.repo.put("project", old.id, { ...old.data, body: "原来准备讨论训练。", contentHash: "draft" }, old.revision);
    f.series.saveMemory(draft.id, { entries: [{ kind: "covered", name: "训练", description: "草稿中的训练", quote: "原来准备讨论训练。" }] }, draft.revision, "memory");
    f.deliver(episode.data, "最终只解释词之间的关系。"); f.series.reconcile("s");
    assert.equal(f.series.history("s").items[0].memory, undefined);
    assert.equal(f.series.history("s", "草稿中的训练").total, 0);
  } finally { f.close(); }
});

test("legacy current episodes can gain visible planning metadata without changing their frozen article context", () => {
  const f = fixture();
  try {
    f.series.save("s", settings, 0); let plan = f.series.plan("s")!;
    f.series.saveOutline(plan.data.researchId, f.outline, "已有标题式大纲", plan.revision, "legacy");
    f.approve(); const episode = f.series.runNow("s", "first").episode, frozen = f.series.projectSnapshot(episode.data.projectId);
    plan = f.series.plan("s")!;
    f.series.saveOutline(plan.data.researchId, f.outline, "补齐真实资料与每期策划，已有文章保持不动。", plan.revision, "supplement", f.learning);
    assert.equal(f.series.plan("s")!.data.learning?.episodes.length, 3);
    assert.equal(f.series.get("s").data.outlineStatus, "review");
    assert.deepEqual(f.series.projectSnapshot(episode.data.projectId), frozen);
    assert.equal(f.repo.get("project", episode.data.projectId)!.data.body, "");
  } finally { f.close(); }
});

const exampleDiagram = { kind: "flow", title: "信息怎样流动", question: "怎样从词走向上下文", caption: "假设示意", schematic: true, evidence: [], steps: [{ label: "输入 <script>&", detail: "词元表示" }, { label: "根据关系分配权重", detail: "这里不是实测数据" }] };
test("structured diagrams escape text, keep exact data and register real PNG assets without a provider", async () => {
  const f = fixture();
  try {
    const project = f.repo.put("project", "diagram-project", { body: "正文", contentHash: "hash" }, 0);
    const svg = diagramSvg(exampleDiagram);
    assert(!svg.svg.includes("<script>")); assert(svg.svg.includes("&lt;script&gt;&amp;"));
    const artifacts = new StudioArtifacts(f.home, f.repo), signal = new AbortController().signal;
    const result = await saveDiagram(f.repo, artifacts, project.id, exampleDiagram, project.revision, "figure", signal);
    const pixels = await sharp((await artifacts.read(result.asset.id)).bytes).metadata();
    assert.equal(pixels.format, "png"); assert.equal(pixels.width, svg.width); assert.equal(pixels.height, svg.height);
    assert.equal(result.asset.data.role, "illustration"); assert.equal(result.asset.data.sourceRevision, project.revision); assert.equal(result.inspected, false);
    assert.equal((await saveDiagram(f.repo, artifacts, project.id, exampleDiagram, project.revision, "figure", signal)).asset.id, result.asset.id);
    const bar = diagramSvg({ kind: "bar", title: "示意权重", question: "比较两个词的示例权重", caption: "示意", schematic: true, evidence: [], unit: "", values: [{ label: "词一", value: 0.25 }, { label: "词二", value: 0.75 }] });
    assert(bar.svg.includes("0.25")); assert(bar.svg.includes("0.75"));
    await assert.rejects(() => saveDiagram(f.repo, artifacts, project.id, { ...exampleDiagram, schematic: false }, project.revision, "missing-evidence", signal), /需附原文证据/);
    await assert.rejects(() => saveDiagram(f.repo, artifacts, project.id, { ...exampleDiagram, schematic: false, evidence: [f.ref] }, project.revision, "unbound", signal), /冻结证据包/);
    await assert.rejects(() => saveDiagram(f.repo, artifacts, project.id, { ...exampleDiagram, caption: "同键改说明" }, project.revision, "figure", signal), /幂等键/);
  } finally { f.close(); }
});

test("a diagram finishing after an article edit is retained as stale and cannot become a current illustration", async () => {
  const f = fixture();
  try {
    const project = f.repo.put("project", "diagram-project", { body: "正文", contentHash: "hash" }, 0);
    const artifacts = new StudioArtifacts(f.home, f.repo), save = artifacts.save.bind(artifacts);
    artifacts.save = async (...args) => { const result = await save(...args); f.repo.put("project", project.id, { body: "changed", contentHash: "new" }, project.revision); return result; };
    await assert.rejects(() => saveDiagram(f.repo, artifacts, project.id, exampleDiagram, project.revision, "race", new AbortController().signal), /正文已改变/);
    assert.equal(f.repo.list("asset").items[0].data.stale, true);
    assert.equal(f.repo.list("diagram").total, 0);
  } finally { f.close(); }
});
