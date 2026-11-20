# Xiaomi MiMo Token Plan 接入

2026-11-05 v84 容量修复已上线：MiMo v2.6 的模型元数据与实际输出上限调整为 1,048,576 / 131,072 tokens；原来统一 64K/8K 的适配不再用于 MiMo。已用真实 Token Plan 与原生 Harness 验证参数接受、完整工具调用，旧 session 升级也通过；上下文仍提前压缩控制成本。详见 [视频可靠性升级](./VIDEO_RELIABILITY_V84.md) 与 [真实证据](./MIMO_CAPACITY_V84_LIVE.json)。

本轮默认文本模型为 `mimo-v2.6-flash`，套餐端点 `https://token-plan-cn.xiaomimimo.com/v1`。按量付费端点作为单独预设保留，不混用两类密钥。凭据只存放应用 Home 的服务端模型设置，浏览器、日志、源码和本文不包含密钥。

使用官方 OpenAI 兼容协议：标准 `Authorization: Bearer` 鉴权（Token Plan 实测通过）、`max_completion_tokens`、流式回复及 usage、原生工具调用/结果续接。初次接入使用的 `api-key` 也曾验证，但当前统一为标准 Bearer。为缩短日常研究与创作耗时，显式发送 `thinking: {type: "disabled"}`。保持现有应用工作窗口与原生压缩；供应商最大上下文容量不等同于应当发送的上下文量。

小墨运行时、研究、热点、知识源识别、创作、文本审校及压缩共用文本连接。图片、语音、Embedding、独立媒体检查和搜索保持各自配置。DeepSeek 搜索不得借用 MiMo 文本密钥。旧 `server/app.ts` 直连生成接口仍是历史代码，本轮不宣称这些旧接口已改成 MiMo；当前网页工作流使用 `lib/studio` 的 Harness 接口。

已有对话在下一条空闲的人类输入前更新文本配置，释放原 Agent handle 并通过 DSH 原生 resume 恢复同一个 session；不重放旧请求。旧完整配置留存服务端快照历史。执行中、等待 Job、恢复中断输入和内部结果投递保留原任务配置。上游 DSH 未修改。

验证：隔离 Home 的真实 DSH 对象 + MiMo Token Plan，2026-11-04，2 次模型请求、1 次工具执行，6,711 毫秒，输入 4,796 / 输出 56 token。仅为连接、流式输出和工具续接小样，不能推算整篇文章或多媒体端到端耗时；接口未返回可确认的费用。证据保存在本机临时目录 `draft-mimo-real-LMb5bm/verification.json`，可通过 `node --import tsx scripts/verify-mimo.ts` 显式重新验证（会调用真实模型）。

自动回归覆盖鉴权/参数、工具历史、usage、端点编辑、设置脱敏、跨供应商密钥隔离、旧会话空闲切换、原 session 身份、等待 Job 的配置固定，以及现有断流重试和生命周期。

上线：独立生产构建 `.next-mimo-v74` 通过；类型检查通过；核心专项40项、任务提示词及设置交互相关回归通过，补充等待 Job 的配置固定测试通过。隔离生产 HTTP 冒烟8个路由通过（0模型请求，不改用户Home）。优雅重启后 `/api/studio/model-settings` 确认 Token Plan、`mimo-v2.6-flash`、已配置且未返回密钥，设置页HTTP 200。浏览器自动化因不能可靠识别当前浏览器地址被工具停止，本轮未完成实际浏览器视觉验收。

官方参考：

- https://mimo.mi.com/docs/zh-CN/quick-start/summary/first-api-call
- https://mimo.mi.com/docs/zh-CN/quick-start/summary/model
- https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/text-generation/deep-thinking
- https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/multimodal-understanding/image-understanding

## 图片理解实测与应用修复（v75）

官方明确 `mimo-v2.6-flash` 支持图片理解。原应用适配器仅给独立媒体检查声明图片能力，普通小墨聊天的图片会被 Harness 转为文字句柄，因此供应商具备能力并不代表应用已发出图片。本轮修复普通聊天的模型能力声明和 `image_url` 序列化，使用 DSH 原生图片引用及应用附件服务，不改上游。按当前请求的 model 判断能力，避免启动时还是 DeepSeek 的进程切换 MiMo 后继续剥离图片。

只读取当前 session 登记的图片，核对引用与实际字节；保留原生 offloaded 文字句柄，不重新发送被卸载的图片。当前上传界面仍限制每个附件512KB、每消息4个；媒体审校开关仍默认关闭，未验证听音。

2026-11-04 真实 Token Plan 验证（`scripts/verify-mimo-vision.ts`，隔离Home，不上传用户文件）：

- 标准非流式文本请求 + Bearer：HTTP200，17×19得到323，约1.9秒。
- 标准公网 `image_url`：HTTP200，正确描述官方森林溪流样图，约4.6秒，输入1051/输出46 token，其中图片1024 token。
- 应用附件上传→真实DSH→Base64 `image_url`→流式回复：识别左侧红色正方形、右侧蓝色圆形，准确抄出随机数字13248，约4.1秒，输入3260/输出60 token（由同一隔离Home的execution.model事件核对）；数字仅绘制在像素中，未放入提示词、文件名或元数据。

标准Bearer下真实Harness工具调用另行通过：2次模型请求、1次工具执行，8.25秒，输入4799/输出47 token；证据Home `draft-mimo-real-Dnnwef`。31项相关回归通过。

独立生产构建 `.next-mimo-vision-v75`、类型检查和隔离生产HTTP冒烟8路由通过。重启前检查无活跃Job/待投递输入，优雅保存会话后切换v75。线上设置确认MiMo Token Plan已配置，设置页面HTTP200。当前真实验证通过接口与原生Harness完成，未声明本轮浏览器视觉验收。

完整证据：本机临时Home `draft-mimo-vision-oAmPFu/verification.json`，样图同目录。测试检查了识别内容，非仅凭HTTP200判定成功。费用未由API提供，不能据此推算完整文章或视频耗时。

## 生成请求HTTP400定位与修复（v76）

用户作品 `97eb253b-3d88-41c2-be0e-4424be30605b` 的新会话首次请求即失败，模型/端点正确，未执行工具。隔离Home复现相同完整生成选择与58个工具，得到400；不带工具200。二分定位到 `article_save.topics.items.pattern` 的 JavaScript Unicode 属性转义 `\\p{L}` / `\\p{N}`。同一工具只去掉该pattern即200，全部58个工具只转换此类pattern也200。

应用传输层新增 `miMoToolSchema`：仅MiMo线上工具定义移除不兼容Unicode pattern，保留其他结构、required、范围限制及说明；原始DSH请求头/schema不变，本地Zod严格校验保持。任意属性名/const不被误转换。不采用400反复重试，不禁用工具，不改DSH。

真实验证：隔离Home `draft-mimo-generation-zuv2Gv/diagnosis.json` 保存完整生成请求HTTP200证据（停止在工具执行前，不声称完整多媒体生成成功）。另一个真实小样通过原生DSH+HTTP MCP读取作品并保存虚构正文和中文话题，连续3次请求200，累计模型耗时30.7秒，输入64773/输出376 token，Home `draft-mimo-generation-LK3KeX`。未重新生成付费媒体或改用户作品。接口未返回可确认费用。

设置模型选择直接显示 `mimo-v2.6-flash`、`mimo-v2.6-pro` 等名称，同供应商切换保留端点与凭据，自定义名称可编辑；不再以套餐计费类型充当模型名称。22项模型/生成/设置交互回归、另12项图文/附件/提示词回归通过，类型检查通过。独立构建 `.next-mimo-schema-v76`、隔离生产HTTP8路由冒烟通过；无活跃Job/排队输入时优雅重启上线。
