import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

test("series HTTP APIs validate revisions, schedule settings, episode admission and history", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "draft-series-http-")), oldHome = process.env.DRAFT_STUDIO_HOME;
  process.env.DRAFT_STUDIO_HOME = home;
  const { StudioRepository } = await import("../lib/studio/repository");
  const { StudioService } = await import("../lib/studio/service");
  const repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  (service as any).executeIntent = async () => {};
  (globalThis as any).__draftStudioRepository = repo;
  (globalThis as any).__studioService = service;
  try {
    const { studio } = await import("../server/studio");
    const origin = "http://127.0.0.1:8794";
    const request = async (url: string, method = "GET", body?: unknown) => {
      const session = await studio.request(origin + "/session", { headers: { host: "127.0.0.1:8794" } });
      const token = (await session.json()).token;
      return studio.request(origin + url, { method, headers: { host: "127.0.0.1:8794", origin, "content-type": "application/json", "x-draft-studio-token": token }, ...(body ? { body: JSON.stringify(body) } : {}) });
    };
    const value = { title: "Transformer 每日一课", goal: "让新手逐步掌握基本机制", audience: "初学者", mode: "outline", outline: ["为什么需要注意力", "如何计算注意力"], enabled: false, time: "09:00", timeZone: "Asia/Shanghai", generation: { channels: ["article"], outputs: ["title", "text"], instruction: "一次只解释一个概念" } };
    assert.equal((await request("/series/missing")).status, 404);
    assert.equal((await request("/series/course", "PUT", { value: { ...value, time: "25:00" }, expectedRevision: 0 })).status, 422);
    const saved = await request("/series/course", "PUT", { value, expectedRevision: 0 }); assert.equal(saved.status, 200);
    assert.equal((await saved.json()).data.currentIndex, 0);
    assert.equal((await request("/series/course", "PUT", { value, expectedRevision: 0 })).status, 409);
    const list = await (await request("/series")).json(); assert.equal(list.total, 1); assert.deepEqual(list.items[0].data.generation.outputs, ["title", "text"]);
    const context = await (await request("/series/course/context")).json(); assert.equal(context.chapter, null);
    assert.equal((await request("/series/course/run", "POST", { idempotencyKey: "before-approval" })).status, 409);
    assert.equal(repo.list("project").total, 0);
    const plan = service.series.plan("course")!;
    const chat = repo.conversation("research", plan.data.researchId);
    const tools = service.tools(chat);
    assert(tools.series_outline_save); assert(!tools.project_create); assert(!tools.topic_review_submit); assert(!tools.article_save);
    await tools.series_outline_save.execute({outline:value.outline,rationale:"根据官方文档安排由问题到计算的前置依赖。",expectedRevision:plan.revision,idempotencyKey:"plan"},new AbortController().signal);
    assert.equal((await request("/series/course/run", "POST", { idempotencyKey: "review" })).status, 409);
    const current = service.series.get("course"), reviewed = service.series.plan("course")!;
    assert.equal((await request("/series/course/outline/approve", "POST", {outline:value.outline,expectedRevision:current.revision - 1,planRevision:reviewed.revision})).status,409);
    assert.equal((await request("/series/course/outline/approve", "POST", {outline:[value.outline[0],"用实例计算注意力"],expectedRevision:current.revision,planRevision:reviewed.revision})).status,200);
    const running = await request("/series/course/run", "POST", { idempotencyKey: "first" }); assert.equal(running.status, 202);
    const first = await running.json(); assert.equal(first.episode.data.sequence, 1);
    const chapters = await (await request("/series/course/chapters")).json();
    assert.equal(chapters.items.length, 2);
    assert.equal(chapters.items[0].projectId, first.episode.data.projectId);
    assert.equal(chapters.items[0].status, "queued");
    assert.equal(chapters.items[1].status, "pending");
    assert.equal(chapters.items[1].projectId, undefined);
    const again = await (await request("/series/course/run", "POST", { idempotencyKey: "first" })).json(); assert.equal(again.episode.id, first.episode.id);
    const otherKey = await (await request("/series/course/run", "POST", { idempotencyKey: "second" })).json(); assert.equal(otherKey.episode.id, first.episode.id);
    const episodes = await (await request("/series/course/episodes")).json(); assert.equal(episodes.total, 1);
    assert.equal((await (await request("/series/course/episodes?q=不存在的内容")).json()).total, 0);
    assert.equal((await (await request("/series")).json()).items[0].currentEpisode.id, first.episode.id);
    assert.equal(repo.list("project").total, 1);
    assert.equal((await request("/series/course/next", "POST", { idempotencyKey: "next-busy", expectedSequence: 2 })).status, 409);
    assert.equal((await request("/series/course/next", "POST", { idempotencyKey: "invalid-next", expectedSequence: 0 })).status, 422);
  } finally {
    await service.close(); repo.close(); delete (globalThis as any).__studioService; delete (globalThis as any).__draftStudioRepository;
    if (oldHome === undefined) delete process.env.DRAFT_STUDIO_HOME; else process.env.DRAFT_STUDIO_HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  }
});
