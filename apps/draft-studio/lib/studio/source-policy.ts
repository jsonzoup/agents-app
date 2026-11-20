import type { SourceFeed } from "./sources";

export const sourcePolicyVersion = "2026-11-01.6";
export type SourcePolicy = { id: string; method: string; collect: string; paths: readonly string[]; hardPaths?: readonly string[]; hosts?: readonly string[]; topicRequired?: boolean; discoveryOnly?: boolean; blocked?: string; extract: string };
const rules: SourcePolicy[] = [];
const add = (ids: string[], method: string, collect: string, paths: string[], options: Partial<SourcePolicy> = {}) => {
  for (const id of ids) rules.push({ id, method, collect, paths, extract: "只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。", ...options });
};
add(["hf-blog"], "官方 RSS → 博客正文", "模型、训练、推理与工程研究", ["^/blog/(?:[^/]+/)?[^/]+/?$"]);
add(["openreview"], "论文 forum?id → 同 ID PDF", "AI 论文全文和实验限制", ["^/(?:forum|pdf)\\?id=[A-Za-z0-9_-]+$"] , { extract: "按页提取论文 PDF；站点公告、用户论坛和服务条款排除。" });
add(["artificial-analysis"], "评测文章目录 → 具体评测文章", "模型评测方法、性能和价格研究", ["^/articles/[^/]+/?$"]);
add(["anthropic-engineering"], "Engineering 栏目 → engineering/research 具体文章", "Agent、上下文、开发与运行工程", ["^/(?:engineering|research)/[^/]+/?$"]);
add(["simon-willison"], "Atom → 日期文章", "AI 工具实测、提示注入与工程经验", ["^/\\d{4}/[A-Za-z]+/\\d{1,2}/[^/]+/?$"], { topicRequired: true });
add(["chip-huyen"], "RSS；失败回到博客目录 → 日期文章", "AI 工程、评估与生产落地", ["^/+\\d{4}/\\d{2}/\\d{2}/[^/]+\\.html$"]);
add(["eugene-yan"], "RSS → writing 文章", "推荐、机器学习系统、LLM 评估", ["^/writing/[^/]+/?$"], { topicRequired: true });
add(["vllm"], "官方博客 → vllm.ai/blog 日期正文", "推理、部署、吞吐与成本", ["^/blog/(?:\\d{4}/\\d{2}/\\d{2}/)?[^/]+(?:\\.html)?/?$"], { hosts: ["vllm.ai", "blog.vllm.ai"] });
for (const [id, repository] of [["langchain-releases", "langchain-ai/langchain"], ["sglang-releases", "sgl-project/sglang"], ["vllm-releases", "vllm-project/vllm"]])
  add([id], "GitHub Releases API → 非草稿 tag", "真实版本变更、修复与兼容条件", [`^/${repository}/releases/tag/[^/]+$`], { extract: "使用发布 API 的 body；只读说明，不下载代码、二进制和资产。" });
add(["cursor-changelog"], "Changelog → 具体更新", "开发工具能力与使用限制", ["^/changelog/[^/]+/?$"]);
for (const [id, organization] of [["deepseek-projects", "deepseek-ai"], ["moonshot-projects", "MoonshotAI"]])
  add([id], "官方组织仓库 → README/技术文档", "官方 AI 开源项目的机制、用途与限制", [`^/${organization}/[^/]+/?$`, `^/${organization}/[^/]+/blob/[^/]+/(?:README[^/]*|docs/.+\\.(?:md|mdx|rst|txt))$`] , { extract: "公开 GitHub API 读取 README/docs 原文；不抓组织介绍、Issue、用户主页、LICENSE 或代码目录。" });
add(["qwen-blog"], "官方博客具体文章；SPA 无公开发现结果则待适配", "Qwen 模型发布、能力与技术报告", ["^/blog/[^/]+/?$", "^/blog\\?id=[^&]+$"]);
add(["zai-docs"], "文档导航 → 指定技术章节", "API 能力、模型、工具调用与 Agent 集成", ["^/(?:guides|api-reference|api|devpack|scenarios)/.+$"]);
add(["sequoia-stories"], "Stories 卡片 → article 具体文章", "AI 公司经营、产业机制与资本研究", ["^/article/[^/]+/?$"], { topicRequired: true });
add(["anthropic-research"], "Research 栏目 → 具体研究", "模型、安全、可解释性与 Agent 研究", ["^/research/[^/]+/?$"]);
add(["tldr-ai"], "AI 每日档案 → 日期简报 → 相关原文", "AI 每日技术与商业线索", ["^/ai/\\d{4}-\\d{2}-\\d{2}/?$"] , { extract: "简报仅作线索，逐条读取外链全文，不将摘要算独立证据。", discoveryOnly: true });
add(["the-batch"], "周报目录 → 具体一期/文章", "AI 技术、行业应用与吴恩达评论", ["^/the-batch/[^/]+/?$"] , { topicRequired: true });
add(["qbitai"], "首页文章卡片 → 日期文章", "中文 AI 技术、公司与应用报道", ["^/\\d{4}/\\d{2}/\\d+\\.html$"], { topicRequired: true });
add(["openai-news"], "官方 RSS → index 文章", "模型、研究、产品变更与实际社会影响", ["^/index/[^/]+/?$"]);
add(["anthropic-news"], "News → 单篇发布", "Claude 产品、研究与经营动态", ["^/news/[^/]+/?$"]);
add(["deepmind"], "官方目录 → DeepMind / Google 研究发布", "模型、科学 AI、机器人与安全", ["^/(?:discover/blog|blog)/[^/]+/?$", "^/innovation-and-ai/(?:models-and-research|technology)/.+$"], { hosts: ["deepmind.google", "blog.google"], topicRequired: true });
add(["meta-ai"], "AI 博客 → 单篇技术发布", "Meta 模型与开源研究", ["^/blog/[^/]+/?$"]);
add(["nvidia"], "Newsroom → news 单篇", "AI 算力、芯片、模型与行业部署", ["^/news/[^/]+/?$"], { topicRequired: true, extract: "读取 .article-body；排除媒体下载、人物简历、图片库与联系人组件。" });
add(["arxiv-ai", "arxiv-cl", "arxiv-lg"], "分类 RSS/目录 → abs → PDF/HTML 全文", "cs.AI / cs.CL / cs.LG 对应论文全文", ["^/(?:abs|pdf|html)/(?:\\d{4}\\.\\d{4,5}(?:v\\d+)?|[a-z-]+/\\d+)(?:\\.pdf)?$"], { extract: "保留 PDF 页码，摘要不代替全文；无文本扫描件不入库。" });
add(["hacker-news"], "AI RSS → 外部文章线索", "开发者讨论中值得追问的 AI 问题", [], { discoveryOnly: true, extract: "讨论页、票数与摘要只作线索；小墨按研究问题选择外链全文，不自动整站入库。" });
add(["world-labs"], "Blog → 单篇", "空间智能、世界模型与产品实践", ["^/blog/[^/]+/?$"]);
add(["karpathy"], "个人文章目录 → 日期技术文章", "神经网络机制、教育与 Agent 思考", ["^/\\d{4}/\\d{2}/\\d{2}/[^/]+/?$"], { hosts: ["karpathy.github.io"], extract: "文章正文；课程主页、视频清单、个人简介不作为知识正文。" });
add(["lilian-weng"], "官方 Atom → posts 日期综述", "Agent、强化学习、安全与技术综述", ["^/posts/\\d{4}-\\d{2}-\\d{2}-[^/]+/?$"]);
add(["raschka", "mollick", "latent-space", "interconnects"], "公开 RSS → /p/ 单篇", "AI 技术、使用实测、工程与商业评论", ["^/p/[^/]+/?$"], { topicRequired: true, extract: "仅公开完整正文；付费预览、订阅落地页与播客目录排除。" });
add(["a16z"], "AI 专题文章卡片 → 具体长文，根级 URL 须正文具备 AI 主题", "AI 商业模式、市场数据与产业研究", ["^/[^/]+/?$", "^/ai/[^/]+/?$"], { topicRequired: true });
add(["deepseek-models"], "官方模型列表 → 模型卡 README", "DeepSeek 模型能力、训练与使用限制", ["^/deepseek-ai/[^/]+(?:/raw/main/README\\.md)?/?$"], { extract: "读取模型卡原文；权重、文件列表、Spaces 与用户页面排除。" });
add(["qwen-research"], "旧研究博客/新研究入口 → 具体文章", "Qwen 技术报告与研究发布", ["^/blog/[^/]+/?$", "^/research/[^/]+/?$"], { hosts: ["qwenlm.github.io", "qwen.ai"], extract: "新站若依赖客户端接口则标记待适配，不拿重定向说明或主页当全文。" });
add(["vercel-blog"], "Blog → 单篇", "AI SDK、Agent、开发工作流", ["^/blog/[^/]+/?$"], { topicRequired: true });
add(["hf-learn"], "Learn → 课程文字章节", "LLM、Agent、深度学习技术章节", ["^/learn/(?:llm-course|agents-course|deep-rl-course|deep-rl-course-v2|diffusion-course|audio-course|computer-vision-course)/.+$"]);
add(["distill"], "研究文章目录 → 年份/文章", "可解释机器学习与机制分析", ["^/\\d{4}/[^/]+(?:/[^/]+)?/?$"], { topicRequired: true });
add(["nist"], "AI 专题 → 技术报告/新闻/公开出版物", "AI 测量、安全与标准研究", ["^/(?:news-events/news/\\d{4}/\\d{2}|publications)/[^/]+/?$", "^/itl/ai-risk-management-framework/.+$"], { topicRequired: true });
add(["cac"], "公开政策新闻 → 日期单篇", "人工智能政策、监管与实际社会影响", ["^/\\d{4}-\\d{2}/\\d{2}/c_\\d+\\.htm$"], { topicRequired: true });
add(["landing-ai"], "技术博客 → 单篇", "视觉 AI、文档智能与部署案例", ["^/(?:blog|blogs|case-studies)/[^/]+/?$"], { topicRequired: true });
add(["microsoft-research"], "Research blog → 单篇", "模型、系统与科学 AI 研究", ["^/en-us/research/blog/[^/]+/?$"], { topicRequired: true });
add(["google-research"], "Research blog → 单篇", "模型、科学与工程研究", ["^/blog/[^/]+/?$"]);
add(["hf-papers"], "Daily Papers → 论文 ID → arXiv PDF", "论文全文；HF 摘要与讨论不作证据", ["^/papers/\\d{4}\\.\\d{4,5}$"], { discoveryOnly: true });
add(["acl"], "最近会议目录 → 论文 ID → PDF", "语言模型和自然语言处理论文", ["^/(?:\\d{4}\\.[a-z0-9-]+\\.[1-9]\\d*|[A-Z]\\d{2}-\\d{4})(?:\\.pdf)?/?$"], { extract: "PDF 页码和正文；编号 0 的整卷前言、会议信息、人员名单和卷目录排除。" });
add(["aaai"], "AAAI 论文集 → 单篇 PDF", "AI 学术论文全文", ["^/index\\.php/[^/]+/article/(?:view|download)/\\d+(?:/\\d+)?$"], { hosts: ["ojs.aaai.org"], extract: "仅论文集文章/PDF，不抓协会介绍、历史委员会、章程和会员规则。" });
add(["neurips", "icml", "iclr"], "会议目录只发现论文 → OpenReview/论文集 PDF", "具体论文，不采会议运营页面", [], { discoveryOnly: true, extract: "先解析论文目标再读取全文；会议主页、日程、场地、赞助、奖项页面不入库。" });
add(["nature-mi", "reuters", "ft", "mit-tr", "bloomberg", "wired"], "保持排除", "不自动采集", [], { blocked: "未隔离出已核实免费完整正文栏目，收费和登录内容排除。" });
add(["stanford-hai"], "News → 单篇 AI 研究/影响文章", "AI 研究与社会影响", ["^/news/[^/]+/?$"], { topicRequired: true });
add(["mit-csail"], "News → 具体研究新闻", "AI 研究、机器人与系统", ["^/news/[^/]+/?$"], { topicRequired: true });
add(["stanford-cs229"], "课程目录 → notes PDF", "机器学习讲义全文", ["^/(?:notes[^/]*|materials)/[^?#]+\\.pdf$"], { extract: "仅课程讲义，学术诚信、考核规定、教师介绍和课程目录排除。" });
add(["harvard-cs50ai"], "课程目录 → lecture notes 文字正文", "搜索、推理、概率、学习与神经网络讲义", ["^/ai/(?:\\d{4}/)?notes/\\d+/?$"], { extract: "只读 notes；honesty、certificate、syllabus、projects 任务说明和视频目录排除。" });
add(["deeplearning-courses"], "课程目录只发现公开文字讲义", "不将课程营销页作为知识", [], { discoveryOnly: true });
add(["baai"], "研究新闻 → 具体研究成果", "模型、评测、具身智能研究", ["^/(?:news|research|blog)/[^/]+(?:\\.html)?/?$"], { topicRequired: true, extract: "尚需现场确认具体文章路径；白名单不匹配时待适配，不能退回整站采集。" });
add(["pku-ai"], "新闻栏目 → info 编号正文", "AI 研究成果与技术进展", ["^/info/\\d+/\\d+\\.htm$"], { topicRequired: true });
add(["techcrunch"], "AI 栏目 → 日期单篇", "AI 公司、产品和经营报道", ["^/\\d{4}/\\d{2}/\\d{2}/[^/]+/?$"], { topicRequired: true });
add(["verge"], "AI 栏目 → 单篇完整免费报道", "AI 产品、产业与社会影响", ["^/ai-artificial-intelligence/\\d+/[^/]+/?$"], { topicRequired: true });
add(["cnbc"], "Technology → 免费日期文章", "AI 经营、财报与算力产业", ["^/\\d{4}/\\d{2}/\\d{2}/[^/]+\\.html$"], { topicRequired: true });
add(["ap"], "AI hub → article 正文", "AI 产业与公共生活报道", ["^/article/[^/]+/?$"], { topicRequired: true });
add(["nvidia-blog"], "Blog → 单篇 AI 技术/产业文章", "芯片、模型、机器人与部署", ["^/blog/[^/]+/?$"], { topicRequired: true });
add(["nvidia-investors"], "Investor 新闻 → 具体季度财报", "AI 业务财务、收入与成本", ["^/news-and-events/press-releases/\\d{4}/[^/]+/default\\.aspx$", "^/financial-info/(?:quarterly-results|annual-reports-and-proxies)/.+\\.pdf$"], { topicRequired: true });
add(["stanford-vision"], "实验室论文清单 → 论文 PDF", "视觉、空间智能论文", ["^/.+\\.pdf$"], { topicRequired: true, extract: "实验室主页仅用于发现；个人介绍、招生与人员页面不入库。" });
add(["deepseek-api"], "更新目录 → news 日期公告/具体技术更新", "API 能力、模型行为与价格变更", ["^/news/news\\d+/?$", "^/updates/[^/]+/?$"]);
add(["venturebeat-ai"], "AI 栏目/RSS → 限定技术主题正文", "企业 AI、Agent、模型应用与成本", ["^/(?:ai|artificial-intelligence|generative-ai|machine-learning|data-infrastructure|infrastructure|technology)/[^/]+/?$"], { topicRequired: true, extract: "仅免费完整报道；429/安全检查页停止并保留失败原因，不绕过访问限制。" });
add(["ai-business"], "公开 RSS → 限定 AI 专题单篇", "企业 AI 治理、投入回报、模型与行业应用", ["^/(?:generative-ai|agentic-ai|foundation-models|machine-learning|artificial-intelligence|automation|robotics|cybersecurity|responsible-ai|ai-policy|data|nlp|computer-vision)/[^/]+/?$"], { topicRequired: true, extract: "RSS 只发现链接，不以其摘要作正文。403、验证码、登录或付费正文不归档。未列出的栏目待识别后扩展。" });
add(["the-rundown"], "公开新闻目录 → /news/ 单篇", "AI 模型、产品与产业变化，关键判断回溯原始报道", ["^/news/(?!about/?$|page(?:/|$)|images(?:/|$))[^/]+/?$"], { topicRequired: true, extract: "只读公开新闻正文；newsletter 摘要、广告、课程、工具目录与推广内容排除。转载与聚合不增加独立证据数。" });
add(["the-neuron"], "公开 Atom → news/newsletter 单篇", "AI 商业应用和技术更新，聚合内容作为线索", ["^/(?:news|newsletter)/(?![^/]*(?:dedicated-send|academy))[^/]+/?$"], { topicRequired: true, extract: "不将订阅简介当全文；广告专送和 Academy 营销排除。只有可读的免费完整单篇可归档，缺失正文或访问检查保持待验证，关键事实追溯其外链原文。" });

add(["aihot"], "官方 MCP → 六类 AI 动态及原始来源；热点、时间线与日周月报辅助研究", "教程、产品、行业、论文、模型、观点及事件脉络", [], { discoveryOnly: true, extract: "聚合摘要与 AI 综述不能作为独立原文；通过 aihot_query 发现并回溯原始发布，保留原帖与来源归属。" });
add(["ainews"], "公开新闻目录 → /p/ 单篇完整报道", "AI 技术、商业、产品与社会影响报道", ["^/p/[^/]+/?$"], { topicRequired: true, extract: "只读取完整公开文章主体，保留作者与日期；付费预览、订阅、播客目录与站点介绍排除。" });

export const sourcePolicies: readonly SourcePolicy[] = rules;
export function sourcePolicy(id: string) { return rules.find(rule => rule.id === id); }
/** Only server-validated declarations are stored on a feed. Hard exclusions survive upgrades. */
export function effectiveSourcePolicy(id: string, feed: Pick<SourceFeed, "smartPolicy">) {
  const base = sourcePolicy(id), smart = feed.smartPolicy;
  return smart ? { ...smart, id, hardPaths: base?.paths ?? smart.hardPaths, blocked: base?.blocked ?? smart.blocked, discoveryOnly: base?.discoveryOnly || smart.discoveryOnly,
    topicRequired: base?.topicRequired || smart.topicRequired } : base;
}
const aiTopic = /(?:\b(?:AI|AGI|LLM|RAG|GPT|GPU|CUDA|MoE|RLHF|DPO|PPO|inference|embedding|tokeni[sz]|transformer|robotics|agents?|neural|machine learning|deep learning|reinforcement learning|artificial intelligence|model training|openai|anthropic|deepseek|claude|gemini|qwen|llama|nvidia)\b|人工智能|大模型|语言模型|智能体|机器学习|深度学习|强化学习|神经网络|机器人|具身|算力|推理模型|模型训练|多模态|提示词|向量检索|知识图谱|数据中心)/i;
export function hasKnowledgeTopic(text: string) { return aiTopic.test(text); }
export function irrelevantPage(raw: string, title = "") {
  const url = new URL(raw);
  let p: string;
  try { p = decodeURIComponent(url.pathname); } catch { return "页面路径编码无效，不采集。"; }
  const github = url.hostname === "github.com" || url.hostname === "api.github.com";
  if (!github && /\/(?:about(?:-us)?|about-aaai|company|team|people|staff|bios?|careers?|jobs?|privacy(?:-policy)?|legal|terms(?:-(?:of-(?:use|service)|and-conditions))?|contact(?:-us)?|portfolio|partners?|sponsors?|advertis(?:e|ing)|subscribe|subscription|login|signin|signup|register|pricing|press-kit|media-kit|honesty|certificate|syllabus|关于我们|隐私政策|服务条款|用户协议)(?:\/|\.(?:html?|aspx?|php)$|$)/i.test(p)) return "站点介绍、条款、人员、招聘、营销或账户页面不采集。";
  if (/^(?:about(?: us)?|privacy policy|terms (?:of (?:use|service)|and conditions)|contact(?: us)?|careers|关于我们|隐私政策|服务条款|用户协议|联系我们|人才招聘|学术诚信)(?:\s*[|·–—-]|$)/i.test(title.trim())) return "页面主题属于站点运营信息，不是创作知识。";
  if (url.hash && !url.pathname.match(/\.(?:pdf|html?)$/i)) return "页内导航不能成为独立正文。";
  return undefined;
}
export function policyUrlAllowed(policy: SourcePolicy, feed: Pick<SourceFeed, "url">, raw: string) {
  if (policy.blocked || policy.discoveryOnly || irrelevantPage(raw)) return false;
  const url = new URL(raw), origin = new URL(feed.url);
  if (![origin.hostname, ...(policy.hosts ?? [])].includes(url.hostname) || url.protocol !== "https:") return false;
  if (policy.hardPaths && !policy.hardPaths.some(pattern => new RegExp(pattern).test(url.pathname + url.search) || new RegExp(pattern).test(url.pathname))) return false;
  return policy.paths.some(pattern => new RegExp(pattern).test(url.pathname + (url.search || "")) || new RegExp(pattern).test(url.pathname));
}
export function knowledgeDocumentReason(input: { url: string; title: string; text: string }, policy?: SourcePolicy) {
  const excluded = irrelevantPage(input.url, input.title); if (excluded) return excluded;
  if (policy?.blocked || policy?.discoveryOnly) return policy.blocked ?? "此入口只提供线索，必须继续读取具体知识原文。";
  const opening = input.text.slice(0, 1600);
  const substantiveAiSentences = opening.split(/[。！？.!?\n]+/).filter(sentence => sentence.trim().length >= (/[\u4e00-\u9fff]/.test(sentence) ? 24 : 60) && hasKnowledgeTopic(sentence));
  if (policy && ["a16z", "cac", "vercel-blog", "techcrunch", "cnbc", "ap", "pku-ai", "baai"].includes(policy.id) && !hasKnowledgeTopic(input.title) && substantiveAiSentences.length < 2) return "标题及正文开篇未充分说明 AI 相关知识，跳过；导航或页尾的 AI 字样不能充当正文依据。";
  if (policy?.topicRequired && !hasKnowledgeTopic(`${input.title}\n${input.text.slice(0, 1600)}`)) return "正文标题与开篇未说明 AI/机器学习相关知识，不自动归档。";
  return undefined;
}
export function catalogPolicyForUrl(raw: string, feeds: readonly { id: string; data: Pick<SourceFeed, "url" | "smartPolicy"> }[]) {
  const url = new URL(raw);
  const unique = [...new Map(feeds.map(feed => [feed.id, feed])).values()];
  const known = unique.filter(feed => effectiveSourcePolicy(feed.id, feed.data) && (new URL(feed.data.url).hostname === url.hostname || effectiveSourcePolicy(feed.id, feed.data)?.hosts?.includes(url.hostname)));
  const matched = known.map(feed => ({ feed, policy: effectiveSourcePolicy(feed.id, feed.data)! })).find(item => policyUrlAllowed(item.policy, item.feed.data, raw));
  return { known: known.length > 0, policy: matched?.policy };
}
