> 2026-11-07：执行链路已升级 workflow-v3，当前工具、阶段成果与审校预算见 [实施说明](WORKFLOW_V3_IMPLEMENTATION_2026-11-07.md)。本说明优先于下文旧执行步骤，editorial-v2 内容标准继续有效。

> 2026-11-07：研究创作已切换 editorial-v2。当前契约与升级说明见 [EDITORIAL_V2.md](EDITORIAL_V2.md)。下文与新版冲突的旧创作步骤已停用；历史资料仍保留。

# Draft Studio

头条封面以当前有效的公众号宽幅封面作为真实参考图生成，保持主体、配色及视觉元素统一。公众号封面缺失时先生成这一前置素材；头条文章封面约839:654、列表缩略图3:2，各自重新排版并保存正确比例，不直接拉伸公众号宽图。

小墨通过 DSH 的 `dsh-compaction-basic` 在步骤开始前自动检查上下文，并在模型请求组装后和本轮结束进入空闲时补查。占用达到 90% 时自动压缩，预留输出空间需要时提前触发。压缩保留目标、约束、证据与素材引用及进度，原始记录仍可查看。请求前压缩保留本步刚加入的输入。失败后有两分钟退避，空闲时对未变化的历史只尝试一次。预计请求超出模型窗口且压缩无法腾出足够空间时，会停止该请求并提示缩短输入或拆分任务。

小墨的人设、启用能力、技能文件树编辑和右侧维护对话位于“设置 → 小墨人设”。实际技能统一存放在 Home/skills，新会话加载保存后的配置，运行中会话保持原版本。详见 [人设与技能管理](./ASSISTANT_PERSONA.md)。

内容创作工作台。架构见 [ARCHITECTURE.md](./ARCHITECTURE.md)，创作方法见 [EDITORIAL_METHOD.md](./EDITORIAL_METHOD.md)。

知识引擎默认启用，随服务自动准备与启动。每 30 秒检测已登记原文的变化，后台同步并验证召回后更新索引；已索引的版本不重复提交。手动停止后保留暂停状态，点击“启动 / 重试”恢复自动运行。同步与小墨提取实体、关系是两条后台任务，设置页显示同步状态，数据分析显示知识构建覆盖情况；外部服务故障不会标记为成功或虚构向量。

“知识库 → 资料库”提供自动采集设置、立即抓取、停止及逐知识源/文章进度。支持每日多个时间、间隔、每站上限、整轮预算和去重复查周期。“知识库 → 知识源”管理网站与订阅、启用开关、正文验证、抓取规则及小墨的识别工作；工作记录可直接打开原会话。详见 [知识库自动采集](./KNOWLEDGE_COLLECTION.md)。

研究工具现在返回每题搜索/阅读及整轮预算余量；单项触顶后复用已保存线索或记录缺口收尾，相同成功查询复用结果。综合媒体按标题与正文开篇判断相关性。问题记录和验证见 [研究预算修复](./RESEARCH_BUDGET_FIX.md)。

“小墨工作台”汇总正在进行的任务和可按类别筛选的工作记录，并提供选题、热点与知识条目的即时研究。持续探索支持选题和指定知识条目，可按每天多个时间或间隔执行；热点任务可以设置多个独立方向与每日北京时间。知识库已有的自动原文知识构建仍由原设置管理。选题池只打开选中选题关联的研究；作品列表可以直接打开该作品的创作会话，作品详情仍单独进入。

研究与创作从有来源的真实故事出发，结合纵向演变和横向比较形成判断；方法与来源边界见 [故事研究与叙事方法](./STORY_RESEARCH_METHOD_2026-11-08.md)。新生成图片尝试压缩至约 1 MiB，实际大小与尺寸以保存结果为准。视频任务的迟到媒体回执只可对原任务进行一次有界续接，主动取消不会自动恢复；完整音画仍需真实验收。

信源、创作理念、知识库、UI、小墨、Harness/MCP/skills、自动审校交付和重构验收已统一到 [DEVELOPMENT_DESIGN.md](./DEVELOPMENT_DESIGN.md)，作为后续开发的主文档。SOURCE_RESEARCH 及其他专项设计保留为调研与附录。开发设计描述目标，当前运行能力以本文、架构文档及实际验证为准。

## 开发状态

新版入口是 `/studio`，研究、选题、作品、知识库和设置均为真实路由。旧根页面及旧生成 API 尚未删除；当前未完成生产切换。47 项需求的实现位置、验证与剩余工作见 [实施验收台账](./IMPLEMENTATION_STATUS.md)，不要将模拟测试或构建通过当作全量完成。

## 启动

在此目录使用 Node.js 22.19+ 或 24+：

```bash
bun install
bun run build
bun run start
```

服务默认监听 `127.0.0.1:8794`。开发模式使用 `bun run dev`。文章、知识和生成素材默认保存到 `~/xhs-home/`，可通过 `DRAFT_STUDIO_HOME` 指定；该目录是用户数据，请勿为测试清空。模型和其他服务的配置变量见 `.env.example`，密钥只放本地环境中。

探索研究 → 持续探索：执行方式可选“每天固定时间”或“按时间间隔”。每天可添加多个时间点，例如 09:00、12:30、18:00；保存执行时区并显示下次探索时间。原有间隔计划保持不变。服务需保持运行，约每 30 秒检查；停机错过的时间合并为一次，上一轮未结束不会重复启动。每日夏令时不存在的时刻跳过、重复时刻只执行第一次。支持关闭计划或立即研究已保存方向。

业务数据保存在 `db/workspace.sqlite`，图片和视频保留为文件；新增素材、抓取原文与附件、导出分别按 UTC 年月归档至 `media/`、`archive/`、`exports/`。历史文件无需搬动，文件位置通过数据库直接查找。首次启动会原样备份旧 `workspace.json` 到 `backups/YYYY-MM-DD/`，校验并事务导入，之后只更新 SQLite。搬迁时停止任务和服务后复制完整 Home，再设置新路径；运行中不能只复制 SQLite 主文件而遗漏 WAL。完整目录、备份及按年拆库规划见开发设计 5.1。

真实语义检索配置独立的 `EMBEDDING_API_KEY`，并按需设置 `EMBEDDING_API_URL`、`EMBEDDING_MODEL`、`EMBEDDING_DIMENSIONS`，预设为 Qwen `text-embedding-v4` / 1024 维。不会借用图片或语音密钥；未配置时仍可使用关键词与图谱检索。修改模型后启动知识引擎并同步资料，新索引就绪后切换，保留旧索引。真实连接和同步会调用所配置的向量服务，资料文本将发送到该服务。

## Harness

新版 `/studio` 使用应用内已发布且固定版本的 Harness 包，通过一个常驻 Context 承载原生会话、MCP、技能和后台工具，不需要上游 CLI 产物。上游 `deepseek-harness/` 保持只读。旧根页面中的 CLI 功能仍需要独立兼容构建及 `DSH_RUNTIME_ROOT`；这是尚待删除的旧路径，不是新版依赖。

视频封面要求由配置的图片服务生成并作为首帧。新版视频执行需要可用的 FFmpeg/ffprobe 和隔离渲染环境（Windows/Linux 需本机已有的固定摘要容器镜像）。完整视频交付仍受阻，不能宣称已完成；真实听音本轮待验证。真实生成可能调用外部服务并产生费用。

新版字幕合成另需 FFmpeg 的 libass 支持；设置 `DRAFT_STUDIO_CAPTION_FONT` 为明确提供的本地中文 TTF/OTF/TTC 字体绝对路径，`DRAFT_STUDIO_CAPTION_FONT_NAME` 为字体实际名称。仅读取此文件，不发现或扫描字体目录。每个渲染操作冻结字体字节 hash 与名称，恢复时校验原文件副本。字幕按实际口播时间入画，程序校验两行安全区、重叠及越界；这些不能替代实际像素审校。成片检查计划包含每两秒、转场两侧、每条字幕和末帧，`video_inspection_read` 汇总独立报告及待查帧批次；采样完成仍不得显示完整音画通过。

内置 WeKnora 首次启用时会校验并解压固定版本源码；解压由应用内的 `tar` 库处理 UTF-8 路径，不依赖 Windows 系统 `tar` 的中文文件名支持。源码构建需要 Go 和支持 CGO 的 C 编译器；自动下载 Go 工具链支持 macOS、Linux 和 Windows x64/ARM64，Windows 使用官方 ZIP 和 `go.exe`。Windows 构建前检查 C 编译器，可在 `.env.local` 中设置 `CC` 为 MinGW-w64 的 `gcc.exe` 绝对路径；也可通过 `WEKNORA_LITE_BINARY`、`WEKNORA_SOURCE_DIR` 指定已准备好的兼容程序与配置目录。

Windows x64 的源码构建已使用 Go 1.26.1 和 WinLibs GCC 14.3.0 UCRT/POSIX 验证。DuckDB 静态库需要兼容的 C++ 运行库，可同时设置 `CXX`；SQLite 向量扩展需要 `sqlite3.h`，通过 `CGO_CFLAGS=-IC:/tools/include` 指定与 SQLite 依赖匹配的头文件目录。设置 `GOROOT` 可复用现有 Go 安装；编译器所在目录会加入构建子进程的 PATH。本地工具和安装包不进入生产运行文件追踪。

内置知识引擎只服务于 Draft Studio 的资料库：新版从 SQLite 已登记的不可变 `document_version` 全文同步，旧界面仍读取 `workspace.sources`，均经本机 API 写入专用知识库。应用不为知识引擎配置本地目录扫描、文件监听或整个磁盘的索引；数据目录是引擎自身的数据库和存储位置，不是扫描来源。用户明确导入工作台的资料也属于资料库范围。

Windows 上 Kuzu WASM 不支持带盘符的数据库文件路径，因此使用进程内图谱索引，每次启动从工作区已有资料、实体和关系重建；用户资料仍持久保存在工作区，不扫描其他目录。其他平台继续使用持久图谱索引。本地构建可设置 `DRAFT_STUDIO_BUILD_MINIFY=0` 跳过压缩，服务运行方式不变。

## 验证

新版设置页包含知识引擎连接、启动/停止、全文同步、信源验证与启停，以及运行依赖/容量诊断。同步期间阻止连接和向量配置变更；修改模型后必须完整同步并通过召回才切换索引。

真实文本工具闭环已产生本地交付，但普通人表达仍未通过人工复读；详见 `LIVE_TEXT_VERIFICATION_PROTOCOL.json` 与验收台账。视频本地恢复已有隔离回归，真实渲染、完整画面检查与交付尚未完成。

新版验证：`bun run typecheck`、`bun run test:studio`；真实本地 Kuzu：`node --import tsx tests/studio-graph.integration.mjs`；维护 CLI：`node --import tsx tests/studio-maintenance.smoke.mjs`。独立构建后 `node tests/studio-server.smoke.mjs` 启动隔离临时 Home 的生产 HTTP 验证，不调用模型。旧流程测试保留在 `test:quality`、`test:topics`、`test:video` 等脚本中，不代表新流程验收。

存储与语义代理回归：`bun test tests/storage.test.mjs tests/embeddings.test.mjs`，覆盖迁移备份、事务回滚、并发冲突、消息/版本、年月归档和向量返回校验，使用临时目录与模拟服务。

知识库同步回归独立执行 `bun test tests/knowledge-sync.test.mjs`，模拟全文同步、增量指纹、索引失败保留、样本召回和降级检索。

源码解压回归测试：`bun test tests/source-archive.test.mjs`，覆盖中文路径、损坏归档和取消，不请求外部服务。

Go 工具链回归测试：`bun test tests/go-toolchain.test.mjs`，覆盖 Windows 归档选择、安装、取消和路径校验。


测试和排障变量使用 `DRAFT_STUDIO_` 前缀：`DRAFT_STUDIO_E2E_LIVE`、`DRAFT_STUDIO_E2E_REAL_IMAGE`、`DRAFT_STUDIO_E2E_KEEP`、`DRAFT_STUDIO_E2E_IMAGE_MOCK` 和 `DRAFT_STUDIO_DEBUG_MODEL`。真实全流程测试会请求外部模型，只有明确设置 `DRAFT_STUDIO_E2E_LIVE=1` 才会执行，可能产生费用。Copilot 工具与内部请求使用 Draft Studio 命名。

## 新流程数据维护

先等待任务结束并停止服务，再使用应用内维护命令。所有路径须为绝对路径，备份包含私有配置，请妥善保存。

```text
bun run studio:maintenance diagnostics --home <应用Home绝对路径>
bun run studio:maintenance backup --home <应用Home绝对路径> --offline
bun run studio:maintenance verify --backup <备份绝对路径>
bun run studio:maintenance restore --backup <备份绝对路径> --destination <不存在的新目录绝对路径>
bun run studio:maintenance migrate --home <应用Home绝对路径> --offline
```

迁移前自动建立并验证完整停机备份，逐记录保存检查点；不会伪造旧文章的研究历史。仅恢复到新目录，不覆盖原 Home。服务租约、维护锁或运行任务存在时拒绝完整备份。当前尚未对用户实际数据执行迁移或切换。

## 图片查看与参考编辑

作品封面、插图、贴图及聊天上传图片支持真实像素查看和 base64 参考编辑，媒体审校关闭时也能看图；使用与验证范围见 [图片查看与参考编辑](IMAGE_ACCESS.md)。

## 小墨的数据分析

工作台首页展示工作概况和待创作选题；“数据分析”菜单提供选题、正文、资料、知识实体分类、生成素材、Token 以及 7/30/90 天趋势。历史待核验资料、未报告用量单独说明。指标定义与隔离验证见 [ANALYTICS.md](./ANALYTICS.md)。
