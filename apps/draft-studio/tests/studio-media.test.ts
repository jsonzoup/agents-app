import {seedEditorial,narrative,observations} from "./fixtures/editorial";
import { test, expect } from "bun:test";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { randomBytes } from "node:crypto";
import { StudioRepository } from "../lib/studio/repository";
import { StudioSettings } from "../lib/studio/settings";
import { StudioArtifacts } from "../lib/studio/artifacts";
import { StudioMedia } from "../lib/studio/media";
import { StudioService } from "../lib/studio/service";
import { StudioVideo } from "../lib/studio/video";
import { digest } from "../lib/studio/domain";
import { resolveImageInputs } from "../lib/studio/image-input";

test('voice download checkpoint saves across content revisions without another paid synthesis or artifact collision',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-voice-revision-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 const original=globalThis.fetch;let downloads=0,submits=0;
 const wav=Buffer.alloc(44);wav.write('RIFF');wav.write('WAVE',8);
 globalThis.fetch=(async()=>{downloads++;return new Response(wav);}) as unknown as typeof fetch;
 try{
  const artifacts=new StudioArtifacts(home,repo),media=new StudioMedia(repo,artifacts,new StudioSettings(home));
  const p=repo.put('project','p',{title:'one'},0);repo.put('video_script','p',{scenes:[{id:'a',narration:'same'}]},0);
  const input={projectId:'p',sessionId:'draft-voice-revision',contentRevision:p.revision,scriptRevision:1,narration:'same',sceneId:'a',voice:'fixture',rate:1,operationId:'legacy-stable-operation'};
  const context={signal:new AbortController().signal,submitting:()=>{submits++;},checkpoint:()=>{},remoteId:'known',savedCheckpoint:{voice:{url:'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/fixture.wav',words:[],requestId:'known'}}};
  const first=await media.voice(input,context);
  const next=repo.put('project','p',{title:'two'},p.revision);
  const second=await media.voice({...input,contentRevision:next.revision},context);
  expect(first.audioAssetId).not.toBe(second.audioAssetId);expect(downloads).toBe(2);expect(submits).toBe(0);
  expect(repo.get('asset',first.audioAssetId)?.data.sourceRevision).toBe(1);
  expect(repo.get('asset',second.audioAssetId)?.data.sourceRevision).toBe(2);
  expect((await media.voice({...input,contentRevision:next.revision},context)).audioAssetId).toBe(second.audioAssetId);
 }finally{globalThis.fetch=original;repo.close();await rm(home,{recursive:true,force:true});}
});

test("image executor resumes a remote task without resubmission and preserves stale output with exact hashes", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-image-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const png = await sharp({ create: { width: 24, height: 16, channels: 4, background: "white" } }).png().toBuffer();
  let submits = 0, polls = 0;
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "POST") { submits++; for await (const _chunk of req) {} res.end(JSON.stringify({ task_id: "remote-task", status: "queued" })); }
    else { polls++; res.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] })); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const settings = new StudioSettings(home), assets = new StudioArtifacts(home, repo), media = new StudioMedia(repo, assets, settings);
    await settings.save({ image: { apiKey: "test", model: "gpt-image-2", url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/images/generations` } });
    repo.put("project", "p", { title: "user's newer revision" }, 0);
    let remoteId: string | undefined, checkpoint: unknown;
    const input = { projectId: "p", sessionId: "draft-media-test", contentRevision: 0, prompt: "小墨编写的明确提示词", role: "cover" as const, size: "1536x1024" as const };
    const context = { signal: new AbortController().signal, submitting: () => undefined, checkpoint: (data: unknown, id?: string) => { checkpoint = data; remoteId = id; } };
    const result = await media.image(input, context);
    expect(submits).toBe(1); expect(polls).toBe(1); expect(result.stale).toBe(true);
    expect(repo.get("asset", result.assetId)?.data.stale).toBe(true);
    expect(result.visualReview).toBe("not_verified");
    const resumed = await media.image(input, { ...context, savedCheckpoint: checkpoint, remoteId });
    expect(resumed.assetId).toBe(result.assetId); expect(submits).toBe(1); expect(polls).toBe(1);
    const { bytes } = await assets.read(result.assetId); expect((await sharp(bytes).metadata()).width).toBe(24);
    // A host that died after recording the remote ID only polls the same task.
    await media.image(input, { ...context, remoteId: "remote-task" }); expect(submits).toBe(1); expect(polls).toBe(2);
    // Completed provider result was saved before a download/process crash.
    // Resume must consume those exact bytes, even if the remote task expires.
    await media.image(input, { ...context, remoteId: "remote-task", savedCheckpoint: { response: { data: [{ b64_json: png.toString("base64") }] } } });
    expect(submits).toBe(1); expect(polls).toBe(2);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test('image transport distinguishes unknown POST, invalid response and recoverable poll failure without leaking secrets',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-image-errors-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 const original=globalThis.fetch;
 try{
  const settings=new StudioSettings(home);await settings.save({image:{apiKey:'private-key',model:'gpt-image-2',url:'https://fixture.example/v1/images/generations'}});
  const media=new StudioMedia(repo,new StudioArtifacts(home,repo),settings);
  const input={projectId:'p',sessionId:'draft-image-errors',contentRevision:1,prompt:'fixture',role:'illustration' as const,size:'1536x1024' as const};
  let requests=0,submitting=0;
  const context={signal:new AbortController().signal,submitting:()=>{submitting++;},checkpoint:()=>{}};
  globalThis.fetch=(async()=>{requests++;throw new TypeError('private-key provider secret',{cause:{code:'ECONNRESET'}});}) as unknown as typeof fetch;
  try{await media.image(input,context);throw new Error('expected');}catch(e){expect(e).toMatchObject({code:'IMAGE_PROVIDER_TRANSPORT'});expect(String(e)).not.toContain('private-key');expect(String(e)).toContain('ECONNRESET');}
  expect(requests).toBe(1);expect(submitting).toBe(1);
  globalThis.fetch=(async()=>new Response('<html>private-key proxy error</html>')) as unknown as typeof fetch;
  await expect(media.image(input,context)).rejects.toMatchObject({code:'IMAGE_RESPONSE_INVALID'});
  globalThis.fetch=(async()=>Response.json({error:{message:'private-key'}})) as unknown as typeof fetch;
  await expect(media.image(input,context)).rejects.toMatchObject({code:'IMAGE_PROVIDER_REJECTED'});
  const png=await sharp({create:{width:24,height:16,channels:3,background:'white'}}).png().toBuffer();requests=0;
  globalThis.fetch=(async()=>{requests++;return requests===1?new Response('',{status:503}):Response.json({data:[{b64_json:png.toString('base64')}]});}) as unknown as typeof fetch;
  const restored=await media.image(input,{...context,remoteId:'existing-task',submitting:()=>{throw new Error('must not submit');}});
  expect(restored.assetId).toBeTruthy();expect(requests).toBe(2);
  globalThis.fetch=(async()=>Response.json({data:[{b64_json:Buffer.from('not an image').toString('base64')}]})) as unknown as typeof fetch;
  await expect(media.image(input,context)).rejects.toMatchObject({code:'INVALID_IMAGE'});
 }finally{globalThis.fetch=original;repo.close();await rm(home,{recursive:true,force:true});}
});

test("in-flight image becomes stale when its visual specification changes without a text edit", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-image-spec-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: "white" } }).png().toBuffer();
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {}
    repo.put("visual_spec", "p", { title: "new specification", stale: false }, 1);
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const settings = new StudioSettings(home), artifacts = new StudioArtifacts(home, repo), media = new StudioMedia(repo, artifacts, settings);
    await settings.save({ image: { apiKey: "fixture", model: "gpt-image-2", url: `http://127.0.0.1:${(server.address() as { port: number }).port}` } });
    repo.put("project", "p", { title: "same content" }, 0); repo.put("visual_spec", "p", { title: "old specification", stale: false }, 0);
    const result = await media.image({ projectId: "p", sessionId: "draft-spec-fixture", contentRevision: 1, visualRevision: 1, prompt: "original generated illustration", role: "cover", size: "1024x1024" }, { signal: new AbortController().signal, submitting: () => undefined, checkpoint: () => undefined });
    expect(result.stale).toBe(true); expect(repo.get("asset", result.assetId)?.data.stale).toBe(true);
    expect(repo.get("media_provenance", `image:${result.assetId}`)?.data.visualRevision).toBe(1);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("speech tools reject unsaved narration and video execution rejects an ungenerated cover before launching commands", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-media-origin-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    await service.settings.save({ tts: { apiKey: "fixture", model: "fixture", url: "http://127.0.0.1:1/tts" } });
    const { project, conversation } = service.createProject("video fixture", "article", "p"), tools = service.tools(conversation), signal = new AbortController().signal;
    const args = { sceneId: "a", narration: "saved narration", voice: "fixture", rate: 1, expectedRevision: 1, idempotencyKey: "speech" };
    seedEditorial(service,project.id);
    await expect((service as any).buildTools(conversation).voice_generate_submit.execute(args, signal)).rejects.toThrow("先在当前口播");
    const script = repo.put("video_script", project.id, { scenes: [{ id: "a", narration: "different text" }], stale: false }, 0);
    await expect((service as any).buildTools(conversation).voice_generate_submit.execute(args, signal)).rejects.toThrow("先在当前口播");
    repo.put("video_script", project.id, { ...script.data, stale: true }, script.revision);
    expect(repo.list("job").total).toBe(0);
    const cover = await service.artifacts.save({ ownerType: "project", ownerId: project.id, bytes: Buffer.from("not generated"), mime: "image/png", extension: "png", role: "cover", title: "not generated", sourceRevision: 1 });
    const video = new StudioVideo(home, repo, service.artifacts);
    repo.put("scene_variant", `${project.id}:portrait`, { stale: false }, 0);
    await expect(video.execute({ projectId: project.id, sceneId: `${project.id}:portrait`, contentRevision: 1, sectionRevision: 1, operationId: digest("fixture"), spec: { orientation: "portrait" as const, sceneCode: "#".repeat(100), coverAssetId: cover.id, scenes: ["a", "b"].map(id => ({ id, narration: "saved narration", duration: 10, audioAssetId: "unused", timestampAssetId: "unused" })) } }, { signal, submitting: () => undefined, checkpoint: () => undefined })).rejects.toThrow("GPT Image");
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("checkpoint replay revalidates current section and content without invoking paid media again", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-media-replay-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const artifacts = new StudioArtifacts(home, repo), media = new StudioMedia(repo, artifacts, new StudioSettings(home));
    repo.put("project", "p", { title: "same text" }, 0);
    repo.put("visual_spec", "p", { stale: false }, 0); repo.put("video_script", "p", { stale: false }, 0);
    const save = (role: string) => artifacts.save({ ownerType: "project", ownerId: "p", bytes: Buffer.from(role), mime: "application/octet-stream", extension: "bin", role, title: role, sourceRevision: 1 });
    const image = await save("cover"), audio = await save("narration"), timing = await save("word_timestamps"), subtitles = await save("subtitles");
    repo.put("visual_spec", "p", { stale: false }, 1); repo.put("video_script", "p", { stale: false }, 1);
    const context = { signal: new AbortController().signal, submitting: () => { throw new Error("Must not resubmit"); }, checkpoint: () => undefined };
    const result = await media.image({ projectId: "p", sessionId: "fixture", contentRevision: 1, visualRevision: 1, prompt: "fixture", role: "cover", size: "1024x1024" }, { ...context, savedCheckpoint: { assetId: image.id } });
    expect(result.stale).toBe(true); expect(repo.get("asset", image.id)?.data.stale).toBe(true);
    const voice = await media.voice({ projectId: "p", sessionId: "fixture", contentRevision: 1, scriptRevision: 1, narration: "old narration", sceneId: "a", voice: "fixture", rate: 1, operationId: "fixture" }, { ...context, savedCheckpoint: { result: { audioAssetId: audio.id, timestampAssetId: timing.id, subtitleAssetId: subtitles.id, stale: false } } });
    expect(voice.stale).toBe(true); expect(voice.listening).toBe("not_verified");
    expect([audio, timing, subtitles].every(asset => repo.get("asset", asset.id)?.data.stale)).toBe(true);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});


test("completed local video replay validates hashes and refuses changed inputs without launching rendering", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-video-replay-")), repo = new StudioRepository(path.join(home, "db.sqlite")), assets = new StudioArtifacts(home, repo), video = new StudioVideo(home, repo, assets);
  try {
    repo.put("project", "p", { title: "original" }, 0); repo.put("scene_variant", "p:portrait", { stale: false }, 0);
    const save = (role: string) => assets.save({ ownerType: "project", ownerId: "p", bytes: Buffer.from(role), extension: "bin", mime: "application/octet-stream", role, title: role, sourceRevision: 1 });
    const movie = await save("video"), subtitle = await save("video_subtitles"), bundle = await save("video_project");
    const input = { projectId: "p", sceneId: "p:portrait", contentRevision: 1, sectionRevision: 1, operationId: digest("video-replay"), spec: { orientation: "portrait" as const, sceneCode: "#".repeat(100), coverAssetId: "unused", scenes: ["a", "b"].map(id => ({ id, narration: "fixture", duration: 10, audioAssetId: "unused", timestampAssetId: "unused" })) } };
    repo.put("video_result", input.operationId, { inputHash: digest(input), movieAssetId: movie.id, subtitleAssetId: subtitle.id, projectAssetId: bundle.id, stale: false }, 0);
    const context = { signal: new AbortController().signal, submitting: () => { throw new Error("Must not submit"); }, checkpoint: () => undefined };
    expect((await video.execute(input, context)).stale).toBe(false);
    const frame=await save('frame-0000.png'),record=repo.get('video_result',input.operationId)!;
    repo.put('video_result',record.id,{...record.data,plan:{frames:[{assetId:frame.id}]}},record.revision);
    await writeFile(path.join(home,frame.data.relativePath),'corrupt');
    await expect(video.execute(input,context)).rejects.toThrow('完整性');
    await writeFile(path.join(home,frame.data.relativePath),Buffer.from('frame-0000.png'));
    repo.put("scene_variant", "p:portrait", { stale: false }, 1);
    expect((await video.execute(input, context)).stale).toBe(true);
    expect(repo.get("asset", movie.id)?.data.stale).toBe(true);
    expect(repo.get('asset',frame.id)?.data.stale).toBe(true);
    await expect(video.execute({ ...input, sectionRevision: 2 }, context)).rejects.toThrow("输入不匹配");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});


test("generated images are compressed near one MiB with accurate stored dimensions",async()=>{
 const home=await mkdtemp(path.join(tmpdir(),"draft-image-size-")),repo=new StudioRepository(path.join(home,"db.sqlite"));
 const png=await sharp(randomBytes(1536*1024*3),{raw:{width:1536,height:1024,channels:3}}).png().toBuffer();
 const server=createServer(async(req,res)=>{for await(const _ of req){}res.setHeader("content-type","application/json");res.end(JSON.stringify({data:[{b64_json:png.toString("base64")}]}));});await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 try{const settings=new StudioSettings(home),assets=new StudioArtifacts(home,repo),media=new StudioMedia(repo,assets,settings);await settings.save({image:{apiKey:"fixture",model:"gpt-image-2",url:`http://127.0.0.1:${(server.address() as {port:number}).port}`}});repo.put("project","p",{title:"fixture"},0);const result=await media.image({projectId:"p",sessionId:"draft-image-size",contentRevision:1,prompt:"fixture",role:"cover",size:"1536x1024"},{signal:new AbortController().signal,submitting:()=>{},checkpoint:()=>{}});const saved=await assets.read(result.assetId),meta=await sharp(saved.bytes).metadata();expect(saved.bytes.length).toBeLessThanOrEqual(1024*1024);expect("width" in result && result.width).toBe(meta.width);expect("height" in result && result.height).toBe(meta.height);expect(saved.asset.data.width).toBe(meta.width);expect(saved.asset.data.mime).toBe("image/png");}finally{await new Promise<void>(resolve=>server.close(()=>resolve()));repo.close();await rm(home,{recursive:true,force:true});}
}, 30000);


test("landscape cover is saved as a wide account-feed crop without changing other image formats", async () => {
  const home=await mkdtemp(path.join(tmpdir(),"draft-cover-ratio-")), repo=new StudioRepository(path.join(home,"db.sqlite"));
  const png=await sharp({create:{width:600,height:400,channels:3,background:"white"}}).png().toBuffer();
  let prompt="";
  const server=createServer(async(req,res)=>{let body="";for await(const chunk of req) body+=chunk;prompt=JSON.parse(body).prompt;res.setHeader("content-type","application/json");res.end(JSON.stringify({data:[{b64_json:png.toString("base64")}]}));});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    const settings=new StudioSettings(home), assets=new StudioArtifacts(home,repo), media=new StudioMedia(repo,assets,settings);
    await settings.save({image:{apiKey:"fixture",model:"gpt-image-2",url:`http://127.0.0.1:${(server.address() as {port:number}).port}/v1/images/generations`}});
    repo.put("project","p",{title:"fixture"},0);
    const result=await media.image({projectId:"p",sessionId:"draft-cover-ratio",contentRevision:1,prompt:"为文章绘制宽幅封面",role:"cover",format:"cover_landscape",size:"1536x1024"},{signal:new AbortController().signal,submitting:()=>{},checkpoint:()=>{}});
    const meta=await sharp((await assets.read(result.assetId)).bytes).metadata();
    expect(meta.width).toBe(600);expect(meta.height).toBe(255);expect(prompt).toContain("中央");
    const conversation=repo.conversation('project','p');
    repo.put('composition','p',{contentRevision:1,stale:false,value:{coverLandscape:result.assetId}},0);
    const refs={referenceAssetIds:[result.assetId]};
    const referenceSources=(await resolveImageInputs(repo,assets,conversation,refs)).map(image=>image.source);
    for (const [format,width,height] of [["cover_toutiao",513,400],["cover_toutiao_list",600,400]] as const) {
      const next=await media.image({projectId:"p",sessionId:conversation.sessionId,contentRevision:1,prompt:"为文章绘制封面",role:"cover",format,size:"1536x1024",...refs,referenceSources},{signal:new AbortController().signal,submitting:()=>{},checkpoint:()=>{}});
      const actual=await sharp((await assets.read(next.assetId)).bytes).metadata();expect(actual.width).toBe(width);expect(actual.height).toBe(height); if (format === "cover_toutiao") expect(prompt).toContain("839:654");
    }
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));repo.close();await rm(home,{recursive:true,force:true});}
});
