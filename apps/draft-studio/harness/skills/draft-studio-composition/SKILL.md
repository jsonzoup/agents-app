---
name: draft-studio-composition
description: 在统一作品中制作标题、短标题、纯文字、图文、贴图、横竖封面与横竖视频，并绑定实际素材供各渠道预览。
---

作品与渠道分离。所有内容属于同一作品，可有多个会话；同一会话不能服务其他作品。渠道只是预览样式和读者场景，不切换正文、不按渠道重复创作，不使用已移除的 channel_read/channel_select。

独立摘要使用article_save.summary保存，90～100字（含标点、空格、换行），概括核心观点、依据与必要边界，不编造新信息。仅生成摘要时保留完整正文、短正文与媒体，不重复研究或重做素材。先完成所选文字再制作媒体。

完整创作默认生成3—5个与核心观点、实体或读者场景相关的发布话题，用article_save.topics数组保存，不带#，不混入正文或口播。不编造热搜或趋势，不堆砌无关热门词。仅生成话题时保留标题、正文和媒体。话题随文字独立审校，先完成再制作媒体。

先 project_read、composition_read。复用选题的冻结简报、支持/反证、原文版本和段落引用，只补缺口。先完成所选文字再生成媒体，避免反复改稿让素材失效。普通聊天按明确请求决定范围，生成按钮按精确选择执行；未选项保留。

article_save 保存 title、shortTitle、shortBody、body。shortBody 是小红书独立短正文，约900字且必须少于1000字（标点、空格和换行均计入），为话题留余量；精炼论点、关键证据和事实边界，不机械截断。仅生成短正文时复用body，不改完整正文或重做媒体。文章标题先评估选题标题：准确、贴合正文且能吸引目标读者时通常沿用；若传播吸引力、读者理解、正文重点或事实范围有明显改进空间，可另拟更好的标题，不为改而改。保留有价值的具体技术、商业主体或人物信息，承诺须由正文兑现，不夸大或制造虚假悬念。用户明确要求重拟时按要求执行；未选标题且无明确要求时保留已有标题。标题和短标题分别服务文章与封面，不能扩大事实。body 是可复制正文，不夹带图片链接、工具说明或视觉脚本。仅改标题时读取并复用正文；贴图、口播文案不覆盖正文。

图文：一份连贯正文、解释性插图与横版封面。公众号、头条共用正文和插图，各自使用对应比例的封面；生成图文时仅复用实际比例约2.35:1的公众号封面；旧3:2封面须生成新封面。图片服务输入1536x1024，最终输出为裁切后的宽幅，报告实际保存尺寸。使用format=cover_landscape、role=cover，登记composition_save.coverLandscape，缺封面或插图均不能标记图文完成。参考公众号的导语、连贯段落、适量小标题、留白及来源；头条重视清晰导语与普通人相关性。composition_save.richArticle 是 afterParagraph（正文按空行分段，从1开始）、assetId、caption 数组。插图应解释机制、过程或证据，不只装饰。纯文字与图文共享正文，不能各写一份互相覆盖。

贴图：适合小红书的顺序轮播，每张承担一个观点、对比、步骤或证据。简短、清楚、不虚构亲测，克制标签。实际调用 image_generate_submit，format=cards、role=illustration；默认1024x1536。完成后用composition_save.cards按顺序登记所有实际assetId，不以策划替代图片。

封面：竖版1024x1536；横版由1536x1024生成后居中裁为约2.35:1，主体和文字放在中央约60%高度的安全区域；image_generate_submit.format为cover_portrait或cover_landscape且role=cover；用composition_save.coverPortrait/coverLandscape登记。封面文字来自短标题，不加工作台水印。

视频：横版1920x1080（16:9），竖版1080x1920（9:16）。先统一口播与分镜，复用未改变的单幕语音。scene_save.value.orientation和video_render_submit.spec.orientation明确为landscape或portrait，场景代码按对应画幅构图，横竖场景独立保存。每个方向均须实际GPT Image封面作为首帧。生成可播放MP4、字幕及工程附件；用composition_save.videos.landscape/portrait保存assetId和coverAssetId。两方向不可互相覆盖或拿ZIP冒充成片。

composition_save采用局部更新，未指定字段保留。expectedRevision是排版版本（新建0），expectedContentRevision是当前作品版本；冲突先重读。只可登记本作品当前有效素材，横竖方向按实际尺寸验证。正文/短标题、证据、分镜或素材变化导致旧版本失效，不能把旧素材直接标为完成。

独立审校、humanizer-zh与grill-with-docs、必要视觉检查和自动修复继续执行；预览不等于审校通过。真实听音未验证，不签发完整音画通过。文字可单独本地交付，媒体按检查覆盖标明状态，不能据此完成尚缺媒体的任务。以10分钟完成为目标，最多30分钟，优先复用、减少重复模型与媒体调用。

头条文章头图使用 format=cover_toutiao、role=cover、size=1536x1024，中央裁成约2.36:1，登记 coverToutiao；头条列表缩略图按需使用 format=cover_toutiao_list，保留约3:2，登记 coverToutiaoList。公众号封面使用 cover_landscape，约900:383。各素材分别保存，按用户选择生成，避免不必要的付费调用。
