import { StudioError } from "./repository";

export type CaptionCue = { text: string; start: number; end: number };

// Conservative layout bounds, not a claim that rendered subtitles were seen.
// Real pixels still require the independent visual inspection.
function units(text: string) { return Array.from(text).reduce((sum, char) => sum + (/^[\x20-\x7e]$/.test(char) ? .6 : 1), 0); }
function wrap(text: string) {
  const lines: string[] = []; let line = "";
  for (const char of Array.from(text.replace(/[\r\n\t]/g, " "))) {
    if (units(line + char) > 18) { lines.push(line); line = ""; }
    line += char;
  }
  if (line) lines.push(line);
  if (lines.length > 2) throw new StudioError("SUBTITLE_OVERFLOW", "字幕超过两行安全区，请缩短该句或拆分时间戳。", 422);
  return lines;
}
const stamp = (seconds: number) => {
  const value = Math.round(seconds * 100);
  return `${Math.floor(value / 360000)}:${String(Math.floor(value / 6000) % 60).padStart(2, "0")}:${String(Math.floor(value / 100) % 60).padStart(2, "0")}.${String(value % 100).padStart(2, "0")}`;
};
export function buildCaptions(cues: CaptionCue[], duration: number, fontName: string, geometry = { width: 1080, height: 1920 }) {
  if (!Number.isFinite(duration) || duration <= 0 || !fontName || /[,\r\n{}\\]/.test(fontName)) throw new StudioError("SUBTITLE_CONFIG", "字幕时长或字体名称无效。", 422);
  let previousEnd = 0;
  const layout = cues.map((cue, index) => {
    if (!cue.text.trim() || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 1 || cue.end <= cue.start || cue.start + .015 < previousEnd || cue.end > duration + .015 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(cue.text)) throw new StudioError("SUBTITLE_TIMING", `第 ${index + 1} 条字幕时序或文本无效。`, 422);
    previousEnd = cue.end;
    return { ...cue, lines: wrap(cue.text) };
  });
  if (!layout.length) throw new StudioError("SUBTITLE_EMPTY", "没有可合成的真实字幕。", 422);
  // Braces and backslashes must never become ASS override/control sequences.
  const escape = (text: string) => text.replaceAll("\\", "＼").replaceAll("{", "｛").replaceAll("}", "｝");
  const ass = `[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,${fontName},48,&H00FFFFFF,&H00FFFFFF,&H00111111,&H80000000,0,0,0,0,100,100,0,0,1,3,0,2,96,96,150,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${layout.map(cue => `Dialogue: 0,${stamp(cue.start)},${stamp(cue.end)},Default,,0,0,0,,${cue.lines.map(escape).join("\\N")}`).join("\n")}\n`;
  return { ass: ass.replace("PlayResX: 1080", `PlayResX: ${geometry.width}`).replace("PlayResY: 1920", `PlayResY: ${geometry.height}`).replace(",96,96,150,1", `,96,96,${geometry.height < geometry.width ? 80 : 150},1`), layout, coverage: { layoutBounds: "conservative", renderedPixelsChecked: false, fontName } };
}
