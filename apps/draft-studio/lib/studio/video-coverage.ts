import { StudioError } from "./repository";
import type { CaptionCue } from "./captions";

/** Deliberately sampled visual coverage. Full decode/technical scans are
 * tracked separately and never promoted into full visual or audio approval. */
export function videoCoveragePlan(duration: number, scenes: { id: string; start: number; duration: number }[], captions: CaptionCue[]) {
  if (!Number.isFinite(duration) || duration < 20 || duration > 150) throw new StudioError("VIDEO_FINAL_DURATION", "依据实际口播合成的视频需为 20–150 秒，请调整口播或分镜。", 422);
  const samples = new Map<number, { time: number; reasons: string[] }>();
  const add = (time: number, reason: string) => {
    const millis = Math.round(Math.max(0, Math.min(duration - 1 / 30, time)) * 1000);
    const sample = samples.get(millis) ?? { time: millis / 1000, reasons: [] };
    if (!sample.reasons.includes(reason)) sample.reasons.push(reason);
    samples.set(millis, sample);
  };
  add(0, "cover:first-frame"); add(duration - 1 / 30, "timeline:last-frame");
  for (let time = 0; time < duration; time += 2) add(time, "timeline:2s-sample");
  let expected = 1;
  for (const scene of scenes) {
    if (!scene.id || !Number.isFinite(scene.start) || !Number.isFinite(scene.duration) || scene.duration <= 0 || Math.abs(scene.start - expected) > .04) throw new StudioError("VIDEO_FINAL_TIMELINE", "最终分镜时间线存在空隙、重叠或无效时长。", 422);
    add(scene.start - 1 / 30, `transition:${scene.id}:before`);
    add(scene.start + 1 / 30, `transition:${scene.id}:after`);
    add(scene.start + scene.duration / 2, `scene:${scene.id}:middle`);
    expected += scene.duration;
  }
  if (!scenes.length || Math.abs(expected - duration) > .04) throw new StudioError("VIDEO_FINAL_TIMELINE", "最后一幕与最终成片结束时间不符。", 422);
  for (const [index, caption] of captions.entries()) {
    if (!Number.isFinite(caption.start) || !Number.isFinite(caption.end) || caption.start < 1 || caption.end > duration || caption.end <= caption.start) throw new StudioError("SUBTITLE_TIMING", "字幕超出最终成片时间线。", 422);
    add((caption.start + caption.end) / 2, `caption:${index + 1}:visible`);
  }
  if (samples.size > 800) throw new StudioError("VIDEO_INSPECTION_BUDGET", "检查帧超过有界预算，请精简分镜或字幕。", 422);
  return { samples: [...samples.values()].sort((a, b) => a.time - b.time).map((sample, index) => ({ ...sample, file: `frame-${String(index).padStart(4, "0")}.png` })), coverage: { type: "sampled", timelineIntervalSeconds: 2, transitions: "before-and-after-only", captions: "one-visible-sample-per-cue", fullVideoVisualReview: false, audio: false, listening: "not_verified" } };
}
