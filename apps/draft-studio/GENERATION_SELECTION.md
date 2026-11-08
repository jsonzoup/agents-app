# 统一内容生产与渠道预览

生产内容与预览渠道分开。旧的逐渠道切换正文、channel_read/channel_select和content/images/video选项已移除，不做旧创作数据兼容。

## 内容类型

|类型|存储与生产|
|---|---|
|标题 title|article_save.title|
|短标题 short_title|article_save.shortTitle|
|话题 topics|article_save.topics，独立发布标签|
|纯文字 text|article_save.body|
|图文 rich_article|同一正文与 composition.richArticle 段落插图|
|贴图 cards|composition.cards 顺序图片|
|竖封面 cover_portrait|1024x1536，composition.coverPortrait|
|横封面 cover_landscape|1536x1024，composition.coverLandscape|
|横版视频 video_landscape|1920x1080成片与同向封面|
|竖版视频 video_portrait|1080x1920成片与同向封面|

## 入口与页面

选题入口和作品页复用 GenerationDialog。作品默认打开“创作内容”，十张卡片分别生成或重做，图片和成片直接展示。“文章”编辑标题、短标题、发布话题和正文，自动保存与冲突防护一致。话题默认随创作生成3—5个，支持单独重做；不混入正文、图片文案或口播，按正文主题选择，不编造热搜或趋势。

创建与重新生成弹窗只选择内容类型和填写补充要求，不选择预览渠道。使用通用生产请求，渠道预览在作品详情中独立切换。

渠道预览支持通用、小红书、公众号、头条、视频号和抖音。公众号/头条按段落穿插插图，小红书展示贴图轮播，视频渠道可切换横竖成片。切换预览只读数据，不请求模型。未保存编辑或过期素材不展示旧排版。预览并非平台实际发布效果。

## Harness 契约

所有入口进入当前作品会话，生成选择保存为 generation_request。请求显示简短诉求，执行模板只进入系统上下文。新技能 draft-studio-composition 定义统一契约，实际加载并保存到 Home/skills。

composition_read/composition_save 使用作品版本、排版版本与幂等键。引用校验归属、字节版本、实际尺寸方向和段落位置。正文和证据变更使下游失效，后台不能覆盖人工修改。

横竖视频用 scene_variant 独立保存和失效，口播不变则复用语音。画幅同时传到 Manim 场景、像素分辨率、字幕和最终合成校验。

## 交付与验证边界

交付核对本轮选中的每个内容，图文必须有真正插图及横版封面，不允许空排版冒充完成。话题必须实际保存，纳入内容hash与独立文本审校；正文交付文件、清单和composition.json均包含话题。文本及图片需独立审校，排版所有图片都需包含在审校范围。生成包期间重新校验版本。

视频可生成并预览，完整时间线和真实听音门禁尚未验收，因此不能以图文报告签发整份影片交付通过。本轮不重复触发付费媒体生成。浏览器控制被 Work 设置禁用，界面用组件交互测试验证，不宣称浏览器实测。
