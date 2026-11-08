import { test, expect } from "bun:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { buildCaptions } from "../lib/studio/captions";
import { videoCoveragePlan } from "../lib/studio/video-coverage";
import { voiceDelivery } from "../server/video-delivery";
import { StudioRepository } from "../lib/studio/repository";
import { StudioArtifacts } from "../lib/studio/artifacts";
import { videoInspection } from "../lib/studio/video-inspection";

test("caption layout bounds long Chinese text, escapes ASS controls and rejects ambiguous timing", () => {
  const caption = buildCaptions([{ text: "汉".repeat(28), start: 1.2, end: 3.5 }, { text: "{\\pos(0,0)}", start: 4, end: 5 }], 20, "Fixture CJK");
  expect(caption.layout[0].lines.map(line => line.length)).toEqual([18, 10]);
  expect(caption.ass).toContain("\\N"); expect(caption.ass).not.toContain("{\\pos");
  expect(caption.coverage.renderedPixelsChecked).toBe(false);
  expect(() => buildCaptions([{ text: "汉".repeat(37), start: 1, end: 2 }], 20, "Fixture CJK")).toThrow("两行");
  expect(() => buildCaptions([{ text: "a", start: 1, end: 3 }, { text: "b", start: 2, end: 4 }], 20, "Fixture CJK")).toThrow("时序");
  expect(() => buildCaptions([{ text: "cover overlap", start: .5, end: 2 }], 20, "Fixture CJK")).toThrow("时序");
  expect(() => buildCaptions([{ text: "cut off", start: 19, end: 21 }], 20, "Fixture CJK")).toThrow("时序");
  expect(() => buildCaptions([{ text: "a", start: 1, end: 2 }], 20, "bad,font")).toThrow("字体");
});

test("final coverage locates both sides of every transition, every subtitle and the end without claiming full viewing", () => {
  const plan = videoCoveragePlan(21, [{ id: "first", start: 1, duration: 10 }, { id: "last", start: 11, duration: 10 }], [{ text: "证据", start: 2.2, end: 2.6 }]);
  expect(plan.samples.some(frame => frame.reasons.includes("transition:last:before") && frame.time < 11)).toBe(true);
  expect(plan.samples.some(frame => frame.reasons.includes("transition:last:after") && frame.time > 11)).toBe(true);
  expect(plan.samples.find(frame => frame.reasons.includes("caption:1:visible"))?.time).toBe(2.4);
  expect(plan.samples.at(-1)?.reasons).toContain("timeline:last-frame");
  expect(new Set(plan.samples.map(frame => frame.file)).size).toBe(plan.samples.length);
  expect(plan.coverage.fullVideoVisualReview).toBe(false); expect(plan.coverage.listening).toBe("not_verified");
  expect(() => videoCoveragePlan(21, [{ id: "first", start: 2, duration: 19 }], [])).toThrow("空隙");
  expect(() => videoCoveragePlan(21, [{ id: "first", start: 1, duration: 18 }], [])).toThrow("结束时间");
  expect(() => videoCoveragePlan(151, [], [])).toThrow("20–150");
});

test("composition uses actual voice durations, burns bounded captions and validates the final encoded timeline", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-caption-compose-"));
  const calls: string[][] = []; let voices = 0;
  try {
    const result = await voiceDelivery({ movie: path.join(home, "silent.mp4"), cover: path.join(home, "cover.png"), work: home,
      scenes: [{ id: "one", narration: "第一句", duration: 10 }, { id: "two", narration: "第二句", duration: 10 }],
      burnedCaptions: { fontName: "Fixture CJK" }, onStage: async () => undefined,
      preparedVoice: async (_scene, index) => { voices++; return { file: path.join(home, `voice-${index}.wav`), model: "fixture", voice: "fixture", rate: 1, words: [{ text: "实际口播。", begin_time: 0, end_time: 9000, begin_index: 0, end_index: 5 }] }; },
      command: async (binary, args) => { calls.push([binary, ...args]); },
      probe: async (file, output) => {
        await writeFile(output, JSON.stringify(file.endsWith(".wav") ? { format: { duration: 10 } } : { streams: [{ codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p", width: 1080, height: 1920, r_frame_rate: "30/1", duration: 22.6 }, { codec_type: "audio", codec_name: "aac", duration: 22.6 }] }));
      },
    });
    expect(voices).toBe(2); expect(result.duration).toBeCloseTo(22.6);
    expect(result.timings.map(scene => scene.start)).toEqual([1, 11.4]);
    expect(result.subtitle).toContain("00:00:11,400 --> 00:00:20,400");
    const captionCalls=calls.filter(call=>call.some(arg=>arg.includes("ass=filename=subtitles.ass:fontsdir=fonts")));
    expect(captionCalls).toHaveLength(2);
    expect(captionCalls[1].join(" ")).toContain("setpts=PTS+11.4/TB");
    expect(calls.filter(call=>call.includes('-c:v')&&call[call.indexOf('-c:v')+1]==='libx264')).toHaveLength(3);
    expect(calls.at(-1)).toContain("copy");
    const intermediates=calls.filter(call=>/\.(mkv)$/.test(call.at(-1)??''));
    expect(intermediates).toHaveLength(3);
    for(const call of intermediates)expect(call[call.indexOf('-c:a')+1]).toBe('pcm_s16le');
    const joined=calls.find(call=>call.includes('concat'))!;
    expect(joined[joined.indexOf('-c:a')+1]).toBe('aac');
    expect(joined[joined.indexOf('-t')+1]).toBe(String(result.duration));
    expect(await readFile(path.join(home, "subtitles.ass"), "utf8")).toContain("Fixture CJK");
    expect(result.captionPlan?.coverage.renderedPixelsChecked).toBe(false);
  } finally {
    const target = path.resolve(home);
    if (path.dirname(target).toLowerCase() !== path.resolve(tmpdir()).toLowerCase() || !path.basename(target).startsWith("draft-caption-compose-")) throw new Error("Unsafe test cleanup");
    await rm(target, { recursive: true, force: true });
  }
});

test('a malformed later speech segment fails before any video encoding',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-video-timing-preflight-'));let encodes=0;
 try {
  await expect(voiceDelivery({movie:path.join(home,'source.mp4'),cover:path.join(home,'cover.png'),work:home,scenes:[{id:'first',narration:'甲',duration:10},{id:'last',narration:'乙',duration:10}],onStage:async()=>{},command:async()=>{encodes++;},preparedVoice:async(_s,i)=>({file:path.join(home,`voice-${i}.wav`),model:'fixture',voice:'fixture',rate:1,words:i?[{text:'乙',begin_time:0,end_time:2000},{text:'丙',begin_time:1000,end_time:3000}]:[{text:'甲',begin_time:0,end_time:1000}]}),probe:async(_f,out)=>{await writeFile(out,JSON.stringify({format:{duration:10}}));}})).rejects.toThrow('重叠');
  expect(encodes).toBe(0);
 }finally{await rm(home,{recursive:true,force:true});}
});

test("video coverage requires exact independent pixel reports and never turns complete sampling into audiovisual approval", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-video-observation-")), repo = new StudioRepository(path.join(home, "db.sqlite")), artifacts = new StudioArtifacts(home, repo);
  try {
    repo.put("project", "p", { contentHash: "content" }, 0); repo.put("project", "foreign", { contentHash: "other" }, 0);
    const save = (role: string) => artifacts.save({ ownerType: "project", ownerId: "p", bytes: Buffer.from(role), extension: "bin", mime: "application/octet-stream", role, title: role, sourceRevision: 1 });
    const movie = await save("video"), subtitle = await save("subtitles"), bundle = await save("video_project"), frame = await save("frame-0000.png");
    repo.put("video_result", "op", { inputHash: "input", movieAssetId: movie.id, subtitleAssetId: subtitle.id, projectAssetId: bundle.id, stale: false, plan: { frames: [{ assetId: frame.id, time: 0, reasons: ["cover:first-frame"] }], sampling: { type: "sampled" }, technicalFindings: [], coverage: { encoding: true }, duration: 21 } }, 0);
    const report = { projectId: "p", contentRevision: 1, contentHash: "content", writerSessionId: "writer", reviewerSessionId: "writer", stale: false, status: "passed", inspected: [frame.id], issues: [], assets: [{ id: frame.id, sha256: frame.data.sha256 }] };
    repo.put("media_inspection", "writer-approval", report, 0);
    expect((await videoInspection(repo, artifacts, "p", "writer", "op")).nextInspectionBatches).toEqual([[frame.id]]);
    repo.put("media_inspection", "wrong-bytes", { ...report, reviewerSessionId: "reviewer", assets: [{ id: frame.id, sha256: "incorrect" }] }, 0);
    expect((await videoInspection(repo, artifacts, "p", "writer", "op")).coverage.sampleImagesComplete).toBe(false);
    repo.put("media_inspection", "actual", { ...report, reviewerSessionId: "independent" }, 0);
    const checked = await videoInspection(repo, artifacts, "p", "writer", "op");
    expect(checked.coverage.sampleImagesComplete).toBe(true); expect(checked.coverage.fullAudioVisualApproval).toBe(false);
    expect(checked.coverage.actualListening).toBe("not_verified"); expect(checked.status).toBe("samples_checked_audio_pending");
    const failed = repo.put("media_inspection", "later-failure", { ...report, reviewerSessionId: "independent", status: "failed", issues: [{ reason: "字幕溢出" }] }, 0);
    expect((await videoInspection(repo, artifacts, "p", "writer", "op")).coverage.sampleImagesComplete).toBe(false);
    repo.put("media_inspection", failed.id, { ...failed.data, stale: true }, failed.revision);
    await expect(videoInspection(repo, artifacts, "foreign", "writer", "op")).rejects.toThrow("不属于");
    repo.put("asset", frame.id, { ...frame.data, stale: true }, frame.revision);
    expect((await videoInspection(repo, artifacts, "p", "writer", "op")).coverage.missing).toHaveLength(1);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});
