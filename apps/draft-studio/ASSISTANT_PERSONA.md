# 小墨人设与技能管理

查看和新建技能现在均使用全屏工作区：左侧文件目录、中间文件内容编辑区、右侧小墨。小屏使用“文件目录 / 内容编辑 / 小墨”切换。打开本身不提交模型任务；创建后在同一弹窗中进入文件编辑。关闭与 Esc 均保护未保存内容，保存期间不能关闭；背景不可交互且锁定滚动，关闭后恢复入口焦点。人设 DOM 回归 3 pass / 34 expect；真实浏览器视觉尚未验收。

入口：设置 → 小墨人设（`/settings?tab=小墨人设`）。可编辑 System Prompt，按通用、研究选题、文章、信源、媒体、独立审校和技能维护配置技能与工具。开关是执行配置，不是展示开关；取消启用的技能不进入新会话的官方文件系统技能提供者，工具从 MCP 发现/原生工具表移除，另有执行时限制。

## 实际加载与生效

- 使用已发布 DSH 的 Context、Agent、原生 skill、FileSystemSkillProvider、MCP client、问答、todo、goal 和聊天界面，不新增 kernel.json 或另一套执行器。
- 工具目录来自实际业务工具定义与原生工具发现。通用能力加相关工作区域组成会话能力；文章包含研究、媒体与质量能力，研究包含研究、写作与质量能力，信源只包含通用与信源，技能维护只提供技能文件工具。勾选不会赋予任务原本没有的业务权限。
- 配置在 SQLite 的 `assistant_persona/xiaomo` 版本化保存，保存需 expectedRevision。首次受理或能力发现时冻结 `assistant_binding`：人设版本、工作区域、工具名、技能名、相对目录和所有资源 hash。已有会话不因设置修改而换版本；缺失/损坏快照明确报错，不静默替换。
- 修改人设不放宽质量门禁、对象作用域、引用校验和服务端约束。关闭必要技能可能导致审校无法通过，不能据此绕过审校。
- 后续派生的独立研究/文章/视觉审校继承原任务的人设和技能资源版本，仍使用独立 Harness session，避免创作途中改规则导致审校标准漂移。交付清单登记人设版本、能力和资源 hash。

## Home 目录

```text
Home/
  skills/
    <skill-name>/SKILL.md
    <skill-name>/references/...
    <skill-name>/scripts/...
    .sessions/<session-id>-<snapshot-id>/<skill-name>/...
  db/workspace.sqlite
```

应用内 `harness/skills` 与明确列出的 references 是首次初始化的种子和许可来源；实际运行只读取 Home 中为该 Agent 冻结的技能。不存在的技能目录才初始化，启动不覆盖用户编辑，也不补回用户删除的支持文件。关闭默认技能目录发现，不扫描用户其他目录。停机完整备份包括整个 skills 目录和会话快照；恢复到新 Home 后相对目录继续有效。

## 文件编辑与小墨维护

文件树展示技能的完整非隐藏资源及大小。1MB 内 UTF-8 文本可直接编辑，新建支持文件使用相对路径；二进制资源只展示。SKILL.md 必须有合法 YAML name/description，name 与目录相同。保存使用内容 hash 检查并发，原子替换；冲突保留编辑内容，重新读取后合并，不强制覆盖。历史正文与 hash 记录在 `skill_change`。拒绝越界路径、Windows 特殊设备名和符号链接/junction。

右侧使用现有原生 Harness 会话，维护记录持久保存，URL 的 skill/file/skillChat 可恢复所选文件和会话。打开对话本身不提交模型请求。维护 Agent 可发现 `skill_catalog`、`skill_file_read`、`skill_file_write`、`skill_create`；没有任意文件访问、Shell 或修改工具开关的接口。工具只写 Home/skills 下的技能，不能修改会话快照。它可创建与编辑技能、保留依赖和许可，完成后重新读取核验。

对话开启时定期检查文件变化，不自动覆盖编辑器；新建技能后须在适用区域勾选并保存人设，后续新会话才会加载。手动新建会预先勾选当前区域，仍需保存人设。已有维护会话也冻结配置；要使用刚修改的技能，请新建维护会话。

## 验证与限制

- `tests/studio-persona.test.ts`：隔离 Home 初始化、资源保留、手改持久、非法路径/junction、UTF-8、重复创建、并发冲突；原生技能和工具关闭、真实 Prompt、新旧会话隔离、重启、完整备份异地恢复；真实 DSH+本机 MCP 读取/修改/新建技能。模型回答由脚本适配器提供，不代表真实模型写作质量。
- `tests/studio-persona-ui.test.tsx`：DOM 操作覆盖区域开关、Prompt 保存、文件树与编辑、冲突保留、创建并勾选、原维护会话和 URL 恢复。并非浏览器视觉验收。
- `tests/studio-server.smoke.mjs`：隔离生产服务验证人设、技能 HTTP、版本冲突、路径拒绝和维护记录，不调用模型。
- 当前 Work 禁用浏览器控制，尚无真实浏览器四尺寸视觉验收。独立构建和隔离服务通过不等于已切换用户正在使用的 8794 服务。

本轮结果（2026-11-01）：整体 `test:studio` 136 pass / 2521 expect；追加审校快照、默认新技能不自动授权与交付清单改动后相关 13 项测试 / 173 expect 通过，再追加“更改人设不改变后续独立审校”验证 4 pass / 35 expect。人设 DOM 2 pass / 20 expect。类型检查、`.next-persona` 独立生产构建和隔离 HTTP 冒烟均通过（8 路由、0 模型请求、未触碰用户 Home）；上游工作区未修改。技能创建规范按 skill-creator 使用，Python quick_validate 因本机缺少 PyYAML 未运行成功；应用 YAML 校验、原生 Harness 技能发现与实际加载已通过。未切换当前用户服务。

最终独立构建标识：`ma1ZeNPRyhHlu10KamNsk`。资源刷新保留当前编辑所基于的人设 revision，其他页面并发保存不能悄悄更新 expectedRevision 后覆盖配置；保存冲突仍须刷新并重新合并。
