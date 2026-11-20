import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { generationSchema, defaultOutputs, generationInstructions, normalizeTopics } from "../lib/studio/generation";
import { missingCompositionOutputs } from "../lib/studio/composition";

test('publishing tags accept normal Chinese and AI names, reject punctuation and whitespace',()=>{
 expect(normalizeTopics(['AI工具','DeepSeek','模型评测','开源-项目','#AI工具'])).toEqual(['AI工具','DeepSeek','模型评测','开源-项目']);
 expect(()=>normalizeTopics(['任意 空格'])).toThrow();expect(()=>normalizeTopics(['AI!'])).toThrow();
});

test("selected generation persists one goal in the original session, preserves drafts and rejects conflicts, busy tasks and duplicate admissions", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-generation-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  // Exercise real durable admission without dispatching external model work.
  (service as unknown as { executeIntent: () => Promise<void> }).executeIntent = async () => {};
  try {
    const { project, conversation } = service.createProject("原文", "article", "new");
    const saved = service.saveArticle(project.id, "原文", "用户手工保存的正文", project.revision);
    const selection = generationSchema.parse({ channels: ["wechat", "xiaohongshu"], outputs: ["cover_landscape"], instruction: "生成两张解释图" });
    const first = service.requestGeneration(project.id, selection, saved.revision, "generate");
    expect(first.sessionId).toBe(conversation.sessionId);
    expect(service.requestGeneration(project.id, selection, saved.revision, "generate")).toEqual(first);
    const intent = repo.get("intent", first.intentId)!;
    expect(intent.data.mode).toBe("goal"); expect((intent.data.conversation as any).id).toBe(conversation.id);
    expect(intent.data.text).toContain("公众号、小红书"); expect(intent.data.text).not.toContain("project_read");
    expect((intent.data.task as any).instructions).toContain("没有勾选内容，不重写已有正文");
    expect(repo.get("generation_request", first.intentId)?.data.selection).toEqual(selection);
    await expect(service.tools(conversation).image_generate_submit.execute({prompt:'不应生成未选择的竖版知识贴图',role:'illustration',format:'cards',size:'1024x1536',expectedRevision:saved.revision,idempotencyKey:'wrong-scope'},new AbortController().signal)).rejects.toThrow('不在本轮所选生成范围');
    expect(repo.list('job').total).toBe(0);
    expect(repo.get("project", project.id)?.data.body).toBe("用户手工保存的正文");
    expect(repo.list("intent").total).toBe(1);
    expect(() => service.requestGeneration(project.id, selection, saved.revision, "second")).toThrow("仍在处理");
    expect(() => service.requestGeneration(project.id, selection, saved.revision - 1, "stale")).toThrow("新版本");
    expect(() => service.requestGeneration(project.id, { ...selection, outputs: ["video_portrait"] }, saved.revision, "generate")).toThrow("不同输入");
    expect(() => generationSchema.parse({ channels: [], outputs: ["title", "text"] })).toThrow();
    expect(() => generationSchema.parse({ channels: ["wechat"], outputs: [] })).toThrow();
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("media queries paginate their own types and prioritize playable current files over packages and stale assets", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-media-list-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("project", "p", { title: "作品" }, 0);
    for (let n = 0; n < 40; n++) repo.put("asset", `zip-${n}`, { ownerId: "p", ownerType: "project", mime: "application/zip", role: "video_project", stale: false }, 0);
    for (const [id, mime, stale] of [["movie", "video/mp4", false], ["old-movie", "video/mp4", true], ["voice", "audio/wav", false], ["cover", "image/png", false]] as const) repo.put("asset", id, { ownerId: "p", ownerType: "project", mime, stale }, 0);
    repo.put("asset", "foreign", { ownerId: "other", ownerType: "project", mime: "video/mp4", stale: false }, 0);
    expect(repo.projectAssets("p", { view: "video" }).items.map(item => item.id)).toEqual(["movie", "voice", "old-movie"]);
    expect(repo.projectAssets("p", { view: "images" }).items.map(item => item.id)).toEqual(["cover"]);
    expect(repo.projectAssets("p", { view: "files", offset: 30, limit: 10 }).items).toHaveLength(10);
    expect(repo.projectAssets("p", { view: "files" }).total).toBe(40);
    expect(() => repo.projectAssets("missing")).toThrow();
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("media queries keep current assets separate and expose historical assets by content revision", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-media-revisions-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("project", "p", { title: "作品" }, 0);
    repo.put("project", "p", { title: "作品 v2" }, 1);
    for (const [id, mime, revision, stale] of [
      ["cover-v1", "image/png", 1, true], ["cover-v2", "image/png", 2, false],
      ["video-v1", "video/mp4", 1, true], ["video-v2", "video/mp4", 2, false],
      ["voice-v1", "audio/wav", 1, true], ["voice-v2", "audio/wav", 2, false],
    ] as const) repo.put("asset", id, { ownerId: "p", ownerType: "project", mime, sourceRevision: revision, stale }, 0);

    expect(repo.projectAssets("p", { view: "images", scope: "current" }).items.map(item => item.id)).toEqual(["cover-v2"]);
    expect(repo.projectAssets("p", { view: "video", scope: "current" }).items.map(item => item.id)).toEqual(["video-v2", "voice-v2"]);
    expect(repo.projectAssets("p", { view: "video", scope: "history" }).historyVersions).toEqual([{ revision: 1, total: 2 }]);
    expect(repo.projectAssets("p", { view: "video", scope: "history", revision: 1, limit: 1 }).items.map(item => item.id)).toEqual(["video-v1"]);
    expect(repo.projectAssets("p", { view: "video", scope: "history", revision: 1, offset: 1, limit: 1 }).items.map(item => item.id)).toEqual(["voice-v1"]);
    expect(repo.projectAssets("p", { view: "video", scope: "history", revision: 2 }).items).toEqual([]);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("narration uses frozen scene order before pagination and retains original text after script edits", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-narration-order-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("project", "p", { title: "作品" }, 0);
    const scenes = Array.from({ length: 15 }, (_, index) => ({ id: `scene-${index + 1}`, narration: `第${index + 1}段的原始口播内容。` }));
    repo.put("video_script", "p", { scenes }, 0);
    for (let index = scenes.length - 1; index >= 0; index--) {
      repo.put("asset", `voice-${index + 1}`, { ownerId: "p", ownerType: "project", mime: "audio/wav", stale: false }, 0);
      repo.put("media_provenance", `voice:voice-${index + 1}`, { projectId: "p", sceneId: scenes[index]!.id, scriptRevision: 1 }, 0);
    }
    repo.put("video_script", "p", { scenes: [{ id: "scene-1", narration: "人工修改的新内容。" }] }, 1);
    const first = repo.projectAssets("p", { view: "video", limit: 12 }), second = repo.projectAssets("p", { view: "video", limit: 12, offset: 12 });
    expect(first.total).toBe(15); expect(first.items.map(item => item.id)).toEqual(scenes.slice(0, 12).map((_, index) => `voice-${index + 1}`));
    expect(second.items.map(item => item.id)).toEqual(["voice-13", "voice-14", "voice-15"]);
    expect(first.items[0]!.data.narration).toEqual({ sceneId: "scene-1", sequence: 1, text: scenes[0]!.narration });
    repo.put("asset", "persisted-voice", { ownerId: "p", ownerType: "project", mime: "audio/wav", stale: false }, 0);
    repo.put("media_provenance", "voice:persisted-voice", { projectId: "p", sceneId: "archived", sequence: 16, narration: "已持久化的口播。" }, 0);
    expect(repo.projectAssets("p", { view: "video", offset: 15 }).items[0]!.data.narration).toEqual({ sceneId: "archived", sequence: 16, text: "已持久化的口播。" });
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("publishing topics are generated by default, validated, versioned and persisted separately from body", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-publishing-topics-")), file = path.join(home, "db.sqlite"), repo = new StudioRepository(file), service = new StudioService(home, repo);
  (service as any).executeIntent = async () => {};
  try {
    for (const channel of ["article", "wechat", "toutiao", "xiaohongshu", "channels", "douyin"]) expect(defaultOutputs(channel)).toContain("topics");
    expect(normalizeTopics(["#AI", "ai", "＃人工智能"])).toEqual(["ai", "人工智能"]);
    expect(() => normalizeTopics(["不相关 词"])).toThrow(); expect(() => normalizeTopics(["a".repeat(31)])).toThrow();
    expect(() => normalizeTopics(Array.from({ length: 11 }, (_, index) => `topic${index}`))).toThrow();
    const { project, conversation } = service.createProject("原题", "article", "topics");
    const saved = service.saveArticle(project.id, "原题", "正文保持原样，话题变更不应重写已有的文章内容。", 1);
    const tools = service.tools(conversation), args = { title: saved.data.title, body: saved.data.body, topics: ["#AI", "＃人工智能", "AI"], expectedRevision: saved.revision, idempotencyKey: "tags" };
    repo.put("intent", "short-limit", { conversation, text: "正文不超过10字", source: "user" }, 0);
    const tagged = await tools.article_save.execute(args, new AbortController().signal) as any;
    expect(tagged.data.topics).toEqual(["AI", "人工智能"]); expect(tagged.data.body).toBe(saved.data.body);
    expect(tagged.data.contentHash).not.toBe(saved.data.contentHash); expect(tagged.data.reviewId).toBeUndefined();
    expect((await tools.article_save.execute(args, new AbortController().signal) as any).revision).toBe(tagged.revision);
    expect(service.composition(project.id).topics).toEqual(["AI", "人工智能"]);
    await expect(tools.article_save.execute({ ...args, body: saved.data.body + "还是过长", expectedRevision: tagged.revision, idempotencyKey: "too-long" }, new AbortController().signal)).rejects.toThrow("仍超过");
    expect(repo.version<any>("project", project.id, saved.revision)?.data.topics ?? []).toEqual([]);
    expect(missingCompositionOutputs(["topics"], tagged.data)).toEqual([]);
    expect(missingCompositionOutputs(["topics"], saved.data)).toEqual(["话题"]);
    const retained = service.saveArticle(project.id, "新标题", tagged.data.body, tagged.revision);
    expect(retained.data.topics).toEqual(tagged.data.topics);
    const selection = generationSchema.parse({ channels: ["article"], outputs: ["topics"] });
    expect(generationInstructions(selection)).toContain("仅生成话题时复用原title/shortTitle/body");
    const accepted = service.requestGeneration(project.id, selection, retained.revision, "only-topics");
    expect(accepted.sessionId).toBe(conversation.sessionId); expect(repo.list("job").total).toBe(0);
    const cleared = service.saveArticle(project.id, retained.data.title, retained.data.body, retained.revision, "user", undefined, []);
    expect(cleared.data.topics).toEqual([]);
    const snapshot = new StudioRepository(file); try { expect(snapshot.get<any>("project", project.id)?.data.topics).toEqual([]); } finally { snapshot.close(); }
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});


test("starting a new project atomically requires a message and deduplicates retries", async () => {
  const home=await mkdtemp(path.join(tmpdir(),"draft-start-project-")),repo=new StudioRepository(path.join(home,"db.sqlite")),service=new StudioService(home,repo);
  (service as any).executeIntent=async()=>{};
  try {
    expect(()=>service.startProject("   ","empty")).toThrow();expect(repo.list("project").total).toBe(0);
    const original=service.accept.bind(service);(service as any).accept=()=>{throw new Error("admission failed")};
    expect(()=>service.startProject("研究数据中心", "failed")).toThrow("admission failed");expect(repo.list("project").total).toBe(0);
    (service as any).accept=original;
    const first=service.startProject("研究数据中心", "once"),retry=service.startProject("研究数据中心", "once");
    expect(retry.project.id).toBe(first.project.id);expect(repo.list("project").total).toBe(1);expect(repo.list("intent").total).toBe(1);
    const selected=repo.list<any>("generation_request").items[0]!.data.selection;expect(selected.outputs).toContain("cover_toutiao_list");expect(selected.outputs).not.toContain("video_portrait");expect(selected.outputs).not.toContain("video_landscape");
    expect(()=>service.startProject("另一项工作", "once")).toThrow();
    repo.put("topic","topic-1",{title:"值得研究的选题",status:"accepted",briefId:"brief-1",briefRevision:2,evidenceHash:"evidence"},0);
    const topicProject=service.startProject("请围绕这个选题创作", "topic-start", "topic-1");
    expect(topicProject.project.data.topicId).toBe("topic-1");expect(topicProject.project.data.briefId).toBe("brief-1");
    expect(repo.list<any>("intent").items.find(item=>item.data.conversation.id===topicProject.conversation.id)?.data.mode).toBe("goal");
  } finally {await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});
