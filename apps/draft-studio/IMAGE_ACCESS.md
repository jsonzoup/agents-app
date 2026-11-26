# 图片查看与参考编辑

作品的封面、正文插图、知识贴图通过 `composition_read` / `asset_list` 查真实素材 ID，`image_view` 接收 `assetIds` 并查看实际像素。当前聊天上传的图片通过 `attachmentIds` 查看；普通研究聊天同样可用。单次最多4张、单张8MB、合计16MB。不能引用其他作品或其他聊天的图片，不能传磁盘路径或任意 URL。历史图片可查看、可参考，但不会因此成为当前版本的有效素材。

看图使用独立的只读 Harness 会话，无业务工具，消耗计入发起会话预算；取消会停止子会话。原图与有界预览的 hash 绑定观察结果，相同问题、图片、模型及地址复用观察。观察结果不生成 `media_inspection`，不签发质量通过。媒体审校关闭不影响 `image_view`。旧会话已有素材或附件读取能力时派生看图能力，保留其冻结技能快照。

视觉连接优先使用已配置的视觉模型。未配置时，可复用已知支持图片的 MiMo 连接；智谱官方 `glm-5.3-flash` 使用同一供应商密钥及官方 `/api/paas/v4/chat/completions` 视觉接口。其他纯文本连接明确返回缺配置，不向其他供应商转发密钥。

`media_prepare.images[]` 支持 `referenceAssetIds`（本作品图片）与 `referenceImageIds`（当前聊天上传图片），兼容旧单张 `referenceImageId`。服务端在计划、提交、实际执行时校验引用与原始字节；计划和 Job 只保存 ID、hash，不保存 base64。实际出站请求使用 `POST images/edits`、JSON `image: ["data:image/png;base64,…"]` 和 `async: true`。模型不用手抄图片。远端提交状态不明不重提；有任务号或已保存结果时恢复原任务。

局部编辑用 `preserveLayout=true`，第一张图是原图；保留布局指令随请求发送，尺寸用 `auto`，输出比例改变超过2.5%则拒绝替换。结果恢复为原图尺寸，不再执行封面中央裁切或调色板压缩。当前封面替换仍受原封面 ID 与内容版本保护。生成式编辑不能保证逐像素不变，修改后应实际对照原图查看。

头条文章封面与列表缩略图使用当前有效的公众号 `coverLandscape` 为视觉母图。`media_prepare` 自动将母图放在第一参考位并冻结其 hash；提交和未受理执行前复核母图及来源，失效或被替换则先重新准备计划。先完成公众号封面，再独立准备头条计划；仅选头条也可补生成必要的公众号前置封面。跨比例适配用 `preserveLayout=false`，请求 `1536x1024`，提示保持主体、色彩、字体层级和隐喻统一，同时重新排版留出安全区。最终文章封面按 `839:654`、列表按 `3:2` 裁切登记实际尺寸。已有同尺寸头条封面的局部修改可保留其布局，以该图为第一参考、公众号母图为第二参考。上述测试使用模拟生成图片，未为验证调用真实付费生图，视觉美感仍需实际看图确认。

官方接口依据：[RightAPI 图片编辑](https://docs.rightapi.io/docs/rc_draw/openai.html)、[智谱视觉 MCP](https://docs.bigmodel.cn/cn/coding-plan/mcp/vision-mcp-server)。RightAPI 的 multipart 编辑目前为同步返回，JSON + base64 支持异步任务号，因此本路径使用后者，不在失败后自动切换接口重复付费。

验证：`node --import tsx --test tests/studio-image-access.test.ts` 使用隔离 Home 和模拟图片/视觉服务，覆盖作品与上传图片真实字节传输、计划冻结、恢复、跨归属拒绝、历史图片、审校开关、缓存与父预算。真实智谱视觉接口已成功识别现有 token 封面的例句、颜色和布局；这不代替正式媒体审校。
