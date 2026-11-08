# 2026-11-01 商业媒体与简报信源补充

用户提供的 14 个入口（Google Research 与 DeepMind 分别计入）中，已有 TechCrunch、Bloomberg、MIT Technology Review、TLDR AI、The Batch、OpenAI、Anthropic、Google Research、DeepMind、NVIDIA Blog，不重复新建。Bloomberg/MIT TR 仍遵循此前付费/登录内容排除政策，不因为再次推荐就解除限制。

新增四个来源及各自规则：

| 来源 | 入口与正文范围 | 应用抓取链路实测 |
|---|---|---|
| VentureBeat AI | `/category/ai/` 与该栏目 RSS；仅限定 AI/技术主题单篇 | 429，保持待验证，不绕过安全检查 |
| AI Business | `/rss.xml`；限定 generative-ai、foundation-models、agentic-ai、cybersecurity 等专题正文 | 一篇公开完整正文抽样通过；正文使用 `ArticleBase-BodyContent`，排除外层导航和推广 |
| The Rundown AI | `/news`；仅 `/news/slug`，排除 about、图片和目录 | 一篇公开完整正文抽样通过；判断回溯原始出处，聚合不增加独立证据数 |
| The Neuron | `/feed/` Atom；news/newsletter 单篇，排除 Academy/广告专送 | 订阅发现成功，两篇正文 403，保持待验证 |

公开网络报告见 `SOURCE_ADDITIONS_VERIFICATION.json`。通过表示具体样本可提取，不代表整站都免费或每篇都合格。未调用模型、未绕过登录/付费限制。检查使用隔离 Home；随后通过本地应用新增四条用户明确请求的信源，均保留待验证、未启用，没有批量抓取或自动触发付费识别。

当前本地记录（稳定 ID）：

- VentureBeat AI：`custom-06275750-a7aa-4452-b29b-90b6e319a250`
- AI Business：`custom-0affa08b-ce02-4bd8-ac04-ee6d739e23e9`
- The Rundown AI：`custom-32de2083-e856-4f96-b589-640ba8eb5df0`
- The Neuron：`custom-3c854fe6-6106-44cb-93ec-01071234986e`

目录同时增加四个候选与分类。目录初始化会识别现有手动添加的相同栏目（忽略结尾斜杠）并复用其 ID、正文验证、开关和规则，只补缺少的分类/观察视角，不重复添加；同域的不同栏目保留。新增规则不改变既有站点规则版本，避免无关来源被整体停用。

验证涵盖逐站路径正反例、导航/广告正文隔离、目录重复初始化、手动信源去重及同站多栏目保留。此轮应用代码尚未切换到 8794；四条来源数据已通过现有服务加入，新的专站抓取规则和提取修复需更新服务后生效。

来源管理/政策/提取测试 26 项（1630 断言）通过；来源管理/原生识别补充回归 19 项（229 断言）通过。类型检查及独立生产构建 `.next-source-additions` 通过（BUILD_ID `Eo197LW5C5XzjmGNg4gOX`），隔离生产 HTTP 检查通过：目录 79 条，删除后初始化不复活且维持 78 条；零模型调用，未触及用户 Home。仅本次构建自动加入的配置项已撤回。
