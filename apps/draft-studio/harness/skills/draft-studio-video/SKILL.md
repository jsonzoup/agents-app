---
name: draft-studio-video
description: 从共用研究证据制作口播、分镜、ManimGL 场景和媒体，局部返工并验证最终成片。
---

默认先用结构化分镜获得稳定初版：scene_save.value={orientation,renderer:"storyboard",storyboard:{scenes:[{id,layout:"contrast|steps|evidence|takeaway",headline,items:[{label,detail}],source}]}}。不需要sceneCode或Docker。每幕2—4项、headline最多22字、label14字、detail42字、source60字；场景ID顺序与口播完全一致。应用生成逐步聚焦的画面、使用真实口播时长并分幕缓存。复杂连续运动才加载 draft-studio-manimgl-video 和 manimgl-best-practices 并走 renderer="manimgl"，不要让简单解释卡在临时编程上。

先审口播的听觉理解和自然表达，再规划动作和画面。默认45—90秒、4—6幕，一幕只回答一个问题。前3秒从具体处境或有依据的反差切入并承诺具体价值，避免问候和空泛悬念；随后用证据、机制、可执行判断推进，结尾回扣开头。每3—6秒推进一个视觉重点，克制使用强调色，给字幕留出底部空间；来源和事实边界不能为刺激感删掉。不要把文章逐句贴屏，也不将没有依据的数字画成定量图。

先 video_prepare 核对依赖与逐幕素材。以下代码规则仅适用于renderer=manimgl：只支持 Python ManimGL 1.7.2：from manimlib import *、class DraftVideoScene(Scene):、def construct(self):，不支持 JavaScript/Canvas 或 Manim CE。每幕开始 self.mark_scene("id")，最后 self.mark_scene("__end__")，动画与等待合计精确匹配 duration。中文 Text(font="Noto Sans CJK SC")，不用 Tex/LaTeX。渲染只传 spec.orientation 及 video_prepare 回执版本，由宿主自动绑定素材；不猜 ID。代码修复不改口播、不重做有效语音。

已实测的方法动画写法：self.play(ApplyMethod(mob.shift, RIGHT), run_time=2)。不能直接 self.play(mob.shift, RIGHT)，这个旧接口在 1.7.2 会失败。固定镜头尺寸 self.camera.frame.set_shape(8, 128/9)（竖版）；用简洁可执行代码表达机制，不反复推测库接口。

媒体审校遵循当前设置。关闭时不调用 media_inspect、不阻断初版成片，明确未检查；开启时同一素材最多检查一次。成片可下载与审校通过分别记录，文字审校停止不阻断视频制作。

保存稳定口播与画面分镜后调用执行工具。按幕批量提交语音（不是按句拆任务），同方向封面与语音尽早并行，不等待无关贴图全部完成。语音完成后依据真实时长同步分幕、字幕和合成，不能用估算时长假装同步。封面由 GPT Image 生成并作为首帧，无工作台片头、水印或署名。

video_script_save 的 value.scenes 每幕必须含 id、narration，voice_generate_submit 逐字使用同一口播。执行工具会绑定脚本版本与口播 hash；修改分镜后，尚在生成的旧语音结果保留但会标记失效。不得把另一幕或旧口播的语音重用于新画面。

检查每幕、转场及完整时间线，最终合成再次检查编码、画幅、时长、音轨、字幕、黑帧、冻结与截断，记录看过的真实帧和覆盖范围。当前真实听音未验证，保留未完成检查；转写不是听音。

渲染完成后读取 video_inspection_read。仅在媒体审校配置开启时，按 nextInspectionBatches 调用 media_inspect 检查实际像素，再读取覆盖报告；关闭时直接保留初版及未检查状态，不进行媒体审校。渲染自动加入字幕入画（已配置字体、字节 hash 随任务冻结）、每两秒时间线采样、每条字幕可见帧、转场前后和最后一帧；这些是采样，不能声称连续观看或听音。开启审校时技术扫描的黑帧/冻结候选要逐项核实。缺少所需能力时保留成片和工程包，明确未通过，不调用图文交付冒充视频交付。

口播变更使语音、字幕、时长及合成失效；事实变更使相应正文和脚本审校失效。保留仍有效的场景和素材，仅局部返工。交付包括成片、字幕、口播、分镜与工程包。
