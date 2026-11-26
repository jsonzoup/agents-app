import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import type { SeriesEpisode } from "../lib/studio/series";
import { seedEditorial } from "./fixtures/editorial";

test("series enters the normal creation pipeline with frozen scope, context and fresh execution budgets", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "draft-series-service-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const service = new StudioService(home, repo);
  // Keep native admission and storage real, but do not dispatch a model or any
  // provider job from the isolated fixture.
  (service as any).executeIntent = async () => {};
  try {
    const selection = { channels: ["article"], outputs: ["title", "text", "cover_toutiao"], instruction: "每期用一个生活例子解释" };
    service.series.save("s", { title: "每天理解 AI", goal: "每天掌握一个 AI 概念", mode: "ongoing", outline: [], time: "09:00", timeZone: "Asia/Shanghai", generation: selection, enabled: false }, 0);
    const episode = service.series.runNow("s", "start").episode;
    const projectId = episode.data.projectId, chat = repo.conversation("project", projectId);
    const intent = repo.list<any>("intent", { limit: 1 }).items[0];
    assert.match(intent.data.text, /生活例子/);
    assert.match(intent.data.task.instructions, /系列的一期独立研究与创作/);
    assert.equal(JSON.parse(intent.data.task.context).goal, "每天掌握一个 AI 概念");
    assert.equal(JSON.parse(intent.data.task.context).historyPurpose, "deduplication_only");
    assert.match(JSON.parse(intent.data.task.context).contentInstructions, /每篇作品必须独立成篇/);
    assert.deepEqual(repo.get<any>("generation_request", intent.id)?.data.selection.outputs, selection.outputs);
    assert.equal(repo.get<any>("execution_budget", chat.id)?.data.status, "active");
    assert.equal(repo.list("research").total, 0);
    const tools = service.tools(chat), result = await tools.project_read.execute({}, new AbortController().signal) as any;
    assert.equal(result.series.sequence, 1); assert.equal(result.series.title, "每天理解 AI");
    assert.equal(result.series.historyPurpose, "deduplication_only");
    assert.match(result.series.contentInstructions, /不得引用本系列其他期内容/);
    repo.put("intent", intent.id, { ...intent.data, state: "accepted" }, intent.revision);
    service.series.reconcile("s");
    assert.equal(repo.get<SeriesEpisode>("series_episode", episode.id)?.data.status, "failed");
    const oldBudget = repo.get<any>("execution_budget", chat.id)!;
    repo.put("execution_budget", chat.id, { ...oldBudget.data, status: "settled", startedAt: "2026-01-01T00:00:00Z", reason: "time_limit" }, oldBudget.revision);
    const retry = service.series.runNow("s", "retry", true).episode;
    assert.equal(retry.data.projectId, projectId);
    const budget = repo.get<any>("execution_budget", chat.id)!;
    assert.equal(budget.data.status, "active"); assert.notEqual(budget.data.startedAt, "2026-01-01T00:00:00Z");
    assert.deepEqual(repo.list<any>("generation_request").items.map(row => row.data.selection.outputs), [selection.outputs, selection.outputs]);
    assert.equal(repo.list("project").total, 1);
  } finally { await service.close(); repo.close(); rmSync(home, { recursive: true, force: true }); }
});

test("series review freezes approved context in both reviewer input and review hashes", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "series-review-context-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const service = new StudioService(home, repo);
  (service as any).executeIntent = async () => {};
  const release: string[] = [];
  const originalRuntime = service.getRuntime.bind(service);
  const captured: any[] = [];
  try {
    service.series.save("s", { title: "看懂 AI", goal: "从读者熟悉的疑问解释机制", mode: "ongoing", time: "09:00", timeZone: "Asia/Shanghai", enabled: false, readerFeedback: "术语需要具体例子", generation: { channels: ["article"], outputs: ["text"], instruction: "" } }, 0);
    const episode = service.series.runNow("s", "first").episode, chat = repo.conversation("project", episode.data.projectId);
    const project = service.saveArticle(episode.data.projectId, "关系怎样形成", "查询与键可以用于解释关系。这里不讨论训练。", repo.get("project", episode.data.projectId)!.revision, "agent");
    seedEditorial(service, project.id);
    const frozen = service.series.projectSnapshot(project.id);
    (service as any).getRuntime = async () => ({ cancel: async () => {}, release: async (c: any) => release.push(c.id), prompt: async (...args: any[]) => { captured.push(args.at(-1)); throw new Error("isolated-review-stop"); } });
    await assert.rejects(() => (service as any).runReview({ projectId: project.id, revision: project.revision, writerSessionId: chat.sessionId, generation: "test" }, new AbortController().signal), /isolated-review-stop/);
    const first = repo.list<any>("review_input").items[0];
    assert.deepEqual(first.data.series, frozen);
    assert.deepEqual(JSON.parse(captured[0].context.slice(captured[0].context.indexOf("冻结项目与证据：") + "冻结项目与证据：".length)).series, frozen);
    assert.match(captured[0].instructions, /前后承接/);
    assert.match(captured[0].instructions, /mode=ongoing.*历史与 history.memory 仅用于内部去重/);
    assert.match(captured[0].instructions, /存在这些情况列为用户要求未兑现/);
    assert.match(captured[0].instructions, /不能宣称图中箭头/);
    const original = service.series.projectSnapshot.bind(service.series);
    service.series.projectSnapshot = () => ({ ...frozen, readerFeedback: "审校应检测上下文变化" });
    await assert.rejects(() => (service as any).runReview({ projectId: project.id, revision: project.revision, writerSessionId: chat.sessionId, generation: "test" }, new AbortController().signal), /isolated-review-stop/);
    const second = repo.list<any>("review_input").items.find(item => item.id !== first.id)!;
    assert.notEqual(first.data.inputHash, second.data.inputHash);
    assert.notEqual(first.data.plan.contextHash, second.data.plan.contextHash);
    assert.equal(release.length, 2);
    service.series.projectSnapshot = original;
  } finally { (service as any).getRuntime = originalRuntime; await service.close(); repo.close(); rmSync(home, { recursive: true, force: true }); }
});

test("series memory and local diagram tools respect task scope and persona opt-outs", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "series-tools-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  (service as any).executeIntent = async () => {};
  try {
    const settings = { title: "AI 的关系", goal: "用实际问题理解注意力", mode: "ongoing", time: "09:00", timeZone: "Asia/Shanghai", enabled: false, generation: { channels: ["article"], outputs: ["text"], instruction: "" } };
    service.series.save("s", settings, 0);
    const episode = service.series.runNow("s", "start").episode, chat = repo.conversation("project", episode.data.projectId), tools = service.tools(chat);
    assert(tools.series_memory_save); assert(tools.image_diagram_save); assert.equal(tools.series_outline_save, undefined);
    const figure = { kind: "bar", title: "示意", question: "比较", caption: "示例", schematic: true, evidence: [], unit: "", values: [{ label: "甲", value: 1 }] };
    await assert.rejects(() => tools.image_diagram_save.execute({ value: figure, expectedRevision: repo.get("project", episode.data.projectId)!.revision, idempotencyKey: "no-images" }, new AbortController().signal), /未选择插图或贴图/);
    assert.equal(repo.list("asset").total, 0);
    const persona = await service.personaCatalog();
    persona.profile.data.areas.writing.tools = persona.profile.data.areas.writing.tools.filter(name => name !== "series_memory_save");
    persona.profile.data.areas.media.tools = persona.profile.data.areas.media.tools.filter(name => name !== "image_diagram_save");
    await service.savePersona(persona.profile.data, persona.profile.revision);
    service.series.save("s2", settings, 0);
    const second = service.series.runNow("s2", "start").episode;
    const disabled = service.tools(repo.conversation("project", second.data.projectId));
    assert.equal(disabled.series_memory_save, undefined); assert.equal(disabled.image_diagram_save, undefined);
    const ordinary = service.createProject("独立文章", "article", "ordinary");
    assert.equal(service.tools(ordinary.conversation).series_memory_save, undefined);
  } finally { await service.close(); repo.close(); rmSync(home, { recursive: true, force: true }); }
});

test("current planning tool can overwrite a pending outline using the latest revision without approving it", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "draft-series-outline-tool-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const service = new StudioService(home, repo);
  (service as any).executeIntent = async () => {};
  try {
    service.series.save("s", { title: "看懂大模型", goal: "从日常体验理解模型机制", mode: "outline", time: "09:00", timeZone: "Asia/Shanghai", generation: { channels: ["article"], outputs: ["title", "text"] }, enabled: false }, 0);
    const researchId = service.series.plan("s")!.data.researchId, chat = repo.conversation("research", researchId);
    const initialIntent = repo.list<any>("intent", { limit: 1 }).items[0];
    const tools = service.tools(chat), signal = new AbortController().signal;
    assert(tools.series_outline_save); assert.equal(tools.article_save, undefined);
    assert.match(tools.series_outline_save.description, /支持直接修改待审核大纲/);
    let read = await tools.project_read.execute({}, signal) as any;
    assert(tools.tool_contract_read, "planning can inspect the new structured schema");
    const contract = await tools.tool_contract_read.execute({ name: "series_outline_save" }, signal) as any;
    assert(contract.schema.properties.learning.properties.materials);
    assert(contract.schema.properties.learning.properties.episodes);
    await tools.series_outline_save.execute({ outline: ["理解注意力", "多头机制"], rationale: "从注意力逐步理解模型机制。", expectedRevision: read.seriesPlan.revision, idempotencyKey: "first" }, signal);
    // End the first round without starting Harness or a provider. The user's
    // follow-up must reopen execution while keeping the pending plan editable.
    const run = repo.get<any>("research", researchId)!, budget = repo.get<any>("execution_budget", chat.id)!;
    repo.put("research", run.id, { ...run.data, status: "completed", finishedAt: new Date().toISOString() }, run.revision);
    repo.put("execution_budget", budget.id, { ...budget.data, status: "settled", reason: "finished" }, budget.revision);
    repo.put("intent", initialIntent.id, { ...initialIntent.data, state: "accepted" }, initialIntent.revision);
    service.accept(chat, "按总—分—总节奏重组，拆细难点，让阅读不枯燥。重新设计大纲并保存。", "feedback");
    assert.equal(repo.get<any>("execution_budget", chat.id)!.data.status, "active");
    read = await tools.project_read.execute({}, signal) as any;
    assert.equal(read.seriesPlan.status, "review");
    const outline = ["一段对话背后的整体图景", "先看清模型怎样接住一句话", "把注意力计算拆成三步", "回到整体：各部分怎样协作"];
    const saved = await tools.series_outline_save.execute({ outline, rationale: "按总分总重组，用具体问题拆细难点，让阅读更轻松。", expectedRevision: read.seriesPlan.revision, idempotencyKey: "revise" }, signal) as any;
    assert.equal(saved.data.outlineStatus, "review"); assert.deepEqual(saved.data.outline, outline);
    assert.deepEqual((await tools.project_read.execute({}, signal) as any).seriesPlan.outline, outline);
    await assert.rejects(() => tools.series_outline_save.execute({ outline: ["旧版本覆盖"], rationale: "不得用旧版本覆盖新调整。", expectedRevision: read.seriesPlan.revision, idempotencyKey: "stale" }, signal), /重新读取/);
    assert.throws(() => service.series.startNext("s", "no-auto-approval", 1), /用户确认大纲/);
    assert.equal(repo.list("project").total, 0);
    assert.match(initialIntent.data.task.instructions, /待审核大纲可以直接修改/);
  } finally { await service.close(); repo.close(); rmSync(home, { recursive: true, force: true }); }
});
