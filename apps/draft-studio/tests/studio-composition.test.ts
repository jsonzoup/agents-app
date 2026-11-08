import { test, expect } from "bun:test";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { generationSchema, generationInstructions } from "../lib/studio/generation";
import { voiceDelivery } from "../server/video-delivery";
import { missingCompositionOutputs } from "../lib/studio/composition";

test("completion checks every selected format including real illustrations and both video directions", () => {
  const content = { title: "标题", shortTitle: "", body: "正文" };
  expect(missingCompositionOutputs(["title", "short_title", "text", "rich_article", "cards", "video_portrait", "video_landscape"], content, { richArticle: [], cards: [], videos: { portrait: { assetId: "movie", coverAssetId: "cover" } } })).toEqual(["短标题", "图文", "贴图", "横版视频与封面"]);
  const illustrated = { richArticle: [{ afterParagraph: 1, assetId: "inline", caption: "解释" }] };
  expect(missingCompositionOutputs(["rich_article"], content, illustrated)).toEqual(["图文"]);
  expect(missingCompositionOutputs(["rich_article"], content, { ...illustrated, coverLandscape: "cover" })).toEqual([]);
  expect(generationInstructions({ channels: ["article"], outputs: ["rich_article"], instruction: "" })).toContain("同时复用或生成1536x1024横版封面");
});

test("unified formats reuse evidence and one session; layout validates scope, versions, direction, order and text changes", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-composition-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  (service as any).executeIntent = async () => {};
  try {
    const { project, conversation } = service.createProject("标题", "article", "new");
    const article = service.saveArticle(project.id, "完整标题", "第一段。\n\n第二段。", project.revision, "user", "短标题");
    const asset = (id: string, mime: string, role: string, width: number, height: number, ownerId = project.id) => repo.put("asset", id, { ownerType: "project", ownerId, sourceRevision: article.revision, stale: false, mime, role, width, height }, 0);
    asset("wide", "image/png", "cover", 1536, 1024); asset("tall", "image/png", "cover", 1024, 1536); asset("card", "image/png", "illustration", 1024, 1536); asset("movie", "video/mp4", "video", 1920, 1080); asset("foreign", "image/png", "illustration", 1024, 1536, "other");
    const layout = service.saveComposition(project.id, { richArticle: [{ afterParagraph: 1, assetId: "card", caption: "机制" }], cards: ["card"], coverLandscape: "wide", coverPortrait: "tall", videos: { landscape: { assetId: "movie", coverAssetId: "wide" } } }, 0, article.revision, "layout");
    expect(service.saveComposition(project.id, { richArticle: [{ afterParagraph: 1, assetId: "card", caption: "机制" }], cards: ["card"], coverLandscape: "wide", coverPortrait: "tall", videos: { landscape: { assetId: "movie", coverAssetId: "wide" } } }, 0, article.revision, "layout")).toEqual(layout);
    const partial = service.saveComposition(project.id, { cards: ["tall", "card"] }, layout.revision, article.revision, "reorder");
    expect(partial.data.value.coverLandscape).toBe("wide"); expect(partial.data.value.cards).toEqual(["tall", "card"]);
    expect(() => service.saveComposition(project.id, { cards: ["foreign"] }, partial.revision, article.revision, "foreign")).toThrow("本作品");
    expect(() => service.saveComposition(project.id, { coverPortrait: "wide" }, partial.revision, article.revision, "direction")).toThrow("方向");
    expect(() => service.saveComposition(project.id, { richArticle: [{ afterParagraph: 3, assetId: "card", caption: "" }] }, partial.revision, article.revision, "paragraph")).toThrow("段落");
    expect(() => service.saveComposition(project.id, { cards: ["card", "card"] }, partial.revision, article.revision, "repeat")).toThrow("重复");
    expect(() => service.saveComposition(project.id, { cards: [] }, 0, article.revision, "stale-layout")).toThrow();
    expect(() => service.saveComposition(project.id, { cards: [] }, partial.revision, 1, "stale-content")).toThrow("正文已更新");
    const before = repo.get("project", project.id)!;
    for (let i = 0; i < 4; i++) service.composition(project.id);
    expect(repo.get("project", project.id)).toEqual(before); expect(repo.list("intent").total).toBe(0);
    const selection = generationSchema.parse({ channels: ["wechat", "toutiao", "xiaohongshu", "douyin", "channels"], outputs: ["short_title", "rich_article", "cards", "video_landscape", "video_portrait"] });
    const accepted = service.requestGeneration(project.id, selection, article.revision, "generate");
    expect(accepted.sessionId).toBe(conversation.sessionId); expect(repo.list("project").total).toBe(1);
    expect((repo.get("intent", accepted.intentId)?.data.task as any).instructions).toContain("不重复生成语音");
    expect(repo.get("intent", accepted.intentId)?.data.text).not.toContain("composition_save");
    expect(generationInstructions(selection)).toContain("orientation=landscape");
    const changed = service.saveArticle(project.id, article.data.title, article.data.body, article.revision, "user", "新的短标题");
    expect(changed.data.contentHash).not.toBe(article.data.contentHash);
    expect(service.composition(project.id).layout?.data.stale).toBe(true);
    expect(repo.get("asset", "wide")?.data.stale).toBe(true);
    expect(repo.version<any>("project", project.id, article.revision)?.data.shortTitle).toBe("短标题");
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("composition tool scope excludes research, observes actual failures and restores persisted layout", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-composition-tools-")), repo = new StudioRepository(path.join(home, "db.sqlite")); let service = new StudioService(home, repo);
  try {
    const { project, conversation } = service.createProject("标题", "article", "new");
    const tools = service.tools(conversation), signal = new AbortController().signal;
    const result = await tools.article_save.execute({ title: "标题", shortTitle: "短", body: "正文", expectedRevision: 1, idempotencyKey: "text" }, signal) as any;
    expect(result.data.shortTitle).toBe("短");
    expect(tools.channel_select).toBeUndefined(); expect(tools.channel_read).toBeUndefined();
    await tools.scene_save.execute({ value: { renderer:"manimgl", sceneCode: 'from manimlib import *\nclass DraftVideoScene(Scene):\n    def construct(self):\n        self.mark_scene("one")\n        self.wait(10)\n        self.mark_scene("two")\n        self.wait(10)\n        self.mark_scene("__end__")\n# landscape', orientation: "landscape" }, expectedRevision: 0, expectedContentRevision: result.revision, idempotencyKey: "wide-scene" }, signal);
    repo.put("asset", "wide-movie", { ownerType: "project", ownerId: project.id, sourceRevision: result.revision, mime: "video/mp4", role: "video", format: "video_landscape", stale: false }, 0);
    const scene = repo.get("scene", project.id)!;
    await tools.scene_save.execute({ value: { renderer:"manimgl", sceneCode: 'from manimlib import *\nclass DraftVideoScene(Scene):\n    def construct(self):\n        self.mark_scene("one")\n        self.wait(10)\n        self.mark_scene("two")\n        self.wait(10)\n        self.mark_scene("__end__")\n# portrait', orientation: "portrait" }, expectedRevision: scene.revision, expectedContentRevision: result.revision, idempotencyKey: "tall-scene" }, signal);
    expect(repo.get("scene_variant", `${project.id}:landscape`)?.data.sceneCode).toBe('from manimlib import *\nclass DraftVideoScene(Scene):\n    def construct(self):\n        self.mark_scene("one")\n        self.wait(10)\n        self.mark_scene("two")\n        self.wait(10)\n        self.mark_scene("__end__")\n# landscape');
    expect(repo.get("scene_variant", `${project.id}:portrait`)?.data.sceneCode).toBe('from manimlib import *\nclass DraftVideoScene(Scene):\n    def construct(self):\n        self.mark_scene("one")\n        self.wait(10)\n        self.mark_scene("two")\n        self.wait(10)\n        self.mark_scene("__end__")\n# portrait');
    expect(repo.get("asset", "wide-movie")?.data.stale).toBe(false);
    await tools.composition_save.execute({ value: { cards: [] }, expectedRevision: 0, expectedContentRevision: result.revision, idempotencyKey: "layout" }, signal);
    expect(service.tools(repo.conversation("research", "research")).composition_save).toBeUndefined();
    await service.close(); service = new StudioService(home, repo);
    expect(service.composition(project.id).layout?.data.value.cards).toEqual([]);
    await service.deleteProject(project.id, result.revision);
    expect(() => service.composition(project.id)).toThrow();
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("landscape composition carries 1920x1080 into cover, subtitles and final probe; voices remain shared", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-landscape-")), commands: string[][] = []; let voices = 0;
  try {
    const result = await voiceDelivery({ movie: path.join(home, "silent.mp4"), cover: path.join(home, "cover.png"), work: home, geometry: { width: 1920, height: 1080 }, scenes: [{ id: "one", narration: "一句", duration: 10 }, { id: "two", narration: "二句", duration: 10 }], burnedCaptions: { fontName: "Fixture CJK" }, onStage: async () => {},
      preparedVoice: async (_scene, index) => { voices++; return { file: path.join(home, `voice-${index}.wav`), model: "fixture", voice: "fixture", rate: 1, words: [{ text: "实际口播。", begin_time: 0, end_time: 9000, begin_index: 0, end_index: 5 }] }; },
      command: async (command, args) => { commands.push([command, ...args]); }, probe: async (file, output) => { await writeFile(output, JSON.stringify(file.endsWith(".wav") ? { format: { duration: 10 } } : { streams: [{ codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p", width: 1920, height: 1080, r_frame_rate: "30/1", duration: 22.6 }, { codec_type: "audio", codec_name: "aac", duration: 22.6 }] })); },
    });
    expect(voices).toBe(2); expect(result.duration).toBeCloseTo(22.6);
    expect(commands[0].join(" ")).toContain("scale=1920:1080");
    const captions = await readFile(path.join(home, "subtitles.ass"), "utf8"); expect(captions).toContain("PlayResX: 1920"); expect(captions).toContain("PlayResY: 1080");
  } finally { await rm(home, { recursive: true, force: true }); }
});
