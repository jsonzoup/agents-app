import { z } from "zod";
import { evidenceSchema, validateEvidence, type DocumentVersion } from "./domain";
import { StudioError, type StudioRepository } from "./repository";

const text = z.string().trim().min(1).max(1200);
const list = z.array(text).max(20);
export const seriesLearningSchema = z.object({
  materials: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    kind: z.enum(["textbook", "paper", "official", "case", "wiki"]),
    purpose: text, location: text,
    evidence: z.array(evidenceSchema.extend({ quote: z.string().min(1).max(1200) })).min(1).max(3),
  }).strict()).max(60),
  episodes: z.array(z.object({
    chapter: z.string().trim().min(1).max(1000), question: text, outcome: text,
    prerequisites: z.array(z.string().trim().min(1).max(1000)).max(20),
    concepts: list, boundaries: list, materialIds: z.array(z.string().max(80)).max(8),
    example: text, depth: text, bridge: text,
    visuals: z.array(z.object({ question: text, kind: z.enum(["illustration", "flow", "comparison", "bar"]), caption: text }).strict()).max(6),
  }).strict()).max(200),
  gaps: list,
}).strict();
export type SeriesLearning = z.infer<typeof seriesLearningSchema>;

/** Titles are identities here: never silently apply numeric metadata after an edit. */
export function validateSeriesLearning(repo: StudioRepository, outline: string[], raw: unknown): SeriesLearning {
  const value = seriesLearningSchema.parse(raw);
  const ids = new Set(value.materials.map(item => item.id));
  if (ids.size !== value.materials.length || new Set(value.episodes.map(item => item.chapter)).size !== value.episodes.length)
    throw new StudioError("SERIES_PLAN_INVALID", "资料 ID 或每期策划重复。", 422);
  for (const episode of value.episodes) {
    const index = outline.indexOf(episode.chapter);
    if (index < 0 || episode.prerequisites.some(title => outline.indexOf(title) < 0 || outline.indexOf(title) >= index))
      throw new StudioError("SERIES_PLAN_INVALID", "每期策划须对应完整章节名称，前置章节必须排在本期之前；调整顺序后请重新核对依赖。", 422);
    if (episode.materialIds.some(id => !ids.has(id))) throw new StudioError("SERIES_PLAN_INVALID", "本期引用的资料 ID 不存在。", 422);
  }
  for (const material of value.materials) for (const ref of material.evidence) {
    if (repo.isDeleted("document", ref.documentId)) throw new StudioError("INVALID_EVIDENCE", "系列资料已删除，请重新选择可读原文。", 422);
    validateEvidence(repo, ref);
  }
  return value;
}

export function materialSnapshots(repo: StudioRepository, materials: SeriesLearning["materials"]) {
  return materials.map(material => ({ ...material, readingStatus: "verified_excerpt" as const,
    sources: material.evidence.map(ref => {
      const doc = repo.get<DocumentVersion>("document_version", `${ref.documentId}:${ref.documentVersion}`)?.data;
      return { documentId: ref.documentId, version: ref.documentVersion, title: doc?.title, url: doc?.url, publisher: doc?.publisher, fetchedAt: doc?.fetchedAt, page: ref.page, available: Boolean(doc && !repo.isDeleted("document", ref.documentId)) };
    }),
  }));
}

export const seriesMemorySchema = z.object({
  entries: z.array(z.object({ kind: z.enum(["concept", "term", "example", "covered", "open_question"]), name: z.string().trim().min(1).max(120), description: text, quote: z.string().trim().min(1).max(1000) }).strict()).max(30),
}).strict();
export type SeriesMemory = z.infer<typeof seriesMemorySchema>;
export function compactSeriesMemory(memory?: SeriesMemory) {
  return memory && { entries: memory.entries.slice(0, 12).map(entry => ({ ...entry, description: entry.description.slice(0, 240), quote: entry.quote.slice(0, 180) })), total: memory.entries.length, guidance: "记忆仅作定位；完整条目和正文通过 seriesSequence 读取。" };
}

export const seriesLearningInstructions = "普通读者应能沿着具体问题和一个可跟随的例子理解机制；首次出现的必要术语就地解释。专业深度体现在准确的条件、反例、维度、公式或可复算的小例子，而非术语密度。允许适度幽默与类比，说明对应关系和失效边界，不拿类比当证据，不虚构实验已运行。不强制故事开头或固定栏目。按理解需要图解；封面插画吸引兴趣，机制图解释关系。精确流程、比较和数值可用 image_diagram_save 本地结构化渲染；封面仍用配置的生图服务。遵守所选内容范围。每期研究先用 knowledge_search 检索可复用原文，用 knowledge_wiki_read 定位术语与关系，再 document_read 精读本期所需段落；知识库或 Wiki 无结果就如实记录，遇关键缺口、冲突或时效变化，用 web_search 发现权威来源并 web_read 归档精读。不能只拿现成大纲或模型记忆写作；不为凑调用次数重复搜索。工具被关闭时明确说明并保留缺口，不假装已经使用。资料优先真实开放教材、论文、官方文档与可核查案例，Wiki辅助定位；本应用生成 Wiki 不是独立证据。不必每期凑齐来源类型；长系列分阶段精读。仅核验原文摘录不代表读完整本教材，PDF文字提取不代表看懂原图与公式。不可达资料和未核实论断写入缺口，短引转述保留归属，不复制整章或教材图片。";
export const seriesReviewInstructions = "如存在冻结 series，先按 series.mode 区分审校：mode=ongoing 为无大纲系列，每篇必须独立成篇，历史与 history.memory 仅用于内部去重，不要求跨期承接、回顾、贯穿例子或下期预告。核对标题、摘要、长短正文、贴图文案和口播是否提及或引用本系列其他期内容（如“上一期讲过”“前几期提到”“下期再讲”），或依赖读过旧期才能理解；存在这些情况列为用户要求未兑现，要求移除跨期引用并在本文补齐必要背景，不把真实事件的历时比较误判为跨期引用。mode=outline 才按目标读者和 episodePlan 核对核心问题、前置解释、本期新增认识、范围边界、术语/例子一致性、前后承接和已承诺的例子，结合 history.memory 判断必要回顾和无新增的重复。同时核对 proposedMemory 的描述是否由实际正文及其 quote 支持，不能夸大为已讲清或已验证。规划不是事实证据，引用仍须回查冻结原文。未提供结构化策划的旧系列按目标和实际历史审查。仅将事实错误、实质误导、明显理解障碍或要求未兑现列必修；不要强制套栏目、故事、公式或配图数量。本轮文本审校不能宣称图中箭头、公式及像素已检查。";
