# 小墨研究创作插件 2.0.0

这是 DeepSeek Harness 的 Cordis Host 插件包，提供 editorial-v2 技能与必需的工作流指令。Draft Studio 当前构建已集成同版能力，无需重复安装。本包不包含模型凭据、Home、文章、历史记录或应用依赖。

使用 Harness 的插件管理器从本地 tgz 安装，条目为 @draft-studio/editorial-v2。宿主需已提供 skills 与 systemPrompt 服务。通用 Harness 还需接入 Draft Studio 的 MCP 工具，插件本身不冒充文章、视频或反馈数据库。使用本应用时无需额外配置。

skills/draft-studio-editorial-v2 是标准 Agent Skill 目录，也可经支持的技能安装器单独安装；不得把它称作完整应用安装包。新契约不兼容旧创作卡或脚本，历史内容保留可查看，再创作时补齐依据。

SHA256SUMS.json 覆盖所有发布文件（不含自身）。打包过程仅复制显式白名单。方法来源及边界见技能 references/editorial-method.md；适配内容为原创，不包含原仓库技能原文。


## Workflow v3（3.0.0）

打包含内容方法与 workflow-v3 执行技能。应用提供强类型保存、逐字证据句柄、媒体计划、阶段文件与独立审校工具；通用 Harness 仅安装此技能包不会自动拥有 Draft Studio 的工具。旧入口退役，按 tool_contract_read 的真实 schema 调用。未检查、未通过和中断记录不自动通过。
