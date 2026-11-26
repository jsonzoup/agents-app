import { editorialInstructions } from "./editorial-contract";
import { z } from "zod";

// Production formats are independent of their preview channels.
export const generationChannels = { article: "通用", xiaohongshu: "小红书", wechat: "公众号", toutiao: "头条", channels: "视频号", douyin: "抖音" } as const;
export const generationOutputs = { title: "标题", short_title: "短标题", summary: "摘要", short_text: "短正文", topics: "话题", text: "纯文字正文", rich_article: "图文", cards: "贴图", cover_portrait: "竖版封面", cover_landscape: "公众号宽幅封面", cover_toutiao: "头条文章封面", cover_toutiao_list: "头条列表缩略图", video_landscape: "横版视频与封面", video_portrait: "竖版视频与封面" } as const;
export const shortBodyCount = (value: string) => Array.from(value).length;
export const summarySchema = z.string().refine(value => value === "" || shortBodyCount(value) >= 90 && shortBodyCount(value) <= 100, "摘要须为90～100字（含标点、空格和换行），可留空");
export const shortBodySchema = z.string().refine(value => shortBodyCount(value) < 1000, "短正文须少于1000字（含标点、空格和换行），建议约900字");
export const splitTopics = (text: string) => text.split(/[\s,，、;；#＃]+/u).filter(Boolean);
export const topicsSchema = z.array(z.string().trim().min(1).max(31).regex(/^[#＃]?[\p{L}\p{N}_·-]{1,30}$/u, "话题最多30字，仅包含文字、数字、下划线、连字符或间隔号")).max(10);
export const normalizeTopics = (topics: string[]) => [...new Map(topicsSchema.parse(topics).map(value => { const tag = value.replace(/^[#＃]/u, ""); return [tag.toLowerCase(), tag]; })).values()];
export type OutputKind = keyof typeof generationOutputs;
export const outputHints: Record<OutputKind, string> = { title: "完整、准确地表达核心观点", short_title: "适合封面和分享的简短标题", summary: "90～100字概括核心观点、依据与边界", short_text: "约900字、少于1000字的独立正文，用于小红书预览", topics: "与内容相关的发布话题，可单独生成和编辑", text: "可复制的纯文字正文", rich_article: "正文穿插解释性插图，含横版封面，适合公众号、头条", cards: "按顺序阅读的知识贴图，适合小红书", cover_portrait: "2:3 图片，独立保存", cover_landscape: "公众号宽幅封面约 2.35:1，独立保存", cover_toutiao: "头条文章封面约 839:654，独立保存", cover_toutiao_list: "头条列表缩略图约 3:2，独立保存", video_landscape: "16:9 成片及同方向封面", video_portrait: "9:16 成片及同方向封面" };
const outputKeys = Object.keys(generationOutputs) as [OutputKind, ...OutputKind[]];
export const generationDefaultsSchema = z.object({ outputs: z.array(z.enum(outputKeys)).min(1).max(outputKeys.length).transform(values => [...new Set(values)]) }).strict();
export const generationSchema = z.object({
  channels: z.array(z.enum(["article", "xiaohongshu", "wechat", "toutiao", "channels", "douyin"])).min(1).max(6).transform(values => [...new Set(values)]),
  outputs: z.array(z.enum(outputKeys)).min(1).max(outputKeys.length).transform(values => [...new Set(values)]),
  instruction: z.string().trim().max(4000).default(""),
}).strict();
export type GenerationSelection = z.infer<typeof generationSchema>;
export const defaultOutputs = (_channel = "article"): OutputKind[] => outputKeys.filter(kind => !kind.startsWith("video_"));
export const textOutputs = new Set<OutputKind>(["title", "short_title", "summary", "short_text", "topics", "text", "rich_article"]);
export function generationIntent(selection: GenerationSelection) {
  const channels = selection.channels.map(value => generationChannels[value]).join("、");
  const outputs = selection.outputs.map(value => generationOutputs[value]).join("、");
  return `请为当前作品生成或重新生成以下内容。预览渠道：${channels}；生成范围：${outputs}。${selection.instruction ? `补充要求：${selection.instruction}` : ""}`;
}
export function generationInstructions(selection: GenerationSelection) {
  const has = (kind: OutputKind) => selection.outputs.includes(kind);
  return editorialInstructions + `先实际加载 draft-studio-composition，读取 project_read、composition_read 和已有素材，实际加载所需创作与审校技能。复用选题交接的完整研究简报、原文版本和证据，仅为缺口、冲突和新变化补研。内容类型与渠道解耦：统一生产，渠道仅供预览和表达参考；不得为每个渠道重复切换 channel_select、重写或重复生成相同素材，不新建作品或会话。
本轮精确范围：${selection.outputs.map(value => generationOutputs[value]).join("、")}。预览渠道：${selection.channels.map(value => generationChannels[value]).join("、")}。
视觉素材以正文中的关键人物、公司、产品和具体机制为依据；与主题密切相关时可使用可识别的人物形象、公司标识或产品元素，结合适度幽默、夸张或清晰的视觉隐喻吸引读者。选择少量真正服务内容的画面，不必每张重复；不要让比喻冒充真实事件、言行或照片，不确定的标识和人物细节不声称准确还原。实际看图后才能声称画面符合要求。
选择封面、图文或视频时，在独立文本审校前将封面文案与兑现原句纳入创作卡 surfacePromises（surface=cover）；此时只需核对文案，不先生成图片。审校通过后保持正文与创作卡不变，完成媒体和排版，再用当前有效报告 reportId 调用 delivery_save 保存通过交付。不传 reportId 仅保存初版，即使 textReview 显示 passed 也不等于交付完成；若创作卡确需变化，应重新审校，不用口头完成或反复保存初版代替。
${has("summary") ? "生成90～100字独立摘要，用article_save.summary保存（含标点、空格和换行）。概括核心观点、关键依据和必要事实边界，不引入新事实、不机械截断；仅选摘要时保留完整正文、短正文与媒体，不重复研究。" : "保留已有摘要。"}
${has("topics") ? "生成3—5个与作品核心内容直接相关的发布话题，优先具体主题、实体及读者场景，不堆砌泛词，不编造热搜、趋势或无关热门标签。用article_save.topics数组保存（不带#）；仅生成话题时复用原title/shortTitle/body，不改正文，不生成媒体。先保存话题再审校和制作媒体，话题与正文一起核对准确性。" : "保留已有话题。"}
${has("title") ? "生成完整标题。" : "保留已有完整标题。"}${has("short_title") ? "生成短标题，使用 article_save.shortTitle 保存，不能夸大正文。" : "保留已有短标题。"}${has("short_text") ? "生成独立短正文，用 article_save.shortBody 保存，目标约900字、必须少于1000字（标点、空格和换行均计入）；为发布话题预留余量。保留论点、关键依据与事实边界，不能机械截断、丢失限制或引入未经核实的新事实；小红书仅使用该字段。仅选短正文时复用原body，不覆盖完整正文，不重复研究或生成媒体。" : "保留已有短正文。"}${has("text") || has("rich_article") ? "用 article_save 保存统一正文；纯文字正文不含 Markdown 图片语法、HTML 或工具指令。" : "没有勾选内容，不重写已有正文；仅制作所选素材。必要口播和贴图文案在相应规格内保存，不覆盖正文。"}
${has("rich_article") ? "图文复用同一正文。导语之后，按内容给每个主要章节写具体的 Markdown 二级标题（## 小标题），让读者能从标题看出本节要解释什么。同一章节可有多个自然段。小标题独占一行，下一行直接接本节首段，两者之间不留空行，保持按空行计算的插图段号。提交文字审校前检查小标题与本节内容是否相符。正文保留清楚的导语、留白、来源和事实边界。生成解释机制的插图，用 composition_save.richArticle 按正文空行分段序号安排插图。同时检查现有横版封面实际像素比例，只有约2.35:1时才复用，否则生成新封面（图片服务输入1536x1024，最终保存为宽幅）（format=cover_landscape、role=cover），登记 composition_save.coverLandscape；公众号/头条共用正文和插图；公众号宽封面绑定coverLandscape，头条封面按需单独生成并绑定coverToutiao；缺少正文、段落标题、插图或公众号封面不能标记图文完成。不把长文切成贴图脚本。" : "未选图文，不重做正文插图布局。"}
${has("cards") ? "贴图用于小红书轮播，每张只承担一个观点、证据或对照，文字清楚、顺序连贯；实际生成图片，用 composition_save.cards 按顺序登记，不能只保存策划。默认1024x1536，不用文章截图冒充。" : "未选贴图，不生成知识卡片。"}
 ${has("cover_portrait") ? "生成1024x1536竖封面，登记 coverPortrait。" : ""}${has("cover_toutiao") ? "头条文章封面必须以当前有效的公众号宽幅封面 coverLandscape 作为第一张参考图，通过 images/edits 重新适配，preserveLayout=false；缺失时先生成并绑定公众号封面，这是仅选头条时允许生成的必要前置素材。若本轮也重新生成公众号封面，必须等新图成功并绑定后再单独 media_prepare 头条计划，不并行生成；再生成 format=cover_toutiao、role=cover、size=1536x1024，最终中央裁切约839:654，保持元素、色彩和标题层级统一并把主体和文字放在中央安全区，登记coverToutiao。" : ""}${has("cover_toutiao_list") ? "头条列表缩略图同样先确保有效的公众号宽幅封面 coverLandscape，缺失时先生成并绑定，再单独 media_prepare 以它为第一张参考图，通过 images/edits、preserveLayout=false 适配约3:2版面，登记coverToutiaoList。" : ""}${has("cover_landscape") ? "重新生成横封面（服务端以1536x1024生成并居中裁为约2.35:1，主体和文字放在中央安全区），确认实际保存尺寸并登记 coverLandscape，报告输出尺寸而非图片服务输入尺寸。" : ""}
${has("video_landscape") || has("video_portrait") ? `视频优先保存renderer=storyboard结构化画面分镜（无需sceneCode）并调用实际语音和渲染工具；复杂连续机制动画才用ManimGL。${has("video_landscape") ? "横版用video_render_submit.spec.orientation=landscape（1920x1080）。" : ""}${has("video_portrait") ? "竖版用orientation=portrait（1080x1920）。" : ""}每方向独立成片与同向GPT Image封面首帧，使用composition_save.videos登记成片与封面；共享未变化的口播与证据，不重复生成语音。成片须可播放，ZIP仅为附件。` : "未选视频，不生成视频或语音。"}
先保存所选文字并调用delivery_save不传reportId保存初版，再独立审校文章。首轮未达标集中修改一次并复审；第二轮仍未达标立即停止本次生成和审校，保留已完成内容，不提交后续媒体。文字修复应一次处理所有实质问题，不为可选润色反复改写。随后按最新作品revision保存视觉规格、口播和场景，生成媒体并再次保存初版。文字任何修复会使原有规格失效，须核对并更新对应规格再提交；不能用旧规格批量试错。图片用image_generate_submit.format标注用途。复用未变化的合格素材，未选内容保留。composition_save只绑定当前有效素材与正文段落，不能伪造完成。独立审校最多两轮，实际看图/听音范围如实记录；不得因可预览就宣称通过。图片/视频审校由设置控制，默认关闭，开启后同一素材最多一次；未审校明确标记，不阻断初版保存。文字通过后可保存文本已通过的本地版本，外部发布仍需明确指令。以10分钟完成为目标，30分钟硬截止。`;
}
