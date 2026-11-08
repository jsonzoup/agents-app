> 2026-11-07：执行链路已升级 workflow-v3，当前工具、阶段成果与审校预算见 [实施说明](WORKFLOW_V3_IMPLEMENTATION_2026-11-07.md)。本说明优先于下文旧执行步骤，editorial-v2 内容标准继续有效。

> 2026-11-07：研究创作已切换 editorial-v2。当前契约与升级说明见 [EDITORIAL_V2.md](EDITORIAL_V2.md)。下文与新版冲突的旧创作步骤已停用；历史资料仍保留。

# Draft Studio 当前架构

主规格：[DEVELOPMENT_DESIGN.md](./DEVELOPMENT_DESIGN.md)。逐项实现和验收证据：[IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md)。本文区分新流程与尚未删除的旧流程，不能据架构图宣称全量验收。

## 执行与边界

用户诉求与服务端场景规范分别持久化；当前原生输入对应的 TaskPrompt 通过 DSH systemPrompt.section 动态装配，冻结数据通过单独上下文传入。聊天、goal 目标、分页与 SSE 只显示诉求及实际回复/工作，旧模板仅作展示投影修正，原始历史不改写。见 [聊天提示词边界](./CHAT_PROMPT_BOUNDARY.md)。

应用位于工作区根目录 `apps/draft-studio/`。`deepseek-harness/` 完全只读；新流程使用应用内固定版本 `0.2.1-rc.5` 的已发布 Harness 包，不依赖上游 CLI 构建。Next.js 15、React 19、Node.js 22.19+、TypeScript；Bun 用于测试和脚本。

```text
/studio、/research、/topics、/projects、/projects/[id]、/knowledge、/settings
  → /api/studio → server/studio.ts → StudioService
      ├─ StudioRuntime → 一个常驻 Cordis Context → 每篇作品/每轮研究的独立 Agent handle
      │    ├─ 原生 Agent、JSONL session、问答、todo、压缩、token meter
      │    ├─ Home/skills 人设配置和每会话技能快照，禁用默认目录发现
      │    └─ 原生 MCP client → 本机 /mcp → 会话作用域工具
      ├─ StudioRepository → SQLite studio_* 表、版本、租约、预算、事件、幂等操作
      ├─ StudioJobs → 持久队列、检查点、取消、已知远端续接、结果 outbox
      ├─ 版本全文与段落 → SQLite FTS + WeKnora + Kuzu → 原句定位
      └─ 执行工具 → 图片、TTS、隔离 ManimGL、独立 Harness 审校、受门禁保护的本地交付
```

`lib/studio/runtime.ts` 是对象级防腐层，不引入 CLI 信号和进程退出处理。`StudioService` 持有 Home 独占租约；一篇文章可有多个会话，每个 session 只属于一篇文章，同一作品只允许一条会话执行写作；独立审校用受限关联 session，结果投回发起会话。HTTP 受理先持久化输入；稳定消息 ID、原始 session 事件和增量游标用于恢复与去重。浏览器断线不取消工作。原 session 丢失明确报错，不能新建替代历史。

模型传输错误经兼容适配器分类后交给官方 `dsh-llm-retry`，默认最多五次额外模型请求，原生事件持久化、退避可取消。仅重试失败模型步骤，已完成业务工具不重放；认证和请求错误不重试。诊断与验证见 [模型连接恢复](./MODEL_CONNECTION_RECOVERY.md)。

`lib/studio/harness-integration.ts` 直接通过公开插件 API 装配官方 Harness，不新增 kernel 配置体系。`lib/dsh-ui/` 复用上游投影、ChatView、工具树、问答、原生 InputBar/Lexical 输入状态机、todo 和上下文组件；应用只绑定授权数据与操作。发布包的 DSH Web loader 限制、vendor 来源与许可见 [集成说明](./lib/dsh-ui/README.md)。展示层统一经过 `chat-transport.ts` 过滤系统/技能/内部上下文，隐藏事件保留游标；恢复始终读取原始持久事件。

设置支持真实人设和能力开关，所有运行技能归入 Home/skills；原生 Agent 使用独立冻结技能目录，防止手动或小墨修改影响进行中的任务。文件编辑、维护聊天、版本冲突、备份和验证见 [小墨人设与技能管理](./ASSISTANT_PERSONA.md)。

审校与研究由 Harness 决定下一步，队列只管理生命周期和投递。双技能及依赖须真实加载并记录 hash。文本最多初审加四轮修复，连续两轮无改善停止；格式重试有限额。独立选题审校按简报和全轮持久预算限额，不能换幂等键绕过。

Job 检查点与终态写入在事务内核对执行租约，旧执行者不能覆盖后继结果；队列按可用 handler 查询，结果通知也纳入停机等待。正常停机保存 `HOST_SUSPENDED`，重启只续接声明支持且检查点/远端状态确定的原任务；主动取消保持停止，远端提交不明不重提。会话私有配置完整写入后原子发布，明确清除的密钥不再从环境回填。

## 研究与知识

`StudioCollection` 是按已验证信源规则运行的确定性采集执行器，经 `StudioJobs` 保存读取预算、站点快照、候选和逐篇回执。知识库提供每日/间隔调度、立即执行、停止与逐站进度；任务离开页面继续，宿主恢复沿用检查点。AI 规则编写仍归 Harness 信源会话负责。详见 [知识库自动采集](./KNOWLEDGE_COLLECTION.md)。

`sources.ts` 保存 79 个版本化候选、分类规则和七种观察方向；候选默认停用，具体免费公开正文验证后才能启用。RSS、Atom、公开 HTML、GitHub 文档/发布说明、模型卡及可提取文字的 PDF 已有适配。目录、摘要、付费/登录墙和扫描 PDF 不能冒充全文。发现游标与待处理候选同事务保存，未读候选可分页恢复；跳过保留理由。

公开采集的生产 PDF worker、arXiv 官方全文回退与限速、卡片发现和站点正文适配见 [公开采集排查与验证](./PUBLIC_COLLECTION_REVIEW.md)。网络重试只作用于幂等公开 GET，访问拒绝不重试；新链路不依赖旧 Reader 的 Jina 默认回退。

`domain.ts` 保存不可变原文版本、hash、段落和 PDF 页码，区分发布与抓取时间。引用必须匹配指定版本和原句。正文分类记录依据及经营证据缺口，来源分类不替代正文分类。研究问题、可推翻假设、主张和事件分别版本化，简报冻结关联版本；创作交接保留支持、反证、缺口和搜索阅读记录。转载、同一原文的版本和空白差异不增加独立证据数。

网页搜索保留完整问题，显式传递域名与起止日期，搜索历史保存相同条件；返回摘要仅作为发现线索。传递行为已用本机模拟服务验证，真实提供方的限制行为尚未验收。

`knowledge.ts` 是可重建段落 FTS；`weknora.ts` 仅同步已登记的完整版本，验证候选索引召回后才激活，失败保留旧索引。`graph.ts` 从登记实体/关系生成真实 Kuzu 投影，中英别名可用于召回；不扫描用户文件。Windows Kuzu 使用进程内索引，从权威资料重建。真实 Qwen/WeKnora 联通尚未验收；模拟服务通过不能替代真实语义质量。

## 内容与媒体

新流程正文、论点、视觉规格、口播、场景代码均由 Harness 写入工具；工具执行保存、版本校验、生成和渲染。正文或证据变更使旧审校、创作卡、脚本、视觉规格和素材失效；后台不能用旧内容版本保存新分镜。图片/语音远端提交状态不明时拒绝盲重试。

`inspection.ts` 将真实栅格像素传入独立视觉 Harness，并绑定原素材和变换后字节 hash。已验证的是本机模拟视觉端点及真实请求像素传输，尚无真实视觉服务验收。`delivery_save` 可打包通过独立文本审校及所选图片检查的图文、证据和清单。清单绑定正文、证据、配置、技能、素材与检查范围；有任何未解决问题即不通过。

视觉审校只用本次输入之后的答案和技能记录；相同字节与上下文的最新独立检查决定有效状态，旧通过不能掩盖后来的失败。交付包异步写完后，最终事务再检查视觉版本、素材和检查记录，期间失效不标记交付。

`video.ts` 默认执行 `video-storyboard.ts` 的结构化信息图分镜，复杂连续机制动画保留 Python ManimGL 路径。结构化路径只接收有限、转义的文字与布局，由应用生成 SVG 栅格和动效，无需临时模型代码或 Docker；生成 Python 仍仅在受限容器或 macOS 受限进程执行。`video_prepare` 按 renderer 检查所需依赖，读取真实素材，渲染自动绑定当前方向版本。语音先检查真实时长和时间戳，结构化分镜据此排时序，可用逐字口播 cue 同步画面重点。分幕及本地合成支持 hash 检查点，字幕在必要缩放阶段同时烧录，最后复制视频流、只编码一次 AAC；完成结果经 outbox 幂等绑定作品。画面渲染720p、最终封面、字幕和MP4为1080p，工程清单记录真实时长及尺寸。封面队列优先且回执不等待无关贴图。验证见 [视频链路升级](./VIDEO_STORYBOARD_V90.md)。图片/视频审校默认关闭时提供明确未检查的初版；完整视频视觉与真实听音仍未验收，不得签发完整音画质量通过。

`captions.ts` 验证时间戳和两行中文布局，按显式字体文件/名称/hash 冻结并烧录 ASS。`video-coverage.ts` 制定每两秒、首尾、每幕、转场两侧和各条字幕的实际提帧计划；`video-inspection.ts` 汇总对应字节的独立检查和待检查批次。这些是采样覆盖，不能证明逐帧观看、连续转场或真实听音通过。

## 数据与维护

默认 Home `~/xhs-home/`，由 `DRAFT_STUDIO_HOME` 指定。新旧表共用 `db/workspace.sqlite`；原有表在显式迁移中保留。按实体 SQL 查询、索引与分页，不在进度更新时组装整个旧 Workspace。年度分库不启用，容量诊断和仓储扩展边界已保留。

- `archive/YYYY/MM/`：已登记原文、附件；`media/YYYY/MM/`：图片、音频、视频、字幕和工程；`exports/YYYY/MM/`：交付。数据库记录相对路径及 hash。
- `runtime/harness/sessions/`：原生 session；`runtime/harness/work/`：应用执行工作目录；`runtime/jobs/`：任务检查点与文件。
- `config/model-settings.json` 及会话配置快照仅服务端，密钥不返回页面。空值保留，明确清除；进行中的会话继续使用固定快照。
- `backups/`：数据库一致性快照、已登记素材，以及停机完整备份中的配置/session/历史登记文件。派生引擎索引可重建，不扫描任意 Home 文件。

停机完整备份还复制由视频操作记录明确登记的 `runtime/jobs/<64hex>/` 工作文件，保证检查点引用的本地渲染结果可在新 Home 回查；不枚举任意运行目录。

`studio-maintenance.ts` 要求显式绝对路径和停机选项，维护锁和执行租约防并发。备份校验每份文件 hash 和 SQLite integrity_check；恢复只写入不存在的新目录。迁移逐记录检查点可恢复，保留旧 ID、正文、媒体、渠道版本和历史消息，摘要不伪装全文，旧聊天不伪装原生研究事件。隔离备份、迁移、重定位恢复已测；用户 Home 尚未迁移和切换。

## 旧流程与验证范围

本轮新增 `StudioEngine` 统一界面与 MCP 的知识控制租约、配置冲突、启动/停止和同步门禁；独立内部 Embedding 路由校验引擎凭据和模型代际。设置页拆分模型、知识引擎、信源、运行状态。正文验证同时落档与建立关键词索引。

主会话支持原生附件持久化与作用域读取；渠道切换共用原 session/证据并保存快照。文本按 SSE 的 `[DONE]` 完成，独立审校冻结用户要求、正文字符数及历史修复意见；明确数字篇幅约束由宿主强制核对。实际读者质量仍未通过人工验收。

图片/语音 provenance 绑定模型、脚本/视觉版本、口播及场景，恢复结果也重新核对失效。视频本地检查点可安全重入并核对文件 hash，未完成真实渲染、视觉与交付。关闭宿主释放原生 MCP/session 和 Kuzu WASM worker，避免成功任务后后台线程驻留。

根页面 `/`、旧 `/api`、`server/app.ts` 与 CLI/直连模型创作旁路仍在，尚未移除。新流程入口为 `/studio`。这两条链的并存只是当前未完成状态，不是目标架构；生产切换前必须清除旧创作旁路，检查运行任务并保留匹配备份与上一构建。

`bun run test:studio` 使用隔离 Home 和模拟提供方，原生 Harness/MCP/skills/SQLite 真实运行；`node --import tsx tests/studio-graph.integration.mjs` 使用真实 Kuzu；生产 HTTP、维护 CLI 和真实文本实测分别记录，不能互相替代。四尺寸浏览器、真实语义服务、真实视频与完整闭环尚未验收，详见台账。


### 执行效率与会话归属（2026-11-02）

文章支持多个 conversation，每个 conversation 对应一个 Harness session 且只属于一篇文章。conversation_selection 保存选择；conversation_archive 使旧记录只读。新建不复制旧聊天，不自动执行。Job 始终使用原 conversationId 投递；同篇会话互斥执行；迁移保留旧 ID、session 与事件外键。

execution-budget.ts 在公开 llm/stream 记录与预留整轮额度，审校计入 writer；截止时间跨重启保留。harness-integration.ts 继承官方摘要 hook，保留原生历史平衡、提交和缩小校验，创作检查点保留目标、版本、证据定位和下一步。modelToolResult 只缩减模型写回执，不修改权威原文。批量媒体合并终态通知，场景渲染省略重传代码，未变单幕口播复用。详见 EFFICIENCY_OPTIMIZATION.md。


## Superagent 架构采纳（2026-11-02）

调研与适配边界见 [SUPERAGENT_ARCHITECTURE_RESEARCH.md](./SUPERAGENT_ARCHITECTURE_RESEARCH.md)。`StudioExecutor` 只串行投递同 session 的输入，不运行第二套推理循环；持久 intent 与原生 inbox/JSONL 负责恢复。`StudioEffects` 只承载可幂等的 Job 结果通知，以 SQLite 唯一键、generation 栅栏、并发上限和持久退避避免覆盖与空转；收费提交仍由现有 Job checkpoint/submission 安全规则控制。

`StudioRepository.afterCommit` 支持嵌套事务，回滚丢弃唤醒，提交后执行异常单独记录。Job 终态、outbox 与 effect 在同事务内提交；结果等待订阅提交事件，超时/取消/关闭清理监听。恢复查询只读取活跃输入工作集，已受理历史每会话最多核对一条。`runtime.prompt` 在会话恢复 await 后重新核对任务权限，再写入原生 inbox。状态仍来自原生运行状态、持久输入、Job 和独立交付门禁；不能将 turn idle 当成任务已完成。
