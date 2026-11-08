# 逐站知识抓取规则与实测

代码审查后执行规则已升级为 `2026-11-01.6`，补强运营页、手动来源继承、取消及去重边界。下方仍是 `.5` 的历史网络实测，未重新联网验证；修复记录见 [SOURCE_REVIEW_FIXES.md](./SOURCE_REVIEW_FIXES.md)。

规则版本：2026-11-01.5。公开网络实测；没有连接用户 Home、没有写入知识库、没有调用模型。单篇通过仅证明该样本可读取，不代表整站所有文章免费或有价值。

共同规则：不抓关于我们、服务条款、隐私、招聘、人员、公司目录、导航、广告、营销落地页；目录/RSS/论文摘要只作线索；正文仍检查主题、完整性和公开性。下列白名单由应用执行，不是仅有说明文字。未适配站点保持待适配，不用宽泛抓取凑数量。

| 来源 | 怎样发现 | 抓哪些知识 | 正文路径白名单 | 提取/限制 | 实测 |
|---|---|---|---|---|---|
| Hugging Face | 官方 RSS → 博客正文 | 模型、训练、推理与工程研究 | ^/blog/(?:[^/]+/)?[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · nemotron-halloween |
| OpenReview | 论文 forum?id → 同 ID PDF | AI 论文全文和实验限制 | ^/(?:forum\|pdf)\?id=[A-Za-z0-9_-]+$ | 按页提取论文 PDF；站点公告、用户论坛和服务条款排除。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| Artificial Analysis | 评测文章目录 → 具体评测文章 | 模型评测方法、性能和价格研究 | ^/articles/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Announcing Artificial Analysis Intelligence Index v5 \| Artificial Analysis |
| Anthropic Engineering | Engineering 栏目 → engineering/research 具体文章 | Agent、上下文、开发与运行工程 | ^/(?:engineering\|research)/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Redesigning source control at Anthropic \ Anthropic |
| Simon Willison | Atom → 日期文章 | AI 工具实测、提示注入与工程经验 | ^/\d{4}/[A-Za-z]+/\d{1,2}/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Release: datasette-llm 0.1a9 |
| Chip Huyen | RSS；失败回到博客目录 → 日期文章 | AI 工程、评估与生产落地 | ^/+\d{4}/\d{2}/\d{2}/[^/]+\.html$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Common pitfalls when building generative AI applications |
| Eugene Yan | RSS → writing 文章 | 推荐、机器学习系统、LLM 评估 | ^/writing/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 页面缺少足够正文，列表和搜索摘要不能作为原文。 |
| vLLM | 官方博客 → vllm.ai/blog 日期正文 | 推理、部署、吞吐与成本 | ^/blog/(?:\d{4}/\d{2}/\d{2}/)?[^/]+(?:\.html)?/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | temporarily_unavailable · Client network socket disconnected before secure TLS connection was established |
| LangChain Releases | GitHub Releases API → 非草稿 tag | 真实版本变更、修复与兼容条件 | ^/langchain-ai/langchain/releases/tag/[^/]+$ | 使用发布 API 的 body；只读说明，不下载代码、二进制和资产。 | temporarily_unavailable · 公开原文读取失败（HTTP 403）。 |
| SGLang Releases | GitHub Releases API → 非草稿 tag | 真实版本变更、修复与兼容条件 | ^/sgl-project/sglang/releases/tag/[^/]+$ | 使用发布 API 的 body；只读说明，不下载代码、二进制和资产。 | temporarily_unavailable · 公开原文读取失败（HTTP 403）。 |
| Cursor Changelog | Changelog → 具体更新 | 开发工具能力与使用限制 | ^/changelog/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Agent SDK · Cursor |
| DeepSeek Projects | 官方组织仓库 → README/技术文档 | 官方 AI 开源项目的机制、用途与限制 | ^/deepseek-ai/[^/]+/?$；^/deepseek-ai/[^/]+/blob/[^/]+/(?:README[^/]*\|docs/.+\.(?:md\|mdx\|rst\|txt))$ | 公开 GitHub API 读取 README/docs 原文；不抓组织介绍、Issue、用户主页、LICENSE 或代码目录。 | needs_adapter · 公开原文读取失败（HTTP 403）。 |
| Qwen | 官方博客具体文章；SPA 无公开发现结果则待适配 | Qwen 模型发布、能力与技术报告 | ^/blog/[^/]+/?$；^/blog\?id=[^&]+$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| Moonshot | 官方组织仓库 → README/技术文档 | 官方 AI 开源项目的机制、用途与限制 | ^/MoonshotAI/[^/]+/?$；^/MoonshotAI/[^/]+/blob/[^/]+/(?:README[^/]*\|docs/.+\.(?:md\|mdx\|rst\|txt))$ | 公开 GitHub API 读取 README/docs 原文；不抓组织介绍、Issue、用户主页、LICENSE 或代码目录。 | needs_adapter · 公开原文读取失败（HTTP 403）。 |
| Z.ai Docs | 文档导航 → 指定技术章节 | API 能力、模型、工具调用与 Agent 集成 | ^/(?:guides\|api-reference\|api\|devpack\|scenarios)/.+$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Quick Start - Overview - Z.AI DEVELOPER DOCUMENT |
| Sequoia | Stories 卡片 → article 具体文章 | AI 公司经营、产业机制与资本研究 | ^/article/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Access Granted: How Serval Is Transforming IT for the AI Age \| Sequoia Capital |
| Anthropic Research | Research 栏目 → 具体研究 | 模型、安全、可解释性与 Agent 研究 | ^/research/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · How Claude designed protein binders against scorpion neurotoxins \ Anthropic |
| TLDR AI | AI 每日档案 → 日期简报 → 相关原文 | AI 每日技术与商业线索 | ^/ai/\d{4}-\d{2}-\d{2}/?$ | 简报仅作线索，逐条读取外链全文，不将摘要算独立证据。 | temporarily_unavailable · Client network socket disconnected before secure TLS connection was established |
| The Batch | 周报目录 → 具体一期/文章 | AI 技术、行业应用与吴恩达评论 | ^/the-batch/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| 量子位 | 首页文章卡片 → 日期文章 | 中文 AI 技术、公司与应用报道 | ^/\d{4}/\d{2}/\d+\.html$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · 榜一，拿来吧你！智元这波双模型杀穿多榜榜单 &#8211; 量子位 |
| OpenAI | 官方 RSS → index 文章 | 模型、研究、产品变更与实际社会影响 | ^/index/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Community safety report and new protections for teens \| OpenAI |
| Anthropic | News → 单篇发布 | Claude 产品、研究与经营动态 | ^/news/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Investing in the public benefit \ Anthropic |
| Google DeepMind | 官方目录 → DeepMind / Google 研究发布 | 模型、科学 AI、机器人与安全 | ^/(?:discover/blog\|blog)/[^/]+/?$；^/innovation-and-ai/(?:models-and-research\|technology)/.+$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Introducing Gemini 4 Carbon |
| Meta AI | AI 博客 → 单篇技术发布 | Meta 模型与开源研究 | ^/blog/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 页面缺少足够正文，列表和搜索摘要不能作为原文。 |
| NVIDIA | Newsroom → news 单篇 | AI 算力、芯片、模型与行业部署 | ^/news/[^/]+/?$ | 读取 .article-body；排除媒体下载、人物简历、图片库与联系人组件。 | temporarily_unavailable · Client network socket disconnected before secure TLS connection was established |
| arXiv cs.AI | 分类 RSS/目录 → abs → PDF/HTML 全文 | cs.AI / cs.CL / cs.LG 对应论文全文 | ^/(?:abs\|pdf\|html)/(?:\d{4}\.\d{4,5}(?:v\d+)?\|[a-z-]+/\d+)(?:\.pdf)?$ | 保留 PDF 页码，摘要不代替全文；无文本扫描件不入库。 | sample_verified · 2610.40589 |
| Hacker News | AI RSS → 外部文章线索 | 开发者讨论中值得追问的 AI 问题 | 不直接归档 | 讨论页、票数与摘要只作线索；小墨按研究问题选择外链全文，不自动整站入库。 | discovery_only · 讨论页、票数与摘要只作线索；小墨按研究问题选择外链全文，不自动整站入库。 |
| World Labs | Blog → 单篇 | 空间智能、世界模型与产品实践 | ^/blog/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Atlas: A World Model for Spatial Intelligence \| World Labs |
| Andrej Karpathy | 个人文章目录 → 日期技术文章 | 神经网络机制、教育与 Agent 思考 | ^/\d{4}/\d{2}/\d{2}/[^/]+/?$ | 文章正文；课程主页、视频清单、个人简介不作为知识正文。 | sample_verified · A from-scratch tour of Bitcoin in Python |
| Lil’Log | 官方 Atom → posts 日期综述 | Agent、强化学习、安全与技术综述 | ^/posts/\d{4}-\d{2}-\d{2}-[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Harness Engineering for Self-Improvement \| Lil&#39;Log |
| Ahead of AI | 公开 RSS → /p/ 单篇 | AI 技术、使用实测、工程与商业评论 | ^/p/[^/]+/?$ | 仅公开完整正文；付费预览、订阅落地页与播客目录排除。 | sample_verified · Build Your Own Reasoning Model: A Full Video Course |
| One Useful Thing | 公开 RSS → /p/ 单篇 | AI 技术、使用实测、工程与商业评论 | ^/p/[^/]+/?$ | 仅公开完整正文；付费预览、订阅落地页与播客目录排除。 | sample_verified · 30 Months on the Exponential (in Charts) - by Ethan Mollick |
| a16z AI | AI 专题文章卡片 → 具体长文，根级 URL 须正文具备 AI 主题 | AI 商业模式、市场数据与产业研究 | ^/[^/]+/?$；^/ai/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 综合性网站的这篇标题未明确指向 AI 知识，先跳过；不能因页尾含 AI 导航就归档。 |
| Latent Space | 公开 RSS → /p/ 单篇 | AI 技术、使用实测、工程与商业评论 | ^/p/[^/]+/?$ | 仅公开完整正文；付费预览、订阅落地页与播客目录排除。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| Interconnects | 公开 RSS → /p/ 单篇 | AI 技术、使用实测、工程与商业评论 | ^/p/[^/]+/?$ | 仅公开完整正文；付费预览、订阅落地页与播客目录排除。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| DeepSeek 模型与报告 | 官方模型列表 → 模型卡 README | DeepSeek 模型能力、训练与使用限制 | ^/deepseek-ai/[^/]+(?:/raw/main/README\.md)?/?$ | 读取模型卡原文；权重、文件列表、Spaces 与用户页面排除。 | sample_verified · deepseek-ai/DeepSeek-V4.1-Flash-1017 · Model Card |
| Qwen Research | 旧研究博客/新研究入口 → 具体文章 | Qwen 技术报告与研究发布 | ^/blog/[^/]+/?$；^/research/[^/]+/?$ | 新站若依赖客户端接口则标记待适配，不拿重定向说明或主页当全文。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| arXiv cs.CL | 分类 RSS/目录 → abs → PDF/HTML 全文 | cs.AI / cs.CL / cs.LG 对应论文全文 | ^/(?:abs\|pdf\|html)/(?:\d{4}\.\d{4,5}(?:v\d+)?\|[a-z-]+/\d+)(?:\.pdf)?$ | 保留 PDF 页码，摘要不代替全文；无文本扫描件不入库。 | sample_verified · 2610.40655 |
| arXiv cs.LG | 分类 RSS/目录 → abs → PDF/HTML 全文 | cs.AI / cs.CL / cs.LG 对应论文全文 | ^/(?:abs\|pdf\|html)/(?:\d{4}\.\d{4,5}(?:v\d+)?\|[a-z-]+/\d+)(?:\.pdf)?$ | 保留 PDF 页码，摘要不代替全文；无文本扫描件不入库。 | sample_verified · 2610.40654 |
| vLLM Releases | GitHub Releases API → 非草稿 tag | 真实版本变更、修复与兼容条件 | ^/vllm-project/vllm/releases/tag/[^/]+$ | 使用发布 API 的 body；只读说明，不下载代码、二进制和资产。 | temporarily_unavailable · 公开原文读取失败（HTTP 403）。 |
| Vercel Blog | Blog → 单篇 | AI SDK、Agent、开发工作流 | ^/blog/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Introducing Virtual Models on AI Gateway - Vercel |
| Hugging Face Learn | Learn → 课程文字章节 | LLM、Agent、深度学习技术章节 | ^/learn/(?:llm-course\|agents-course\|deep-rl-course\|deep-rl-course-v2\|diffusion-course\|audio-course\|computer-vision-course)/.+$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| Distill | 研究文章目录 → 年份/文章 | 可解释机器学习与机制分析 | ^/\d{4}/[^/]+(?:/[^/]+)?/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 正文标题与开篇未说明 AI/机器学习相关知识，不自动归档。 |
| NIST AI | AI 专题 → 技术报告/新闻/公开出版物 | AI 测量、安全与标准研究 | ^/(?:news-events/news/\d{4}/\d{2}\|publications)/[^/]+/?$；^/itl/ai-risk-management-framework/.+$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 这是目录、聚合或链接列表，请读取其中具体文章的完整正文。 |
| 国家网信办 | 公开政策新闻 → 日期单篇 | 人工智能政策、监管与实际社会影响 | ^/\d{4}-\d{2}/\d{2}/c_\d+\.htm$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 综合性网站的这篇标题未明确指向 AI 知识，先跳过；不能因页尾含 AI 导航就归档。 |
| LandingAI | 技术博客 → 单篇 | 视觉 AI、文档智能与部署案例 | ^/(?:blog\|blogs\|case-studies)/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · How Autyn Cut  Loan Processing  from 2 Hours to 2 Minutes at 98% Accuracy - LandingAI |
| Microsoft Research | Research blog → 单篇 | 模型、系统与科学 AI 研究 | ^/en-us/research/blog/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | temporarily_unavailable · URI malformed |
| Google Research | Research blog → 单篇 | 模型、科学与工程研究 | ^/blog/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Research@ 2026: 10 ways we&#x27;re amplifying human ingenuity |
| Hugging Face Papers | Daily Papers → 论文 ID → arXiv PDF | 论文全文；HF 摘要与讨论不作证据 | ^/papers/\d{4}\.\d{4,5}$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | discovery_only · 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 |
| ACL Anthology | ACL 论文 ID → PDF | 语言模型和自然语言处理论文 | ^/(?:\d{4}\.[a-z0-9-]+\.\d+\|[A-Z]\d{2}-\d{4})(?:\.pdf)?/?$ | PDF 页码和正文；会议信息、人员名单和卷目录排除。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| NeurIPS | 会议目录只发现论文 → OpenReview/论文集 PDF | 具体论文，不采会议运营页面 | 不直接归档 | 先解析论文目标再读取全文；会议主页、日程、场地、赞助、奖项页面不入库。 | discovery_only · 先解析论文目标再读取全文；会议主页、日程、场地、赞助、奖项页面不入库。 |
| ICML | 会议目录只发现论文 → OpenReview/论文集 PDF | 具体论文，不采会议运营页面 | 不直接归档 | 先解析论文目标再读取全文；会议主页、日程、场地、赞助、奖项页面不入库。 | discovery_only · 先解析论文目标再读取全文；会议主页、日程、场地、赞助、奖项页面不入库。 |
| ICLR | 会议目录只发现论文 → OpenReview/论文集 PDF | 具体论文，不采会议运营页面 | 不直接归档 | 先解析论文目标再读取全文；会议主页、日程、场地、赞助、奖项页面不入库。 | discovery_only · 先解析论文目标再读取全文；会议主页、日程、场地、赞助、奖项页面不入库。 |
| AAAI | AAAI 论文集 → 单篇 PDF | AI 学术论文全文 | ^/index\.php/[^/]+/article/(?:view\|download)/\d+(?:/\d+)?$ | 仅论文集文章/PDF，不抓协会介绍、历史委员会、章程和会员规则。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| Nature Machine Intelligence | 保持排除 | 不自动采集 | 不直接归档 | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | excluded · 未隔离出已核实免费完整正文栏目，收费和登录内容排除。 |
| Stanford HAI | News → 单篇 AI 研究/影响文章 | AI 研究与社会影响 | ^/news/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · How AI Is Accelerating Scientific Discovery \| Stanford HAI |
| MIT CSAIL | News → 具体研究新闻 | AI 研究、机器人与系统 | ^/news/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · This design software reimagines everyday objects as self-aware devices \| MIT CSAIL |
| Stanford CS229 | 课程目录 → notes PDF | 机器学习讲义全文 | ^/(?:notes[^/]*\|materials)/[^?#]+\.pdf$ | 仅课程讲义，学术诚信、考核规定、教师介绍和课程目录排除。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| Harvard CS50 AI | 课程目录 → lecture notes 文字正文 | 搜索、推理、概率、学习与神经网络讲义 | ^/ai/(?:\d{4}/)?notes/\d+/?$ | 只读 notes；honesty、certificate、syllabus、projects 任务说明和视频目录排除。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| DeepLearning.AI 课程 | 课程目录只发现公开文字讲义 | 不将课程营销页作为知识 | 不直接归档 | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | discovery_only · 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 |
| 北京智源研究院 | 研究新闻 → 具体研究成果 | 模型、评测、具身智能研究 | ^/(?:news\|research\|blog)/[^/]+(?:\.html)?/?$ | 尚需现场确认具体文章路径；白名单不匹配时待适配，不能退回整站采集。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| 北大人工智能研究院 | 新闻栏目 → info 编号正文 | AI 研究成果与技术进展 | ^/info/\d+/\d+\.htm$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 这是目录、聚合或链接列表，请读取其中具体文章的完整正文。 |
| Reuters Technology | 保持排除 | 不自动采集 | 不直接归档 | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | excluded · 未隔离出已核实免费完整正文栏目，收费和登录内容排除。 |
| Financial Times Technology | 保持排除 | 不自动采集 | 不直接归档 | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | excluded · 未隔离出已核实免费完整正文栏目，收费和登录内容排除。 |
| MIT Technology Review | 保持排除 | 不自动采集 | 不直接归档 | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | excluded · 未隔离出已核实免费完整正文栏目，收费和登录内容排除。 |
| TechCrunch AI | AI 栏目 → 日期单篇 | AI 公司、产品和经营报道 | ^/\d{4}/\d{2}/\d{2}/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · Apple CEO says the company doesn’t ‘want to ship AI for AI’s sake’ \| TechCrunch |
| Bloomberg Technology | 保持排除 | 不自动采集 | 不直接归档 | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | excluded · 未隔离出已核实免费完整正文栏目，收费和登录内容排除。 |
| WIRED AI | 保持排除 | 不自动采集 | 不直接归档 | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | excluded · 未隔离出已核实免费完整正文栏目，收费和登录内容排除。 |
| The Verge AI | AI 栏目 → 单篇完整免费报道 | AI 产品、产业与社会影响 | ^/ai-artificial-intelligence/\d+/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 原文受付费或登录限制，不能作为证据。 |
| CNBC Technology | Technology → 免费日期文章 | AI 经营、财报与算力产业 | ^/\d{4}/\d{2}/\d{2}/[^/]+\.html$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 原文受付费或登录限制，不能作为证据。 |
| AP Artificial Intelligence | AI hub → article 正文 | AI 产业与公共生活报道 | ^/article/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | temporarily_unavailable · 公开原文读取失败（HTTP 403）。 |
| NVIDIA 技术博客 | Blog → 单篇 AI 技术/产业文章 | 芯片、模型、机器人与部署 | ^/blog/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · How Developers Turn Ideas Into Simulations With Frontier AI Agents \| NVIDIA Blog |
| NVIDIA Investor Relations | Investor 新闻 → 具体季度财报 | AI 业务财务、收入与成本 | ^/news-and-events/press-releases/\d{4}/[^/]+/default\.aspx$；^/financial-info/(?:quarterly-results\|annual-reports-and-proxies)/.+\.pdf$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | needs_adapter · 入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。 |
| Stanford Vision Lab | 实验室论文清单 → 论文 PDF | 视觉、空间智能论文 | ^/.+\.pdf$ | 实验室主页仅用于发现；个人介绍、招生与人员页面不入库。 | temporarily_unavailable · Client network socket disconnected before secure TLS connection was established |
| DeepSeek API 更新 | 更新目录 → news 日期公告/具体技术更新 | API 能力、模型行为与价格变更 | ^/news/news\d+/?$；^/updates/[^/]+/?$ | 只读取完整文章主体；保留发布日期、作者和原文定位。目录、卡片和脚本数据不作正文。 | sample_verified · DeepSeek-V4.1-Flash: Smarter, Faster, More Efficient \| DeepSeek API Docs |

完整逐站入口、允许/拒绝样本和失败原因见 SOURCE_POLICY_AUDIT.json。GitHub 官方组织/仓库范围在实测后进一步收紧，未重新发起网络审计。
