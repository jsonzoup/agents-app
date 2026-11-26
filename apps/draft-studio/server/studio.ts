import { knowledgeEntries, knowledgeEntry, knowledgeWikiGraph } from "../lib/studio/entries";
import { workStatus } from "../lib/studio/work-status";
import { verifyAIHotConnection } from '../lib/studio/aihot-verification';
import { reviewFeedback } from '../lib/studio/review-feedback';
import { EDITORIAL_VERSION, feedbackSchema, voiceProfileSchema } from "../lib/studio/editorial-contract";
import { summarySchema, shortBodySchema } from "../lib/studio/generation";
import { categoryKeys } from "../lib/studio/asset-categories";
import {executionDiagnostics} from '../lib/studio/execution-diagnostics';
import { Hono } from "hono";
import { z } from "zod";
import { exportProjectAssets } from "../lib/studio/asset-export";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { home } from "../lib/storage-layout";
import { studioRepository } from "../lib/studio/instance";
import { StudioService, type StudioProject } from "../lib/studio/service";
import { StudioError, type Conversation } from "../lib/studio/repository";
import { digest } from "../lib/studio/domain";
import { seedCatalog, type SourceFeed } from "../lib/studio/sources";
import { handleStudioMcp } from "../lib/studio/mcp";
import { researchBudgetSchema } from "../lib/studio/research";
import { researchBudget } from "../lib/studio/domain";
import { storageDiagnostics } from "../lib/studio/backup";
import { chatEvent } from "../lib/studio/chat-transport";
import { conversationEvents, studioRequestLimit } from "../lib/studio/http";
import { researchScheduleSchema, researchQuestionSchema } from "../lib/studio/scheduler";
import { StudioGraph } from "../lib/studio/graph";
import { dependencyHealth } from "../lib/studio/health";
import { isAttachmentError } from "@deepseek-ai/dsh-attachment";
import { videoInspection } from "../lib/studio/video-inspection";
import { searchWeb, searchFilters } from "../lib/studio/search";
import { addSource, editSource, setSourceEnabled, sourceEnablement } from "../lib/studio/source-management";
import { studioAnalytics } from "../lib/studio/analytics";
import { effectiveSourcePolicy, sourcePolicyVersion } from "../lib/studio/source-policy";
import { collectionSettingsSchema } from "../lib/studio/collection";
import { hotspotSettingsSchema } from "../lib/studio/hotspots";
import { generationDefaultsSchema, generationSchema, topicsSchema } from "../lib/studio/generation";
import { conversationTitle } from "../lib/studio/conversation-title";
import { compositionSchema } from "../lib/studio/composition";
import { reviewPolicy, reviewPolicySchema } from "../lib/studio/review-policy";
import { storyboardSchema } from "../lib/studio/video-storyboard";
import { scoreForProject } from "../lib/studio/editorial-score";
import { defaultChannelFooters } from "../lib/studio/wechat-footer";
import { seriesSchema, outlineChaptersSchema } from "../lib/studio/series";
import { projectSeries } from "../lib/studio/project-series";

const state = globalThis as typeof globalThis & { __studioService?: StudioService; __studioToken?: string };
export const service = () => {
  if (!state.__studioService) {
    state.__studioService = new StudioService(home, studioRepository());
    void state.__studioService.engine.restore(Number(process.env.PORT || 8794)).catch(() => undefined);
    void state.__studioService.recover().then(() => state.__studioService?.startScheduler()).catch(() => undefined);
  }
  return state.__studioService;
};
const browserToken = () => state.__studioToken ??= randomBytes(32).toString("hex");
export const studio = new Hono();
studio.use("*", async (c, next) => {
  const host = c.req.header("host") ?? new URL(c.req.url).host;
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) return c.json({ error: "仅允许本机访问。" }, 403);
  c.header("Cache-Control", "no-store"); c.header("X-Content-Type-Options", "nosniff");
  const projectPath = new URL(c.req.url).pathname.match(/\/projects\/([^/]+)/);
  if (projectPath && c.req.method !== "DELETE" && studioRepository().isDeleted("project", decodeURIComponent(projectPath[1]))) return c.json({ error: "作品已删除。" }, 404);
  const recordPath = new URL(c.req.url).pathname.match(/\/(topics|source-feeds|documents)\/([^/]+)/);
  if (recordPath && c.req.method !== "DELETE") {
    const kind = { topics: "topic", "source-feeds": "source_feed", documents: "document" }[recordPath[1]]!;
    if (studioRepository().isDeleted(kind, decodeURIComponent(recordPath[2]))) return c.json({ error: "记录已删除。" }, 404);
  }
  const jobPath = new URL(c.req.url).pathname.match(/\/jobs\/([^/]+)/);
  if (jobPath) { const job = studioRepository().get<import("../lib/studio/repository").StudioJob>("job", decodeURIComponent(jobPath[1])); if (job && studioRepository().isDeleted(job.data.ownerType, job.data.ownerId)) return c.json({ error: "任务所属作品已删除。" }, 404); }
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const given = c.req.header("x-draft-studio-token") ?? "", expected = browserToken();
    if (c.req.header("origin") !== `http://${host}` || given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) return c.json({ error: "本机会话校验失败，请刷新页面。" }, 403);
    if (Number(c.req.header("content-length") ?? 0) > studioRequestLimit(c.req.raw)) return c.json({ error: "请求过大。" }, 413);
  }
  await next();
});
studio.onError((error, c) => c.json({ error: error instanceof StudioError || isAttachmentError(error) ? error.message : error instanceof z.ZodError ? "输入格式无效。" : "操作失败，已保留现有数据。", code: error instanceof StudioError || isAttachmentError(error) ? error.code : "REQUEST_FAILED" }, error instanceof StudioError ? error.status as 400 : error instanceof z.ZodError || isAttachmentError(error) ? 422 : 500));
const paging = (url: URL) => ({ q: url.searchParams.get("q") ?? undefined, status: url.searchParams.get("status") ?? undefined, from: url.searchParams.get("from") ?? undefined, to: url.searchParams.get("to") ?? undefined, offset: Math.max(0, Number(url.searchParams.get("offset")) || 0), limit: Math.min(100, Number(url.searchParams.get("limit")) || 30) });
function conversation(type: "project" | "research", id: string): Conversation {
  if (!studioRepository().get(type, id) || studioRepository().isDeleted(type, id)) throw new StudioError("NOT_FOUND", "记录不存在。", 404);
  return studioRepository().conversation(type, id);
}
function activityCategory(type: "project" | "research", id: string) {
  const repo = studioRepository();
  if (type === "project") return "创作";
  if (repo.get("source_recognition", id)) return "知识源";
  if (repo.get("hotspot_run", id)) return "热点嗅探";
  if (repo.get("knowledge_build_batch", id)) return "知识库构建";
  if (repo.get("research", id)?.data.purpose === "entity-profile") return "知识条目研究";
  if (repo.get("skill_maintenance", id)) return "技能维护";
  return "选题研究";
}
function activityHref(type: "project" | "research", id: string) {
  if (type === "project") return `/projects/${encodeURIComponent(id)}`;
  if (studioRepository().get("skill_maintenance", id)) return `/settings?${new URLSearchParams({ tab: "小墨人设", skillChat: id })}`;
  if (studioRepository().get("source_recognition", id)) return `/knowledge?${new URLSearchParams({ view: "sources", sourceRun: id })}`;
  if (studioRepository().get("hotspot_run", id)) return `/knowledge?${new URLSearchParams({ view: "hotspots", runId: id })}`;
  return `/studio?${new URLSearchParams({ workId: id, workType: "research" })}`;
}
function activityResult(type: "project" | "research", id: string): { href: string; label: string } {
  const repo = studioRepository();
  if (type === "project") return { href: `/projects/${encodeURIComponent(id)}`, label: "查看作品" };
  const source = repo.get<{ sourceId: string }>("source_recognition", id);
  if (source) return { href: `/knowledge?${new URLSearchParams({ view: "sources", sourceId: source.data.sourceId })}`, label: "查看知识源" };
  if (repo.get("hotspot_run", id)) return { href: `/knowledge?${new URLSearchParams({ view: "hotspots", runId: id, panel: "closed" })}`, label: "查看嗅探成果" };
  if (repo.get("knowledge_build_batch", id)) return { href: "/knowledge?view=wiki", label: "查看知识库" };
  const research = repo.get("research", id);
  if (research?.data.purpose === "entity-profile") {
    const name = String(research.data.title ?? "").replace(/^知识条目补全：/, "");
    return { href: `/knowledge?${new URLSearchParams({ view: "wiki", q: name })}`, label: "查看知识条目" };
  }
  if (repo.get("skill_maintenance", id)) return { href: "/settings?tab=小墨人设", label: "查看技能" };
  return { href: `/topics?${new URLSearchParams({ researchRunId: id, results: "1" })}`, label: "查看本轮选题" };
}
function activityStatus(type: "project" | "research", id: string) {
  const value=workStatus(studioRepository(),type,id); return { ...value, executionStatus: studioRepository().executionStatus(type,id) };
}
studio.get("/session", c => c.json({ token: browserToken() }));
studio.get("/analytics", c => {
  const days = z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).parse(c.req.query("days") ?? 30);
  return c.json(studioAnalytics(studioRepository(), days));
});
studio.post("/knowledge/build", async c => {
  const input = z.object({ enabled: z.boolean().optional(), retryFailed: z.boolean().optional() }).strict().parse(await c.req.json());
  if (input.enabled !== undefined) service().knowledgeBuilding.setEnabled(input.enabled);
  if (input.retryFailed) service().knowledgeBuilding.retryFailed();
  return c.json({ job: service().knowledgeBuilding.tick() ?? null }, 202);
});
studio.get("/model-settings", async c => c.json(await service().settings.public()));
studio.get("/review-policy", c => c.json(reviewPolicy(studioRepository())));
studio.get("/channel-footers", c => c.json(studioRepository().get("channel_footers", "default")?.data ?? defaultChannelFooters));
studio.put("/channel-footers", async c => {
  const value = z.object({ wechat: z.string().max(2000), toutiao: z.string().max(2000) }).strict().parse(await c.req.json());
  const repo = studioRepository(), old = repo.get("channel_footers", "default");
  repo.put("channel_footers", "default", value, old?.revision ?? 0); return c.json(value);
});
studio.get("/generation-defaults", c => c.json(studioRepository().get<{outputs: string[]}>("generation_defaults", "default")?.data ?? { outputs: null }));
studio.get("/series", c => {
  const list = studioRepository().list("series", paging(new URL(c.req.url)));
  return c.json({ ...list, items: list.items.map(row => {
    service().series.reconcile(row.id);
    const item = service().series.get(row.id);
    return { ...item, plan: service().series.plan(item.id), currentEpisode: item.data.currentEpisodeId ? studioRepository().get("series_episode", String(item.data.currentEpisodeId)) : null, schedulerError: studioRepository().get("series_scheduler_error", item.id)?.data };
  }) });
});
studio.get("/series/:id", c => c.json(service().series.get(c.req.param("id"))));
studio.put("/series/:id", async c => {
  const input = z.object({ value: seriesSchema, expectedRevision: z.number().int().nonnegative() }).strict().parse(await c.req.json());
  return c.json(service().series.save(c.req.param("id"), input.value, input.expectedRevision));
});
studio.get("/series/:id/episodes", c => {
  service().series.get(c.req.param("id"));
  return c.json(studioRepository().list("series_episode", { ...paging(new URL(c.req.url)), equals: { seriesId: c.req.param("id") } }));
});
studio.get("/series/:id/context", c => c.json(service().series.context(c.req.param("id"))));
studio.get("/series/:id/chapters", c => c.json({ items: service().series.chapters(c.req.param("id")) }));
studio.post("/series/:id/outline", async c => {
  const input = z.object({ expectedRevision: z.number().int().nonnegative(), feedback: z.string().trim().max(4000).default(""), proposedOutline: outlineChaptersSchema.optional(), idempotencyKey: z.string().min(1).max(100) }).strict().parse(await c.req.json());
  return c.json(service().series.requestOutline(c.req.param("id"), input.expectedRevision, input.feedback, input.idempotencyKey, input.proposedOutline), 202);
});
studio.post("/series/:id/outline/approve", async c => {
  const input = z.object({ expectedRevision: z.number().int().nonnegative(), planRevision: z.number().int().positive(), outline: outlineChaptersSchema }).strict().parse(await c.req.json());
  return c.json(service().series.approveOutline(c.req.param("id"), input.outline, input.expectedRevision, input.planRevision));
});
studio.post("/series/:id/run", async c => {
  const input = z.object({ idempotencyKey: z.string().min(1).max(100), retry: z.boolean().default(false) }).strict().parse(await c.req.json());
  return c.json(service().series.runNow(c.req.param("id"), input.idempotencyKey, input.retry), 202);
});
studio.post("/series/:id/next", async c => {
  const input = z.object({ idempotencyKey: z.string().min(1).max(100), expectedSequence: z.number().int().positive() }).strict().parse(await c.req.json());
  return c.json(service().series.startNext(c.req.param("id"), input.idempotencyKey, input.expectedSequence), 202);
});
studio.put("/generation-defaults", async c => {
  const value = generationDefaultsSchema.parse(await c.req.json()), repo = studioRepository(), old = repo.get("generation_defaults", "default");
  repo.put("generation_defaults", "default", value, old?.revision ?? 0); return c.json(value);
});
studio.put("/review-policy", async c => {
  const value = reviewPolicySchema.parse(await c.req.json()), repo = studioRepository(), old = repo.get("review_policy", "default");
  repo.put("review_policy", "default", value, old?.revision ?? 0); return c.json(value);
});
studio.get("/assistant", async c => c.json(await service().personaCatalog()));
studio.put("/assistant", async c => {
  const input = z.object({ value: z.unknown(), expectedRevision: z.number().int().nonnegative() }).strict().parse(await c.req.json());
  return c.json(await service().savePersona(input.value, input.expectedRevision));
});
studio.get("/assistant/skills/:name", c => {
  const name = c.req.param("name"), file = c.req.query("path");
  const result = file ? service().persona.read(name, file) : service().persona.catalog().find(skill => skill.name === name);
  if (!result) throw new StudioError("NOT_FOUND", "技能不存在。", 404);
  return c.json(result);
});
studio.put("/assistant/skills/:name", async c => {
  const input = z.object({ path: z.string().min(1).max(300), content: z.string().max(1024 * 1024), expectedHash: z.string().length(64).nullable() }).strict().parse(await c.req.json());
  return c.json(service().persona.write(c.req.param("name"), input.path, input.content, input.expectedHash));
});
studio.post("/assistant/skills", async c => {
  const input = z.object({ name: z.string().min(1).max(63), description: z.string().min(1).max(1000), content: z.string().max(60000).optional() }).strict().parse(await c.req.json());
  return c.json(service().persona.create(input.name, input.description, input.content), 201);
});
studio.post("/assistant/conversations", async c => {
  const input = z.object({ name: z.string().optional(), path: z.string().optional() }).strict().parse(await c.req.json());
  return c.json(service().createSkillMaintenance(input.name, input.path), 201);
});
studio.get("/assistant/conversations", c => c.json({ items: service().skillMaintenanceHistory() }));
studio.post("/model-settings/qwen-embedding", async c => c.json(await service().engine.control(() => service().settings.useQwenEmbedding())));
let searchDiagnosticAt = 0;
studio.post("/search/test", async c => {
  const input = z.object(searchFilters).strict().parse(await c.req.json());
  if (Date.now() - searchDiagnosticAt < 5000) throw new StudioError("SEARCH_RATE_LIMITED", "请稍等几秒后再测试。", 429);
  searchDiagnosticAt = Date.now();
  return c.json(await searchWeb(input, await service().settings.snapshot(), c.req.raw.signal));
});
studio.get("/capabilities", async c => {
  const current = service(), runtime = await current.getRuntime();
  const chat = studioRepository().conversation("research", "capability-discovery");
  const discovered = await runtime.inspect(chat);
  const { builtinWeKnoraState } = await import("../lib/weknora-runtime");
  const engine = builtinWeKnoraState();
  return c.json({ tools: discovered.tools, skills: discovered.skills.map(skill => ({ name: skill.name, description: skill.description })), providers: await current.settings.public(),
    knowledge: { status: engine.status, semanticAvailable: engine.semanticAvailable }, dependencies: await dependencyHealth(), listening: "not_verified", checkedAt: new Date().toISOString() });
});
studio.patch("/model-settings", async c => {
  const input = await c.req.json();
  return c.json(input?.embedding ? await service().engine.control(() => service().settings.save(input)) : await service().settings.save(input));
});
studio.get("/knowledge/engine", async c => c.json(await service().engine.status()));
studio.put("/knowledge/engine", async c => c.json(await service().engine.save(await c.req.json())));
studio.post("/knowledge/engine/start", async c => c.json(await service().engine.start(Number(new URL(c.req.url).port || process.env.PORT || 8794)), 202));
studio.post("/knowledge/engine/stop", async c => c.json(await service().engine.stop()));
studio.post("/knowledge/engine/sync", async c => {
  const input = z.object({ idempotencyKey: z.string().min(1).max(200) }).strict().parse(await c.req.json());
  return c.json(service().engine.sync(input.idempotencyKey), 202);
});
studio.get("/projects", c => { const repo=studioRepository(), page=repo.list("project", paging(new URL(c.req.url))); return c.json({...page,items:page.items.map(project=>({...project,qualityScore:scoreForProject(repo,project),series:projectSeries(repo,project.id)}))}); });
studio.post("/projects", async c => {
  const body = z.object({ title: z.string().min(1).max(300), channel: z.literal("article").default("article"), topicId: z.string().optional(), idempotencyKey: z.string().min(1).max(150), intent: z.string().optional(), generation: generationSchema.optional() }).strict().parse(await c.req.json());
  const result = service().createProject(body.title, body.channel, body.idempotencyKey, body.topicId);
  if (body.generation) service().requestGeneration(result.project.id, body.generation, result.project.revision, `${body.idempotencyKey}:generation`);
  else if (body.intent) service().accept(result.conversation, body.intent, `${body.idempotencyKey}:intent`, [], "user", body.topicId ? "goal" : "chat");
  return c.json(result, 201);
});
studio.post("/projects/start", async c => {
  const input = z.object({ text: z.string().trim().min(1).max(32000), idempotencyKey: z.string().min(1).max(150), topicId: z.string().min(1).optional(), generation: generationSchema.optional() }).strict().parse(await c.req.json());
  return c.json(service().startProject(input.text, input.idempotencyKey, input.topicId, input.generation), 201);
});
studio.get("/projects/:id", c => { const project = studioRepository().get("project", c.req.param("id")); if (!project || studioRepository().isDeleted("project", project.id)) return c.json({ error: "文章不存在。" }, 404); return c.json({ project, series:projectSeries(studioRepository(),project.id), qualityScore:scoreForProject(studioRepository(),project), generationSelection: studioRepository().list<{ selection: unknown }>("generation_request", { equals: { projectId: project.id }, limit: 1 }).items[0]?.data.selection, conversation: conversation("project", project.id), sections: ["creative_brief", "visual_spec", "video_script", "scene"].map(kind => ({ kind, value: studioRepository().get(kind, project.id) })) }); });
studio.post('/projects/:id/voices/recover-existing', async c => {
  const input = z.object({ sceneIds: z.array(z.string().min(1).max(200)).min(1).max(20) }).strict().parse(await c.req.json());
  return c.json(await service().recoverExistingVoices(c.req.param('id'), input.sceneIds), 202);
});
studio.get('/projects/:id/video/prepare', async c => c.json(await service().prepareVideo(c.req.param('id'),z.enum(['portrait','landscape']).parse(c.req.query('orientation')??'portrait'))));
studio.put('/projects/:id/video/scene', async c => {
  const common={orientation:z.enum(['portrait','landscape']),expectedRevision:z.number().int().nonnegative(),expectedContentRevision:z.number().int().positive(),idempotencyKey:z.string().min(1).max(200)};
  const input=z.union([
    z.object({...common,renderer:z.literal('storyboard'),storyboard:storyboardSchema}).strict(),
    z.object({...common,renderer:z.literal('manimgl').optional(),sceneCode:z.string().min(100).max(120000)}).strict(),
  ]).parse(await c.req.json());
  return c.json(await service().saveVideoScene(c.req.param('id'),input.orientation,input.renderer==='storyboard'?{renderer:input.renderer,storyboard:input.storyboard}:input.sceneCode,input.expectedRevision,input.expectedContentRevision,input.idempotencyKey));
});
studio.post('/projects/:id/video/render', async c => {
  const input=z.object({orientation:z.enum(['portrait','landscape']),expectedRevision:z.number().int().positive(),sectionRevision:z.number().int().positive(),idempotencyKey:z.string().min(1).max(200)}).strict().parse(await c.req.json());
  return c.json(await service().renderCurrentVideo(c.req.param('id'),input.orientation,input.expectedRevision,input.sectionRevision,input.idempotencyKey),202);
});
studio.delete("/projects/:id", async c => { const input = z.object({ expectedRevision: z.number().int().positive() }).parse(await c.req.json()); return c.json(await service().deleteProject(c.req.param("id"), input.expectedRevision)); });
for (const [path, kind] of [["topics", "topic"], ["source-feeds", "source_feed"], ["documents", "document"]] as const) {
  studio.delete(`/${path}/:id`, async c => {
    const input = z.object({ expectedRevision: z.number().int().positive() }).strict().parse(await c.req.json());
    return c.json(await service().deleteRecord(kind, c.req.param("id"), input.expectedRevision));
  });
}
studio.patch("/projects/:id", async c => {
  const input = z.object({ title: z.string().min(1), shortTitle: z.string().max(100).optional(), shortBody: shortBodySchema.optional(), summary: summarySchema.optional(), topics: topicsSchema.optional(), body: z.string(), expectedRevision: z.number().int().positive() }).parse(await c.req.json());
  const old = studioRepository().get<StudioProject>("project", c.req.param("id")); if (!old) return c.json({ error: "文章不存在。" }, 404);
  return c.json(service().saveArticle(old.id, input.title, input.body, input.expectedRevision, "user", input.shortTitle, input.topics, input.shortBody, input.summary));
});
studio.get("/editorial/status",c=>c.json({version:EDITORIAL_VERSION,legacyCompatible:false}));
studio.get("/editorial/voice",c=>c.json(studioRepository().get("editorial_voice","author")??null));
studio.put("/editorial/voice",async c=>{const args=z.object({value:voiceProfileSchema,expectedRevision:z.number().int().nonnegative()}).strict().parse(await c.req.json());return c.json(service().saveEditorialVoice(args.value,args.expectedRevision));});
studio.get("/projects/:id/feedback",c=>c.json(service().editorialFeedback(c.req.param("id"))));
studio.post("/projects/:id/feedback",async c=>{const args=z.object({value:feedbackSchema,idempotencyKey:z.string().min(1).max(200)}).strict().parse(await c.req.json());return c.json(service().saveEditorialFeedback(c.req.param("id"),args.value,args.idempotencyKey));});
studio.get("/projects/:id/composition", c => c.json(service().composition(c.req.param("id"))));
studio.post('/projects/:id/reuse-image',async c=>{
  const input=z.object({assetId:z.string().min(1).max(200),expectedRevision:z.number().int().positive(),reason:z.string().trim().min(10).max(2000),idempotencyKey:z.string().min(1).max(200)}).strict().parse(await c.req.json());
  return c.json(await service().reuseProjectImage(c.req.param('id'),input.assetId,input.expectedRevision,input.reason,input.idempotencyKey));
});
studio.post("/projects/:id/restore-title-images", async c => {
  const input=z.object({expectedRevision:z.number().int().positive()}).strict().parse(await c.req.json()),repo=studioRepository(),id=c.req.param("id");
  const project=repo.get<StudioProject>("project",id),previous=project && repo.version<StudioProject>("project",id,project.revision-1),layout=repo.get<any>("composition",id);
  if(!project||project.revision!==input.expectedRevision||!previous||!layout||!layout.data.stale||layout.data.contentRevision!==previous.revision)throw new StudioError("VERSION_CONFLICT","作品或图片状态已变化，请刷新后重试。",409);
  const comparable=(value:StudioProject)=>({body:value.body,shortBody:value.shortBody??"",summary:value.summary??"",topics:value.topics??[],channel:value.channel,evidenceHash:value.evidenceHash??""});
  const titleChanged=project.data.title!==previous.data.title||(project.data.shortTitle??"")!==(previous.data.shortTitle??"");
  if(!titleChanged||JSON.stringify(comparable(project.data))!==JSON.stringify(comparable(previous.data)))throw new StudioError("RESTORE_NOT_TITLE_ONLY","上次修改不只是标题，不能自动恢复图片。",422);
  if(repo.executionStatus("project",id)!=="idle")throw new StudioError("SESSION_BUSY","作品仍有任务运行，请完成后恢复图片。",409);
  const value=layout.data.value,ids=[...(value.richArticle??[]).map((x:{assetId:string})=>x.assetId),...(value.cards??[]),value.coverPortrait,value.coverLandscape,value.coverToutiao,value.coverToutiaoList].filter((x:unknown):x is string=>typeof x==="string");
  const assets=await Promise.all([...new Set<string>(ids)].map(assetId=>service().artifacts.inspect(assetId)));
  return c.json(repo.transaction(()=>{
    const current=repo.get<StudioProject>("project",id),currentLayout=repo.get<any>("composition",id);
    if(current?.revision!==project.revision||currentLayout?.revision!==layout.revision||repo.executionStatus("project",id)!=="idle")throw new StudioError("VERSION_CONFLICT","作品或图片状态已变化，请刷新后重试。",409);
    for(const asset of assets){const now=repo.get<any>("asset",asset.id);if(!now||now.revision!==asset.revision||now.data.ownerType!=="project"||now.data.ownerId!==id||now.data.sourceRevision!==previous.revision||!now.data.stale||now.data.reason!=="content updated"||!String(now.data.mime).startsWith("image/"))throw new StudioError("RESTORE_ASSET_CONFLICT","素材已变化，不能自动恢复。",409);repo.put("asset",now.id,{...now.data,sourceRevision:project.revision,stale:false,reason:undefined,invalidatedBy:undefined,...(now.data.role==="cover"?{titleNeedsReview:true}:{})},now.revision);}
    const restored=service().saveComposition(id,value,currentLayout.revision,project.revision,`restore-title-images:${project.revision}:${layout.revision}`);
    return {restored:assets.length,layout:restored,coverTitleNeedsReview:true};
  }));
});
studio.post("/projects/:id/draft", async c => {
  const input = z.object({ expectedRevision: z.number().int().positive(), idempotencyKey: z.string().min(1).max(200) }).strict().parse(await c.req.json());
  return c.json(await service().saveDraft(c.req.param("id"), input.expectedRevision, input.idempotencyKey));
});
studio.put("/projects/:id/composition", async c => {
  const input = z.object({ value: compositionSchema, expectedRevision: z.number().int().nonnegative(), expectedContentRevision: z.number().int().positive(), idempotencyKey: z.string().min(1).max(200) }).strict().parse(await c.req.json());
  return c.json(service().saveComposition(c.req.param("id"), input.value, input.expectedRevision, input.expectedContentRevision, input.idempotencyKey));
});
studio.post("/projects/:id/generate", async c => {
  const input = z.object({ selection: generationSchema, expectedRevision: z.number().int().positive(), idempotencyKey: z.string().min(1).max(150) }).strict().parse(await c.req.json());
  return c.json(service().requestGeneration(c.req.param("id"), input.selection, input.expectedRevision, input.idempotencyKey), 202);
});
studio.get("/projects/:id/reviews", c => {
  const chat = conversation("project", c.req.param("id"));
  const project = studioRepository().get<StudioProject>("project", chat.ownerId)!;
  const page = studioRepository().list("quality_report", { ...paging(new URL(c.req.url)), equals: { writerSessionId: chat.sessionId } });
  return c.json({ ...page, items: page.items.map(report => ({ ...report, data:{...report.data,feedback:reviewFeedback(report.id,report.data)}, current: report.data.editorialVersion===EDITORIAL_VERSION && report.data.editorialCardHash===digest(studioRepository().get("creative_brief",project.id)?.data??null) && !report.data.stale && report.data.contentHash === project.data.contentHash && report.data.evidenceHash === (project.data.evidenceHash ?? digest([])) && (report.data.contentRevision === project.revision || project.data.reviewId === report.id) })) });
});
studio.get("/projects/:id/deliveries", c => {
  const chat = conversation("project", c.req.param("id"));
  return c.json(studioRepository().list("delivery", { ...paging(new URL(c.req.url)), equals: { projectId: chat.ownerId } }));
});
studio.get("/projects/:id/video-inspections", async c => {
  const chat = conversation("project", c.req.param("id"));
  const page = studioRepository().list("job", { ...paging(new URL(c.req.url)), equals: { ownerId: chat.ownerId, kind: "video_render" }, status: "succeeded" });
  const items = await Promise.all(page.items.map(async job => {
    try { return { jobId: job.id, summary: await videoInspection(studioRepository(), service().artifacts, chat.ownerId, chat.sessionId, (job.data.input as { operationId: string }).operationId) }; }
    catch (error) { return { jobId: job.id, error: error instanceof StudioError ? error.message : "视频输出完整性检查失败。", code: error instanceof StudioError ? error.code : "VIDEO_CHECK_FAILED" }; }
  }));
  return c.json({ ...page, items });
});
studio.get("/projects/:id/evidence", c => {
  const project = studioRepository().get<StudioProject>("project", c.req.param("id"));
  if (!project) return c.json({ error: "作品不存在。" }, 404);
  return c.json({ bundle: service().evidenceBundle(project.data) ?? null });
});
studio.get("/projects/:id/assets", c => c.json(studioRepository().projectAssets(c.req.param("id"), { ...paging(new URL(c.req.url)), view: z.enum(["images", "video", "files"]).optional().parse(c.req.query("view")), category: z.enum(categoryKeys).optional().parse(c.req.query("category")), collection: z.enum(["article", "video"]).optional().parse(c.req.query("collection")), scope: z.enum(["current", "history"]).optional().parse(c.req.query("scope")), revision: c.req.query("revision") !== undefined ? z.coerce.number().int().nonnegative().parse(c.req.query("revision")) : undefined })));
studio.get("/projects/:id/assets/export", async c => {
  const id = c.req.param("id"), { bytes, filename } = await exportProjectAssets(studioRepository(), service().artifacts, id, z.enum(["article", "video"]).optional().parse(c.req.query("collection")));
  return new Response(new Uint8Array(bytes), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="assets.zip"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`, "content-length": String(bytes.byteLength), "x-content-type-options": "nosniff" } });
});
studio.get("/research", c => {
  const repo = studioRepository(), page = repo.list("research", paging(new URL(c.req.url)));
  return c.json({ ...page, items: page.items.map(item => ({ ...item, executionStatus: repo.executionStatus("research", item.id) })) });
});
studio.get("/research-history", c => c.json(studioRepository().researchHistory({ ...paging(new URL(c.req.url)), pinnedId: c.req.query("pinnedId") })));
studio.get("/research-schedules", c => { service().scheduler.ensureDefault(); return c.json(studioRepository().list("research_schedule", paging(new URL(c.req.url)))); });
studio.post("/research-schedules/:id/run", async c => { const input = z.object({ idempotencyKey: z.string().min(1) }).parse(await c.req.json()); return c.json(service().scheduler.runNow(c.req.param("id"), input.idempotencyKey), 202); });
studio.put("/research-schedules/:id", async c => {
  const input = z.object({ value: researchScheduleSchema, expectedRevision: z.number().int().nonnegative() }).parse(await c.req.json());
  return c.json(service().scheduler.save(c.req.param("id"), input.value, input.expectedRevision));
});
studio.post("/research", async c => {
  const input = z.object({ question: researchQuestionSchema, idempotencyKey: z.string().min(1), budget: researchBudgetSchema.optional() }).parse(await c.req.json());
  const result = service().createResearch(input.question, input.idempotencyKey, input.budget ?? researchBudget);
  service().accept(result.conversation, `研究并探索这个问题：${input.question}`, `${input.idempotencyKey}:intent`, [], "user", "goal", false, { kind: "research", version: 1, instructions: "先加载研究技能；复用知识库，主动寻找反证，输出有价值的简报与证据包，通过门槛才提交选题。不要生成文章，不凑数量。" });
  return c.json(result, 202);
});
studio.post("/research/runs/:id/reopen", async c => {
  const input = z.object({ idempotencyKey: z.string().min(1).max(180) }).strict().parse(await c.req.json());
  return c.json(service().reopenResearchRound(c.req.param("id"), input.idempotencyKey), 202);
});
studio.get("/topics", c => { const url = new URL(c.req.url); return c.json(studioRepository().topics({ ...paging(url), researchRunId: url.searchParams.get("researchRunId") ?? undefined, lens: url.searchParams.get("lens") ?? undefined, subject: url.searchParams.get("subject") ?? undefined })); });
studio.get("/topics/:id/location", c => c.json(studioRepository().topicLocation(c.req.param("id"))));
studio.get("/topics/:id/details", c => c.json(service().topicDetails(c.req.param("id"))));
studio.get("/topics/:id", c => { const topic = studioRepository().get("topic", c.req.param("id")); return topic ? c.json(topic) : c.json({ error: "选题不存在。" }, 404); });
studio.get("/topics/:id/research-records", c => {
  const repo = studioRepository(), topic = repo.get<{ researchRunId: string }>("topic", c.req.param("id"));
  if (!topic) return c.json({ items: [] });
  const links = []; let offset = 0;
  while (true) { const page = repo.list<{ researchRunId: string }>("topic_research", { equals: { topicId: topic.id }, limit: 100, offset }); links.push(...page.items); offset += page.items.length; if (offset >= page.total || !page.items.length) break; }
  const ids = [...new Set([topic.data.researchRunId, ...links.map(link => link.data.researchRunId)])];
  return c.json({ items: ids.map(id => ({ run: repo.get("research", id), conversation: conversation("research", id) })) });
});
studio.get("/activities", c => {
  const query = paging(new URL(c.req.url)); const repo = studioRepository();
  const type = new URL(c.req.url).searchParams.get("type");
  const page = repo.activities({ ...query, type: type ?? undefined, category: c.req.query("category") });
  return c.json({ ...page, items: page.items.map(item => {
    const chat = repo.conversation(item.type, item.id);
    return { ...item, category: activityCategory(item.type, item.id), executionStatus: repo.executionStatus(item.type, item.id), workStatus: activityStatus(item.type,item.id), latest: repo.latestMessage(chat.id), href: activityHref(item.type, item.id), result: activityResult(item.type, item.id) };
  }) });
});
studio.get("/work-status/:type/:id", c => {
  const type=z.enum(["project","research"]).parse(c.req.param("type"));
  return c.json({ status: workStatus(studioRepository(), type, c.req.param("id")) });
});
studio.get("/tasks", c => {
  const repo = studioRepository();
  const page = repo.runningTasks(paging(new URL(c.req.url)));
  return c.json({ ...page, items: page.items.map(task => {
    const chat = repo.conversation(task.ownerType, task.ownerId), record = repo.get(task.ownerType, task.ownerId);
    return { ...task, category: activityCategory(task.ownerType, task.ownerId), title: String(record?.data.title ?? "执行任务"), latest: repo.latestMessage(chat.id), href: activityHref(task.ownerType, task.ownerId) };
  }) });
});
studio.get('/projects/:id/chat-sessions', c => {
  const active=conversation('project',c.req.param('id'));
  const repo=studioRepository();
  return c.json({activeId:active.id,items:repo.conversations('project',active.ownerId).map(chat=>({...chat,title:conversationTitle(repo,chat)}))});
});
studio.post('/projects/:id/chat-sessions', async c => {
  const input=z.object({archiveCurrent:z.boolean().default(false),conversationId:z.string().optional(),idempotencyKey:z.string().min(1).max(200).optional()}).strict().parse(await c.req.json());
  return c.json(await service().newProjectConversation(c.req.param('id'),input.archiveCurrent,input.conversationId,input.idempotencyKey),201);
});
studio.post('/projects/:id/chat-sessions/:chatId/select', c => {conversation('project',c.req.param('id'));return c.json(studioRepository().selectConversation('project',c.req.param('id'),c.req.param('chatId')));});
for (const [path, type] of [["/projects/:id/conversations", "project"], ["/research/runs/:id/conversation", "research"]] as const) {
  const selected = (c: { req: { param: (key: string) => string; query: (key:string)=>string|undefined } }) => {
    const active=conversation(type,c.req.param('id')), id=c.req.query('conversationId');
    if(!id)return active;
    const chat=studioRepository().conversationById(id);
    if(!chat||chat.ownerType!==type||chat.ownerId!==active.ownerId)throw new StudioError('FORBIDDEN','对话不属于当前作品或研究。',403);
    return chat;
  };
  const writable=(c:Parameters<typeof selected>[0])=>{const chat=selected(c);if(studioRepository().get('conversation_archive',chat.id))throw new StudioError('SESSION_ARCHIVED','已归档的对话只能查看。');return chat;};
  studio.get(path, c => {
    const chat = selected(c), repo = studioRepository(), params = new URL(c.req.url).searchParams;
    if (!params.has('after')) {
      const before = params.has('before') ? z.coerce.number().int().nonnegative().parse(params.get('before')) : undefined;
      const page = repo.history(chat.id, before);
      return c.json({ conversation: chat, ...page, events: page.events.map(event => chatEvent(event, repo)).filter(event => event.kind !== 'chat.cursor') });
    }
    const after = z.coerce.number().int().nonnegative().parse(params.get('after')), events = repo.events(chat.id, after);
    return c.json({ conversation: chat, events: events.map(event => chatEvent(event, repo)), cursor: events.at(-1)?.seq ?? after, latestCursor: repo.cursor(chat.id) });
  });
  studio.post(`${path}/messages`, async c => { const input = z.object({ text: z.string().min(1).max(32000), idempotencyKey: z.string().min(1), attachments: z.array(z.object({ type: z.enum(["image", "file"]), attachmentId: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(4).default([]) }).strict().parse(await c.req.json()); const chat = selected(c); const content = await service().messageAttachments(chat, input.attachments); const intent = service().accept(chat, input.text, input.idempotencyKey, content); return c.json({ accepted: true, intentId: intent.id }, 202); });
  studio.post(`${path}/attachments`, async c => {
    const input = z.object({ type: z.enum(["image", "file"]), data: z.string().min(1).max(4 * Math.ceil(8 * 1024 * 1024 / 3)), name: z.string().max(200).optional(), mediaType: z.string().optional() }).strict().parse(await c.req.json());
    return c.json(await service().uploadAttachment(writable(c), input), 201);
  });
  studio.get(`${path}/attachments/:kind/:attachmentId`, async c => {
    const kind = z.enum(["image", "file"]).parse(c.req.param("kind")), id = z.string().regex(/^[a-f0-9]{64}$/).parse(c.req.param("attachmentId"));
    const value = await service().readAttachment(selected(c), kind, id);
    return new Response(new Uint8Array(value.bytes), { headers: { "content-type": value.mime, "content-disposition": `${kind === "image" ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(value.name)}`, "x-content-type-options": "nosniff" } });
  });
  studio.post(`${path}/cancel`, async c => { await service().cancelConversation(writable(c)); return c.json({ cancelled: true }); });
  studio.post(`${path}/compact`, async c => {const chat=writable(c);return c.json({ result: await (await service().getRuntime()).compact(chat) });});
  studio.post(`${path}/answers`, async c => { const input = z.object({ callId: z.string(), answers: z.array(z.object({ id: z.string(), selected: z.array(z.string()), custom: z.string().optional() })) }).parse(await c.req.json());const chat=writable(c); await (await service().getRuntime()).answer(chat, input.callId, { answers: input.answers }); return c.json({ accepted: true }); });
  studio.get(`${path}/capabilities`, async c => {
    const chat = selected(c), current = service();
    const value = await current.conversationView(chat);
    const sourceTask = current.repo.get("source_recognition", chat.ownerId) ? { active: [...current.repo.scan<import("../lib/studio/repository").StudioJob>("job", { ownerId: chat.ownerId, kind: "source_recognition" })].some(job => ["queued", "running", "waiting", "cancelling"].includes(job.data.state)) } : undefined;
    return c.json({ ...value, sourceTask });
  });
  studio.get(`${path}/context`, async c => c.json(await service().conversationContext(selected(c))));
  studio.get(`${path}/events`, c => {
    const chat = selected(c);
    const cursor = Number(c.req.header("last-event-id") ?? new URL(c.req.url).searchParams.get("after")) || 0;
    const stream = conversationEvents(studioRepository(), chat.id, cursor, c.req.raw.signal, 1000, true);
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no" } });
  });
}
studio.get("/source-feeds", c => {
  const repo = studioRepository(), query = paging(new URL(c.req.url)), pinnedId = c.req.query("sourceId");
  const page = repo.list<SourceFeed>("source_feed", query);
  const pinned = pinnedId && !repo.isDeleted("source_feed", pinnedId) ? repo.get<SourceFeed>("source_feed", pinnedId) : undefined;
  const present = (item: typeof page.items[number]) => {
    const rule = item.data.smartRuleId ? repo.get<import("../lib/studio/source-recognition").SmartRule>("source_rule", item.data.smartRuleId) : undefined;
    return { ...item, ...(item.id==='aihot'?{connection:repo.get('source_connection','aihot')?.data}:{}), enablement: sourceEnablement(repo, item.id, item.data), crawlPolicy: effectiveSourcePolicy(item.id, item.data), smartRule: rule ? { id: rule.id, revision: rule.revision, rationale: rule.data.input.rationale, paths: rule.data.input.paths, checkedAt: rule.data.trial?.checkedAt, samples: rule.data.trial?.positives.map(doc => ({ url: doc.url, title: doc.title })) } : undefined,
      recognition: repo.list("source_recognition", { equals: { sourceId: item.id }, limit: 1 }).items[0] };
  };
  return c.json({ ...page, items: page.items.map(present), ...(pinned ? { pinned: present(pinned) } : {}) });
});
studio.get("/source-recognition", c => {
  const repo = studioRepository(), query = paging(new URL(c.req.url));
  const counts = repo.db.prepare("SELECT status, count(*) n FROM studio_records WHERE kind='job' AND json_extract(data,'$.kind')='source_recognition' GROUP BY status").all();
  return c.json({ ...repo.list("source_recognition", { ...query, limit: 100 }), counts });
});
studio.post("/source-recognition", async c => {
  const input = z.object({ idempotencyKey: z.string().min(1).max(200), ids: z.array(z.string().min(1)).min(1).max(500).optional() }).strict().parse(await c.req.json());
  const current = service(); seedCatalog(current.repo);
  return c.json(current.recognizeSources(input.ids ?? [...current.repo.scan("source_feed")].map(item => item.id), input.idempotencyKey), 202);
});
studio.post("/source-recognition/cancel", c => {
  const current = service(); let cancelled = 0;
  for (const job of current.repo.scan<import("../lib/studio/repository").StudioJob>("job", { kind: "source_recognition" })) if (["queued", "running", "waiting"].includes(job.data.state)) { current.cancelJob(job.id); cancelled++; }
  return c.json({ cancelled });
});
studio.post("/source-feeds", async c => c.json(addSource(studioRepository(), await c.req.json()), 201));
studio.post('/source-feeds/aihot/check', async c => c.json(await verifyAIHotConnection(studioRepository(),AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(70000)]))));
studio.get("/collection", c => { const current = service(); return c.json({ settings: current.collection.settings(), jobs: current.repo.list("job", { equals: { kind: "source_collection" }, limit: 10 }).items }); });
studio.get("/hotspots/history", c => {
  const current = service(), page = current.repo.list("hotspot_run", { ...paging(new URL(c.req.url)), limit: 20 });
  return c.json({ ...page, items: page.items.map(record => {
    const detail = current.hotspots.detail(record.id);
    return { ...record, research: detail.research, topicCount: detail.topics.length, articleCount: detail.articles.filter(article => article.data.useful).length, executionStatus: current.repo.executionStatus("research", record.id) };
  }) });
});
studio.get("/hotspots", c => {
  const current = service();
  const runs = current.repo.list("hotspot_run", { limit: 10 }).items;
  const pinned = c.req.query("runId");
  if (pinned && !runs.some(run => run.id === pinned)) { const record = current.repo.get("hotspot_run", pinned); if (record) runs.unshift(record); }
  return c.json({ settings: current.hotspots.settings(), runs: runs.map(run => current.hotspots.detail(run.id)), contributions: current.repo.db.prepare("SELECT json_extract(data,'$.host') host,count(*) count FROM studio_records WHERE kind='hotspot_contribution' GROUP BY host ORDER BY count DESC,host LIMIT 30").all() });
});
studio.get("/hotspot-schedules", c => { service().hotspots.settings(); return c.json(studioRepository().list("hotspot_schedule", paging(new URL(c.req.url)))); });
studio.put("/hotspot-schedules/:id", async c => { const input = z.object({ value: hotspotSettingsSchema, expectedRevision: z.number().int().nonnegative() }).strict().parse(await c.req.json()); return c.json(service().hotspots.save(input.value, input.expectedRevision, Date.now(), c.req.param("id"))); });
studio.post("/hotspot-schedules/:id/run", async c => { const input = z.object({ idempotencyKey: z.string().min(1).max(200) }).strict().parse(await c.req.json()); return c.json(service().hotspots.run(input.idempotencyKey, Date.now(), c.req.param("id")), 202); });
studio.put("/hotspots", async c => { const input = z.object({ value: hotspotSettingsSchema, expectedRevision: z.number().int().nonnegative() }).strict().parse(await c.req.json()); return c.json(service().hotspots.save(input.value, input.expectedRevision)); });
studio.post("/hotspots/run", async c => { const input = z.object({ idempotencyKey: z.string().min(1).max(200) }).strict().parse(await c.req.json()); return c.json(service().hotspots.run(input.idempotencyKey), 202); });
studio.put("/collection", async c => {
  const input = z.object({ value: collectionSettingsSchema, expectedRevision: z.number().int().nonnegative() }).strict().parse(await c.req.json());
  return c.json(service().collection.save(input.value, input.expectedRevision));
});
studio.post("/collection/run", async c => {
  const input = z.object({ idempotencyKey: z.string().min(1).max(200) }).strict().parse(await c.req.json());
  seedCatalog(studioRepository()); return c.json(service().collection.run(input.idempotencyKey), 202);
});
studio.put("/source-feeds/:id", async c => c.json(editSource(studioRepository(), c.req.param("id"), await c.req.json())));
studio.get("/source-validation", c => c.json(studioRepository().list("job", { equals: { kind: "source_validation" }, limit: 1 })));
studio.post("/source-validation", async c => {
  const input = z.object({ idempotencyKey: z.string().min(1).max(200), ids: z.array(z.string().min(1)).min(1).max(100).optional() }).strict().parse(await c.req.json());
  const current = service();
  seedCatalog(current.repo);
  const active = current.repo.list<import("../lib/studio/repository").StudioJob>("job", { equals: { kind: "source_validation" }, limit: 100 }).items.find(job => ["queued", "running", "waiting", "cancelling"].includes(job.data.state));
  if (active) return c.json(active, 202);
  const ids = input.ids ?? [...current.repo.scan("source_feed")].map(feed => feed.id);
  return c.json(current.jobs.submit({ kind: "source_validation", ownerType: "research", ownerId: "source-maintenance", input: { ids }, config: { publicOnly: true } }, input.idempotencyKey), 202);
});
studio.post("/source-feeds/initialize", c => { seedCatalog(studioRepository()); return c.json({ initialized: true }); });
studio.post("/source-feeds/:id/verify", async c => { const input = z.object({ sampleUrl: z.string().url() }).parse(await c.req.json()); return c.json(await service().verifySource(c.req.param("id"), input.sampleUrl)); });
studio.post("/source-feeds/:id/discover", async c => c.json(await service().discoverSource(c.req.param("id"))));
studio.patch("/source-feeds/:id", async c => c.json(setSourceEnabled(studioRepository(), c.req.param("id"), await c.req.json())));
studio.get("/documents", c => c.json(studioRepository().list("document", paging(new URL(c.req.url)))));
studio.get("/knowledge/search", async c => {
  const query = z.string().trim().min(1).max(4000).parse(c.req.query("q"));
  return c.json(await service().knowledge.search(query, 20, c.req.raw.signal));
});
studio.get("/knowledge/entries", c => { const { offset, limit } = paging(new URL(c.req.url)); return c.json(knowledgeEntries(studioRepository(), (c.req.query("q") ?? "").slice(0, 200), offset ?? 0, Math.max(1, limit ?? 30))); });
studio.get("/knowledge/entries/:id", c => c.json(knowledgeEntry(studioRepository(), c.req.param("id"))));
studio.get("/knowledge/wiki/graph", c => c.json(knowledgeWikiGraph(studioRepository(), (c.req.query("q") ?? "").slice(0, 200), (c.req.query("focus") ?? "").slice(0, 200))));
studio.get("/knowledge/graph", async c => c.json(await new StudioGraph(studioRepository()).inspect((c.req.query("q") ?? "").slice(0, 4000), c.req.raw.signal)));
studio.post("/knowledge/entities/research", async c => {
  const input = z.object({ name: z.string().trim().min(1).max(200), idempotencyKey: z.string().min(1).max(180) }).strict().parse(await c.req.json());
  return c.json(service().researchEntity(input.name, input.idempotencyKey), 202);
});
studio.get("/knowledge/legacy-graph", async c => c.json(await new StudioGraph(studioRepository()).inspectLegacy((c.req.query("q") ?? "").slice(0, 4000), c.req.raw.signal)));
studio.get("/knowledge/claims", c => c.json(studioRepository().claims({ ...paging(new URL(c.req.url)), kind: c.req.query("kind") ? z.enum(["claim", "event"]).parse(c.req.query("kind")) : undefined, entityId: c.req.query("entityId") })));
studio.get("/documents/:id", c => { const repo = studioRepository(), doc = repo.get<{ latest: number }>("document", c.req.param("id")); if (!doc) return c.json({ error: "资料不存在。" }, 404); const version = new URL(c.req.url).searchParams.get("version") ?? doc.data.latest, original = repo.get("document_version", `${doc.id}:${version}`); if (!original) return c.json({ error: "原文版本不存在。" }, 404); return c.json({ ...original, classification: repo.get("document_classification", `${doc.id}:${version}`)?.data }); });
studio.get("/jobs", c => c.json(studioRepository().list("job", paging(new URL(c.req.url)))));
studio.get("/storage", c => c.json(storageDiagnostics(studioRepository())));
for(const type of ['project','research'] as const){
 studio.get(`/stage-artifacts/${type}/:ownerId`,c=>c.json(service().stages.list(type,c.req.param('ownerId'),paging(new URL(c.req.url)).offset)));
 studio.get(`/stage-artifacts/${type}/:ownerId/diff`,c=>c.json(service().stages.diff(z.string().min(1).parse(c.req.query('from')),z.string().min(1).parse(c.req.query('to')),type,c.req.param('ownerId'))));
 studio.get(`/stage-artifacts/${type}/:ownerId/diagnostics`,c=>c.json(executionDiagnostics(studioRepository(),type,c.req.param('ownerId'))));
 studio.get(`/stage-artifacts/${type}/:ownerId/:id`,async c=>c.json(await service().stages.read(c.req.param('id'),type,c.req.param('ownerId'),Math.max(0,Number(c.req.query('offset'))||0),100,undefined,Math.max(0,Number(c.req.query('characterOffset'))||0))));
}
studio.get("/assets/:id", async c => { const record = studioRepository().get<{ ownerType: "project" | "research"; ownerId: string }>("asset", c.req.param("id")); if (record && studioRepository().isDeleted(record.data.ownerType, record.data.ownerId)) return c.json({ error: "素材所属作品已删除。" }, 404); const { asset, bytes } = await service().artifacts.read(c.req.param("id")); return new Response(new Uint8Array(bytes), { headers: { "content-type": asset.data.mime, "content-disposition": `inline; filename="${asset.id}.${asset.data.relativePath.split(".").at(-1)}"`, "x-content-type-options": "nosniff" } }); });
studio.get("/jobs/:id", c => c.json(service().jobs.read(c.req.param("id"))));
studio.post("/jobs/:id/cancel", c => c.json(service().cancelJob(c.req.param("id"))));
studio.post("/jobs/:id/retry", async c => { const input = z.object({ idempotencyKey: z.string().min(1).max(200) }).parse(await c.req.json()); return c.json(service().jobs.retry(c.req.param("id"), input.idempotencyKey), 202); });
export async function mcpHandler(request: Request) { return handleStudioMcp(request, service()); }
