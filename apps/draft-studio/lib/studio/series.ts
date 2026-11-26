import { seriesContentContext } from './series-content-policy';
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { digest } from "./domain";
import { generationSchema, type GenerationSelection } from "./generation";
import { missingCompositionOutputs, type SavedComposition } from "./composition";
import { StudioError, StudioRepository } from "./repository";
import { nextDailyOccurrence, validTimeZone } from "./schedule-time";
import { workStatus, projectDeliveryBlocker } from "./work-status";
import { compactSeriesMemory, seriesLearningSchema, seriesLearningInstructions, validateSeriesLearning, materialSnapshots, seriesMemorySchema, type SeriesLearning, type SeriesMemory } from "./series-learning";
import { planningResearchTrail } from "./research-reading";

export const seriesSchema = z.object({
  title: z.string().trim().min(1).max(200), goal: z.string().trim().min(5).max(4000),
  audience: z.string().trim().max(1000).default(""), mode: z.enum(["outline", "ongoing"]),
  outlinePrompt: z.string().trim().max(4000).default(""),
  references: z.string().trim().max(6000).default(""), readerFeedback: z.string().trim().max(4000).default(""),
  outline: z.array(z.string().trim().min(1).max(1000)).max(200).default([]),
  generation: generationSchema, enabled: z.boolean(),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "请使用 HH:mm。"),
  timeZone: z.string().max(100).refine(validTimeZone, "请选择有效时区。"),
}).strict();
export type SeriesInput = z.infer<typeof seriesSchema>;
export type ContentSeries = SeriesInput & { currentIndex: number; nextAt: string; currentEpisodeId?: string; lastAt?: string; outlineStatus?: "draft" | "planning" | "review" | "approved" | "failed" };
export type SeriesPlan = { researchId: string; status: "planning" | "review" | "approved" | "failed"; feedback: string; proposedOutline?: string[]; outline: string[]; rationale: string; learning?: SeriesLearning; learningDraft?: boolean; materials?: ReturnType<typeof materialSnapshots>; researchTrail?: ReturnType<typeof planningResearchTrail>; failureReason?: string };
export type SeriesChapter = { sequence: number; chapter: string; status: string; projectId?: string; articleTitle?: string; failureReason?: string };
export const outlineChaptersSchema = z.array(z.string().trim().min(1).max(1000)).min(1).max(200).refine(chapters => new Set(chapters).size === chapters.length, "章节不能重复。");
export const seriesPlanPatchSchema = z.object({
  outline: outlineChaptersSchema.optional(), rationale: z.string().trim().min(5).max(12000).optional(),
  materials: seriesLearningSchema.shape.materials.max(8).optional(),
  episodes: seriesLearningSchema.shape.episodes.max(4).optional(),
  gaps: seriesLearningSchema.shape.gaps.optional(), finalize: z.boolean().default(false),
}).strict();
const seriesReaderInstructions = "系列面向目标读者的认知与阅读兴趣来组织。先结合 audience 和 goal 判断读者已经知道什么、尚不理解什么、在意什么，再从他们能辨认的具体问题、熟悉的场景或真实困惑切入，逐期增加必要的新认识。读者未填写时根据目标合理推断，并在规划依据中说明，不一律假设为零基础或泛泛的普通人。系列介绍、大纲名称、各期标题、摘要、正文和封面文案都不要用‘课程’二字作系列包装，也不要用‘第几课’‘课时’‘教学目标’‘学员’等授课口吻；内部仍按期次管理进度。大纲中的每一期要让读者看出‘这和我有什么关系、能解开什么疑问’，用准确、有吸引力且在其认知范围内的语言命名，不堆砌学科目录或术语。大纲模式的知识顺序可以系统化，表达自然带出前后关联和本期新增的认识；无大纲模式每篇独立解释，不作跨期承接；专业读者可以保留相应深度，新术语在首次需要时解释。吸引力来自具体问题、可信事实和理解后的收获，不制造焦虑，不夸大效果，不虚构读者处境，不机械套用‘对普通人来说’。已有大纲若带有授课措辞，本期对外标题和内容仍按此要求表达，已开始及已完成的章节记录保持不动，后续大纲调整经用户审核。";
export const seriesPlanningInstructions = "长大纲必须分批持久保存，避免一次生成所有期次的大参数导致模型超时。先 tool_contract_read series_plan_patch；首批提交完整 outline、rationale 和少量已精读 materials，之后每次只提交 2—4 期简明 episodes（按完整 chapter 名 upsert，prerequisites 必须逐字对应前面的完整章节名，不能用简称）。每次用返回的 revision 作为 expectedRevision；不重传已保存的 materials/episodes。每批保存后仍为 planning，不可审核；全部期次策划齐备后 series_plan_patch 只传 finalize=true、最新版本和新幂等键提交审核。project_read 可恢复已保存进度。单次保存 series_outline_save 仍兼容简短或旧版大纲，但长系列优先分批工具。proposedOutline 若存在是用户编辑的章节建议，须同步检查材料与依赖后保存供重新审核；不能忽略。保存大纲时提供 learning：materials 登记真实原文 evidence 摘录、用途与阅读定位；episodes 用完整 chapter 名对应每期核心问题、收获、前置章节、新概念、边界、材料 ID、贯穿例子、专业深度、图解职责和承接。临近期次精细策划，远期期次可渐进细化；gaps 如实列出待补资料。不得编造资料 ID 或引文。" + "当前任务仅研究并规划系列大纲，不能生成任何一期文章、图片或视频，不能创建选题或作品。先加载 draft-studio-research；project_read 的 seriesPlan 提供目标、读者、可选大纲要求、用户调整意见、原大纲和锁定章节。实际查阅可靠资料，设计循序渐进、每期范围适中且互不重复的大纲；保留已完成和正在进行的章节，只调整未来章节。使用 series_outline_save 保存完整章节列表与规划依据（说明资料来源、先后依赖和边界），expectedRevision 取 seriesPlan.revision。用户在本会话提出调整意见时，重新 project_read 读取最新大纲和版本，使用新的 idempotencyKey 调用同一工具覆盖大纲；待审核大纲可以直接修改，不需要先让用户处理旧版审核。已确认大纲也可修改未开始章节，保存后重新进入待审核，用户确认前不会开始新一期。保存后等待用户审核，绝不自行批准或启动系列。最后 research_finish 结束本轮规划。" + seriesReaderInstructions + seriesLearningInstructions;
export type SeriesEpisode = {
  seriesId: string; sequence: number; title: string; chapter: string; status: "running" | "failed" | "completed";
  projectId: string; generation: GenerationSelection; context: string; attempts: number;
  startedAt: string; completedAt?: string; failureReason?: string; deliveryId?: string; summary?: string; contentHash?: string; bodyHash?: string; contentText?: string; memory?: SeriesMemory;
};
export const seriesInstructions = "读取冻结的 planRevision、rationale、episodePlan、materials 和 readerFeedback。本期有策划则按其问题、前置和边界创作；缺少细化策划或资料时先精读补研，不把规划意图当作历史已讲内容。正文稳定后可 series_memory_save 登记实际讲到的概念、术语、案例、覆盖问题和遗留问题，quote 必须逐字来自当前正文；正文改变后重新登记，只有匹配交付正文的记忆会进入后续期次。" + "这是系列的一期独立研究与创作。系列上下文包含目标、读者、大纲和历史，不依赖前一会话。先用 project_read 读取 series；按需传 seriesQuery 检索全部历史，seriesOffset 翻页，seriesSequence 与 seriesCharacterOffset 读取某期已交付正文。按 series.mode 和 contentInstructions 区分两种模式。历史作品不是事实证据，事实须回查原文。大纲模式只完成本期章节，承接前置知识、不抢写后续；无大纲持续主题模式先检索历史再选择新问题，历史只用于内部去重，成品不提及、不引用其他期，各篇相互独立。相同事件只有出现新证据、新进展或新解释才再次写；无大纲模式直接解释新证据和进展，不在文章中对照旧期。先完成当前作品自己的研究简报与证据绑定，再创作所选内容，不另建作品或选题。最终通过现有 delivery_save 保存所选内容的完整交付，不能以聊天声称完成代替真实产物；进度由宿主核验推进。" + seriesReaderInstructions + seriesLearningInstructions;
const nextAt = (value: SeriesInput, now: number) => new Date(nextDailyOccurrence([value.time], value.timeZone, now)).toISOString();
const localDay = (at: number, zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

/** A series admits one ordinary creation task at a time. All reasoning and
 * media work remains in the existing Harness, job queue and delivery gates. */
export class StudioSeries {
  private holder = randomUUID();
  constructor(private repo: StudioRepository, private callbacks: {
    start: (text: string, key: string, generation: GenerationSelection, context: string) => { project: { id: string } };
    retry: (episode: SeriesEpisode, key: string) => unknown;
    plan: (context: string, key: string) => { researchId: string };
  }) {}
  get(id: string) {
    const value = this.repo.get<ContentSeries>("series", id);
    if (!value) throw new StudioError("NOT_FOUND", "系列不存在。", 404);
    return value;
  }
  save(id: string, raw: unknown, expectedRevision: number, now = Date.now()) {
    z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).parse(id);
    const input = seriesSchema.parse(raw);
    return this.repo.transaction(() => {
      const old = this.repo.get<ContentSeries>("series", id);
      const locked = (old?.data.currentIndex ?? 0) + (old?.data.currentEpisodeId ? 1 : 0);
      if (old && locked && input.mode !== old.data.mode) throw new StudioError("SERIES_OUTLINE_LOCKED", "已经开始的系列不能切换推进方式。", 422);
      const plan = this.repo.get<SeriesPlan>("series_plan", id);
      const changed = old && ["title", "goal", "audience", "mode", "outlinePrompt", "references", "readerFeedback"].some(field => ((old.data as any)[field] ?? "") !== ((input as any)[field] ?? ""));
      if (plan?.data.status === "planning" && changed) throw new StudioError("SERIES_PLANNING_BUSY", "正在研究大纲，请结束后再修改规划要求。", 409);
      const sameTiming = old?.data.enabled && input.enabled && old.data.time === input.time && old.data.timeZone === input.timeZone;
      const saved = this.repo.put<ContentSeries>("series", id, { ...input, outline: old?.data.outline ?? [], outlineStatus: input.mode === "outline" ? changed || !old ? "draft" : old.data.outlineStatus ?? "approved" : undefined, currentIndex: old?.data.currentIndex ?? 0, currentEpisodeId: old?.data.currentEpisodeId, lastAt: old?.data.lastAt, nextAt: sameTiming ? old.data.nextAt : nextAt(input, now) }, expectedRevision);
      if (input.mode === "outline" && (!old || changed)) return this.requestOutline(id, saved.revision, "", `settings:${saved.revision}`);
      return saved;
    });
  }
  plan(id: string) {
    this.get(id);
    const plan = this.repo.get<SeriesPlan>("series_plan", id);
    return plan?.data.learning ? { ...plan, data: { ...plan.data, materials: materialSnapshots(this.repo, plan.data.learning.materials) } } : plan;
  }
  chapters(id: string): SeriesChapter[] {
    const series = this.get(id).data;
    return series.outline.map((chapter, index) => {
      const sequence = index + 1, episode = this.repo.get<SeriesEpisode>("series_episode", `${id}:${sequence}`);
      const project = episode && !this.repo.isDeleted("project", episode.data.projectId) ? this.repo.get<{ title: string }>("project", episode.data.projectId) : undefined;
      const outcome = episode?.data.status === "running" && project ? workStatus(this.repo, "project", project.id) : undefined;
      return { sequence, chapter, status: outcome ? outcome.state : episode?.data.status ?? (index < series.currentIndex ? "completed" : "pending"), projectId: project?.id, articleTitle: project?.data.title, failureReason: episode?.data.failureReason || outcome?.reason };
    });
  }
  planningContext(researchId: string) {
    const link = this.repo.get<{ seriesId: string }>("series_planning", researchId);
    if (!link) return undefined;
    const series = this.get(link.data.seriesId), plan = this.plan(series.id);
    if (!plan || plan.data.researchId !== researchId) return undefined;
    return { ...this.context(series.id), outline: series.data.outline, outlinePrompt: series.data.outlinePrompt ?? "", locked: series.data.currentIndex + (series.data.currentEpisodeId ? 1 : 0), feedback: plan.data.feedback, proposedOutline: plan.data.proposedOutline, learning: plan.data.learning, revision: plan.revision, status: plan.data.status };
  }
  requestOutline(id: string, expectedRevision: number, feedback: string, key: string, proposedOutline?: string[]) {
    if (proposedOutline) proposedOutline = outlineChaptersSchema.parse(proposedOutline);
    return this.repo.transaction(() => this.repo.once(`series-plan:${id}`, key, digest({ expectedRevision, feedback, proposedOutline }), () => {
      const series = this.get(id), old = this.plan(id);
      if (series.revision !== expectedRevision) throw new StudioError("VERSION_CONFLICT", "系列已更新，请刷新。", 409);
      if (series.data.mode !== "outline") throw new StudioError("SERIES_MODE", "此系列未启用大纲。", 422);
      if (old && this.repo.executionStatus("research", old.data.researchId) !== "idle") throw new StudioError("SERIES_PLANNING_BUSY", "大纲研究仍在进行，请稍后再调整。", 409);
      if (proposedOutline) this.assertOutlineUnlocked(series.data, proposedOutline);
      const context = JSON.stringify({ ...this.context(id), outline: series.data.outline, outlinePrompt: series.data.outlinePrompt ?? "", feedback, proposedOutline, locked: series.data.currentIndex + (series.data.currentEpisodeId ? 1 : 0) });
      const { researchId } = this.callbacks.plan(context, `series-plan:${id}:${key}`);
      this.repo.put<SeriesPlan>("series_plan", id, { researchId, status: "planning", feedback, proposedOutline, outline: series.data.outline, rationale: old?.data.rationale ?? "", learning: old?.data.learning, learningDraft: old?.data.learningDraft }, old?.revision ?? 0);
      this.repo.put("series_planning", researchId, { seriesId: id }, 0);
      return this.repo.put<ContentSeries>("series", id, { ...series.data, outlineStatus: "planning" }, series.revision);
    }));
  }
  saveOutline(researchId: string, raw: unknown, rationale: string, expectedRevision: number, key: string, rawLearning?: unknown) {
    const outline = outlineChaptersSchema.parse(raw);
    return this.repo.transaction(() => this.repo.once(`series-outline:${researchId}`, key, digest({ outline, rationale, expectedRevision, rawLearning }), () => {
      const context = this.planningContext(researchId);
      if (!context) throw new StudioError("FORBIDDEN", "当前会话不属于此系列的大纲研究。", 403);
      const series = this.get(context.id), plan = this.plan(context.id)!;
      if (plan.revision !== expectedRevision) throw new StudioError("VERSION_CONFLICT", "大纲已更新，请重新读取。", 409);
      if (series.data.mode !== "outline" || series.data.outlineStatus !== plan.data.status || !["planning", "review", "approved", "failed"].includes(plan.data.status)) throw new StudioError("SERIES_REVIEW_REQUIRED", "系列规划状态已变化，请重新读取当前大纲；仅当前规划会话可修改，保存后须由用户审核。", 409);
      this.assertOutlineUnlocked(series.data, outline);
      const previous = plan.data.learning;
      const learning = rawLearning === undefined ? previous && { ...previous, episodes: previous.episodes.filter(e => outline.includes(e.chapter)) } : validateSeriesLearning(this.repo, outline, rawLearning);
      if (plan.data.learningDraft && outline.some(chapter => !learning?.episodes.some(e => e.chapter === chapter))) throw new StudioError("SERIES_PLAN_INCOMPLETE", "逐期策划尚未补齐，请先 series_plan_patch 保存剩余期次，再提交审核。", 422);
      if (learning) {
        validateSeriesLearning(this.repo, outline, learning);
        const locked = series.data.currentIndex + (series.data.currentEpisodeId ? 1 : 0);
        for (const chapter of series.data.outline.slice(0, locked)) {
          const existing = previous?.episodes.find(e => e.chapter === chapter);
          if (existing && digest(existing) !== digest(learning.episodes.find(e => e.chapter === chapter) ?? null)) throw new StudioError("SERIES_OUTLINE_LOCKED", "已开始章节的策划不能改动。", 422);
        }
      }
      this.repo.put<SeriesPlan>("series_plan", series.id, { ...plan.data, status: "review", outline, rationale, learning, learningDraft: undefined, materials: learning && materialSnapshots(this.repo, learning.materials), researchTrail: planningResearchTrail(this.repo, researchId), failureReason: undefined }, plan.revision);
      return this.repo.put<ContentSeries>("series", series.id, { ...series.data, outline, outlineStatus: "review" }, series.revision);
    }));
  }
  patchPlan(researchId: string, raw: unknown, expectedRevision: number, key: string) {
    const patch = seriesPlanPatchSchema.parse(raw);
    return this.repo.transaction(() => this.repo.once(`series-plan-patch:${researchId}`, key, digest({ patch, expectedRevision }), () => {
      const context = this.planningContext(researchId);
      if (!context) throw new StudioError("FORBIDDEN", "当前会话不属于此系列的大纲研究。", 403);
      const series = this.get(context.id), plan = this.plan(context.id)!;
      if (plan.revision !== expectedRevision) throw new StudioError("VERSION_CONFLICT", "策划已更新，请 project_read 读取 seriesPlan.revision 和已有进度。", 409);
      if (series.data.mode !== "outline" || series.data.outlineStatus !== plan.data.status) throw new StudioError("SERIES_REVIEW_REQUIRED", "规划状态已变化，请重新读取当前大纲。", 409);
      const outline = patch.outline ?? series.data.outline;
      if (!outline.length) throw new StudioError("SERIES_PLAN_INCOMPLETE", "首批请先提交完整 outline。", 422);
      this.assertOutlineUnlocked(series.data, outline);
      const previous = plan.data.learning;
      const merge = <T,>(old: T[], changes: T[], identity: (value: T) => string) => {
        if (new Set(changes.map(identity)).size !== changes.length) throw new StudioError("SERIES_PLAN_INVALID", "同一批次的资料 ID 或章节不能重复。", 422);
        const values = new Map(old.map(value => [identity(value), value]));
        for (const value of changes) values.set(identity(value), value);
        return [...values.values()];
      };
      const learning = validateSeriesLearning(this.repo, outline, {
        materials: merge(previous?.materials ?? [], patch.materials ?? [], item => item.id),
        episodes: merge(previous?.episodes.filter(e => outline.includes(e.chapter)) ?? [], patch.episodes ?? [], item => item.chapter),
        gaps: patch.gaps ?? previous?.gaps ?? [],
      });
      const locked = series.data.currentIndex + (series.data.currentEpisodeId ? 1 : 0);
      for (const chapter of series.data.outline.slice(0, locked)) {
        const existing = previous?.episodes.find(e => e.chapter === chapter);
        if (existing && digest(existing) !== digest(learning.episodes.find(e => e.chapter === chapter) ?? null)) throw new StudioError("SERIES_OUTLINE_LOCKED", "已开始章节的策划不能改动。", 422);
      }
      if (patch.finalize && outline.some(chapter => !learning.episodes.some(e => e.chapter === chapter))) throw new StudioError("SERIES_PLAN_INCOMPLETE", "逐期策划尚未补齐，请先保存剩余期次，再 finalize=true。", 422);
      if (patch.finalize && (patch.rationale ?? plan.data.rationale).trim().length < 5) throw new StudioError("SERIES_PLAN_INCOMPLETE", "请补充 rationale 规划依据后提交审核。", 422);
      const status = patch.finalize ? "review" : "planning";
      const saved = this.repo.put<SeriesPlan>("series_plan", series.id, { ...plan.data, outline, rationale: patch.rationale ?? plan.data.rationale, learning, learningDraft: !patch.finalize, materials: materialSnapshots(this.repo, learning.materials), researchTrail: planningResearchTrail(this.repo, researchId), status, failureReason: undefined }, plan.revision);
      this.repo.put<ContentSeries>("series", series.id, { ...series.data, outline, outlineStatus: status }, series.revision);
      return { seriesId: series.id, revision: saved.revision, status, chapterCount: outline.length, episodePlanCount: learning.episodes.length, materialIds: learning.materials.map(m => m.id), remainingChapters: outline.filter(chapter => !learning.episodes.some(e => e.chapter === chapter)) };
    }));
  }
  approveOutline(id: string, outline: string[], expectedRevision: number, planRevision: number, now = Date.now()) {
    return this.repo.transaction(() => {
      const series = this.get(id), plan = this.plan(id);
      if (series.revision !== expectedRevision || plan?.revision !== planRevision) throw new StudioError("VERSION_CONFLICT", "大纲已更新，请重新审核。", 409);
      if (series.data.mode !== "outline" || series.data.outlineStatus !== "review" || plan.data.status !== "review") throw new StudioError("SERIES_REVIEW_REQUIRED", "请先等待 AI 生成待审核大纲。", 409);
      const chapters = outlineChaptersSchema.parse(outline); this.assertOutlineUnlocked(series.data, chapters);
      const learning = plan.data.learning && { ...plan.data.learning, episodes: plan.data.learning.episodes.filter(e => chapters.includes(e.chapter)) };
      if (learning) {
        if (chapters.some(chapter => !plan.data.outline.includes(chapter))) throw new StudioError("SERIES_PLAN_REVIEW_REQUIRED", "章节已更名或新增，请让 AI 同步调整每期策划和资料后再确认，避免套用旧章节内容。", 422);
        validateSeriesLearning(this.repo, chapters, learning);
      }
      this.repo.put<SeriesPlan>("series_plan", id, { ...plan.data, outline: chapters, learning, status: "approved" }, plan.revision);
      return this.repo.put<ContentSeries>("series", id, { ...series.data, outline: chapters, outlineStatus: "approved", nextAt: nextAt(series.data, now) }, series.revision);
    });
  }
  private assertOutlineUnlocked(series: ContentSeries, outline: string[]) {
    const locked = series.currentIndex + (series.currentEpisodeId ? 1 : 0);
    if (series.outline.slice(0, locked).some((chapter, index) => outline[index] !== chapter)) throw new StudioError("SERIES_OUTLINE_LOCKED", "已完成和当前期章节不能改动；仅能调整后续大纲。", 422);
  }
  reconcilePlan(id: string) {
    const series = this.get(id), plan = this.plan(id);
    if (series.data.outlineStatus !== "planning" || plan?.data.status !== "planning") return;
    const outcome = workStatus(this.repo, "research", plan.data.researchId);
    if (["queued", "running", "waiting", "unknown"].includes(outcome.state)) return;
    this.repo.transaction(() => {
      this.repo.put("series_plan", id, { ...plan.data, status: "failed", failureReason: outcome.reason || "本轮未保存大纲，请重新研究大纲。" }, plan.revision);
      this.repo.put("series", id, { ...series.data, outlineStatus: "failed" }, series.revision);
    });
  }
  history(id: string, query = "", offset = 0) {
    this.get(id);
    const term = `%${query.replace(/[\\%_]/g, "\\$&")}%`, where = `e.kind='series_episode' AND json_extract(e.data,'$.seriesId')=? AND e.status='completed'${query ? " AND ((e.title||coalesce(json_extract(e.data,'$.chapter'),'')||coalesce(json_extract(e.data,'$.summary'),'')||coalesce(json_extract(e.data,'$.memory'),'')||coalesce(json_extract(e.data,'$.contentText'),'')) LIKE ? ESCAPE '\\' OR json_extract(d.data,'$.body') LIKE ? ESCAPE '\\')" : ""}`;
    const join = " LEFT JOIN studio_records d ON d.kind='delivery' AND d.id=json_extract(e.data,'$.deliveryId') ";
    const args = query ? [id, term, term] : [id];
    const total = Number((this.repo.db.prepare(`SELECT count(*) n FROM studio_records e ${join} WHERE ${where}`).get(...args) as { n: number }).n);
    const rows = this.repo.db.prepare(`SELECT e.id FROM studio_records e ${join} WHERE ${where} ORDER BY CAST(json_extract(e.data,'$.sequence') AS INTEGER) DESC LIMIT 20 OFFSET ?`).all(...args, offset) as { id: string }[];
    return { total, offset, nextOffset: offset + rows.length < total ? offset + rows.length : null, items: rows.map(row => {
      const episode = this.repo.get<SeriesEpisode>("series_episode", row.id)!;
      return { id: episode.id, sequence: episode.data.sequence, title: episode.data.title, chapter: episode.data.chapter, summary: episode.data.summary, memory: compactSeriesMemory(episode.data.memory), projectId: episode.data.projectId, deliveryId: episode.data.deliveryId };
    }) };
  }
  context(id: string) {
    const series = this.get(id), value = series.data;
    const history = this.history(id), plan = this.plan(id);
    const episodePlan = plan?.data.learning?.episodes.find(e => e.chapter === value.outline[value.currentIndex]);
    const materials = materialSnapshots(this.repo, plan?.data.learning?.materials.filter(m => episodePlan?.materialIds.includes(m.id)) ?? []);
    const prerequisites = (episodePlan?.prerequisites ?? []).map(chapter => {
      const sequence = value.outline.indexOf(chapter) + 1, episode = this.repo.get<SeriesEpisode>("series_episode", `${id}:${sequence}`);
      return { sequence, chapter, completed: episode?.data.status === "completed", memory: episode?.data.status === "completed" ? compactSeriesMemory(episode.data.memory) : undefined, summary: episode?.data.status === "completed" ? episode.data.summary?.slice(0, 800) : undefined };
    });
    return seriesContentContext({ id, title: value.title, goal: value.goal, audience: value.audience, mode: value.mode, outlineStatus: value.outlineStatus,
      references: value.references ?? "", readerFeedback: value.readerFeedback ?? "",
      planRevision: plan?.revision, rationale: plan?.data.rationale, episodePlan, prerequisites, materials, materialGaps: plan?.data.learning?.gaps ?? [],
      materialGuidance: "verified_excerpt 仅表示指定版本中的连续摘录已核验，不代表整章精读；事实仍须 document_read 回查，已删除资料需替换。",
      outline: value.outline.slice(Math.max(0, value.currentIndex - 2), value.currentIndex + 6).map((chapter, index) => ({ sequence: Math.max(0, value.currentIndex - 2) + index + 1, chapter })), outlineTotal: value.outline.length,
      completed: value.currentIndex, sequence: value.currentIndex + 1, chapter: value.mode === "outline" ? value.outline[value.currentIndex] ?? null : "围绕系列目标寻找尚未覆盖的新问题",
      generation: value.generation, history: { ...history, items: history.items.slice(0, 5), nextOffset: history.total > 5 ? 5 : null }, historyGuidance: "project_read 的 seriesQuery 搜索全部已完成期次；seriesOffset 翻页；seriesSequence 读取历史交付正文（可按 seriesCharacterOffset 续读）。" });
  }
  projectContext(projectId: string, query = "", offset = 0, sequence?: number, characterOffset = 0) {
    const link = this.repo.get<{ episodeId: string }>("series_project", projectId);
    const episode = link && this.repo.get<SeriesEpisode>("series_episode", link.data.episodeId);
    if (!episode) return undefined;
    let reading;
    if (sequence !== undefined) {
      const previous = this.repo.get<SeriesEpisode>("series_episode", `${episode.data.seriesId}:${sequence}`);
      if (!previous || previous.data.status !== "completed") throw new StudioError("SERIES_EPISODE_NOT_READY", "该期尚未完成或不属于本系列。", 404);
      const edition = previous.data.deliveryId && this.repo.get<{ body?: string; evidence?: unknown }>("delivery", previous.data.deliveryId);
      const body = edition && edition.data.body || previous.data.contentText || "";
      reading = { sequence, title: previous.data.title, body: body.slice(characterOffset, characterOffset + 6000), characterOffset, totalCharacters: body.length, nextCharacterOffset: characterOffset + 6000 < body.length ? characterOffset + 6000 : null, evidence: edition && edition.data.evidence, memory: previous.data.memory };
    }
    return seriesContentContext({ ...JSON.parse(episode.data.context), episodeId: episode.id, generation: episode.data.generation, history: this.history(episode.data.seriesId, query, offset), reading });
  }
  saveMemory(projectId: string, raw: unknown, expectedRevision: number, key: string) {
    const value = seriesMemorySchema.parse(raw);
    return this.repo.transaction(() => this.repo.once(`series-memory:${projectId}`, key, digest({ value, expectedRevision }), () => {
      if (!this.projectSnapshot(projectId)) throw new StudioError("FORBIDDEN", "当前作品不属于系列。", 403);
      const project = this.repo.get<{ body: string; contentHash: string }>("project", projectId)!;
      if (project.revision !== expectedRevision) throw new StudioError("VERSION_CONFLICT", "正文已更新，请重新读取并登记记忆。", 409);
      if (value.entries.some(e => !project.data.body.includes(e.quote))) throw new StudioError("INVALID_EVIDENCE", "记忆引句须逐字来自当前正文，不能把未实现的策划写成已覆盖内容。", 422);
      const old = this.repo.get("series_memory", projectId);
      return this.repo.put("series_memory", projectId, { value, contentHash: project.data.contentHash, bodyHash: digest(project.data.body), contentRevision: project.revision }, old?.revision ?? 0);
    }));
  }
  projectSnapshot(projectId: string) {
    const link = this.repo.get<{ episodeId: string }>("series_project", projectId);
    const episode = link && this.repo.get<SeriesEpisode>("series_episode", link.data.episodeId);
    return episode ? seriesContentContext({ ...JSON.parse(episode.data.context), episodeId: episode.id, episodeStatus: episode.data.status }) : undefined;
  }
  projectReviewContext(projectId: string) {
    const snapshot = this.projectSnapshot(projectId);
    if (!snapshot) return undefined;
    const project = this.repo.get<{ body: string; contentHash: string }>("project", projectId);
    const memory = this.repo.get<{ value: SeriesMemory; contentHash: string; bodyHash: string }>("series_memory", projectId);
    return { ...snapshot, proposedMemory: project && memory?.data.contentHash === project.data.contentHash && memory.data.bodyHash === digest(project.data.body) ? memory.data.value : undefined };
  }
  startNext(id: string, key: string, expectedSequence: number, now = Date.now()) {
    z.string().min(1).max(100).parse(key);
    z.number().int().positive().parse(expectedSequence);
    // Reconcile before admitting: a completed delivery must expose the next
    // episode immediately, while a stale click must never skip an episode.
    this.reconcile(id, now);
    return this.repo.transaction(() => this.repo.once(`series-next:${id}`, key, digest({ expectedSequence }), () => {
      const series = this.get(id), episode = series.data.currentEpisodeId && this.repo.get<SeriesEpisode>("series_episode", series.data.currentEpisodeId);
      if (episode) throw new StudioError("SERIES_CURRENT_UNFINISHED", `第 ${episode.data.sequence} 期${episode.data.status === "failed" ? "尚未完成，请先继续完成本期" : "仍在生成，请等待完成"}，再生成下一期。`, 409);
      if (series.data.currentIndex + 1 !== expectedSequence) throw new StudioError("VERSION_CONFLICT", "系列进度已更新，请刷新后选择要生成的下一期。", 409);
      return this.runNow(id, `next:${key}`, false, now);
    }));
  }
  runNow(id: string, key: string, retry = false, now = Date.now()) {
    z.string().min(1).max(100).parse(key);
    return this.repo.transaction(() => this.repo.once(`series-run:${id}`, key, digest({ id, retry }), () => {
      const previousEpisodeId = this.get(id).data.currentEpisodeId;
      this.reconcile(id, now);
      const series = this.get(id), current = series.data.currentEpisodeId && this.repo.get<SeriesEpisode>("series_episode", series.data.currentEpisodeId);
      if (current) {
        if (current.data.status !== "failed") return { episode: current, reused: true };
        if (!retry) throw new StudioError("SERIES_RETRY_REQUIRED", "上一期尚未完成，请先继续当前期。", 409);
        this.callbacks.retry(current.data, `series-retry:${digest({ episodeId: current.id, key })}`);
        const episode = this.repo.put<SeriesEpisode>("series_episode", current.id, { ...current.data, status: "running", failureReason: undefined, attempts: current.data.attempts + 1 }, current.revision);
        return { episode, reused: true };
      }
      if (retry) {
        // A completion arriving before a stale "continue" click must never
        // turn that click into permission to start the next episode.
        if (previousEpisodeId) return { episode: this.repo.get<SeriesEpisode>("series_episode", previousEpisodeId)!, reused: true };
        throw new StudioError("SERIES_NO_CURRENT_EPISODE", "当前期已完成，请刷新后生成下一期。", 409);
      }
      if (series.data.mode === "outline" && series.data.outlineStatus && series.data.outlineStatus !== "approved") throw new StudioError("SERIES_REVIEW_REQUIRED", "先研究并由用户确认大纲，再开始系列任务。", 409);
      if (series.data.mode === "outline" && series.data.currentIndex >= series.data.outline.length) throw new StudioError("SERIES_FINISHED", "系列大纲已经完成，可研究后续章节并确认。", 409);
      const sequence = series.data.currentIndex + 1, episodeId = `${id}:${sequence}`;
      const context = JSON.stringify(this.context(id));
      const chapter = series.data.mode === "outline" ? series.data.outline[sequence - 1] : "围绕主题探索新问题";
      const title = `${series.data.title} · 第 ${sequence} 期：${chapter}`;
      const created = this.callbacks.start(`请研究并创作系列《${series.data.title}》第 ${sequence} 期：${chapter}。系列目标：${series.data.goal}`, `series-episode:${episodeId}`, series.data.generation, context);
      const episode = this.repo.put<SeriesEpisode>("series_episode", episodeId, { seriesId: id, sequence, title, chapter, status: "running", projectId: created.project.id, generation: series.data.generation, context, attempts: 1, startedAt: new Date(now).toISOString() }, 0);
      const error = this.repo.get("series_scheduler_error", id);
      if (error) this.repo.put("series_scheduler_error", id, { message: "", at: new Date(now).toISOString() }, error.revision);
      this.repo.put("series_project", created.project.id, { seriesId: id, episodeId }, 0);
      this.repo.put("series", id, { ...series.data, currentEpisodeId: episodeId, lastAt: new Date(now).toISOString(), nextAt: nextAt(series.data, now) }, series.revision);
      return { episode, reused: false };
    }));
  }
  reconcile(id: string, now = Date.now()) {
    return this.repo.transaction(() => {
      const series = this.get(id), episode = series.data.currentEpisodeId && this.repo.get<SeriesEpisode>("series_episode", series.data.currentEpisodeId);
      if (!episode) return;
      const project = this.repo.get<{ title: string; body: string; shortTitle?: string; shortBody?: string; summary?: string; topics?: string[]; contentHash: string; status: string; evidenceHash?: string }>("project", episode.data.projectId);
      const outcome = workStatus(this.repo, "project", episode.data.projectId);
      if (["queued", "running", "waiting", "unknown"].includes(outcome.state)) {
        if (episode.data.status === "failed") this.repo.put("series_episode", episode.id, { ...episode.data, status: "running", failureReason: undefined }, episode.revision);
        return;
      }
      const edition = this.repo.list<any>("delivery", { equals: { projectId: episode.data.projectId }, limit: 1 }).items[0];
      const layout = this.repo.get<SavedComposition>("composition", episode.data.projectId);
      const missing = project ? missingCompositionOutputs(episode.data.generation.outputs, project.data, layout?.data.stale ? undefined : layout?.data.value) : ["作品已删除"];
      const editionLayout = edition?.data.composition?.value ?? edition?.data.composition;
      const currentEdition = project && edition && (edition.data.contentRevision === project.revision || project.data.status === "delivered" && edition.data.contentRevision + 1 === project.revision)
        && edition.data.evidenceHash === project.data.evidenceHash && digest(editionLayout ?? {}) === digest(layout?.data.stale ? {} : layout?.data.value ?? {});
      if (project && currentEdition && !this.repo.isDeleted("project", project.id) && edition?.data.status === "delivered" && edition.data.coverage?.text === true && edition.data.contentHash === project.data.contentHash && !missing.length) {
        const script = this.repo.get<{ scenes?: { narration?: string }[] }>("video_script", project.id);
        const body = String(edition.data.body || project.data.shortBody || project.data.summary || script?.data.scenes?.map(scene => scene.narration ?? "").join("\n") || project.data.title);
        const bodyHash = digest(body.replace(/\s+/gu, ""));
        const duplicate = body.trim() && this.repo.list("series_episode", { equals: { seriesId: id, bodyHash }, status: "completed", limit: 1 }).items[0];
        if (duplicate) {
          if (episode.data.failureReason !== "正文与历史期次完全重复，请修改本期内容后继续。") this.repo.put("series_episode", episode.id, { ...episode.data, status: "failed", failureReason: "正文与历史期次完全重复，请修改本期内容后继续。" }, episode.revision);
          return;
        }
        const memory = this.repo.get<{ value: SeriesMemory; contentHash: string; bodyHash: string }>("series_memory", project.id);
        const deliveredMemory = memory?.data.contentHash === project.data.contentHash && memory.data.bodyHash === digest(body) ? memory.data.value : undefined;
        this.repo.put<SeriesEpisode>("series_episode", episode.id, { ...episode.data, memory: deliveredMemory, title: project.data.title, status: "completed", failureReason: undefined, completedAt: new Date(now).toISOString(), deliveryId: edition.id, summary: [project.data.summary, body.slice(0, 1200), body.length > 1200 ? body.slice(-400) : ""].filter(Boolean).join("\n"), contentHash: project.data.contentHash, bodyHash, ...(!edition.data.body ? { contentText: body } : {}) }, episode.revision);
        this.repo.put("series", id, { ...series.data, currentIndex: episode.data.sequence, currentEpisodeId: undefined, nextAt: nextAt(series.data, now) }, series.revision);
      } else {
        const reason = outcome.state === "incomplete" && !outcome.report ? outcome.reason : undefined;
        const failureReason = reason || (missing.length ? `尚缺：${missing.join("、")}` : projectDeliveryBlocker(this.repo,episode.data.projectId));
        if (episode.data.status !== "failed" || episode.data.failureReason !== failureReason) this.repo.put("series_episode", episode.id, { ...episode.data, status: "failed", failureReason }, episode.revision);
      }
    });
  }
  tick(now = Date.now()) {
    if (!this.repo.acquire("series-scheduler", this.holder, 15000)) return;
    try {
      const planning = this.repo.db.prepare("SELECT id FROM studio_records WHERE kind='series' AND json_extract(data,'$.outlineStatus')='planning'").all() as { id: string }[];
      for (const row of planning) { try { this.reconcilePlan(row.id); } catch { /* retry next tick */ } }
      // Reconcile paused series as well; pausing only prevents new admissions.
      const active = this.repo.db.prepare("SELECT id FROM studio_records WHERE kind='series' AND json_extract(data,'$.currentEpisodeId') IS NOT NULL").all() as { id: string }[];
      for (const row of active) { try { this.reconcile(row.id, now); } catch { /* retry next tick */ } }
      const due = this.repo.db.prepare("SELECT id FROM studio_records WHERE kind='series' AND json_extract(data,'$.enabled')=1 AND json_extract(data,'$.currentEpisodeId') IS NULL AND (json_extract(data,'$.mode')!='outline' OR (coalesce(json_extract(data,'$.outlineStatus'),'approved')='approved' AND json_extract(data,'$.currentIndex')<json_array_length(data,'$.outline'))) AND json_extract(data,'$.nextAt')<=? ORDER BY json_extract(data,'$.nextAt') LIMIT 10").all(new Date(now).toISOString()) as { id: string }[];
      for (const row of due) {
        try {
          this.repo.transaction(() => {
            const series = this.get(row.id);
            if (series.data.mode === "outline" && series.data.currentIndex >= series.data.outline.length) return;
            if (series.data.lastAt && localDay(Date.parse(series.data.lastAt), series.data.timeZone) === localDay(now, series.data.timeZone)) {
              this.repo.put("series", row.id, { ...series.data, nextAt: nextAt(series.data, now) }, series.revision); return;
            }
            this.runNow(row.id, `scheduled:${series.data.nextAt}`, false, now);
          });
        } catch (error) {
          const old = this.repo.get("series_scheduler_error", row.id);
          this.repo.put("series_scheduler_error", row.id, { message: error instanceof Error ? error.message : "系列调度失败", at: new Date(now).toISOString() }, old?.revision ?? 0);
        }
      }
    } finally { this.repo.release("series-scheduler", this.holder); }
  }
}
