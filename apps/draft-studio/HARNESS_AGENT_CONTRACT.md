# 小墨 Harness 智能体：MCP tools、进度与创作 skills 契约

本文保留为专项附录，完整契约已纳入 [统一开发设计](./DEVELOPMENT_DESIGN.md)；后续开发与验收以统一文档为准。

状态：开发设计，尚未实现。配套 [XIAOMO_DESIGN.md](./XIAOMO_DESIGN.md)、[DEVELOPMENT_DESIGN.md](./DEVELOPMENT_DESIGN.md) 和 [QUALITY_STANDARD.md](./QUALITY_STANDARD.md)。

## 1. 设计决定

整个创作由 DeepSeek Harness 会话执行。Draft Studio 的知识、作品、媒体、进度和交付能力统一暴露为应用所属 MCP server 的 tools；Harness 负责选择及调用工具、理解结果并继续研究或创作。方法、技巧和规范封装成 Harness 可发现并实际加载的创作 skills。

MCP 是工具协议，不是替代 Harness 的工作流引擎。服务端不通过一个“生成一切”的工具隐藏另一套创作流水线。应用保存状态、执行具体操作、校验边界并投递结果；正文、判断、分镜与修复仍由 Harness 形成。

一篇文章对应唯一持久主 session，固定 `projectId ↔ conversationId ↔ harnessSessionId`。所有消息、按钮任务、渠道版本和同题媒体在该 session 中执行/续接，不能按每次 MCP 调用、Job 或重试另开主 session。会话凭据、工具结果投递和恢复都校验这一绑定；独立审校为关联执行，结果回到原主 session。Harness 压缩保留连续性与历史引用，不宣称无限上下文。

Harness 原生的 skill、todo、必要提问、会话、压缩及 token-meter 继续使用原生机制；不为了“全部 MCP 化”复制这些控制工具或截断会话能力。应用特有能力优先 MCP 化，原生工具和 MCP tools 统一进入 Harness 工具注册、权限及会话事件体系。

## 2. 上游规范依据与已知限制

以下相对路径位于只读 `deepseek-harness/` 中，实施按当前兼容运行环境再次核验版本：

| 依据 | 本项目遵循的约定 |
|---|---|
| `packages/core/tools/README.zh.md` | `ctx.tools`、schema 校验、取消信号、规范输出、结果事件与工具守卫 |
| `packages/mcp/mcp-client/README.md` | `@deepseek-ai/dsh-mcp-client`、stdio/Streamable HTTP、`mcp__<serverName>__<rawName>` 命名、错误与结构化输出 |
| `packages/skill/skill/README.md` | registry/provider、作用域与调用可见性 |
| `packages/skill/skill-filesystem/README.md` | `<name>/SKILL.md`、必需 frontmatter、显式 roots 与隔离配置 |
| `packages/skill/tool-skill/README.zh.md` | 精确名称 `skill` 加载、完整指令/资源指引、会话目录与真实工具历史 |
| `docs/cli-help.zh.md` 的 SDK 部分 | `sdk`/`sdk-minimal` 双向运行方式；不是一次性 stdout 解析就等于完整 SDK 接入 |

当前 MCP 桥在 `taskRequired` 时明确拒绝执行；不假设支持 MCP task 扩展。长操作通过普通工具快速返回应用 Job ID，再用查询/等待工具和会话结果投递续接。MCP `notifications/progress` 在当前桥中的 UI 投影没有验证，不能作为唯一可靠进度来源。

当前桥可在模型与附件能力允许时传入图片；音频返回会变成“不支持”诊断，不能据此声称已听音。音频理解要接明确支持的媒体检查提供方或已验证的 Harness 媒体能力，工具返回实际检查方式、覆盖和问题。没有能力则检查未完成。

## 3. MCP 服务与工具契约

服务命名为 `draft_studio`，例如 `mcp__draft_studio__progress_update`。首选由应用提供仅监听回环地址的 Streamable HTTP `/mcp` 服务，以承载跨轮次的 Job 和状态；本地 stdio 是部署备选，不维护两套业务实现。所有注册、适配和配置在 Draft Studio 内，禁止修改上游。

通过应用生成的 Harness patch 连接 `@deepseek-ai/dsh-mcp-client`；实现前做握手、tools/list、tools/call、取消、错误和重连验证。不臆造运行环境不支持的配置项。应用核心工具在执行前必须完成发现；缺失时明确无法开始，不能静默切换成后台直连生成。

每个工具具有清晰用途、输入 JSON Schema 和可验证输出，声明真实的只读/修改与幂等性质；声明只是提示，服务端仍独立强制校验。成功结果含简短 `content` 供模型阅读，以及 `structuredContent` 供程序读取；失败用 MCP 错误结果，不以 HTTP 成功或工具未抛异常冒充业务完成。

执行身份从受限的会话凭据绑定项目/轮次取得，不相信模型传入的任意 `projectId`。修改携带预期版本与幂等键，返回新版本、产物引用或冲突。跨项目读取只能通过明确允许的知识检索范围；不支持任意文件路径读写、目录扫描或客户端指定内部服务地址。

### 3.1 最小工具集合

表中为原始 MCP tool 名称，最终带 `mcp__draft_studio__` 前缀。可按实际接口合理合并，但不隐藏创作决策。

| 领域 | 工具 | 职责 |
|---|---|---|
| 项目上下文 | `project_read`、`project_create` | 当前作品、版本、渠道、资产及上下文清单；创建作品容器 |
| 知识与原文 | `knowledge_search`、`document_read`、`document_archive` | 混合检索、版本化段落读取、公开原文归档 |
| 外部资料 | `web_search`、`web_read` | 公开免费资料发现与实际读取；可适配既有 Harness 搜索实现，避免双份竞相注册 |
| 研究 | `research_save`、`topic_submit` | 保存 Harness 形成的简报、证据/反证；校验后提交选题，不自行生成论点 |
| 文章 | `article_save`、`creative_brief_save` | 保存 Harness 写好的完整内容或明确变更，检查版本及引用 |
| 视觉与脚本 | `visual_spec_save`、`video_script_save`、`scene_save` | 保存 Harness 设计的规格、旁白、分镜及受限场景代码 |
| 媒体执行 | `image_submit`、`speech_submit`、`scene_render_submit`、`video_assemble_submit` | 按给定规格调用服务/渲染，返回受理凭据和 Job，不自动另写脚本 |
| 实际检查 | `media_inspect` | 检查真实媒体或启动明确的检查 Job，返回方式、覆盖、问题及限制 |
| 独立审校 | `quality_review_submit`、`quality_report_read` | 通过 Harness 实际技能执行独立审校，记录 session/call 关联，返回结构化问题 |
| 执行与进度 | `progress_update`、`progress_read`、`job_read`、`job_wait`、`job_cancel` | 计划/阶段汇报、读取实际状态、有限等待、取消 |
| 交付 | `delivery_save` | 校验必需审校、版本和文件完整性后保存本地交付包，不对外发布 |

`quality_review_submit` 仅是 Harness 独立审校执行的适配入口：主会话显式调用、能力支持则建立可追溯审校会话，不由 MCP server 自主衍生写作团队或完整工作流。若现有 runtime 不能提供可靠的独立调用，先完成兼容适配验证，不假装已有此能力。

## 4. 创作进度也是可调用的工具

### 4.1 小墨汇报与实际执行共用记录

小墨在建立/调整计划、开始重要阶段、等待工具、处理问题和交付时调用 `progress_update`；可用 `progress_read` 查看当前进度。原生 todo 描述计划，进度工具补充作品级阶段与摘要，两者通过稳定步骤 ID 关联，不各自保存无法对应的任务清单。

建议 `progress_update` 输入：

```json
{
  "stepId": "draft-body",
  "phase": "writing",
  "state": "working",
  "summary": "正在根据已归档资料解释这个工具适合谁，以及它的限制。",
  "relatedCallIds": [],
  "relatedJobIds": [],
  "artifactRefs": [],
  "expectedRevision": 3,
  "idempotencyKey": "turn-12-progress-4"
}
```

执行身份和项目由凭据绑定，不从这一 JSON 决定权限。`phase` 支持 researching/writing/designing/rendering/reviewing/repairing/delivering 等可扩展语义；阶段可返回补研/修复，不规定线性只进不退。

`state` 表示小墨的当前工作/等待/问题说明；工具结果、渲染任务、文件写入、独立审校才是实际操作状态的依据。小墨不能用一次进度上报将失败任务改为成功，也不能用 summary 代替审校或交付记录。若汇报与实际状态冲突，保留汇报来源，优先显示真实执行状态并提示差异。

### 4.2 持久化与展示

每次有效更新写入版本化进度和持久事件，返回进度 revision 与 event cursor。Harness 真实工具事件、后台 Job 状态同样进入该事件流，标记来源 `agent_report` / `tool_execution` / `runtime` / `media_job`。流用于小墨会话、文章页按钮状态和首页任务，三处共用同一事实来源。

计划更新可显示为步骤/待办摘要，工具执行仍由 Harness 原生工具卡呈现，避免同一次调用刷出两组重复气泡。页面通过应用 SSE 接收持久事件；这条 UI 订阅不等同于 MCP Streamable HTTP，也不依赖模型反复报告进度才能刷新。

无可靠总工作量时只显示阶段和已完成量。渲染器实际返回帧数/总帧数可显示局部百分比，并明确范围；不从“到了写作阶段”编造全程百分比。进度工具失败可重试，真实任务和调用事件不因此消失，也不允许凭进度缺失判定生成成功。

### 4.3 异步操作

媒体操作尽快返回 `{ jobId, state: "queued", resultRef }` 一类受理结果，不能占用单次 MCP 调用等待十几分钟。`job_wait` 有短的有界等待并受取消信号控制，不忙轮询。原始任务不因查询超时、MCP 重连或浏览器离开而重复提交。

Job 完成后由已验证的 Harness SDK/session 控制通道将工具结果交回原会话/检查点；仅恢复执行，不替它决定下一步。恢复机制须包含事件去重、等待游标和执行锁。原始会话尚未挂起且正在读取结果时不能又注入一份结果启动并行轮次。

## 5. 创作 skills

skills 描述如何研究、判断和创作；tools 完成操作；resources 保存按需读取的材料、规则明细和案例。不断增长的知识库仍通过检索工具取得，不打包成巨型 skill，也不把付费/不可读资料摘要塞进技能当事实。

拟在应用内创建 `harness/skills/<name>/SKILL.md`，每个入口为直接子目录，不使用 Harness 不会自动发现的多层嵌套结构：

| Skill | 主要职责与依据 |
|---|---|
| `draft-studio-creator` | 小墨角色、工具用法、进度汇报、当前文章上下文、异步接续、创作与交付原则 |
| `draft-studio-research` | SOURCE_RESEARCH 的七视角、六种探索、原文/证据/反证、历史检索、缺口搜索 |
| `draft-studio-editorial` | 选题价值、普通人视角、观点与标题、创作卡、渠道表达、叙事和克制的共鸣 |
| `draft-studio-visual` | 封面/正文图的解释职责、文字与图表、视觉一致性、不得编造数据 |
| `draft-studio-video` | 口播、分镜、真实 ManimGL 技能与工具、语音/字幕/音画检查和局部返工 |
| `draft-studio-quality` | 统一质量标准、真实加载双技能、独立质询、问题定位、修复复检与交付条件 |

继续提供现有 `grill-with-docs`、`grilling`、`domain-modeling`、`humanizer-zh` 及实际需要的 ManimGL 技能，保留来源与许可。创作 skills 引导按任务加载，不能用自己的简短摘要替代原技能。审校使用精确名称和成功加载记录；技能不存在、无效或未完成加载不能宣称已使用。

每个 `SKILL.md` 包含合法 YAML frontmatter 的 `name`、`description`；需要时使用 Harness 支持的 `whenToUse`、`metadata`、`disable-model-invocation`、`user-invocable`。自动创作技能允许模型调用；主体写明适用场景、输入、方法、工具、失败处理与验收，较长案例和标准放 `references/`，按需读取。用户的自动执行要求优先于旧技能的交互访谈形式。

这些技能使用 Harness 的 `@deepseek-ai/dsh-skill` + `@deepseek-ai/dsh-skill-filesystem` + `@deepseek-ai/dsh-tool-skill`，沿用规范目录及 `skill` 工具。目录摘要不是已加载正文。运行任务固定技能/标准版本或内容 hash，记录实际加载和资源引用；运行期间不静默换版本。

隔离运行配置显式设置 `includeDefaultRoots: false`，仅提供当前任务的应用技能 roots，任务快照可设 `watch: false`；不扫描用户的 `.agents`、`.dsh` 或任意祖先目录。实现时同时检查组合中是否还挂载其他默认 provider，避免只改一个配置却继续发现用户技能。

MCP server instructions 保持简短工具说明；当前 Harness 不支持 MCP prompt templates，创作方法必须使用真实 skill 加载机制，不能误把 MCP prompts 当已接入的 skills。

## 6. 知识、权限与配置

SOURCE_RESEARCH 经审查派生成信源目录、标签和研究技能 references，附需求定位及版本；QUALITY_STANDARD 是质量技能的详细依据。动态文档、主张与关系保存在工作区及 WeKnora/Kuzu，通过工具读取，全文证据定位不改变。

MCP 凭据是项目/会话作用域的调用凭据，不是模型服务密钥。模型、图片和 TTS 的密钥留在服务端；MCP 参数、消息、进度、skills 和资源不含真实凭据。凭据失效/重启需受控续接，不采用无鉴权的回环接口。

最终写入和交付校验属于服务端不可绕过的约束：引用定位、预期版本、预算、实际媒体检查、独立审校和产物匹配。skills 不能授予额外权限，MCP annotations 不能代替执行守卫。运行环境缺少所需能力时明确记录，不在只读上游自动构建或修补。

## 7. 开发与验收

| 编号 | 验收行为 |
|---|---|
| H1 | Harness 经规范 MCP client 发现并真实调用应用工具，入参/结果/错误可追溯；不是提示词假装的调用 |
| H2 | `progress_update/read` 可调用、持久化、去重并跨刷新恢复；虚假完成汇报不能覆盖 Job/审校/交付结果 |
| H3 | 普通 MCP 调用的 Job 受理、查询、短等待、取消与续接可用，不要求尚不支持的 MCP task 扩展 |
| H4 | 首次会话可发现技能；执行前实际 `skill` 加载完整指令与所需 references，审校技能有成功记录 |
| H5 | 只加载应用明确指定的 skills，不扫描用户技能根目录；无效/缺失技能有诊断 |
| H6 | 关闭浏览器、MCP 断线和进程恢复不丢进度、不重复付费、不并行续接同一轮次 |
| H7 | MCP 图片/音频的实际能力与限制被验证；只拿到音频文件不能伪称听音通过 |
| H8 | 文章、论点、脚本、分镜与修复来自 Harness；工具只有明确操作，不存在隐藏创作循环 |
| H9 | 文章与主 Harness session 一对一；初始化幂等，重连/重试/异步投递不换 session、不跨文章，外部编辑版本变化可被原会话读取 |

先验证 SDK/session 续接、MCP 连接和 skill 加载的最小闭环，再接进度、作品、知识和媒体工具，最后验证完整创作。模拟测试涵盖 schema、错误、权限、幂等、异步及事件；真实小范围测试验证工具与技能实际调用，不因 UI 或协议回归反复触发媒体费用。
