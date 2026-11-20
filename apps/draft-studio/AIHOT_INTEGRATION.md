# AIHot 与 AiNews

AIHot 作为研究发现入口，AiNews 作为可验证的公开全文信源。上游 deepseek-harness 未作修改。

AI 动态六类均覆盖：教程 tip、产品 ai-products、行业 industry、论文 paper、模型 ai-models、观点 opinion。分类研究使用 latest + mode=all，避免只看精选；按研究问题选择，不强制每轮遍历六类。观点用于问题发现、解释、分歧和故事切口，保留人物、原文、时间、依据与判断属性，不把观点当作已证实事实。论文分类里的报道或社交解读仍需追到原论文。

2026-11-12 00:58（北京时间）已逐类调用官方 MCP 实测：六类各返回3条，检查响应分类一致、非空条目、来源、发布时间、AIHot 链接和原文链接。`source_connection/aihot` 保存逐类结果及样本；`source_feed/aihot` 状态为 connected，页面显示“线索源 · 已接入”。每次重新检测保存实际结果，失败类如实标明，不使用 HTTP 成功或空列表冒充可用。分类查询省略 mode 时默认 all，明确 selected 时尊重调用方选择。

信源页 AIHot 专属卡片展示六类结果和“重新检测六类连接”；批量全文智能识别跳过已对接的 AIHot，避免错误尝试为聚合页建立全文规则。全文采集的 enabled=false 与 MCP 可用独立：不伪造全文已验证或自动采集已启用。

部署后于 2026-11-12 01:08（北京时间）通过生产端点 `POST /api/studio/source-feeds/aihot/check` 再次实测：HTTP 200，六类各返回3条，逐类324–930ms（首次）及459–839ms（部署后）；列表持久状态 connected，信源页面 HTTP 200。最新回执见 `AIHOT_SIX_CATEGORY_VERIFICATION_2026-11-12.json`。相关32项测试、typecheck、生产构建均通过；部署前确认无运行中的任务并保存会话检查点，已切换生产构建 `.next-aihot-six-20261112`。

`aihot_query` 通过 MCP SDK 按需连接官方 `https://aihot.news/api/mcp`，映射 latest、search、hot、story、daily、weekly、monthly 七个官方只读工具。默认精选8条；人物 X 观点用 opinion 分类与人物关键词。官方另外三个额度重置跟踪工具与创作无关，未开放。无需密钥，不向远端发送模型配置或应用会话令牌。

按问题执行，单轮最多12个未缓存调用，沿用用户新消息重置额度的现有机制。连接及调用总限20秒；不自动循环重试，失败可继续通用搜索。新闻缓存60秒，周期报告30分钟，过期重查，失败不缓存。每次结果不超过48000字符，较大 MCP 结果由现有 artifact 机制持久保存并按需阅读。热点嗅探同时读取官方 Top10 JSON，只保留名次，不把信源数、讨论数伪装成热度。

AIHot 汇总条目不进入全文证据白名单；保留发现及原文链接，用现有 web_read 核实完整原文、入库并关联词条。模型榜单与价格目前无官方 API，models/prices/rules 三个操作读取固定官方网页主体并标为非证据快照，不将价格、名次和覆盖率脱离口径。独立审校不开放 AIHot 工具。

`draft-studio-aihot` 是应用适配技能。官方 Skill 三个文件在 references/official 原样保留，下载时按官方 manifest.sha256 校验。原始地址 https://aihot.news/aihot-skill/ 。应用启动一次性为现有人设添加技能和工具；后续用户关闭会被尊重。旧工作会话下次恢复时生成新能力快照，保留旧快照；独立审校的冻结输入不因此改变。

AiNews 从公开首页发现 /p/ 文章。专用正文选择器支持 Beehiiv 的 dream-post-content-doc。付费墙检测忽略该站脚本内未使用的翻译模板，但保留可见访问限制与 isAccessibleForFree=false 检测。实测公开正文6651字符；/hello-agents、订阅页、播客目录不作为正文归档。

使用 `node --import tsx scripts/connect-aihot-sources.ts --apply` 添加/校验这两个来源，不重置整个信源目录，不触发模型或媒体生成，保留手动停用与删除。AIHot 在全文采集开关上保持关闭，因为它是已接通的 MCP/热点发现入口；AiNews 需真实正文验证后启用。

AIHot 条款 https://aihot.news/terms 允许组织内部研究、知识与决策用途免费使用；对外商业再分发、数据产品和代理服务需另外授权。官方 Skill 的 MIT 许可仅覆盖技能文件，不覆盖服务数据及第三方原文。创作仍需原文核实、独立表达与恰当归属。
