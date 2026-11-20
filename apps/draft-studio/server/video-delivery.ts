import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { synthesizeVoice, voiceCues, voiceSrt, type VoiceResult } from "./video-voice";
import { buildCaptions } from "../lib/studio/captions";
import { validateVideoWords } from '../lib/studio/video-timing';

type Command = (command: string, args: string[], cwd: string, timeoutMs?: number) => Promise<void>;
type Scene = { id: string; narration: string; duration: number };

/** Compose a real cover intro, speech-paced scene clips and an AAC soundtrack. */
export async function voiceDelivery(input: {
  movie: string; cover: string; scenes: Scene[]; work: string; command: Command;
  probe: (file: string, output: string, work: string) => Promise<void>;
  onStage: (stage: string) => Promise<void>;
  /** New object-host workflow supplies already generated, registered voices. */
  preparedVoice?: (scene: Scene, index: number) => Promise<VoiceResult>;
  /** Object-host workflow requires an explicitly supplied CJK font. */
  burnedCaptions?: { fontName: string };
  geometry?: { width: number; height: number };
}) {
  const { work, probe } = input;
  const { width, height } = input.geometry ?? { width: 1080, height: 1920 };
  if (![[1080, 1920], [1920, 1080]].some(([w, h]) => w === width && h === height)) throw new Error("不支持的视频尺寸。");
  const commands: string[][] = [];
  const command: Command = async (binary, args, cwd, timeout) => {
    if(binary==='ffmpeg'&&args.includes('libx264')&&!args.includes('-threads'))args=[...args.slice(0,-1),'-threads','2',args.at(-1)!];
    await input.command(binary, args, cwd, timeout);
    commands.push([binary, ...args.map(arg => arg === input.movie ? "silent-source.mp4" : arg === input.cover ? "cover.png" : arg.startsWith(work + path.sep) ? arg.slice(work.length + 1) : arg)]);
  };
  const clips: string[] = [], timings: Array<Record<string, unknown>> = [];
  const cues: ReturnType<typeof voiceCues> = [];
  const coverDuration = 1;
  // Inspect every voice and lay out captions before spending time encoding.
  // Captions are burned during each scene's required resize/retime pass.
  const prepared: {scene:Scene;voice:VoiceResult;duration:number;target:number;start:number}[]=[];
  let plannedStart=coverDuration;
  for(const [index,scene] of input.scenes.entries()) {
    const voice=input.preparedVoice?await input.preparedVoice(scene,index):await synthesizeVoice(scene.narration,work,index);
    const probeFile=path.join(work,`voice-${index}-probe.json`);
    await probe(voice.file,probeFile,work);
    const info=JSON.parse(await readFile(probeFile,"utf8")),duration=Number(info.format.duration);
    validateVideoWords(voice.words);
    if(!Number.isFinite(duration)||duration<=0||duration>180||!voice.words.length)throw new Error("语音时长无效或单幕过长。");
    if(voice.words.at(-1)!.end_time/1000>duration+.15)throw new Error("语音字时间戳超过实际音频长度。");
    const pause=index===input.scenes.length-1?1.2:.4,target=Math.ceil((duration+pause)*30)/30;
    cues.push(...voiceCues(voice.words,plannedStart));
    prepared.push({scene,voice,duration,target,start:plannedStart});plannedStart+=target;
  }
  const captionPlan=input.burnedCaptions?buildCaptions(cues,plannedStart,input.burnedCaptions.fontName,{width,height}):undefined;
  if(captionPlan)await writeFile(path.join(work,"subtitles.ass"),captionPlan.ass);
  const coverClip = path.join(work, "cover-intro.mkv");
  await command("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-i", input.cover, "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", String(coverDuration), "-vf", `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`, "-r", "30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-ar", "24000", "-ac", "1", coverClip], work);
  clips.push(coverClip);
  let sourceStart = 0, finalStart = coverDuration;
  for (let index = 0; index < prepared.length; index++) {
    const {scene,voice,duration,target,start}=prepared[index];
    await input.onStage(`正在同步配音与分镜（${index + 1}/${input.scenes.length}）`);
    // AAC has encoder priming per clip. Keep PCM until the entire timeline
    // is joined, otherwise nine short clips accumulate ~0.4s of AV drift.
    const clip = path.join(work, `delivery-${index}.mkv`);
    // Accurate input seeking decodes from the preceding keyframe, rather than
    // decoding every earlier scene again. Transcoding discards preroll frames.
    await command("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(sourceStart), "-t", String(scene.duration), "-i", input.movie, "-i", voice.file,
      "-filter_complex_threads","2","-filter_complex", `[0:v]trim=duration=${scene.duration},setpts=(PTS-STARTPTS)*${target / scene.duration},fps=30,scale=${width}:${height},setsar=1,tpad=stop_mode=clone:stop_duration=1,trim=duration=${target},setpts=PTS-STARTPTS${captionPlan?`,setpts=PTS+${start}/TB,ass=filename=subtitles.ass:fontsdir=fonts,setpts=PTS-STARTPTS`:""}[v];[1:a]apad,atrim=duration=${target},asetpts=PTS-STARTPTS[a]`,
      "-map", "[v]", "-map", "[a]", "-r","30","-vsync","cfr","-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-ar", "24000", "-ac", "1", "-t", String(target), clip], work);
    timings.push({ id: scene.id, sourceStart, sourceDuration: scene.duration, start: finalStart, duration: target, speechDuration: duration, trailingPause: target - duration, model: voice.model, voice: voice.voice, rate: voice.rate, requestId: voice.requestId, audioFile: path.basename(voice.file), words: voice.words });
    clips.push(clip); sourceStart += scene.duration; finalStart += target;
  }
  const list = path.join(work, "delivery-clips.txt");
  // All filenames are generated locally; use relative names for a portable concat list.
  await writeFile(list, clips.map(file => `file '${path.basename(file)}'`).join("\n"));
  const composed = path.join(work, "delivery.mp4");
  await command("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "1", "-i", list, "-c:v", "copy", "-c:a", "aac", "-ar", "24000", "-ac", "1", "-t", String(finalStart), "-movflags", "+faststart", composed], work);
  const movie = path.join(work, "delivery.mp4");
  const finalProbe = path.join(work, "delivery-probe.json");
  await probe(movie, finalProbe, work);
  const info = JSON.parse(await readFile(finalProbe, "utf8"));
  const video = info.streams.find((stream: { codec_type: string }) => stream.codec_type === "video");
  const audio = info.streams.find((stream: { codec_type: string }) => stream.codec_type === "audio");
  if (!video || !audio || video.codec_name !== "h264" || video.pix_fmt !== "yuv420p" || video.width !== width || video.height !== height || video.r_frame_rate !== "30/1" || audio.codec_name !== "aac") throw new Error("配音成片编码或尺寸不符合交付规格。");
  if (![Number(video.duration), Number(audio.duration)].every(Number.isFinite) || Math.abs(Number(video.duration) - finalStart) > 0.15 || Math.abs(Number(audio.duration) - finalStart) > 0.2) throw new Error("配音成片音视频时长未对齐。");
  return { movie, duration: finalStart, subtitle: voiceSrt(cues), timings, coverDuration, commands, captionPlan };
}
