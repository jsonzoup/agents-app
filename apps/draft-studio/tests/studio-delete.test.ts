import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { archiveDocument, validateEvidence } from "../lib/studio/domain";
import { graphWorkspace } from "../lib/studio/graph";
import { seedCatalog, sourceCatalog, verifyFeed } from "../lib/studio/sources";
import { studioAnalytics } from "../lib/studio/analytics";
import { StudioKnowledge } from "../lib/studio/knowledge";
import { StudioResearch } from "../lib/studio/research";
import { StudioWeKnora } from "../lib/studio/weknora";

test("project deletion cascades to queued tasks and history visibility, fences late writes and cannot recover or resurrect another project", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-delete-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let service = new StudioService(home, repo);
  try {
    const first = service.createProject("删除的作品", "article", "one"), other = service.createProject("保留的作品", "article", "two");
    await service.getRuntime(); // an initialized host must not open a never-used session during deletion
    const token = service.token(first.conversation), oldTool = service.tools(first.conversation).project_read;
    repo.append(first.conversation.id, "harness.status", { status: "running" });
    const task = service.jobs.enqueue({ kind: "not-executed", ownerType: "project", ownerId: first.project.id, conversationId: first.conversation.id, input: {}, config: {} });
    const otherTask = service.jobs.enqueue({ kind: "not-executed", ownerType: "project", ownerId: other.project.id, conversationId: other.conversation.id, input: {}, config: {} });
    await expect(service.deleteProject(first.project.id, first.project.revision + 1)).rejects.toThrow("更新");
    expect(repo.isDeleted("project", first.project.id)).toBe(false);
    await service.deleteProject(first.project.id, first.project.revision);
    expect(service.jobs.read(task.id).data.state).toBe("cancelled");
    expect(service.jobs.read(otherTask.id).data.state).toBe("queued");
    expect(repo.list("project").items.map(item => item.id)).toEqual([other.project.id]);
    expect(repo.list("job").items.map(item => item.id)).toEqual([otherTask.id]);
    expect(repo.runningTasks().items.every(item => item.ownerId !== first.project.id)).toBe(true);
    expect(repo.activities().items.every(item => item.id !== first.project.id)).toBe(true);
    expect(service.authorize(token)).toBeUndefined();
    await expect(oldTool.execute({}, new AbortController().signal)).rejects.toThrow("删除");
    expect(() => repo.put("project", first.project.id, first.project.data, first.project.revision)).toThrow("删除");
    expect(() => service.accept(first.conversation, "继续", "late")).toThrow("删除");
    await service.close(); service = new StudioService(home, repo); await service.recover();
    expect(service.jobs.read(task.id).data.state).toBe("cancelled");
    expect(repo.get("project", first.project.id)?.data.body).toBe(""); // recovery retention, not disk erasure
    expect(repo.runningTasks().items.every(item => item.ownerId !== first.project.id)).toBe(true);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("deleting an active project aborts its running job and refuses a late asset write", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-delete-active-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  let entered!: () => void, aborted = false;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const target = service.createProject("正在处理的作品", "article", "active");
  service.jobs.register("delete-fixture", async (_raw, context) => {
    entered(); await new Promise<void>(resolve => context.signal.addEventListener("abort", () => { aborted = true; resolve(); }, { once: true }));
    repo.put("asset", "late", { ownerType: "project", ownerId: target.project.id, title: "不应保存" }, 0);
    return {};
  });
  try {
    const task = service.jobs.enqueue({ kind: "delete-fixture", ownerType: "project", ownerId: target.project.id, conversationId: target.conversation.id, input: {}, config: {} });
    await started; await service.deleteProject(target.project.id, target.project.revision);
    await service.jobs.wait(task.id);
    expect(aborted).toBe(true); expect(service.jobs.read(task.id).data.state).toBe("cancelled");
    expect(repo.get("asset", "late")).toBeUndefined();
    expect(repo.runningTasks().total).toBe(0);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("topic deletion keeps shared research and existing works, rejects stale deletes and removes deep-link locations", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-delete-topic-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const run = service.createResearch("需要保留的共同研究", "run"), topic = repo.put("topic", "t", { title: "待删除选题", researchRunId: run.run.id, status: "accepted" }, 0);
    repo.put("topic", "other", { title: "共同研究另一选题", researchRunId: run.run.id, status: "accepted" }, 0);
    const project = service.createProject("已经开始的创作", "article", "existing", topic.id);
    await expect(service.deleteRecord("topic", topic.id, 2)).rejects.toThrow("更新");
    expect(repo.topics().total).toBe(2);
    await service.deleteRecord("topic", topic.id, topic.revision);
    await service.deleteRecord("topic", topic.id, topic.revision); // duplicate delivery
    expect(repo.topics().items.map(item => item.id)).toEqual(["other"]);
    expect(repo.list("topic").total).toBe(1);
    expect(() => repo.topicLocation(topic.id)).toThrow("删除");
    expect(() => service.createProject("迟到的创作", "article", "new", topic.id)).toThrow("删除");
    expect(() => repo.put("topic", topic.id, topic.data, 2)).toThrow("删除");
    expect(repo.isDeleted("research", run.run.id)).toBe(false);
    expect(repo.list("project").items[0].id).toBe(project.project.id);
    expect(studioAnalytics(repo).totals.topics).toBe(1);
    await service.recover(); expect(repo.topics().total).toBe(1);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("source deletion stops scoped recognition, hides candidates, survives reseeding, preserves originals and rejects late verification", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-delete-source-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    seedCatalog(repo);
    const source = sourceCatalog.find(item => item.id === "openai-news") ?? sourceCatalog[0];
    const feed = repo.get("source_feed", source.id)!;
    const doc = archiveDocument(repo, { url: "https://example.com/kept", title: "Shared AI original", publisher: "Example", text: "AI knowledge belongs to the library, independently of the subscription." });
    const run = service.createResearch("信源维护", "source-run"), chat = run.conversation;
    repo.put("source_recognition", run.run.id, { sourceId: source.id, sourceRevision: feed.revision, runId: run.run.id, conversationId: chat.id, status: "running", batchId: "fixture" }, 0);
    repo.put("source_candidate", "candidate", { sourceId: source.id, status: "pending", url: "https://example.com/new" }, 0);
    const task = service.jobs.enqueue({ kind: "not-executed", ownerType: "research", ownerId: run.run.id, input: {}, config: {} });
    const tools = service.tools(chat), token = service.token(chat);
    await service.deleteRecord("source_feed", source.id, feed.revision);
    await service.deleteRecord("source_feed", source.id, feed.revision);
    expect(service.jobs.read(task.id).data.state).toBe("cancelled");
    expect(service.authorize(token)).toBeUndefined();
    await expect(tools.source_inspect.execute({}, new AbortController().signal)).rejects.toThrow("删除");
    expect(repo.list("source_candidate").total).toBe(0);
    seedCatalog(repo); expect([...repo.scan("source_feed")].some(item => item.id === source.id)).toBe(false);
    expect(repo.get("document_version", doc.id)).toBeDefined();
    // An in-flight read returns only after the user deletes the source.
    const custom = repo.put("source_feed", "custom", { title: "AI blog", url: "https://example.com/blog", type: "web", status: "pending", enabled: false }, 0);
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const verification = verifyFeed(repo, custom.id, "https://example.com/blog/ai-report", undefined, async url => { entered(); await gate; return { url, title: "AI research report", publisher: "Example", text: "AI research evidence. ".repeat(80) }; });
    await started;
    await service.deleteRecord("source_feed", custom.id, repo.get("source_feed", custom.id)!.revision);
    release(); await expect(verification).rejects.toThrow("设置已改变");
    expect(repo.list("document").total).toBe(1);
    expect(() => repo.put("source_candidate", "late", { sourceId: source.id, status: "pending" }, 0)).toThrow("删除");
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("document deletion suppresses keyword, late semantic hits, graph and reindexing while retaining pinned evidence", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-delete-doc-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  const input = { url: "https://example.com/ai", title: "AI knowledge", publisher: "Example", text: "AI knowledge explains inference costs to ordinary readers." };
  try {
    const doc = archiveDocument(repo, input), document = repo.get("document", doc.data.documentId)!;
    const other = archiveDocument(repo, { ...input, url: "https://example.com/other", text: "AI knowledge provides another independent perspective." });
    service.knowledge.index(doc.data); service.knowledge.index(other.data);
    const ref = { documentId: doc.data.documentId, documentVersion: 1, paragraphId: doc.data.paragraphs[0].id, quote: doc.data.text };
    const otherRef = { documentId: other.data.documentId, documentVersion: 1, paragraphId: other.data.paragraphs[0].id, quote: other.data.text };
    repo.put("knowledge_entity", "one", { name: "Deleted-only", aliases: [], type: "company", evidence: [ref] }, 0);
    repo.put("knowledge_entity", "shared", { name: "Shared", aliases: [], type: "company", evidence: [ref, otherRef] }, 0);
    repo.put("knowledge_relation", "r", { fromId: "one", toId: "shared", predicate: "related", explanation: "from deleted source", evidence: [ref] }, 0);
    const knowledge = new StudioKnowledge(repo, [{ name: "weknora", async search() { await service.deleteRecord("document", document.id, document.revision); return { references: [ref] }; } }]);
    expect((await knowledge.search("AI knowledge", 30)).hits.map(hit => hit.documentId)).toEqual([other.data.documentId]);
    knowledge.rebuild(); knowledge.index(doc.data);
    expect(repo.db.prepare("SELECT count(*) n FROM studio_paragraphs WHERE document_id=?").get(document.id)).toEqual({ n: 0 });
    expect(repo.list("document").total).toBe(1); expect([...repo.scan("document_version")]).toHaveLength(1);
    const graph = graphWorkspace(repo); expect(graph.entities.map(entity => entity.id)).toEqual(["shared"]); expect(graph.relations).toHaveLength(0); expect(graph.sources).toHaveLength(1);
    expect(validateEvidence(repo, ref)).toEqual(ref); expect(repo.get("document_version", doc.id)?.data.text).toBe(input.text);
    expect(() => archiveDocument(repo, input)).toThrow("删除");
    await expect(new StudioResearch(repo).read("research", "question", input.url, false, false, async () => doc)).rejects.toThrow("删除");
    await expect(new StudioWeKnora(repo, async () => { throw Error("should not connect"); }).sync(doc.data)).rejects.toThrow("删除");
    expect(studioAnalytics(repo).totals.documents).toBe(1);
    const reopened = new StudioRepository(path.join(home, "db.sqlite"));
    try { expect(reopened.list("document").total).toBe(1); expect((await new StudioKnowledge(reopened).search("AI knowledge", 30)).hits.map(hit => hit.documentId)).toEqual([other.data.documentId]); } finally { reopened.close(); }
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
