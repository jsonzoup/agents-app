# Superagent 架构调研与小墨采纳记录

日期：2026-11-02。参考仓库 `C:/work/dsh-superagent-prototype`，commit `6337fc823ce20251c8de8085948165c81aaa701e`，版本 0.1.0，MIT。本轮只读查看，未安装、构建或修改参考仓库和 DSH 上游。参考项目依赖 alpha.2；Draft Studio 继续使用自身固定的 rc.5 发布包与公开 API。

## 结论

Superagent 是 DSH 的应用 bundle，不是另写一套 agent。它把 DSH 的 Agent、Session、inbox、工具、job、subagent 和持久化当执行底座，自己的领域层负责“授权了什么工作、交给谁、输入是否送达、结果是否交付”。`DshExecutor` 是窄适配器，不能把它理解成一个新的模型循环或每个 worker 一个进程。值得采纳的是事务、身份、恢复与生命周期边界；GitHub/飞书的业务域和人类审批策略不能直接搬到创作产品。

## 源码分析

| 模块 | 源码位置 | 实际机制与意义 |
|---|---|---|
| 装配 | `src/app/runtime.ts:61`、`cordis.patch.yml` | Runtime 是 composition root，装配 Engine、Store、Sessions、Effects、Executor、Passes。插件/preset 提供角色工具和 prompt，保持 DSH 内核不变。state 目录在开库前加锁。 |
| 领域 | `src/core/ports.ts`、`src/core/engine.ts`、`docs/007-architecture.md` | Intake → Evals → Tickets/Assignments → Replies，单向依赖；业务命令在事务里落库，Executor/Outbox 是端口。外部 HTTP/事件只是适配器。 |
| SQLite | `src/app/store.ts:58`、`:140`、`:159` | WAL+FULL；schema 上下界检查与事务迁移，失败关闭连接。generated 工作集列与 partial index 避免每轮扫全库。nested atomic 回滚丢弃 afterCommit；提交后唤醒异常不伪装成事务回滚。 |
| 副作用队列 | `src/app/effects.ts:46`、`:61`、`:130` | `(kind,key)` 合并、seq 保序、generation 递增；完成/失败只更新原代次，旧异步完成不能删新 payload。按类型并发与退避；Later 是暂时无容量，不算执行失败；drain 停新工作、保留等待行。 |
| 执行器 | `src/executor/dsh.ts:171`、`:207`、`:270`、`:290`、`:424` | WorkerSlots 在任何 await 前同步预占，启动/唤醒/运行/背景都占槽。launch 和 delivery 独立 effect，恢复/投递后复核 ticket 的当前 assignment。只传必要卡片与增量输入，超长给原文资源定位，不不断重传完整上下文。 |
| 消息身份 | `src/app/delivery.ts:32`、`src/app/sessions.ts` | 稳定 message ID，核对持久历史和两种 inbox，flush 后才承认投递。inbox claimed 不是用户消息已进入历史，更不是模型已经完成处理。注入 notice、steer、followup 的唤醒语义不同。 |
| 异步工作 | `src/executor/background.ts` | 通过 owner 限定 DSH jobs/subagents；订阅终态而不是高频轮询。idle 后仍检查 owned background，不能把 turn idle 当成 assignment 完成；先挂停止等待再 kill，避免终态通知反向唤醒已停 worker。停止等待有界，join 复用。 |
| 恢复与状态 | `src/executor/dsh.ts:524`、`:601`、`src/core/stage.ts` | 恢复只处理 open 工作；先停旧 assignment 再启动新工作。stage 按终止、投递失败、attention、结果、阻塞、队列、等待、执行推导，不能用最后一句聊天代表任务状态。 |
| 定期泵 | `src/app/passes.ts` | 当前 pass + 最多一个后续 pass 合并；配置未就绪、关闭时不派发；周期只推进到期 effects/evals，不生成内容或驱动另一套工作流。 |
| Prompt | `docs/004-prompts.md` | 角色分离、稳定前缀、短卡片/资源指针、版本记录。主调度不阻塞等待，新输入可进入。规则由工具和领域校验强制，外部文本不改变授权。 |

## 本轮已采纳到小墨

1. **提交后唤醒**：`lib/studio/repository.ts` 新增嵌套事务 afterCommit。子事务回滚、外事务回滚都丢弃对应回调；提交后的异常保留有界诊断，不导致客户端误认为业务写入失败。输入受理、Job 排队/取消、等待者通知在提交后唤醒。
2. **窄执行器**：`lib/studio/executor.ts` 独立承载输入投递。同 session 顺序、同 intent 去重，不同 session 可独立；预占在 await 前完成。关闭停止待投递输入，SQLite intent 留待恢复。它不调用模型、不安排写作步骤，也不是全生命周期模型并发限流器。
3. **持久通知 Effects**：`lib/studio/effects.ts`，SQLite 专表、唯一键、generation/sequence 栅栏、按类型并发、2—60秒持久退避、关闭保留待处理。`StudioJobs.update` 同事务写终态、outbox 和 effect。失败只重投通知，稳定原消息由 DSH 去重；完成后不再扫描历史已交付 outbox。旧 pending outbox 仅启动时迁入一次。
4. **事件等待**：`StudioJobs.wait` 订阅本进程已提交的终态变化，超时/abort/close 解除监听；不再100ms查库。当前产品是 Home 独占单宿主，数据库不支持其他未登记进程绕过宿主直接写终态。
5. **恢复工作集**：`recoveryIntents` 查询 queued/dispatching，以及每个未归档、未结算会话最新 accepted；原生 inbox/JSONL 持有其余输入。避免对每条历史输入重复恢复 session。源识别仍由其持久 Job 承载，不创建平行恢复路径。
6. **await 后复核**：`service.dispatchIntent` 重新核对 intent revision、取消/归档/删除、预算和关闭；`runtime.prompt` 在真实恢复 await 后、写 native inbox 前再次授权。结果只在 intent 仍属于原代次时写回 accepted。
7. **完成判定更精确**：`execution-completion.ts` 必须是本 turn/step 成功 delivery_save，且当前用户输入对应单渠道纯文字选择或明确纯文字要求。旧 turn、旧 generation_request、“不要图片但要视频”不能触发提前完成。异步收尾前再检查原 turn 和预算代次。
8. **保留已有可靠机制**：应用已有 Home/session/job 租约、版本校验、原消息去重、未知收费提交拒绝重试、媒体检查点、批次结果合并。此次将新机制接入这些边界，没有新增第二套创作链。

## 明确没有照搬/尚未完成的部分

- 不引入 GitHub/飞书 Ticket、Mandate、审批流程和主调度模型；创作仍自动独立审校，关键问题之外不等用户。
- 不照搬 session 缺失时建立新会话的策略。用户任务必须恢复原 session，缺失明确报错。
- 不把 Effects 的通知退避应用到图片/TTS 远端提交；未知远端状态不能自动重提。
- 不因它的 worker preset 不启用 goal 就删除小墨 goal；旧作品慢点主要是压缩与重复工具调用，不能据此断言 goal 有问题。
- 本轮没有实现 Superagent 完整的全生命周期 WorkerSlots、类型隔离的媒体执行容量、完整领域 Engine 拆分、通用状态枚举替换和健康看板。当前 Executor 只限制输入投递顺序，Job 总并发仍为2；不能将该采纳称为全量迁植。
- 保留现有数据库，不迁移成它的 schema，不新增 Redis、多进程 worker。增加表和索引，不删除用户业务资料。

## 验证

新增 `tests/studio-executor.test.ts` 9项：嵌套提交/回滚、回调失败、代次替换、同步容量、通知重启退避、无轮询等待与 abort、session 串行去重、精确交付、活跃工作集、恢复期间撤销授权、原生工具审校耗尽后仅1次模型请求即停止。另运行生命周期、媒体复用/未知提交、原生 MCP、goal、会话历史、研究终止、独立审校等回归；结果见本次交付记录。

真实模型 + 原生 Harness + 回环 MCP、隔离 Home 的短文尝试：`EFFICIENCY_REAL_VERIFICATION.json`。本次101秒、32次模型请求、累计输入932840/output10979，598字，但审校连续无改善停止，最终 token 预算结束，**未交付通过**。没有为了变绿降低审校门槛，结果不算成功benchmark，也不宣称10分钟全媒体达标。该失败说明架构可靠性改进不能代替后续减少重复审校和稳定证据处理；继续多跑付费重试没有合理ROI，本轮保留失败证据。未触发图片/TTS/视频收费验证，未完成浏览器验证。

上次96秒短文成功交付但结束原因错误的记录来自前一轮，不能与本次失败混作通过。当前完成判定已加针对行为测试，但本次真实调用未走到该分支。针对本次 QUALITY_CYCLE_STOPPED 后仍试探的问题，已加原生工具边界收尾：保存未通过状态、结算 quality_stopped、disarm goal 并取消下一模型步骤；真实 DSH + 测试适配器行为测试证明仅1次模型请求，不将目标标为 complete。该修复未重复付费生成。

## 本轮交付检查

57项针对性回归全部通过（361断言）；typecheck及 .next-executor-v34 独立生产构建通过。已确认运行任务为0并优雅切换8794，保存886554624字节一致性数据库快照，quick_check=ok，上一构建v32保留；该快照不含完整Home，不能当作完整资料恢复包。工作台/原文章页/会话历史与状态真实HTTP返回200，读取历史未新增模型请求。详见 SUPERAGENT_ADOPTION_VERIFICATION.json。浏览器与全媒体性能未验收。

参考算法保留来源说明与 `third-party/dsh-superagent-LICENSE.txt`；应用实现适配当前DSH公开API，未引入参考项目的运行依赖。
