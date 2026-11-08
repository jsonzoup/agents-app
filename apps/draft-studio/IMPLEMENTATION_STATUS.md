# Draft Studio 逐项实施与验收台账

最新综合审查与回归结果：[2026-11-01 综合审查](./COMPREHENSIVE_REVIEW_2026-11-01.md)。本轮缺陷已修复，未关闭原有未实现或缺少真实验收的项目；8794 服务尚未切换本轮构建。

主规格：[DEVELOPMENT_DESIGN.md](./DEVELOPMENT_DESIGN.md)，覆盖全部 **47 项**。每行针对整项状态，当前没有任何一项仅凭页面、设计或模拟通过就标记“最终完成”。实际应用在工作区根目录 `apps/draft-studio/`；上游只读，用户 Home 未迁移，未切换生产。

最新决定：常驻对象级 Harness；一文一主 session；真实听音本轮不验证，C6/H7 相关子项明确待验证；年度 SQLite 分库延后，当前做查询、索引和容量诊断。

最新集成调整：运行时直接组合官方插件，不新增 `kernel.json`；聊天、思考、工具树、问答、输入编辑器和发送状态机复用 DSH 实现。系统/技能/内部上下文在公开快照与 SSE 边界隐藏，原始日志保留。详细边界、来源与测试见 [DSH 集成说明](./lib/dsh-ui/README.md)。这次集成不改变其他 47 项尚未完成的真实验收状态。

本轮验证明细见 [HARNESS_UI_VERIFICATION.md](./HARNESS_UI_VERIFICATION.md)：87 项服务端测试、7 项原生 UI 交互测试及隔离 HTTP 冒烟通过。浏览器被 Work 设置禁用，旧服务仍有待回答的运行会话，尚未切换生产。

## 证据索引

2026-11-05 v84：[MiMo 容量与视频执行可靠性](./VIDEO_RELIABILITY_V84.md)、[上线证据](./MIMO_CAPACITY_V84_LIVE.json)。修复 MiMo 64K/8K 错误声明、压缩丢失完整任务 ID、封面未绑定导致拒绝渲染、文字审校关闭后整任务被取消等问题。78 项服务端/行为回归、5 项 UI 交互通过；真实 Token Plan 两次原生请求携带 128K 输出上限并完成工具闭环。已安全重启上线，实际文章上下文接口返回 1M 容量，现有 81 秒成片绑定与下载通过。未进行完整 1M/128K 压力测试、真实听音或新一轮完整媒体生成，不能据此宣称统计成功率或全部验收完成。

2026-11-05 视频成片专项：[VIDEO_FLOW_V82.md](./VIDEO_FLOW_V82.md)、[正式任务证据](./VIDEO_FLOW_V82_LIVE.json)。C3/C6/H3 相关子项已增加真实正式 API 证据：九幕竖版视频 90.27 秒、7 分 39 秒完成，自动绑定作品、下载字节核验、完整解码和九幕中点观察通过；复用已有媒体，没有新增模型/语音/图片调用。v82 已上线。动画 720p、最终合成 1080p。媒体审校关闭，完整视觉/转场及真实听音仍待验证；浏览器因工具无法可靠识别 URL 中止。整项验收和其余原有缺口不因此关闭。

列表逐条删除专项：[LIST_DELETION.md](./LIST_DELETION.md)。四类列表、版本校验、关联任务关闭、资料检索/图谱过滤及分页回退已实现；全套服务端 133 项、删除 UI 9 项、既有资料库 UI 3 项及信源 UI 1 项通过。独立生产 HTTP 覆盖实际删除接口与安全校验。浏览器连接被 Work 设置禁用，8794 尚未切换新构建；不计真实浏览器或上线验收。

以下路径在 `lib/studio/`、`app/studio/` 或 `tests/` 下，真实服务与模拟服务分开记录。

- `bun run test:studio`：81 个测试、847 个断言、29 个文件通过；测试数量不是47项验收数量。原生 Harness/MCP/skills/SQLite 真实运行，模型、视觉、WeKnora 和图片远端为模拟服务。
- `bun run typecheck` 通过；本轮审查后独立 `.next-refactor-check` 生产构建通过。
- `node --import tsx tests/studio-graph.integration.mjs`：真实本机 Kuzu WASM、中英别名、登记原文及不可变版本回查通过。
- `node --import tsx tests/studio-maintenance.smoke.mjs`：停机约束、完整备份校验、新目录恢复、迁移前备份通过，使用隔离 Home。
- `tests/studio-server.smoke.mjs`：生产 HTTP 的路由、稳定 session、幂等、CSRF、密钥脱敏、原生能力发现，以及定时设置/冲突/关闭；最后运行结果另见下方。
- `SOURCE_VALIDATION.json/.md`：75 个候选公开网络抽样；离线复核剔除 6 个课程/会议/更新索引误收样本后，27 个正文抽样、6 个 discovery_only、36 个未验证、6 个排除。此结果不能自动启用生产来源，正文真实性仍需逐篇检查。
- `LIVE_TEXT_VERIFICATION*.json`：部分运行已完成本地交付，但内容质量仍未验收。RECOVERY为30次调用、3份报告、1次交付；PROTOCOL为34次调用、4份报告、1次交付，正文543字，人工复读仍见病句和技术堆积，不计C2通过。READER与REQUIREMENTS均失败、未交付。STRUCTURED曾运行50次主会话工具调用、3份独立报告，随后无改善停止。模型未返回费用金额。
- 原生浏览器工具因无法可靠确认当前 URL 而停止；390/768/1280/1440 视觉、交互和键盘验收未进行。FFmpeg/ffprobe、Docker 渲染环境不可用；真实搜索、Embedding、视觉检查未配置；无付费媒体验收。

## 47 项验收

| 编号 | 实现位置 | 测试 / 运行证据 | 整项状态、剩余工作或阻塞 |
|---|---|---|---|
| S1 | sources.ts、SOURCE_VALIDATION | studio-sources / knowledge；75 候选网络抽样及目录误收复核 | 部分实现；27 正文样本通过不等于所有来源文章通过。36 未验证、6 目录、6 排除保留原因，不能声称全源验收 |
| S2 | sources.ts、service.ts source tools | 同域/参数、RSS/Atom、GitHub、PDF；待处理线索重启不丢 | 部分验证；实际搜索提供方长查询站点/时间约束及整轮失败隔离待实测 |
| S3 | sourceRules、document_classify、DocumentReader | 正文版本/原句校验、多视角去重、经营缺口负例 | 部分实现；七视角与分层主题可保存和展示，真实研究分类及界面待验 |
| K1 | domain.ts、sources.ts、knowledge.ts | 不可变版本/伪引文拒绝、真实 PDF 提取器和页码 fixture | 部分验证；真实大 PDF 全链、引擎真实索引与原文版本召回仍待验 |
| K2 | knowledge.ts、graph.ts、weknora.ts | 新旧全文、别名与降级；真实 Kuzu；转载/版本独立性合并 | 部分验证；真实混合召回和低频关系的完整研究场景未验收 |
| K3 | knowledge/weknora/graph、显式 skills roots | 登记资料映射、重建、外来索引命中拒绝 | 部分验证；所有实际导入/重建入口仍需全链核验，不扫描磁盘 |
| K4 | embeddings.ts、weknora-runtime.ts、weknora.ts | 向量维度等旧代理测试；新索引召回/失败保留模拟 | 部分实现；新旧设置与真实 Qwen/WeKnora 贯通尚未实测 |
| R1 | research_question、knowledge_claim、research_save/evidenceBundle | 假设结论更新保留历史，简报冻结问题/事件版本并交接 | 部分实现；主题到最终多渠道/视频交付全关联未完成 |
| R2 | 研究 skill、问题 schema、独立选题审校 | 机制、替代解释、可推翻条件及证据字段 | 部分实现；六方法的真实探索和共现/因果负例全套待验 |
| R3 | topicGate、research-review.ts | 无解释收益 fixture 拒绝、旧审校拒绝、预算限制；实际加载7技能 | 部分验证；真实模型对无共鸣/强迫共情等负例待验 |
| R4 | 研究工具与 skills | 未运行四类真实证据翻转场景 | 未完成；总成本、交付瓶颈、开源选择、空间能力均须真实研究验证 |
| R5 | research.ts、scheduler.ts、预算表、source_candidate | 全轮预算重启保持、缓存/重复阅读、并发2；定时原子入意图 | 部分验证；实际服务整轮60/8/6/6约束、补研预留及定时完整研究未验收 |
| R6 | research_save、evidenceBundle、createProject | 冻结简报/原句/问题/事件，自动归集搜索阅读，历史版本不变 | 部分验证；真实创作最少补研与交付结果待成功实跑 |
| C1 | saveArticle、invalidateProject、saveSection | 正文/证据变化使全部依赖失效，旧内容版本脚本拒绝覆盖 | 部分实现；完整渠道版本和多媒体依赖矩阵待补 |
| C2 | 创作/研究/编辑 skills、独立审校 | 真实文本曾运行但未交付 | 未完成；真实非技术读者理解与共鸣质量待验 |
| C3 | runtime.ts、media.ts、video.ts | 原生技能加载、模拟媒体、隔离调用参数；真实视频未运行 | 未完成；缺渲染依赖，实际首帧、字幕、语音、工程包未验 |
| C4 | quality.ts、runReview、jobs outbox、delivery_save | 模拟闭环、上限/无改善、真实失败保留与拒绝过期交付 | 未完成；真实文本曾交付但质量未验收；完整视频闭环尚未完成 |
| C5 | qualityIssueSchema、原生 review_result_submit、质量 skills | 原句定位、包外引文拒绝、minor未解决不得passed | 部分实现；真实不得体/生硬/逻辑跳跃修复和不机械替换样例待验 |
| C6 | video.ts、inspection.ts、voiceDelivery | 像素传输 fixture、分幕/技术扫描执行代码；明确采样范围 | 未完成；真实视觉、局部返工和最终合成检查待验；真实听音本轮待验证 |
| X1 | Shell、Project、Home/Topics | 新路由和当前作品会话绑定、构建 | 部分实现；旧首页命名与旧入口尚未替换，浏览器待验 |
| X2 | Conversation、transcript.ts、复用 Markdown | 真实事件、调用树、todo/问答/压缩投影 fixture | 部分实现；原生附件已有持久化、上传和展示；完整 Harness UI 浏览器交互待验 |
| X3 | durable intents/session/SSE、workbench | 原消息ID恢复、游标去重、任务及最新消息SQL | 部分验证；浏览器关闭与进程异常的完整真实创作链未验 |
| X4 | runtime.answer、QuestionCard | 原生迟到答复、重复/冲突、重启恢复 fixture | 部分验证；刷新/双击/焦点和真实会话交互待验；无审校审批 |
| X5 | 原生 compaction/token-meter | 真实压缩检查点持久及恢复，约束/证据上下文/预算保留 fixture | 部分验证；真实模型语义压缩保持未实测；无度量显示未知 |
| X6 | 知识/网页/研究/媒体/审校工具 | 原生 MCP transport、公开全文和真实文本尝试 | 未完成；真实 URL→研究→文章/视频→交付未成功 |
| X7 | 版本/幂等/租约/未知提交门禁 | 并发、过期写、远端不明拒绝、重复投递、Home独占测试 | 部分验证；全部收费服务故障矩阵和项目切换浏览器待验 |
| X8 | Topics/Project/Conversation 新入口 | 新入口走原会话，原生 MCP测试 | 部分实现；旧入口未移除，按钮交互待浏览器验收 |
| X9 | 新 service/tools 与旧 server/app.ts | 新工具没有递归顶层生成 | 未完成；旧直连模型/CLI生成旁路仍存在，必须删除后验收 |
| X10 | Harness+执行工具、独立审校门禁 | 写作不由工具代写，模拟独立审校及真实修复尝试 | 部分实现；完整真实模型及视频独立最终审校未完成 |
| X11 | 唯一 owner/session 约束、Context handles | 并发唯一ID、JSONL原ID恢复、Job投递 | 部分验证；多渠道/视频共session及所有入口重启全链待验 |
| X12 | Shell能力卡、原生发现、health.ts | 工具/技能真实发现，提供方配置与实际依赖探测 | 部分实现；小屏、键盘、附件与依赖健康状态的浏览器待验 |
| X13 | activities/tasks/research history | 全量联合SQL分页、任务来源、最新消息和稳定链接 | 部分验证；真实历史数据和浏览器深链/刷新待验 |
| X14 | topics SQL、URL条件、稳定ID定位 | 服务端视角/研究关联过滤；页外目标独立展示代码 | 部分实现；主题/视角服务端过滤、稳定ID定位和冲突条件清理已有代码及仓储测试，浏览器待验 |
| X15 | comment图标、topic_research、多轮选择 | 同题多轮去重关联fixture；真实会话API | 部分实现；翻页/返回/刷新/小屏键盘待浏览器验收 |
| H1 | mcp.ts、runtime.ts | 原生 MCP client 发现/调用及schema/错误 | 部分验证；新增与既有工具完整真实业务流程待验 |
| H2 | progress_update/read | 持久幂等，与真实Job/质量门禁独立 | 部分实现；虚假完成全套负例与界面准确性待验 |
| H3 | jobs.ts、media/weknora/video | 有界等候、取消、已知远端续接、未知拒绝、结果outbox | 部分验证；本地视频检查点、完成结果重播及停机安全续接已有测试，真实渲染恢复待验 |
| H4 | 6组创作skills+完整依赖、加载hash | 原生创作/选题审校/文本审校/视觉审校真实skill读取 | 部分验证；所有6组及ManimGL真实创作尚未跑全 |
| H5 | includeDefaultRoots=false、资源路径限制 | 显式发现、资源只读、越界资源拒绝 | 部分验证；缺失/无效技能界面诊断及全部provider隔离待验 |
| H6 | stable input、SSE、outbox、host/session lease | 断线/重复/重启/租约/未知提交fixture | 部分验证；MCP断连收费全链与真正异常退出端到端待验 |
| H7 | inspection/chat-adapter、coverage门禁 | 实际像素传入模拟视觉端点，内容hash和技能hash；文本连接拒附件 | 未完成；真实视觉服务待验证，真实听音本轮明确待验证 |
| H8 | 新Harness决策+执行工具 | 无隐藏新director，独立审校返回主会话修复 | 未完成；旧流程仍存在，真实完整修复与视频未验 |
| H9 | Agent作用域bearer、owner校验、审校冻结 | 跨项目拒绝、问答/Job/恢复身份fixture | 部分验证；新增全部工具身份与恢复端到端待验 |
| M1 | settings.ts、session配置快照、设置页 | 空值保留、明确清除、会话重启同配置、无密钥返回 | 部分验证；真实Embedding/检查与继承引擎设置贯通，日志全路径待验 |
| J1 | jobs/http/runtime/repository | SSE有界游标、取消、重试、异常恢复、未知提交等fixture | 部分验证；实际进程强制退出和各外部提供方全矩阵待验 |
| U1 | 新真实路由、浅色布局、响应式CSS、编辑冲突 | 生产构建/API验证 | 未完成；浏览器工具因URL确认失败停止，四尺寸、焦点、滚动、路由历史、编辑冲突未实测 |
| D1 | migration.ts、backup.ts、维护CLI | 隔离旧数据迁移/中断续接、完整session/config备份及新目录恢复 | 部分验证；用户真实Home安全迁移、旧路径删除、切换与回退演练未完成 |

## 阶段出口与下一步

M0 台账已建立；M1–M6 均不可宣布全量完成。多渠道和附件已有实现及隔离测试，后续必须补齐浏览器验证、完整视频审校/交付及真实恢复、真实研究与内容质量场景、真实知识服务、界面交互，再完成旧旁路删除与生产安全切换。环境依赖阻塞不代表可以省略实现或测试。

尚未修改或重启现有用户服务；未触发真实付费图片、TTS、Embedding、视觉服务和外部发布。构建仅写应用内独立目录；没有改动上游仓库。

## 续验记录：本轮

表中整项仍未最终验收，以下更新对应的子项；后续全量结果以实际输出追加。

- K4/M1：知识引擎设置、启停和同步共用控制租约，长启动续租；同步禁止切换连接和 Embedding。独立 Embedding 路由校验回环地址、内部凭据、模型代际；无假向量。实际 Qwen/WeKnora 贯通仍待验。
- S1/S3/K1：信源搜索、正文验证、启停、线索发现；验证全文同时保存文件和 FTS。知识主张/事件新增日期、类型筛选和分页。75候选实际正文验证状态不变。
- X2/X11：原生附件保存、上传、展示和会话作用域读取已有测试；渠道快照保持同 session、证据和冲突边界。浏览器交互待验。
- C1/H3/J1：图片和语音保存生成 provenance，绑定视觉/脚本 revision、口播 hash、模型与场景；在途结果和检查点重播重新核对失效。视频拒绝无 GPT Image 记录封面及错配口播；本地渲染 hash 检查点可安全重入，完成结果重播校验输出完整性。实际渲染及局部场景重做仍待完成。
- C4/C5：独立审校冻结用户要求、实际正文字符数和历史修复意见。明确数字篇幅要求新增宿主校验，模型误报 passed 也不能绕过；未知或模糊要求交给审校判断。普通人理解与自然表达仍未验收。
- H6/J1：文本 SSE 收到 `[DONE]` 即完成，响应停顿45秒/总计180秒超时；模拟网关保持连接的回归通过。service/runtime关闭共用Promise；Kuzu connection/database/WASM worker完整释放。真实Node经MCP知识检索后自然退出、独立Kuzu集成通过。
- D1：仓储 equals 下推为经过字段白名单校验的 SQL 表达式，支持已有索引；素材失效与审校检索限定当前项目。超过100条记录、扫描中更新和跨项目边界已有测试。
- X12：运行状态页实际发现52工具/13技能，并探测依赖和SQLite容量；提供方配置与真实检查状态分开。

### 真实文本结果

`LIVE_TEXT_VERIFICATION_PROTOCOL.json/.md/.zip`：两篇公开历史原文、34次主会话工具调用、4份独立报告、1次本地交付，未触发收费媒体，费用金额未返回。最终自动报告passed，但正文543字，仍有“工具已经能当你到手的那种版本”等病句，人工复读未通过，不作为C2质量验收。此报告产生于新增确定性篇幅门禁之前，不能证明新门禁已真实运行。

该运行关闭宿主并删除隔离Home后，Kuzu worker仍使进程驻留；已核对命令行后终止这一个验证进程，随后加入完整释放和真实Node自然退出回归。未为了凑成功重复收费创作；用户服务未重启、用户Home未迁移。

上一轮已完成74测试/813断言、类型检查、独立构建、7路由HTTP冒烟与真实Kuzu退出验证；本轮审查后的复验结果见下方。所有剩余项继续保留，尤其旧生成旁路删除、真实四类研究、真实知识与视觉、完整视频交付、浏览器四尺寸及迁移切换。


## 代码审查续验

完整问题、修复位置及缺口对照见 [CODE_REVIEW.md](./CODE_REVIEW.md)。本轮修复密钥清除后复活、配置快照半文件/损坏读取、交付期间素材失效、旧视觉通过覆盖新失败、视觉重入借用旧结果、Job租约失效写入、停机与主动取消混淆、结果投递未等待、未知任务阻塞队列、自动保存和旧轮询竞争、搜索范围缺失及归属类型校验。

另补视频中文字幕烧录与字体hash、完整时间段/转场两侧/字幕采样覆盖、独立视觉检查覆盖汇总，以及登记视频工作目录随离线备份恢复；这些只完成执行与检查覆盖实现，不等于真实视频视觉/听音验收。

本轮最终验证：

- `npx --yes --package=bun bun run test:studio`：**81 pass，0 fail，847 expect，29 文件**；包括新增配置竞争、结果投递停机、队列饥饿、租约失效写入、正常停机续接、交付失效和搜索条件传递用例。
- `npx --yes --package=bun bun run typecheck`：通过。
- `DRAFT_STUDIO_DIST_DIR=.next-refactor-check` 独立生产构建：通过；构建自动改写的 `next-env.d.ts` / `tsconfig.json` 已仅恢复生成部分。
- `node tests/studio-server.smoke.mjs`：**7 路由、52 工具、13 技能**，幂等项目/原 session、渠道冲突、附件、凭据/CSRF/大小限制等通过；0 模型调用，未触碰用户 Home。
- `node --import tsx tests/studio-graph.integration.mjs`：真实本机 Kuzu、中英实体、登记文档和不可变版本映射通过，自然退出。
- `node --import tsx tests/studio-maintenance.smoke.mjs`：维护约束、验证备份、新 Home 恢复和迁移前备份通过。
- 设计与台账的 **47 个验收编号逐一匹配**；`git diff --check` 通过，上游仓库无修改。

测试中的模型/媒体/WeKnora 远端采用模拟服务，真实原生 Harness/MCP/SQLite/Kuzu 与模拟提供方分别记录。四尺寸浏览器交互、实际语义服务和最终媒体质量仍未验收。PDF fixture 提取通过但仍输出标准字体资源警告。未重启用户服务、未切换生产、未执行用户 Home 迁移。

## 界面与搜索续修（2026-11-01）

详见 [UI_SEARCH_VERIFICATION.md](./UI_SEARCH_VERIFICATION.md)。页面留白、小墨简洁活动界面、知识 readiness 与配置深链、Node DuckDuckGo / DeepSeek Search / Tavily 选择及真实测试已实现。两种真实搜索各返回8条，均非直接证据。语义检索仍缺独立 Embedding 凭据；浏览器因 Work 设置禁用尚未验收。保留47项原有状态，不据此宣布全量完成。

## 小墨人设与 Home 技能管理（2026-11-01）

设置新增人设 Prompt、按任务区域的真实技能/工具开关、文件树、手动修改、新建技能/资源和右侧原生 Harness 维护会话。Home/skills 保存运行技能，首次种子不覆盖现有目录；会话冻结完整资源及配置，派生审校继承原任务版本，交付清单登记能力与 hash。禁用项在发现和执行层限制，技能维护工具不能改配置或用户文件。备份覆盖技能与快照。具体行为和本轮验证见 [ASSISTANT_PERSONA.md](./ASSISTANT_PERSONA.md)。整体136测试、人设DOM2测试、后续相关复验、类型检查、独立生产构建和隔离HTTP通过；未完成真实模型维护质量、浏览器视觉及当前8794服务切换，不据此修改原有47项全量验收状态。

## 真实全链路续验（2026-11-01）

正式API、真实模型与公开网站的执行、失败样本、自动修复和交付包校验集中见 [LIVE_FULL_CHAIN_VERIFICATION.md](./LIVE_FULL_CHAIN_VERIFICATION.md)。已验证采集、DeepSeek搜索、WeKnora/Qwen混合召回、合格选题及冻结证据交接、article/小红书/公众号本地文字交付；同作品四文字渠道均已交付并实际下载核包。Qwen音频合成及恢复下载成功，未听音。图片401、视觉未配、视频依赖与完整交付代码缺口、浏览器Work禁用仍阻塞，47项不得据此一并标完成。最终完整回归179通过、0失败、2982断言；v18生产已切换，渠道忙碌保护真实返回409，重启后四渠道核包complete=true。图片/视频仍未通过，未宣称全量完成。

## Superagent 执行架构采纳（2026-11-02）

详见 [源码调研与采纳](./SUPERAGENT_ARCHITECTURE_RESEARCH.md) 和 [验证记录](./SUPERAGENT_ADOPTION_VERIFICATION.json)。已实现窄输入执行器、事务后唤醒、持久通知 Effects、代次栅栏与退避、事件等待、活跃恢复工作集、await 后授权复核、精确文字交付与审校耗尽收尾；不修改 DSH 内核。57项针对性回归/361断言、typecheck、独立生产构建通过。确认无运行任务、保存一致性数据库快照并校验 quick_check=ok 后，已切换 .next-executor-v34（8794）；原项目页、会话历史/状态接口200，读历史没有新增模型调用。快照仅数据库，不宣称完整Home备份。

真实隔离短文101秒完成多轮写作审校，但未通过交付且输入约93万token，保留失败记录；审校耗尽后停机修复有原生DSH行为测试，未再次付费重跑。浏览器、完整媒体时效和低成本目标未通过，不修改47项为全量完成。完整领域Engine拆分、全生命周期WorkerSlots和按工作类型分配容量尚未采纳。
