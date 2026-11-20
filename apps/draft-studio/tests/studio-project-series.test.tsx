import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StudioRepository } from "../lib/studio/repository";
import { projectSeries } from "../lib/studio/project-series";
import ProjectSeries from "../app/studio/ProjectSeries";

(globalThis as any).React = React;
function fixture(run: (repo: StudioRepository) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "draft-project-series-")), repo = new StudioRepository(path.join(dir, "db.sqlite"));
  try { run(repo); } finally { repo.close(); rmSync(dir, { recursive: true, force: true }); }
}
function seed(repo: StudioRepository, id: string, mode = "outline") {
  repo.put("project", id, { title: "本期作品", status: "draft", body: "正文", contentHash: "hash" }, 0);
  repo.put("series", id, { title: "每天理解 AI", mode, currentIndex: 23, outline: ["后来修改的标题"] }, 0);
  repo.put("series_episode", `${id}:2`, { seriesId: id, projectId: id, sequence: 2, chapter: "从一句话理解注意力机制", status: "completed", context: JSON.stringify({ title: "创建时系列名", mode, goal: "不应出现在摘要", history: ["不应出现在摘要"] }) }, 0);
  repo.put("series_project", id, { seriesId: id, episodeId: `${id}:2` }, 0);
}

test("project attribution uses episode sequence and original chapter, while series renames stay current", () => fixture(repo => {
  seed(repo, "outline");
  assert.deepEqual(projectSeries(repo, "outline"), { id: "outline", title: "每天理解 AI", sequence: 2, chapter: "从一句话理解注意力机制" });
  const row = repo.get("series", "outline")!;
  repo.put("series", row.id, { ...row.data, title: "读懂大模型", currentIndex: 50 }, row.revision);
  assert.deepEqual(projectSeries(repo, "outline"), { id: "outline", title: "读懂大模型", sequence: 2, chapter: "从一句话理解注意力机制" });
  seed(repo, "daily", "ongoing");
  assert.deepEqual(projectSeries(repo, "daily"), { id: "daily", title: "每天理解 AI", sequence: 2 });
  assert.equal(projectSeries(repo, "standalone"), null);
}));

test("snapshot fallback preserves historical identity and broken links cannot label another work", () => fixture(repo => {
  repo.put("series_episode", "old:1", { seriesId: "old", projectId: "p", sequence: 1, chapter: "原始章节", context: JSON.stringify({ title: "原系列", mode: "outline" }) }, 0);
  repo.put("series_project", "p", { seriesId: "old", episodeId: "old:1" }, 0);
  assert.deepEqual(projectSeries(repo, "p"), { id: "old", title: "原系列", sequence: 1, chapter: "原始章节" });
  repo.put("series_project", "other", { seriesId: "old", episodeId: "old:1" }, 0);
  assert.equal(projectSeries(repo, "other"), null);
  seed(repo, "legacy");
  const episode = repo.get("series_episode", "legacy:2")!;
  repo.put("series_episode", episode.id, { ...episode.data, context: "invalid historical JSON" }, episode.revision);
  assert.equal(projectSeries(repo, "legacy")?.chapter, "从一句话理解注意力机制");
}));

test("shared attribution renders full series and chapter text, hides chapter for daily exploration and omits standalone badge", () => {
  const chapter = "从具体问题进入注意力机制，并解释每一个词怎样利用上下文中的其他词";
  const html = renderToStaticMarkup(<ProjectSeries series={{ id: "s", title: "面向普通读者的大模型原理系列", sequence: 12, chapter }}/>);
  assert.match(html, /系列归属/); assert.match(html, /系列：面向普通读者的大模型原理系列/);
  assert.match(html, /第 12 期/); assert(html.includes(`大纲标题：${chapter}`));
  assert(!/<a|<button|text-overflow|line-clamp/.test(html));
  const daily = renderToStaticMarkup(<ProjectSeries series={{ id: "s", title: "每天理解 AI", sequence: 3 }}/>);
  assert.match(daily, /第 3 期/); assert(!daily.includes("大纲标题"));
  assert.equal(renderToStaticMarkup(<ProjectSeries series={null}/>), "");
});

test("list and detail HTTP responses agree on compact series identity for historical and independent works", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "draft-series-attribution-http-")), oldHome = process.env.DRAFT_STUDIO_HOME;
  process.env.DRAFT_STUDIO_HOME = home;
  const repo = new StudioRepository(path.join(home, "db.sqlite"));
  (globalThis as any).__draftStudioRepository = repo;
  try {
    seed(repo, "outlined"); seed(repo, "daily", "ongoing");
    repo.put("project", "independent", { title: "独立作品", body: "正文", status: "draft" }, 0);
    const { studio } = await import("../server/studio");
    const get = (url: string) => studio.request(`http://127.0.0.1:8794${url}`, { headers: { host: "127.0.0.1:8794" } });
    const response = await get("/projects"); assert.equal(response.status, 200);
    const list = await response.json(); assert.equal(list.total, 3);
    for (const row of list.items) {
      const response = await get(`/projects/${row.id}`); assert.equal(response.status, 200);
      const detail = await response.json();
      assert.deepEqual(detail.series, row.series);
      assert.deepEqual(detail.series, projectSeries(repo, row.id));
      if (detail.series) assert(!JSON.stringify(detail.series).includes("不应出现在摘要"));
    }
    const page = await (await get("/projects?limit=1&offset=1")).json();
    assert.equal(page.items.length, 1); assert.equal(page.total, 3);
    assert.deepEqual(page.items[0].series, projectSeries(repo, page.items[0].id));
  } finally {
    repo.close(); delete (globalThis as any).__draftStudioRepository;
    if (oldHome === undefined) delete process.env.DRAFT_STUDIO_HOME; else process.env.DRAFT_STUDIO_HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  }
});
