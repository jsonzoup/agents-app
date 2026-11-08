# DSH 集成边界

Draft Studio 复用 DSH 的运行时插件与聊天实现。应用不定义另一种 kernel 配置，也不实现自己的 AgentLoop、聊天分组、工具树或输入状态机。

## 运行时

`../studio/harness-integration.ts` 通过公开的 `ctx.plugin()` 直接组合锁定版本 `0.2.1-rc.5` 的官方包。`runtime.ts` 是会话、权限、持久输入、MCP 和应用上下文的适配层。原生 session、todo、skills、提问、token meter 和 compaction 保持 DSH 机制。技能只发现明确批准的应用目录。

## 为什么存在 vendor

当前已发布的 `dsh-client-ui-chat/client` 和 `dsh-client-ui-conversation/client` 是依赖 `window.__ModuleLoader__` 的 DSH Web 插件产物，无法作为普通 React ESM 组件直接挂到 Next。应用只读取得所需上游源模块，在应用目录内擦除 TypeScript 类型并改写相对导入，保留原有组件、模型和样式。primitives、store 和工具库直接使用已发布包。

`vendor/PROVENANCE.json` 记录仓库、revision、包版本、每个源文件 SHA-256 和变换；MIT 许可在 `vendor/LICENSE`。更新命令为应用目录内 `node scripts/sync-dsh-ui.mjs`，不会安装、构建或修改上游。vendor 是生成产物，业务改动写在外层桥接文件中。

## 已接入的原生实现

| 功能 | 上游实现 | 应用适配职责 |
|---|---|---|
| 消息投影与分组 | ConversationNodeAssembler、注册的原生 node/group definitions | 持久事件与流式帧转换、按 ID 消除待入场回显 |
| 对话与滚动 | ChatView、ChatFlow、ChatNodeSeat、ChatGroupSeat | 绑定会话数据、错误/加载状态、会话滚动位置 |
| 正文/思考/代码 | AssistantNodeView、AssistantMarkdown、ReasoningContent、primitives | 授权附件地址与链接打开 |
| 工具树 | ToolCallTree、GenericToolCard、ToolRow、TodoRow、AskQuestionRow | 原生问答投影绑定、业务 MCP 标题和摘要适配，未知工具使用通用卡 |
| 输入 | InputBar、SessionInputShell、SubmitMachine、Lexical DraftEditor | 持久受理、服务端附件、停止、压缩按钮 |
| 问答与回看 | PendingQuestion、QuestionComposer、原生 draft store | 原调用回答端点、只读已答记录 |
| 进度与上下文 | TodoPanel、CompactionNodeView、RetryNodeView；上下文环复用 ContextMeter 的计算与浮层原语 | 环与压缩入口在输入框内；真实投影值，无度量显示未知 |

不挂载 DSH 的全局文件浏览器、Shell 或工作区管理功能。输入区的加号打开显式附件选择器；没有接入命令目录、分叉和模型选择菜单。用户发送的指令交给当前项目/研究会话，不能据 UI 推测这些可选能力已启用。

## 展示与恢复的边界

`../studio/chat-transport.ts` 对历史快照、实时事件、capabilities 统一产生公开 DTO。只有真实 `source.kind=user` 是人的发言。系统指令、内部任务、恢复说明、技能注入及技能正文不会送到聊天客户端；被隐藏记录保留同一个持久游标，避免断线重放重复。原始日志仍用于 DSH 恢复。

上下文压缩显示原生标记与真实计数，压缩摘要中的模型内部指令不展示。工具和推理使用实际事件，不事后生成过程叙述。已删除先前的自制 ChatTimeline、ConversationParts 及自制 turn/tool/stream 投影。

## 验证

`bun run test:studio` 验证原生插件、MCP、会话恢复及公开 DTO；`bun run test:studio:native-ui` 独立执行 JSDOM/React 交互测试，避免 DOM 全局状态污染服务端测试。后者覆盖原生折叠、工具子树和错误、问答、回显去重、流式结束、retry、上下文、草稿恢复、发送/停止/附件。

JSDOM 不验证像素布局。当前 Work 设置禁用本地浏览器控制，390/768/1280/1440 的真实浏览器视觉与交互验收仍待完成。上游在 React 19 下的 `inert=""` 会产生兼容性警告；不为消除警告改写上游组件。

## 2026-11-01 样式复核

逐层对照上游 `ui-theme/src/client/styles.ts`、`ConversationContent.tsx`、`ConversationRoot.module.css`、`InputBar.tsx`、`ChatView.tsx`、`DisclosureRow`、`ReasoningRow`、`ToolRow` 与 `todo-row`。此前仅引入 design-platform，遗漏 base、gradient-shadow-text（包含 Markdown/代码字体和 elevation）、scrollbar、focus、corner-shape、shiki；应用局部 token 又覆盖了上游主题。这是组件接入后样式仍不一致的具体原因。

现在直接同步这些主题源文件及嵌入布局 CSS，删除重复的手工主题。HarnessFrame 复用 embeddedBody / scrollBody / viewArea / composerSeat / composerStack，按上游 observer 契约发布输入区高度。ChatViewport 识别共享 scroller，原生导航和回到底部跟随其工作；待办位于输入座位，问答嵌入对应工具消息。应用通用按钮、链接、输入和焦点规则排除整个原生内容区。

StudioToolRow 只适配业务标题、图标和摘要，复用原生 ToolRow 与 TodoRow；IN/OUT、错误和折叠来自原始 call block。MCP 前缀只在投影视图副本中移除，持久事件和调用名称不变，原生 web_search 分组能识别它。未知工具保留原生 fallback。输入仍为原生 InputBar / Lexical / SubmitMachine，增加原生粘贴和拖入附件回调。上下文环是应用明确的布局扩展，因为原生 ContextMeter 没有压缩动作插槽；不能将它称为完全未修改的原生 ContextMeter。

保留截图要求的输入内环和淡紫发送按钮；输入卡片圆角、阴影、文字、消息、Markdown、工具行采用 DSH 样式。未进行浏览器像素验收，不能据 DOM/HTTP 测试宣称与截图完全一致。

后续调整：未知上下文度量仅展示空环，详细说明在浮层内，不能伪造 0%。提问卡在 ask_user_question 工具行内呈现，取消吸底座位和额外阴影、卡片内部高度上限，仍使用原生 QuestionComposer 和回答接口。

## 自主执行与 goal

应用组合官方 dsh-goal、dsh-tool-goal 与 dsh-goal-round-driver（0.2.1-rc.5），不模拟 `/goal` 文字命令。手动和定时选题研究、从选题创建作品的首条创作意图保存 `mode: goal`；普通聊天保存 `mode: chat`，后台结果不创建新目标。目标与稳定输入 ID 绑定，完成后重放输入不会重建目标；原生续轮、暂停、取消和预算机制继续生效。客户端通过明确白名单获得 goal 投影并显示状态。

应用范围内工具完全放行：原生 approval/request 直接获得 allowed-once，保留原生审批审计；不把 `policy: never` 误当自动批准（DSH 中它表示自动拒绝）。没有挂载全盘文件、Shell 或任意外部发布能力。系统规范和 creator 技能均要求自主决策，仅关键目标缺失、约束冲突或重大不可推断取舍使用原生提问，默认不超时替用户做关键决定。普通聊天不自行创建 goal。
