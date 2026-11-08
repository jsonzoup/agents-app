import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { z } from "zod";
import { StudioRepository, StudioError } from "./repository";
import { StudioArtifacts } from "./artifacts";
import { digest } from "./domain";
import { renderInvocation } from "../../server/render-isolation";
import { voiceDelivery } from "../../server/video-delivery";
import { voiceCues } from "../../server/video-voice";
import { buildCaptions } from './captions';
import { validateVideoWords } from './video-timing';
import type { VoiceWord } from "../../server/video-voice";
import type { JobContext } from "./jobs";
import { videoCoveragePlan } from "./video-coverage";
import { validateSceneCode } from './video-contract';
import { videoBinary, captionFont } from './video-environment';
import {storyboardSchema,renderStoryboard} from './video-storyboard';

export const videoExecutionSchema = z.object({
  orientation: z.enum(["portrait", "landscape"]),
  renderer: z.enum(['manimgl','storyboard']).optional(),
  storyboard: storyboardSchema.optional(),
  sceneCode: z.string().max(120000),
  scenes: z.array(z.object({ id: z.string().regex(/^[a-zA-Z0-9-]+$/), narration: z.string().min(1).max(3000), duration: z.number().min(2).max(60), audioAssetId: z.string(), timestampAssetId: z.string() })).min(2).max(24),
  coverAssetId: z.string(),
}).strict();
export type VideoExecution = z.infer<typeof videoExecutionSchema>;
export type VideoInput = { projectId: string; sceneId: string; contentRevision: number; sectionRevision: number; operationId: string; spec: VideoExecution };

/** Trusted fixed commands; generated Python is only executed through the closed
 * render invocation. No inherited provider credentials or shell expansion. */
function command(binary: string, args: string[], cwd: string, signal: AbortSignal, timeout = 120000) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV, ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|COMSPEC|DOCKER_HOST|DOCKER_CONTEXT)$/i.test(key))) };
    const executable=binary==='ffmpeg'||binary==='ffprobe'?videoBinary(binary):binary;
    const child = spawn(executable, args, { cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", timedOut = false;
    const stop = () => { if (child.pid && process.platform !== "win32") { try { process.kill(-child.pid, "SIGKILL"); } catch {} } else if (child.pid) { const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" }); killer.on("error", () => child.kill()); } };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
    signal.addEventListener("abort", stop, { once: true }); if (signal.aborted) stop();
    child.stdout.on("data", value => { stdout = (stdout + value).slice(-4 * 1024 * 1024); }); child.stderr.on("data", value => { stderr = (stderr + value).slice(-32000); });
    const clear = () => { clearTimeout(timer); signal.removeEventListener("abort", stop); };
    child.on("error", () => { clear(); reject(new StudioError("VIDEO_DEPENDENCY", `无法启动 ${binary}，请检查已安装的渲染依赖。`, 503)); });
    child.on("close", code => { clear(); if (signal.aborted || timedOut) reject(new StudioError("VIDEO_STOPPED", "视频执行已停止，检查点已保留。")); else if (code) reject(new StudioError("VIDEO_COMMAND_FAILED", `${binary} 执行失败：${stderr}`, 422)); else resolve({ stdout, stderr }); });
  });
}
export class StudioVideo {
  constructor(private home: string, private repo: StudioRepository, private artifacts: StudioArtifacts) {}
  async execute(input: VideoInput, context: JobContext) {
    const completed = this.repo.get("video_result", input.operationId);
    if (completed) {
      if (completed.data.inputHash !== digest(input)) throw new StudioError("VIDEO_OPERATION_CONFLICT", "视频检查点与当前输入不匹配。", 422);
      const frames = (completed.data.plan as {frames?:{assetId:string}[]}|undefined)?.frames ?? [];
      const outputs = [completed.data.movieAssetId, completed.data.subtitleAssetId, completed.data.projectAssetId, ...frames.map(frame => frame.assetId)] as string[];
      const registered = await Promise.all(outputs.map(id => this.artifacts.inspect(id)));
      if (registered.some(asset => asset.data.ownerType !== "project" || asset.data.ownerId !== input.projectId || asset.data.sourceRevision !== input.contentRevision)) throw new StudioError("MEDIA_VERSION", "视频检查点素材不属于当前任务。", 422);
      const stale = this.repo.isDeleted('project',input.projectId) || Boolean(completed.data.stale) || registered.some(asset => asset.data.stale) || this.repo.get("project", input.projectId)?.revision !== input.contentRevision || this.repo.get("scene_variant", input.sceneId)?.revision !== input.sectionRevision || Boolean(this.repo.get("scene_variant", input.sceneId)?.data.stale);
      if (stale) for (const asset of registered) if (!asset.data.stale) this.repo.put("asset", asset.id, { ...asset.data, stale: true }, asset.revision);
      return { ...completed.data, stale, finalAudioVisualApproval: false };
    }
    if (this.repo.get("project", input.projectId)?.revision !== input.contentRevision || this.repo.get("scene_variant", input.sceneId)?.revision !== input.sectionRevision || this.repo.get("scene_variant", input.sceneId)?.data.stale) throw new StudioError("VERSION_CONFLICT", "视频恢复所需的正文或场景版本已经改变。", 422);
    const spec = videoExecutionSchema.parse(input.spec), total = spec.scenes.reduce((sum, scene) => sum + scene.duration, 0);
    const geometry = spec.orientation === "landscape" ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 };
    // Render vector animation at 720p on the bounded software renderer; the
    // final cover, captions and delivery remain 1080p. Record both explicitly.
    const renderGeometry=spec.orientation==='landscape'?{width:1280,height:720}:{width:720,height:1280};
    if (total < 20 || total > 150 || new Set(spec.scenes.map(scene => scene.id)).size !== spec.scenes.length) throw new StudioError("VIDEO_TIMELINE", "视频需要 20–150 秒且每幕标识唯一。", 422);
    if (!/^[a-f0-9]{64}$/.test(input.operationId)) throw new StudioError("VIDEO_OPERATION", "视频操作标识无效。", 422);
    const work = path.join(this.home, "runtime", "jobs", input.operationId); await mkdir(work, { recursive: true });
    const root = await realpath(this.home); if (!(await realpath(work)).startsWith(root + path.sep)) throw new StudioError("VIDEO_PATH", "任务目录越出 Home。", 422);
    const asset = async (id: string, role: string) => { const value = await this.artifacts.read(id); if (value.asset.data.ownerType !== "project" || value.asset.data.ownerId !== input.projectId || value.asset.data.role !== role || value.asset.data.stale || value.asset.data.sourceRevision !== input.contentRevision) throw new StudioError("MEDIA_VERSION", "视频素材归属、用途或版本不匹配。", 422); return value; };
    const cover = await asset(spec.coverAssetId, "cover");
    const coverOrigin = this.repo.get("media_provenance", `image:${cover.asset.id}`);
    if (!/^gpt-image-(?:2|2\.5-(?:flare|sunburst))$/.test(String(coverOrigin?.data.model))) throw new StudioError("VIDEO_COVER_ORIGIN", "封面必须有实际 GPT Image 生成记录。", 422);
    if (cover.asset.data.width && cover.asset.data.height && (geometry.width > geometry.height ? cover.asset.data.width <= cover.asset.data.height : cover.asset.data.width >= cover.asset.data.height)) throw new StudioError("VIDEO_COVER_ORIENTATION", "视频封面必须与成片方向一致。", 422);
    const frozenFont = this.repo.get<{ name: string; sha256: string }>("video_caption_config", input.operationId);
    let font: Buffer, fontName: string;
    if (frozenFont) {
      fontName = frozenFont.data.name; font = await readFile(path.join(work, "fonts", "caption-font.ttf"));
      if (digest(font) !== frozenFont.data.sha256) throw new StudioError("SUBTITLE_FONT_CHANGED", "任务已冻结的字幕字体文件不完整，未替换成新字体。", 422);
    } else {
      const fontPath = captionFont().file;
      fontName = captionFont().name;
      if (!fontPath || !path.isAbsolute(fontPath) || !fontName || /[,\r\n{}\\]/.test(fontName)) throw new StudioError("SUBTITLE_FONT_MISSING", "请配置字幕中文字体文件绝对路径及其字体名称，再渲染含字幕成片。", 503);
      font = await readFile(fontPath);
      if (font.length > 32 * 1024 * 1024 || !["00010000", "4f54544f", "74746366"].includes(font.subarray(0, 4).toString("hex"))) throw new StudioError("SUBTITLE_FONT_INVALID", "字幕字体不是有效的 TTF/OTF/TTC 文件。", 422);
      await mkdir(path.join(work, "fonts"), { recursive: true });
      await writeFile(path.join(work, "fonts", "caption-font.ttf"), font, { mode: 0o600 });
      this.repo.put("video_caption_config", input.operationId, { name: fontName, sha256: digest(font) }, 0);
    }
    await writeFile(path.join(work, "cover.png"), cover.bytes, { mode: 0o600 });
    const pacedScenes:VideoExecution['scenes']=[], cues:ReturnType<typeof voiceCues>=[];
    let captionStart=1;
    for (const [index, scene] of spec.scenes.entries()) {
      const voice = await asset(scene.audioAssetId, "narration"), timestamps = await asset(scene.timestampAssetId, "word_timestamps");
      for (const saved of [voice.asset, timestamps.asset]) {
        const origin = this.repo.get("media_provenance", `voice:${saved.id}`);
        const script=this.repo.get('video_script',input.projectId), scenes=script?.data.scenes as {id:string;narration:string}[]|undefined;
        if (!origin || origin.data.sceneId !== scene.id || origin.data.narrationHash !== digest(scene.narration) || script?.data.stale || !scenes?.some(item=>item.id===scene.id&&item.narration===scene.narration)) throw new StudioError("VIDEO_VOICE_ORIGIN", "语音与当前场景或口播不匹配。", 422);
      }
      const timing = JSON.parse(timestamps.bytes.toString("utf8")) as { sceneId: string; words: VoiceWord[] };
      if (timing.sceneId !== scene.id) throw new StudioError("VIDEO_WORD_TIMING", "口播时间戳对应了其他场景。", 422);
      validateVideoWords(timing.words);
      await writeFile(path.join(work, `voice-${index}.wav`), voice.bytes, { mode: 0o600 });
      await writeFile(path.join(work, `voice-${index}.json`), timestamps.bytes, { mode: 0o600 });
      // Reject unusable speech before the expensive animation stage. Structured
      // scenes use measured speech pacing rather than stretching guessed timing.
      const info=JSON.parse((await command('ffprobe',['-v','error','-show_format','-of','json',path.join(work,`voice-${index}.wav`)],work,context.signal,30000)).stdout);
      const duration=Number(info.format?.duration);
      if(!Number.isFinite(duration)||duration<=0||timing.words.at(-1)!.end_time/1000>duration+.15)throw new StudioError('VIDEO_VOICE_DURATION','实际口播时长或时间戳无效，未开始渲染。',422);
      const target=Math.ceil((duration+(index===spec.scenes.length-1?1.2:.4))*30)/30;
      cues.push(...voiceCues(timing.words,captionStart));captionStart+=target;
      pacedScenes.push({...scene,duration:spec.renderer==='storyboard'?target:scene.duration});
    }
    if(captionStart<20||captionStart>150)throw new StudioError('VIDEO_FINAL_DURATION','实际口播成片需20–150秒；先调整超长口播，不浪费时间渲染后才发现。',422);
    buildCaptions(cues,captionStart,fontName,geometry);
    const renderScenes=spec.renderer==='storyboard'?pacedScenes:spec.scenes,renderTotal=renderScenes.reduce((sum,scene)=>sum+scene.duration,0);
    await writeFile(path.join(work, "scene.py"), spec.sceneCode, { mode: 0o600 });
    await writeFile(path.join(work, "check_video_code.py"), await readFile(path.join(process.cwd(), "scripts/check_video_code.py")));
    await writeFile(path.join(work, "render_scene.py"), `import json\nimport sys\nfrom pathlib import Path\nsys.path.insert(0, str(Path(__file__).resolve().parent))\nfrom scene import DraftVideoScene\ndef mark_scene(self, value):\n    with Path("boundaries.jsonl").open("a") as file:\n        file.write(json.dumps({"id": value, "time": float(self.time)}) + "\\n")\nDraftVideoScene.mark_scene = mark_scene\nSCENES_IN_ORDER = [DraftVideoScene]\n`);
    await writeFile(path.join(work, "custom_config.yml"), `camera:\n  fps: 30\nsizes:\n  frame_height: ${spec.orientation === "landscape" ? 8 : 128 / 9}\nfile_writer:\n  video_codec: "libx264"\n  pixel_format: "yuv420p"\ndirectories:\n  cache: "/tmp/manim-cache"\n`);
    const invocation = spec.renderer==='storyboard' ? undefined : await renderInvocation(process.env.MANIMGL_BIN ?? "manimgl", [path.join(work, "render_scene.py"), "DraftVideoScene", "-w", "--resolution", `${renderGeometry.width}x${renderGeometry.height}`, "--video_dir", work, "--file_name", "silent"], work);
    const containerName = `draft-${input.operationId.slice(0, 32)}`;
    const checkpoint = this.repo.get<{ inputHash: string; movieHash: string; boundariesHash: string; elapsedMs?:number }>("video_render_checkpoint", input.operationId);
    let reuse = false;
    if (checkpoint) {
      if (checkpoint.data.inputHash !== digest(input)) throw new StudioError("VIDEO_OPERATION_CONFLICT", "视频检查点与当前输入不匹配。", 422);
      try { reuse = digest(await readFile(path.join(work, "silent.mp4"))) === checkpoint.data.movieHash && digest(await readFile(path.join(work, "boundaries.jsonl"))) === checkpoint.data.boundariesHash; } catch {}
    }
    if (!reuse) {
    const renderStarted=Date.now();
    if(spec.renderer==='storyboard') {
      if(!spec.storyboard)throw new StudioError('STORYBOARD_MISSING','缺少已保存的结构化分镜。',422);
      await renderStoryboard({board:spec.storyboard,scenes:renderScenes,geometry:renderGeometry,work,signal:context.signal,checkpoint:value=>context.checkpoint(value),command:(binary,args,cwd,timeout)=>command(binary,args,cwd,context.signal,timeout)});
    } else {
    validateSceneCode(spec.sceneCode,spec.scenes.map(scene=>scene.id));
    if (invocation!.backend === "container") {
      const index = invocation!.args.indexOf("--entrypoint=manimgl"), checkArgs = [...invocation!.args.slice(0, index), "--entrypoint=python", invocation!.args[index + 1], "/work/check_video_code.py", "/work/scene.py"];
      await command("docker", checkArgs, work, context.signal, 30000);
    } else await command(path.join(path.dirname(process.env.MANIMGL_BIN ?? "manimgl"), "python"), [path.join(work, "check_video_code.py"), path.join(work, "scene.py")], work, context.signal, 30000);
    await writeFile(path.join(work, "boundaries.jsonl"), "");
    context.checkpoint({ stage: "rendering", work: path.relative(this.home, work) });
    // A killed host may leave its isolated container alive. This exact name
    // belongs to the same operation; stop it before continuing local work.
    if (invocation!.backend === "container") await command("docker", ["rm", "-f", containerName], work, context.signal, 15000).catch(() => undefined);
    const progress=setInterval(()=>{void readFile(path.join(work,'boundaries.jsonl'),'utf8').then(text=>{
      const lines=text.trim().split('\n'),last=JSON.parse(lines.at(-1)??'{}');
      context.checkpoint({stage:'rendering',sceneId:last.id,completedScenes:Math.min(spec.scenes.length,Math.max(0,lines.length-1)),totalScenes:spec.scenes.length,elapsedMs:Date.now()-renderStarted});
    }).catch(()=>undefined);},5000);progress.unref();
    try { await command(invocation!.command, invocation!.backend === "container" ? ["run", "--name", containerName, ...invocation!.args.slice(1)] : invocation!.args, work, context.signal, 20 * 60000); }
    finally { clearInterval(progress);if (invocation!.backend === "container") await command("docker", ["rm", "-f", containerName], work, new AbortController().signal, 15000).catch(() => undefined); }
    }
    this.repo.put("video_render_checkpoint", input.operationId, { inputHash: digest(input), elapsedMs:Date.now()-renderStarted,movieHash: digest(await readFile(path.join(work, "silent.mp4"))), boundariesHash: digest(await readFile(path.join(work, "boundaries.jsonl"))) }, checkpoint?.revision ?? 0);
    }
    context.checkpoint({ stage: "rendered", operationId: input.operationId });
    const boundaries = (await readFile(path.join(work, "boundaries.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line) as { id: string; time: number });
    let elapsed = 0;
    if (boundaries.length !== spec.scenes.length + 1) throw new StudioError("VIDEO_BOUNDARIES", "分幕标记数量错误。", 422);
    for (const [index, scene] of renderScenes.entries()) { const mark = boundaries[index]; if (mark.id !== scene.id || !Number.isFinite(mark.time) || Math.abs(mark.time - elapsed) > .15) throw new StudioError("VIDEO_BOUNDARIES", "实际分幕与脚本时序不符。", 422); elapsed += scene.duration; }
    if (boundaries.at(-1)?.id !== "__end__" || !Number.isFinite(boundaries.at(-1)!.time) || Math.abs(boundaries.at(-1)!.time - renderTotal) > .15) throw new StudioError("VIDEO_BOUNDARIES", "最后一幕发生截断或超时。", 422);
    // Encoding and muxing are deterministic local stages. Retry resumes a
    // byte-verified output rather than re-encoding every completed scene.
    const silentHash=digest(await readFile(path.join(work,'silent.mp4')));
    const run = async (binary: string, args: string[], directory: string, timeout?: number) => {
      const output=args.at(-1),cacheable=binary==='ffmpeg'&&output&&path.dirname(output)===work&&/\.(mp4|mkv|wav)$/.test(output);
      const id=cacheable?digest({inputHash:digest(input),silentHash,args,stage:'delivery-inline-captions-v2'}):undefined;
      const old=id?this.repo.get<{sha256:string}>('video_local_stage',id):undefined;
      if(old){try{if(digest(await readFile(output!))===old.data.sha256){context.checkpoint({stage:'reused_local_stage',file:path.basename(output!)});return;}}catch{}}
      const started=Date.now();await command(binary, args, directory, context.signal, timeout);
      if(id){this.repo.put('video_local_stage',id,{sha256:digest(await readFile(output!)),elapsedMs:Date.now()-started},old?.revision??0);}
    };
    const probe = async (file: string, output: string) => { const result = await command("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file], work, context.signal, 30000); await writeFile(output, result.stdout); };
    await probe(path.join(work, "silent.mp4"), path.join(work, "silent-probe.json"));
    const silent = JSON.parse(await readFile(path.join(work, "silent-probe.json"), "utf8")); if (!Number.isFinite(Number(silent.format?.duration)) || Math.abs(Number(silent.format?.duration) - renderTotal) > .15) throw new StudioError("VIDEO_DURATION", "动画实际总时长与脚本不符。", 422);
    const delivery = await voiceDelivery({ movie: path.join(work, "silent.mp4"), cover: path.join(work, "cover.png"), scenes: renderScenes, work, geometry, command: run, probe, burnedCaptions: { fontName }, onStage: async stage => { context.checkpoint({ stage }); }, preparedVoice: async (scene, index) => ({ file: path.join(work, `voice-${index}.wav`), words: (JSON.parse(await readFile(path.join(work, `voice-${index}.json`), "utf8")) as { words: VoiceWord[] }).words, model: "bound-tts", voice: "registered", rate: 1 }) });
    const technical = await command("ffmpeg", ["-hide_banner", "-i", delivery.movie, "-vf", "blackdetect=d=0.3:pix_th=0.05,freezedetect=n=-60dB:d=2", "-an", "-f", "null", "-"], work, context.signal);
    const findings = technical.stderr.split("\n").filter(line => /black_start:|freeze_start:|freeze_end:/.test(line));
    const sampling = videoCoveragePlan(delivery.duration, delivery.timings.map(timing => ({ id: String(timing.id), start: Number(timing.start), duration: Number(timing.duration) })), delivery.captionPlan!.layout);
    const frames = sampling.samples;
    context.checkpoint({stage:'extracting_frames',samples:frames.length});
    const deliveredProbe=JSON.parse(await readFile(path.join(work,'delivery-probe.json'),'utf8'));
    const frameCount=Number(deliveredProbe.streams?.find((s:any)=>s.codec_type==='video')?.nb_frames);
    if(!Number.isInteger(frameCount)||frameCount<=0)throw new StudioError('VIDEO_FRAME_COUNT','成片缺少可靠帧数，不能登记检查帧。',422);
    const frameNumber=(time:number)=>Math.min(frameCount-1,Math.max(0,Math.round(time*30)));
    const frameNumbers=[...new Set(frames.map(frame=>frameNumber(frame.time)))];
    const selection=frameNumbers.map(frame=>`eq(n\\,${frame})`).join('+');
    await run('ffmpeg',['-hide_banner','-loglevel','error','-y','-i',delivery.movie,'-vf',`select=${selection}`,'-vsync','0','-start_number','0',path.join(work,'sample-%04d.png')],work,120000);
    const {copyFile}=await import('node:fs/promises');
    for(const frame of frames){const index=frameNumbers.indexOf(frameNumber(frame.time));await copyFile(path.join(work,`sample-${String(index).padStart(4,'0')}.png`),path.join(work,frame.file));}
    const save = (bytes: Uint8Array, extension: string, mime: string, role: string) => this.artifacts.save({ ownerType: "project", ownerId: input.projectId, bytes, extension, mime, role, title: role, sourceRevision: input.contentRevision, format: `video_${spec.orientation ?? "portrait"}`, idempotencyKey: `video:${input.operationId}:${role}` });
    const movie = await this.artifacts.save({ ownerType: "project", ownerId: input.projectId, bytes: await readFile(delivery.movie), extension: "mp4", mime: "video/mp4", role: "video", title: geometry.width > geometry.height ? "横版视频" : "竖版视频", sourceRevision: input.contentRevision, ...geometry, format: geometry.width > geometry.height ? "video_landscape" : "video_portrait", idempotencyKey: `video:${input.operationId}:video` }), subtitle = await save(Buffer.from(delivery.subtitle), "srt", "application/x-subrip", "video_subtitles");
    const frameAssets = []; for (const frame of frames) { const saved = await save(await readFile(path.join(work, frame.file)), "png", "image/png", frame.file); frameAssets.push({ assetId: saved.id, time: frame.time, reasons: frame.reasons }); }
    const plan = { renderer:spec.renderer??'manimgl',renderElapsedMs:this.repo.get('video_render_checkpoint',input.operationId)?.data.elapsedMs,renderGeometry, deliveryGeometry:geometry, scenes: renderScenes, boundaries, timings: delivery.timings, duration: delivery.duration, frames: frameAssets, sampling: sampling.coverage, technicalFindings: findings, captions: { layout: delivery.captionPlan?.layout, fontName, fontHash: digest(font) }, coverage: { encoding: true, timeline: true, blackFreezeScan: "full", framesExtracted: true, subtitlesBurned: true, visual: false, audio: false, subtitlesVisuallyChecked: false }, status: "inspection_required" };
    const zip = new JSZip(); for (const file of await readdir(work)) if (/^(scene.py|render_scene.py|custom_config.yml|storyboard.json|board-\d+-\d+.png|voice-\d+\.(wav|json)|cover.png)$/.test(file)) zip.file(file, await readFile(path.join(work, file)));
    zip.file("plan.json", JSON.stringify(plan, null, 2)); zip.file("subtitles.srt", delivery.subtitle); zip.file("subtitles.ass", delivery.captionPlan!.ass); zip.file("render-commands.json", JSON.stringify(delivery.commands, null, 2)); zip.file("ATTRIBUTION.txt", (spec.renderer==='storyboard'?"Structured storyboard rendered with SVG/Sharp and FFmpeg.\n":"ManimGL engine: MIT.\n")+"Generated animation belongs to this project. No Draft Studio watermark.\nCaption font is supplied locally; restore the matching font hash and name before rebuilding.\n");
    zip.forEach((_name, file) => { file.date = new Date("2000-01-01T00:00:00Z"); });
    const bundle = await save(await zip.generateAsync({ type: "nodebuffer" }), "zip", "application/zip", "video_project");
    const stale = this.repo.isDeleted('project',input.projectId) || this.repo.get("project", input.projectId)?.revision !== input.contentRevision || this.repo.get("scene_variant", input.sceneId)?.revision !== input.sectionRevision || Boolean(this.repo.get('scene_variant',input.sceneId)?.data.stale);
    if (stale) for (const saved of [movie, subtitle, bundle, ...frameAssets.map(frame => this.repo.get("asset", frame.assetId)!)]) this.repo.put("asset", saved.id, { ...saved.data, stale: true }, saved.revision);
    const result = { orientation: spec.orientation, coverAssetId: spec.coverAssetId, inputHash: digest(input), movieAssetId: movie.id, subtitleAssetId: subtitle.id, projectAssetId: bundle.id, plan, stale, finalAudioVisualApproval: false };
    this.repo.put("video_result", input.operationId, result, 0); context.checkpoint({ result });
    return result;
  }
}
