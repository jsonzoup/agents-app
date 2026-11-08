# DSH 运行时与 Chat UI 集成验证（2026-11-01）

需求：集成 DSH，尽量复用原生 Chat UI；无需 kernel.json；系统和技能上下文不能作为人的发言展示。

实现边界见 [集成说明](./lib/dsh-ui/README.md)。所有改动位于 `apps/draft-studio/`，上游 `deepseek-harness` 状态为空，没有修改。

| 验证 | 结果与范围 |
|---|---|
| 官方 Harness 插件、技能加载、原 session 恢复 | 隔离 Home + 真实官方插件；模型为可控测试适配器，未发生外部生成调用 |
| 系统/内部/技能上下文 | 历史快照、SSE 共用公开 DTO；canary 不泄漏；原日志保留；历史错误标注的内部输入按持久 ID 隐藏 |
| 压缩 | 真实原生压缩后恢复；原生 UI 标记与真实计数存在，内部摘要不送客户端 |
| 服务端回归 | `bun run test:studio`：87 pass、0 fail、930 assertions，31 文件 |
| 原生 UI 交互 | `bun run test:studio:native-ui`：7 pass、0 fail、41 assertions；JSDOM 挂载真实上游组件 |
| UI 覆盖 | 思考与过程折叠、嵌套工具失败、危险参数转义、推荐选项原值回答、历史答案只读、同文不同 ID 回显、流式提交去重、重试清除旧文本、上下文真实值/未知、失败草稿恢复、Enter 发送、停止及上传入口 |
| HTTP 冒烟 | 隔离生产服务，7 页面、52 工具、13 技能；会话/项目幂等、附件、权限和配置；0 模型调用、未触碰用户 Home |
| 类型与构建 | 类型检查及独立生产构建已执行，最终产物使用 `.next-dsh-native-final`；不替换正在服务的旧目录 |
| 浏览器 | 未验收。工具明确返回 `Local browser use is disabled in Work settings`；没有用其他浏览器自动化绕过限制 |
| 生产切换 | 未执行。8794 旧服务仍报告一个 running 主会话及一个 active question，需保留等待状态 |

最终独立构建 `.next-dsh-native-final` 成功，随后对这一构建重新执行 HTTP 冒烟通过；构建自动增加的 tsconfig include 和 next-env 路由引用恢复到本轮前的状态。中途一次同目录重叠构建失败已停止，最终验证使用新的独立目录，不将失败目录作为交付产物。

React 19 下上游 `inert=""` 有一条兼容性警告；SQLite 实验特性、PDF 标准字体警告与测试失败不同，已记录。没有因此改写上游组件。

这份验证只覆盖本轮 DSH 集成。知识语义服务仍需有效 Embedding 配置；其他真实研究、媒体质量、听音和 47 项完整验收状态以 [台账](./IMPLEMENTATION_STATUS.md) 为准。

## 聊天样式深度复核与修正（后续验证）

逐层复核上游主题入口、ConversationContent / ConversationRoot、InputBar、ChatFlow / ChatViewport、ReasoningRow、ToolRow 和 TodoRow。定位到遗漏主题资源、应用 CSS 覆盖原生组件、独立滚动区偏离原生布局、业务 MCP 名称无法被原生搜索分组识别等问题。具体源码与集成边界见 [集成说明的样式复核](./lib/dsh-ui/README.md#2026-11-01-样式复核)。

本轮同步 171 个上游模块，保留 revision、逐文件哈希与 MIT 许可。补全原生主题，移除手工 token 覆盖；复用原生嵌入布局 CSS 与共享滚动容器；待办及问答进入输入区座位；复用 UserTextRun、ToolRow、TodoRow；业务 MCP 仅在展示副本规范名称。上下文环仍是明确的应用扩展，压缩、附件、停止与发送位于输入卡内。

| 本轮验证 | 结果与范围 |
|---|---|
| 原生 UI 交互 | 10 pass、0 fail、65 assertions；含共享滚动容器、MCP 原生搜索行及原始事件不变、TodoRow 原生历史与计数 |
| 会话投影与传输 | 3 pass、0 fail、53 assertions；真实官方 Harness/MCP 测试，内部提示词不进入公开消息 |
| 最终独立生产构建 | `.next-dsh-style-final` 成功，BUILD_ID `3mWuk6TGwpeSCXkVuwXy6`；不以中间构建交付 |
| 构建配置还原后的复检 | `bun run typecheck` 通过；原生 UI 测试再次执行，10 pass、0 fail、65 assertions |
| 最终构建 HTTP 冒烟 | 7 页面、52 工具、13 技能通过；确认实际加载完整 DSH Markdown、代码、elevation、高亮、共享滚动与输入卡 CSS；0 模型请求，未触碰用户 Home |
| 浏览器视觉 | 尚未验收。本地浏览器控制受 Work 设置限制，不能据 DOM/HTTP 测试宣称截图一致 |
| 8794 切换 | 未执行，仍为旧服务。此前停止并重启操作被自动审批拒绝，仅返回 blocked by policy；未绕过拒绝 |

清理仅限本轮构建自动加入的 tsconfig include 和 next-env 路由引用，保留此前配置。上游仓库 `git status --short` 为空。本轮验证不替代研究、媒体和全量需求验收。

## 上下文环、内嵌问答与执行模式（后续）

- 未获得真实窗口度量时环内留空，浮层仍明确未知；已知时继续展示真实百分比。
- 原生 QuestionComposer 嵌入 ask_user_question 对应工具行；移除吸底输入座位、额外滚动高度和阴影。关键决策默认不超时，原生问答、重启恢复和提交协议保持不变。
- 完全放行通过原生 approval/request answerer 返回 allowed-once，保留原生审批审计。系统策略与 creator 技能均要求仅关键缺失/冲突/不可推断的重大取舍询问用户；问答不是操作批准。
- 官方 goal / tool-goal / goal-round-driver 绑定手动及定时研究、从选题开始的创作；普通聊天不创建目标。输入持久化模式和目标绑定，恢复不重建已完成目标，客户端白名单展示真实 goal 状态。
- 隔离服务端全回归：89 pass、0 fail、938 assertions。新增真实原生 goal 测试验证自动续轮、update_goal 完成、恢复幂等、普通聊天无 goal；审批测试验证实际 allowed-once 审计。关键问答默认改为不超时后对应 3 项测试再次通过。
- 原生 UI：11 pass、0 fail、71 assertions；新增验证问答处于对应工具行、输入座位无问答、只挂一份且能提交真实原选项。类型检查通过。仍未完成浏览器像素验收。
- 最终生产构建 `.next-goal-final` 成功，BUILD_ID `KpFqeljSjDx_HUYC2obYa`；隔离 HTTP 冒烟 7 页面、55 工具、13 技能通过，0 模型请求，未触碰用户 Home。本轮构建生成的配置引用已恢复。
- 已确认无媒体/后台生成任务，仅旧会话待回答，随后重启 8794 切换本轮构建。文章页返回 200 且包含本轮 BUILD_ID，会话接口返回 200。未触发新的付费生成。
