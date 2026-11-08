import assert from "node:assert/strict";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = await mkdtemp(path.join(os.tmpdir(), "draft-graph-test-"));
process.env.DRAFT_STUDIO_HOME = root;
try {
  const { queryKnowledgeGraph } = await import(pathToFileURL(path.resolve(process.argv[2])).href);
  const workspace = {
    sources: [{ id: "source-one", title: "图谱测试资料", url: "", publisher: "测试", publishedAt: "2026-10-31", direction: "科研", kind: "资料摘录", excerpt: "只索引工作台资料。", facts: "测试事实", unknowns: "", verification: "已核对" }],
    entities: [{ id: "entity-one", name: "测试实体", type: "技术", summary: "索引测试", sourceIds: ["source-one"] }],
    relations: [], topics: [],
  };
  const first = await queryKnowledgeGraph(workspace, "测试实体");
  assert.equal(first.counts.sources, 1);
  assert.equal(first.entities[0].name, "测试实体");
  assert.equal(first.entities[0].sources[0].title, "图谱测试资料");
  assert.equal((await queryKnowledgeGraph(workspace, "不存在的关键词")).entities.length, 0);
  workspace.entities.push({ id: "entity-two", name: "新增实体", type: "技术", summary: "更新测试", sourceIds: ["source-one"] });
  const updated = await queryKnowledgeGraph(workspace, "新增实体");
  assert.equal(updated.entities[0].name, "新增实体");
  assert.equal(updated.counts.entities, first.counts.entities + 1);
  if (process.platform === "win32") assert.deepEqual(await readdir(path.join(root, "graph")), []);
  console.log("Graph indexing, source links, query filtering and workspace updates passed in an isolated home.");
} finally {
  const { createRequire } = await import("node:module");
  await createRequire(import.meta.url)("kuzu-wasm/nodejs").close();
  await rm(root, { recursive: true, force: true });
}
