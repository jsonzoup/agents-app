import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const home = await mkdtemp(path.join(tmpdir(), "draft-native-graph-"));
process.env.DRAFT_STUDIO_HOME = home;
const { StudioRepository } = await import("../lib/studio/repository.ts");
const { archiveDocument } = await import("../lib/studio/domain.ts");
const { StudioGraph } = await import("../lib/studio/graph.ts");
const repo = new StudioRepository(path.join(home, "db.sqlite"));
try {
  assert.equal((await new StudioGraph(repo).inspect("")).entities.length, 0, "Visual directory must not seed research knowledge");
  const document = archiveDocument(repo, { url: "https://example.com/supply", title: "供电交付限制", publisher: "独立资料", text: "英伟达的算力交付仍依赖供电，发电瓶颈不因单卡性能提升自动消失。" });
  const evidence = [{ documentId: document.data.documentId, documentVersion: 1, paragraphId: document.data.paragraphs[0].id, quote: document.data.text }];
  repo.put("knowledge_entity", "nvidia", { name: "英伟达", aliases: ["NVIDIA"], summary: "英伟达的算力交付依赖供电，不能将单卡性能等同整体交付能力。", type: "公司", evidence }, 0);
  const profile = (await new StudioGraph(repo).inspect("NVIDIA")).entities[0];
  assert.equal(profile.name, "英伟达"); assert.match(profile.summary, /算力交付/);
  assert.doesNotMatch(profile.summary, /Logo|视觉实体|方格/); assert.equal(profile.sourceCount, 1);
  const result = await new StudioGraph(repo).search("NVIDIA");
  assert.ok(result.references.some(ref => ref.documentId === document.data.documentId && ref.documentVersion === 1));
  assert.deepEqual((await new StudioGraph(repo).search("完全无关的词")).references, []);
  repo.db.exec("CREATE TABLE workspace_records(collection TEXT,id TEXT,position INTEGER,payload TEXT)");
  const legacySource = { id: "old-source", title: "历史资料", url: "https://example.org/history", publisher: "历史", publishedAt: "", capturedAt: "", eventDate: "", kind: "资料摘录", direction: "科研", excerpt: "历史摘要未经原句验证", facts: "", interpretation: "", unknowns: "", verification: "待核对" };
  repo.db.prepare("INSERT INTO workspace_records VALUES(?,?,?,?)").run("sources", "old-source", 0, JSON.stringify(legacySource));
  repo.db.prepare("INSERT INTO workspace_records VALUES(?,?,?,?)").run("entities", "old-entity", 0, JSON.stringify({ id: "old-entity", name: "历史实体", type: "公司", summary: "仅供历史浏览", sourceIds: ["old-source"], updatedAt: "2026-01-01" }));
  const legacy = await new StudioGraph(repo).inspectLegacy("");
  assert.equal(legacy.provenance, "legacy_unverified");
  assert.ok(legacy.entities.some(entity => entity.name === "历史实体"));
  assert.deepEqual((await new StudioGraph(repo).search("历史实体")).references, []);
  console.log("Native Kuzu: isolated registered documents, bilingual entity lookup and immutable version mapping passed.");
} finally {
  repo.close();
  await StudioGraph.close();
  await rm(home, { recursive: true, force: true });
}
