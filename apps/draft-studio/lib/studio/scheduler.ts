import type { TaskPrompt } from "./task-prompt";
import { storyPrinciples } from "./story-principles";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { StudioRepository, StudioError, type Conversation } from "./repository";
import { researchBudgetSchema } from "./research";
import { researchBudget } from "./domain";
import { nextDailyOccurrence, validTimeZone } from "./schedule-time";

export const defaultResearchQuestion = "探索 AI 公司、模型、开源技术与商业的新变化，寻找与普通人相关、有解释价值的选题。";
export const researchSceneInstructions = "基于 SOURCE_RESEARCH 的免费公开信源和已有知识，持续探索 AI 公司与模型、技术与开源、产品与商业、资本与基础设施的新变化。从研究员、产品经理、投资人、开发者、企业经营者、教育传播者和爱好者视角寻找关联、反证及替代解释，用具体问题命名，选择真实且有解释价值的处境或利益关系，让不同背景的读者理解其意义；所谓普通人视角，是用清楚、自然的语言和具体可信的场景、问题、利益关系或选择解释复杂变化，让不同背景的读者理解并产生共鸣；不是在标题或正文套用“对普通人来说”等标签式句式，也不要求每篇都硬接日常生活。根据题材保留前沿技术、商业机制、行业人士和专业深度，必要术语解释清楚；尊重读者，不虚构处境或强行煽情。寻找真实的困惑、期待或矛盾带来情绪共鸣，再解释背后的机制和更广泛的意义，给出有用的判断或行动启发。避免行业黑话、空泛宏大叙事、夸张标题和制造焦虑；筛选有证据、有价值的选题，保存简报与可定位证据包，不凑数量，不生成文章。";
export const researchQuestionSchema = z.string().trim().max(4000).refine(value => !value || value.length >= 5, "自定义方向至少 5 个字。").default("").transform(value => value || defaultResearchQuestion);
const scheduleBase = { type: z.enum(["topic", "knowledge"]).default("topic"), enabled: z.boolean(), question: z.string().trim().max(4000).default(""), budget: researchBudgetSchema.default(researchBudget) };
export const researchScheduleSchema = z.union([
  z.object({ ...scheduleBase, mode: z.literal("daily"), times: z.array(z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "请使用 24 小时制 HH:mm。" )).min(1, "至少设置一个时间点。").max(24).transform(times => [...new Set(times)].sort()), timeZone: z.string().trim().min(1).max(100).refine(validTimeZone, "请选择有效时区，例如 Asia/Shanghai。") }).strict(),
  z.object({ ...scheduleBase, mode: z.literal("interval").default("interval"), intervalHours: z.number().min(1).max(24 * 365) }).strict(),
]);
export type ResearchSchedule = z.infer<typeof researchScheduleSchema> & { title: string; nextAt: string; lastRunId?: string; lastAt?: string };
function nextAt(schedule: z.infer<typeof researchScheduleSchema>, now: number) {
  return new Date(schedule.mode === "daily" ? nextDailyOccurrence(schedule.times, schedule.timeZone, now) : now + schedule.intervalHours * 3600000).toISOString();
}
function timing(schedule: z.infer<typeof researchScheduleSchema>) {
  return schedule.mode === "daily" ? JSON.stringify(["daily", schedule.timeZone, schedule.times]) : JSON.stringify(["interval", schedule.intervalHours]);
}
type ResearchTarget = { run: { id: string }; conversation: Conversation };
/** The clock admits a research intent. It never chooses sources, writes a
 * brief, ranks topics or starts a parallel content-generation pipeline. */
export class StudioScheduler {
  private holder = randomUUID();
  constructor(private repo: StudioRepository, private callbacks: {
    create: (question: string, key: string, budget: z.infer<typeof researchBudgetSchema>) => ResearchTarget;
    accept: (conversation: Conversation, text: string, key: string, task?: TaskPrompt) => unknown;
    knowledge?: (name: string, key: string) => ResearchTarget;
  }) {}
  ensureDefault(now = Date.now()) {
    if (!this.repo.get("research_schedule", "default")) this.save("default", { enabled: true, question: "", intervalHours: 24 }, 0, now);
    return this.repo.get<ResearchSchedule>("research_schedule", "default")!;
  }
  runNow(id: string, key: string) {
    const schedule = this.repo.get<ResearchSchedule>("research_schedule", id);
    if (!schedule) throw new Error("研究方向不存在。");
    return this.repo.once(`schedule-now:${id}`, key, id, () => this.repo.transaction(() => {
      const target = this.admit(schedule, `manual:${id}:${key}`);
      this.repo.put("research_schedule", id, { ...schedule.data, lastRunId: target.run.id, lastAt: new Date().toISOString() }, schedule.revision);
      return target;
    }));
  }
  private admit(schedule: import("./repository").RecordEntry<ResearchSchedule>, key: string) {
    if (schedule.data.lastRunId) {
      const running = this.repo.db.prepare(`SELECT 1 FROM studio_conversations c WHERE c.owner_type='research' AND c.owner_id=? AND (
        EXISTS(SELECT 1 FROM studio_records i WHERE i.kind='intent' AND i.status IN ('queued','dispatching') AND json_extract(i.data,'$.conversation.id')=c.id)
        OR EXISTS(SELECT 1 FROM studio_records j WHERE j.kind='job' AND j.status IN ('queued','running','waiting','cancelling') AND json_extract(j.data,'$.ownerType')='research' AND json_extract(j.data,'$.ownerId')=c.owner_id)
        OR (SELECT json_extract(e.data,'$.waitingForUser') FROM studio_events e WHERE e.conversation_id=c.id AND e.kind='harness.status' ORDER BY e.seq DESC LIMIT 1)=1
        OR (SELECT json_extract(e.data,'$.status') FROM studio_events e WHERE e.conversation_id=c.id AND e.kind='harness.status' ORDER BY e.seq DESC LIMIT 1)='running')`).get(schedule.data.lastRunId);
      if (running) return { run: { id: schedule.data.lastRunId }, reused: true };
    }
    if (schedule.data.type === "knowledge") {
      if (!this.callbacks.knowledge) throw new Error("知识研究暂不可用。");
      return this.callbacks.knowledge(schedule.data.question, key);
    }
    const target = this.callbacks.create(schedule.data.question, key, schedule.data.budget);
    this.callbacks.accept(target.conversation, `研究方向：${schedule.data.question}`, `${key}:intent`, { kind: "scheduled-research", version: 1, instructions: `${storyPrinciples}先加载研究技能并读取 source_list 了解已验证目录；由你决定问题、来源、反证与补研，复用已登记知识。每轮最多 ${schedule.data.budget.topics} 个合格选题，这是上限，不是凑数指标。预算覆盖整轮，不生成文章；无合格选题也保存完整研究记录。` });
    return target;
  }
  save(id: string, raw: unknown, expectedRevision: number, now = Date.now()) {
    const input = researchScheduleSchema.parse(raw), previous = this.repo.get<ResearchSchedule>("research_schedule", id);
    if (input.type === "knowledge" && input.question.length > 200) throw new StudioError("RESEARCH_DIRECTION_INVALID", "实体名称不能超过 200 字。", 422);
    if (input.type === "knowledge" && !input.question) throw new StudioError("RESEARCH_DIRECTION_INVALID", "知识研究需要填写要补全的实体名称。", 422);
    if (input.type === "topic") input.question = researchQuestionSchema.parse(input.question);
    const unchangedTiming = previous?.data.enabled && input.enabled && timing(previous.data) === timing(input);
    return this.repo.put<ResearchSchedule>("research_schedule", id, { ...input, title: input.question, nextAt: unchangedTiming ? previous.data.nextAt : nextAt(input, now), lastRunId: previous?.data.lastRunId, lastAt: previous?.data.lastAt }, expectedRevision);
  }
  tick(now = Date.now()) {
    if (!this.repo.acquire("research-scheduler", this.holder, 15000)) return [];
    try {
      // SQL bounds work to due schedules; restarting does not replay missed
      // intervals as a burst of expensive model requests.
      const due = this.repo.db.prepare("SELECT id FROM studio_records WHERE kind='research_schedule' AND json_extract(data,'$.enabled')=1 AND json_extract(data,'$.nextAt')<=? ORDER BY json_extract(data,'$.nextAt'),id LIMIT 10").all(new Date(now).toISOString()) as { id: string }[];
      return due.map(({ id }) => this.repo.transaction(() => {
        const schedule = this.repo.get<ResearchSchedule>("research_schedule", id)!;
        if (!schedule.data.enabled || Date.parse(schedule.data.nextAt) > now) return undefined;
        const key = `schedule:${id}:${schedule.data.nextAt}`;
        const target = this.admit(schedule, key);
        this.repo.put("research_schedule", id, { ...schedule.data, nextAt: nextAt(schedule.data, now), lastAt: new Date(now).toISOString(), lastRunId: target.run.id }, schedule.revision);
        return target.run.id;
      })).filter((id): id is string => Boolean(id));
    } finally { this.repo.release("research-scheduler", this.holder); }
  }
}
