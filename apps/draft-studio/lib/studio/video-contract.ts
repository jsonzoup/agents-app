import { StudioError } from './repository';

/** Cheap admission validation; the Python AST check and isolation remain mandatory. */
export function validateSceneCode(code: string, sceneIds?: string[]) {
  if (/^\s*(?:["']use strict["']|const\s|let\s|function\s|import\s.+from\s+["'])/m.test(code) || !/^\s*from manimlib import /m.test(code) || !/^class DraftVideoScene\(Scene\):/m.test(code) || !/^\s+def construct\(self\):/m.test(code)) {
    throw new StudioError('SCENE_LANGUAGE_INVALID', '场景必须是 Python ManimGL：from manimlib import *、class DraftVideoScene(Scene)、def construct(self)。不支持 JavaScript/Canvas 或 Manim CE。只修场景代码，不修改口播、正文或重生成语音。', 422);
  }
  const marks = [...code.matchAll(/self\.mark_scene\(["']([^"']+)["']\)/g)].map(match => match[1]);
  if (!marks.length || marks.at(-1) !== '__end__' || (sceneIds && JSON.stringify(marks) !== JSON.stringify([...sceneIds, '__end__']))) throw new StudioError('SCENE_MARKERS_INVALID', '每幕开始需调用 self.mark_scene("场景ID")，最后调用 self.mark_scene("__end__")，顺序必须与 video_script 相同。', 422);
}

export const videoRuntimeInstructions = 'ManimGL自定义动画执行契约：仅在renderer=manimgl时适用，只支持Python ManimGL 1.7.2，from manimlib import *，class DraftVideoScene(Scene):及def construct(self):。不支持JavaScript、Canvas、Manim CE。中文Text(font="Noto Sans CJK SC")，不使用Tex/LaTeX。几何坐标用Manim单位：竖版8×14.222222、横版14.222222×8；self.camera.frame.set_shape(宽,高)设置方向。方法动画用self.play(ApplyMethod(mob.shift,RIGHT),run_time=2)，不能直接self.play(mob.shift,RIGHT)。每幕开始self.mark_scene("对应id")，末尾self.mark_scene("__end__")；各幕play/run_time/wait合计精确等于已存duration。先video_prepare读取真实素材与渲染依赖，一次生成有效代码；只修代码不能改口播来绕过错误。video_render_submit省略spec.scenes、coverAssetId和sceneCode由宿主绑定当前脚本/准确素材，禁止猜ID。语音完成后再渲染。文字审校stopped和媒体审校关闭不能阻断初版成片。';
