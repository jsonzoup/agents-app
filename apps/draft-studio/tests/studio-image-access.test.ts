import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { StudioMedia } from "../lib/studio/media";
import { StudioExecutionBudget } from "../lib/studio/execution-budget";
import { currentWechatCoverReference, imageViewConnection, resolveImageInputs } from "../lib/studio/image-input";
import { seedEditorial } from "./fixtures/editorial";
import { digest } from "../lib/studio/domain";
import { studioRequestLimit, boundedRequest } from "../lib/studio/http";
import { generationInstructions } from '../lib/studio/generation';

async function fixture(run: (service: StudioService, png: Buffer) => Promise<void>) {
  const home = await mkdtemp(path.join(tmpdir(), "studio-image-access-"));
  const repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  const original = globalThis.fetch;
  try {
    await service.settings.save({ chat: { url: "https://text.example/v1", model: "text-model", apiKey: "text-test" }, image: { url: "https://image.example/v1/images/generations", model: "gpt-image-2", apiKey: "image-test" }, inspection: { url: "https://vision.example/v1/chat/completions", model: "vision-model", apiKey: "vision-test" } });
    await run(service, await sharp({ create: { width: 235, height: 100, channels: 3, background: "red" } }).png().toBuffer());
  } finally { globalThis.fetch = original; await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}
async function saveImage(service: StudioService, projectId: string, png: Buffer, format = "cover_landscape") {
  return service.artifacts.save({ ownerType: "project", ownerId: projectId, bytes: png, extension: "png", mime: "image/png", role: format.startsWith("cover") ? "cover" : "illustration", title: format, format, sourceRevision: 1, width: 235, height: 100 });
}

test("cover, illustration, cards and chat uploads send exact base64 references to async edits, without resubmission", () => fixture(async (service, png) => {
  const { project, conversation } = service.createProject("images", "article", "images");
  const uploads = await service.uploadAttachment(conversation, { type: "image", mediaType: "image/png", data: png.toString("base64") });
  const attachmentId = String(uploads.attachment.attachmentId);
  const uploaded = await service.readAttachment(conversation, "image", attachmentId);
  const media = new StudioMedia(service.repo, service.artifacts, service.settings);
  let submissions = 0, checkpoints: unknown, remoteId: string | undefined;
  globalThis.fetch = (async (url, init) => {
    assert.equal(String(url), "https://image.example/v1/images/edits");
    const body = JSON.parse(String(init?.body));
    assert.equal((init?.headers as any)["content-type"], "application/json");
    assert.equal(body.async, true); assert.equal(body.size, "auto");
    assert.deepEqual(Buffer.from(body.image[0].split(",")[1], "base64"), png);
    assert.deepEqual(Buffer.from(body.image[1].split(",")[1], "base64"), uploaded.bytes);
    assert.match(body.prompt, /严格保留/); assert.doesNotMatch(body.prompt, /中央裁切/);
    submissions++;
    return new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }));
  }) as typeof fetch;
  for (const format of ["cover_landscape", "rich_article", "cards"] as const) {
    const asset = await saveImage(service, project.id, png, format);
    const refs = { referenceAssetIds: [asset.id], referenceImageIds: [attachmentId], preserveLayout: true };
    const references = await resolveImageInputs(service.repo, service.artifacts, conversation, refs);
    const input = { projectId: project.id, sessionId: conversation.sessionId, contentRevision: 1, prompt: "只修改指定文字，保留其他内容", role: format === "cover_landscape" ? "cover" as const : "illustration" as const, size: "1536x1024" as const, format, ...refs, referenceSources: references.map(image => image.source) };
    const context = { signal: new AbortController().signal, submitting() {}, checkpoint(data: unknown, id?: string) { checkpoints = data; remoteId = id; } };
    const result = await media.image(input, context);
    assert.ok("width" in result); assert.equal(result.width, 235); assert.equal(result.height, 100); assert.equal(result.stale, false);
    const resumed = await media.image(input, { ...context, remoteId, savedCheckpoint: checkpoints });
    assert.equal(resumed.assetId, result.assetId);
    assert.equal(service.repo.get<{ referenceSources: unknown[] }>("media_provenance", `image:${result.assetId}`)?.data.referenceSources.length, 2);
  }
  assert.equal(submissions, 3);
}));

test("foreign, non-image, duplicate, altered and unbound inputs are refused before any provider submission", () => fixture(async (service, png) => {
  const a = service.createProject("a", "article", "a"), b = service.createProject("b", "article", "b");
  const asset = await saveImage(service, a.project.id, png);
  const upload = await service.uploadAttachment(a.conversation, { type: "image", mediaType: "image/png", data: png.toString("base64") });
  const referenceImageId = String(upload.attachment.attachmentId);
  const resolve = (c: typeof a.conversation, args: any) => resolveImageInputs(service.repo, service.artifacts, c, args);
  await assert.rejects(resolve(b.conversation, { referenceAssetIds: [asset.id] }), { code: "FORBIDDEN" });
  await assert.rejects(resolve(b.conversation, { referenceImageId }), { code: "ATTACHMENT_NOT_FOUND" });
  await assert.rejects(resolve(a.conversation, { referenceAssetIds: [asset.id, asset.id] }), { code: "IMAGE_REFERENCE_LIMIT" });
  await assert.rejects(resolve(a.conversation, { referenceImageId, referenceImageIds: [referenceImageId] }), { code: "IMAGE_REFERENCE_LIMIT" });
  await assert.rejects(resolve(a.conversation, { preserveLayout: true }), { code: "IMAGE_REFERENCE_REQUIRED" });
  const text = await service.artifacts.save({ ownerType: "project", ownerId: a.project.id, bytes: Buffer.from("text"), extension: "txt", mime: "text/plain", title: "text", role: "file" });
  await assert.rejects(resolve(a.conversation, { referenceAssetIds: [text.id] }), { code: "INVALID_IMAGE" });
  let submits = 0;
  globalThis.fetch = (async () => { submits++; throw Error("must not submit"); }) as unknown as typeof fetch;
  const media = new StudioMedia(service.repo, service.artifacts, service.settings);
  const input = { projectId: a.project.id, sessionId: a.conversation.sessionId, contentRevision: 1, prompt: "edit", role: "cover" as const, size: "1536x1024" as const, referenceAssetIds: [asset.id], referenceSources: [{ type: "asset" as const, id: asset.id, sha256: "changed" }] };
  await assert.rejects(media.image(input, { signal: new AbortController().signal, submitting() {}, checkpoint() {} }), { code: "IMAGE_REFERENCE_CHANGED" });
  await writeFile(path.join(service.home, asset.data.relativePath), Buffer.from("altered"));
  await assert.rejects(resolve(a.conversation, { referenceAssetIds: [asset.id] }));
  assert.equal(submits, 0);
}));

test("frozen media plans carry reference identity, submission is idempotent and changed references invalidate the plan", () => fixture(async (service, png) => {
  const { project, conversation } = service.createProject("plan", "article", "plan");
  seedEditorial(service, project.id);
  service.repo.put("visual_spec", project.id, { contentRevision: 1, stale: false }, 0);
  const asset = await saveImage(service, project.id, png);
  const tools = service.tools(conversation), signal = new AbortController().signal;
  const args = tools.media_prepare.schema.parse({ images: [{ id: "edit", prompt: "只修改一句文字，保留画面布局和颜色", preset: "cover_landscape", referenceAssetIds: [asset.id], preserveLayout: true }] });
  const plan: any = await tools.media_prepare.execute(args, signal);
  assert.deepEqual(plan.images[0].referenceSources, [{ type: "asset", id: asset.id, sha256: digest(png) }]);
  assert.equal(JSON.stringify(plan).includes(png.toString("base64")), false);
  const first: any = await tools.image_submit.execute({ planId: plan.planId, itemId: "edit" }, signal);
  const second: any = await tools.image_submit.execute({ planId: plan.planId, itemId: "edit" }, signal);
  assert.equal(first.id, second.id);
  const job: any = [...service.repo.scan("job", { kind: "image_generate" })][0];
  assert.equal(job.data.input.preserveLayout, true);
  assert.deepEqual(job.data.input.referenceAssetIds, [asset.id]);
  await writeFile(path.join(service.home, asset.data.relativePath), Buffer.from("corrupt"));
  await assert.rejects(tools.image_submit.execute({ planId: plan.planId, itemId: "edit" }, signal));
}));

test("Toutiao media plans automatically freeze the current public-account cover as their visual reference", () => fixture(async (service, png) => {
  const { project, conversation } = service.createProject("toutiao cover", "article", "toutiao-cover");
  seedEditorial(service, project.id);
  service.repo.put("visual_spec", project.id, { contentRevision: 1, stale: false }, 0);
  const coverBytes = await sharp({ create: { width: 1536, height: 654, channels: 3, background: "#123456" } }).png().toBuffer();
  const cover = await service.artifacts.save({ ownerType: "project", ownerId: project.id, bytes: coverBytes, extension: "png", mime: "image/png", role: "cover", title: "公众号封面", format: "cover_landscape", sourceRevision: 1, width: 1536, height: 654 });
  service.repo.put("composition", project.id, { projectId: project.id, contentRevision: 1, contentHash: project.data.contentHash, stale: false, value: { coverLandscape: cover.id } }, 0);
  assert.equal(currentWechatCoverReference(service.repo, project.id, 1), cover.id);
  const plan: any = await service.tools(conversation).media_prepare.execute({ images: [{ id: "toutiao", prompt: "基于公众号封面适配头条文章版面，保持视觉统一", preset: "cover_toutiao" }], sceneIds: [] }, new AbortController().signal);
  assert.deepEqual(plan.images[0].referenceAssetIds, [cover.id]);
  assert.deepEqual(plan.images[0].referenceSources, [{ type: "asset", id: cover.id, sha256: digest(coverBytes) }]);
  assert.equal(JSON.stringify(plan).includes(coverBytes.toString("base64")), false);
  const input = {projectId:project.id,sessionId:conversation.sessionId,contentRevision:1,visualRevision:1,prompt:plan.images[0].prompt,role:'cover' as const,format:'cover_toutiao' as const,size:'1536x1024' as const,referenceAssetIds:plan.images[0].referenceAssetIds,referenceSources:plan.images[0].referenceSources};
  const generated=await sharp({create:{width:1536,height:1024,channels:3,background:'green'}}).png().toBuffer();
  let calls=0;
  globalThis.fetch=(async(url,init)=>{
    calls++; assert.equal(String(url),'https://image.example/v1/images/edits');
    const body=JSON.parse(String(init?.body));assert.equal(body.size,'1536x1024');
    assert.deepEqual(Buffer.from(body.image[0].split(',')[1],'base64'),coverBytes);
    assert.match(body.prompt,/公众号宽幅封面/);assert.match(body.prompt,/重新排布/);assert.match(body.prompt,/839:654|3:2/);
    return Response.json({data:[{b64_json:generated.toString('base64')}]});
  }) as typeof fetch;
  const media=new StudioMedia(service.repo,service.artifacts,service.settings);
  const result=await media.image(input,{signal:new AbortController().signal,submitting(){},checkpoint(){}});
  const meta=await sharp((await service.artifacts.read(result.assetId)).bytes).metadata();
  assert.ok(Math.abs(meta.width!/meta.height!-839/654)<0.002);
  assert.equal(calls,1);
  const list=await media.image({...input,format:'cover_toutiao_list'},{signal:new AbortController().signal,submitting(){},checkpoint(){}});
  const listMeta=await sharp((await service.artifacts.read(list.assetId)).bytes).metadata();
  assert.equal(listMeta.width!/listMeta.height!,1.5);
  assert.equal(calls,2);
  const before=service.repo.get<any>('composition',project.id)!;
  const replacementBytes=await sharp({create:{width:235,height:100,channels:3,background:'yellow'}}).png().toBuffer();
  const replacement=await saveImage(service,project.id,replacementBytes);
  service.repo.put('composition',project.id,{...before.data,value:{coverLandscape:replacement.id}},before.revision);
  await assert.rejects(service.tools(conversation).image_submit.execute({planId:plan.planId,itemId:'toutiao'},new AbortController().signal),{code:'IMAGE_REFERENCE_CHANGED'});
  const latest=service.repo.get<any>('composition',project.id)!;
  service.repo.put('composition',project.id,{...latest.data,value:{}},latest.revision);
  await assert.rejects(service.tools(conversation).image_submit.execute({planId:plan.planId,itemId:'toutiao'},new AbortController().signal),{code:'TOUTIAO_BASE_COVER_REQUIRED'});
}));

test('Toutiao preparation rejects missing or stale master, keeps the master first and allows only same-ratio local edits', () => fixture(async(service,png)=>{
  const {project,conversation}=service.createProject('toutiao dependency','article','dependency');
  seedEditorial(service,project.id);service.repo.put('visual_spec',project.id,{contentRevision:1,stale:false},0);
  const t=service.tools(conversation), signal=new AbortController().signal;
  const prepare=(refs:any={})=>t.media_prepare.execute({images:[{id:'t',preset:'cover_toutiao_list',prompt:'保持公众号的主题和视觉元素，适配头条列表',...refs}],sceneIds:[]},signal);
  await assert.rejects(prepare(),{code:'TOUTIAO_BASE_COVER_REQUIRED'});
  const unrelated=await saveImage(service,project.id,png,'cards');
  await assert.rejects(prepare({referenceAssetIds:[unrelated.id]}),{code:'TOUTIAO_BASE_COVER_REQUIRED'});
  const master=await saveImage(service,project.id,png);
  service.repo.put('composition',project.id,{contentRevision:1,stale:false,value:{coverLandscape:master.id}},0);
  await assert.rejects(prepare({referenceAssetIds:[master.id],preserveLayout:true}),{code:'TOUTIAO_REFLOW_REQUIRED'});
  const plan:any=await prepare({referenceAssetIds:[unrelated.id]});
  assert.deepEqual(plan.images[0].referenceAssetIds,[master.id,unrelated.id]);
  const originalBytes=await sharp({create:{width:300,height:200,channels:3,background:'blue'}}).png().toBuffer();
  const original=await service.artifacts.save({ownerType:'project',ownerId:project.id,bytes:originalBytes,extension:'png',mime:'image/png',role:'cover',title:'头条列表',format:'cover_toutiao_list',sourceRevision:1,width:300,height:200});
  const edit:any=await prepare({referenceAssetIds:[original.id],preserveLayout:true});
  assert.deepEqual(edit.images[0].referenceAssetIds,[original.id,master.id]);
  await assert.rejects(t.media_prepare.execute({images:[{id:'base',preset:'cover_landscape',prompt:'生成新的公众号封面视觉主体'},{id:'t',preset:'cover_toutiao',prompt:'适配新封面的头条文章布局'}],sceneIds:[]},signal),{code:'TOUTIAO_BASE_COVER_REQUIRED'});
  const row=service.repo.get('asset',master.id)!;service.repo.put('asset',master.id,{...row.data,stale:true},row.revision);
  await assert.rejects(prepare(),{code:'TOUTIAO_BASE_COVER_REQUIRED'});
  assert.equal(service.repo.list('job').total,0);
}));

test('selecting only Toutiao permits its missing public-account dependency, without permitting other images', () => fixture(async(service)=>{
  const {project,conversation}=service.createProject('scope','article','scope');
  seedEditorial(service,project.id);service.repo.put('visual_spec',project.id,{contentRevision:1,stale:false},0);
  (service as any).executeIntent=async()=>{};
  const selection={channels:['toutiao' as const],outputs:['cover_toutiao' as const],instruction:''};
  service.requestGeneration(project.id,selection,1,'selected');
  const tools=service.tools(conversation),signal=new AbortController().signal;
  const plan:any=await tools.media_prepare.execute({images:[{id:'base',preset:'cover_landscape',prompt:'为头条前置生成统一风格的公众号宽幅封面'},{id:'other',preset:'cover_portrait',prompt:'此竖版封面不属于用户选择的内容'}],sceneIds:[]},signal);
  const job:any=await tools.image_submit.execute({planId:plan.planId,itemId:'base'},signal);
  assert.equal(job.data.state,'queued');
  await assert.rejects(tools.image_submit.execute({planId:plan.planId,itemId:'other'},signal),{code:'GENERATION_SCOPE_MISMATCH'});
  assert.match(generationInstructions(selection),/先生成并绑定/);
  assert.match(generationInstructions(selection),/preserveLayout=false/);
}));

test("image_view reads real pixels with review disabled, for project assets and chat uploads; cache never certifies quality", () => fixture(async (service, png) => {
  const { project, conversation } = service.createProject("view", "article", "view");
  const asset = await saveImage(service, project.id, png, "cards");
  // History is viewable too; it remains stale and is never promoted by viewing.
  service.repo.put("asset", asset.id, { ...asset.data, stale: true }, asset.revision);
  const upload = await service.uploadAttachment(conversation, { type: "image", mediaType: "image/png", data: png.toString("base64") });
  service.repo.put("review_policy", "default", { images: false, video: false }, 0);
  let requests = 0;
  globalThis.fetch = (async (url, init) => {
    assert.equal(String(url), "https://vision.example/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    const images = body.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content.filter((part: any) => part.type === "image_url") : []);
    assert.equal(images.length, 2);
    for (const image of images) assert.equal((await sharp(Buffer.from(image.image_url.url.split(",")[1], "base64")).metadata()).width, 235);
    assert.equal(body.tools, undefined);
    requests++;
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "两张图均为红色横幅。" }, finish_reason: "stop" }], usage: { prompt_tokens: 70, completion_tokens: 15 } })}\n\ndata: [DONE]\n\n`);
  }) as typeof fetch;
  const budget = new StudioExecutionBudget(service.repo); budget.start(conversation);
  const tool = service.tools(conversation).image_view;
  assert.ok(tool);
  const args = tool.schema.parse({ assetIds: [asset.id], attachmentIds: [String(upload.attachment.attachmentId)], question: "说明颜色与布局" });
  const value: any = await tool.execute(args, new AbortController().signal);
  assert.equal(value.description, "两张图均为红色横幅。"); assert.equal(value.visualReview, "not_verified");
  assert.equal(value.images.length, 2); assert.equal(service.repo.get("asset", asset.id)?.data.stale, true);
  assert.equal([...service.repo.scan("media_inspection")].length, 0);
  const cached: any = await tool.execute(args, new AbortController().signal);
  assert.equal(cached.cached, true); assert.equal(requests, 1);
  assert.equal(budget.status(conversation)?.requests, 1);
  budget.settle(conversation, "user_cancel");
  await assert.rejects(tool.execute(args, new AbortController().signal), { code: "EXECUTION_BUDGET_LIMIT" });
  assert.equal(requests, 1);
}));

test("research chat uploads are viewable and provider fallback never shares credentials with unrelated hosts", () => fixture(async (service, png) => {
  const config = await service.settings.snapshot();
  const absent = { ...config, inspection: { ...config.inspection, apiKey: "", model: "" } };
  const glm = imageViewConnection({ ...absent, chat: { apiKey: "same-provider-only", model: "glm-5.3-flash", url: "https://open.bigmodel.cn/api/coding/paas/v4" } });
  assert.equal(glm.url, "https://open.bigmodel.cn/api/paas/v4/chat/completions");
  assert.equal(glm.apiKey, "same-provider-only");
  assert.throws(() => imageViewConnection(absent), { code: "IMAGE_VIEW_NOT_CONFIGURED" });
  const research = service.createResearch("look", "look");
  const conversation = research.conversation;
  const upload = await service.uploadAttachment(conversation, { type: "image", mediaType: "image/png", data: png.toString("base64") });
  assert.ok(service.tools(conversation).image_view);
  const resolved = await resolveImageInputs(service.repo, service.artifacts, conversation, { referenceImageId: String(upload.attachment.attachmentId) });
  assert.equal(resolved.length, 1); assert.equal(resolved[0].mime, "image/png");
  service.repo.put("chat_view", conversation.id, { sessionId: conversation.sessionId, tools: [{ name: "mcp__draft_studio__attachment_read", description: "old" }], skills: [], projections: { values: {} } }, 0);
  const capabilities = await service.conversationView(conversation);
  const advertised = capabilities.tools as { name: string }[];
  assert.ok(advertised.some(tool => tool.name === "mcp__draft_studio__image_view"));
  assert.ok(!advertised.some(tool => tool.name === "mcp__draft_studio__image_submit"));
}));

test("chat image uploads retain text detail above the previous 512KB limit, while files keep their own limit", () => fixture(async (service) => {
  const { conversation } = service.createProject("large", "article", "large");
  const { randomBytes } = await import("node:crypto");
  const png = await sharp(randomBytes(700 * 700 * 3), { raw: { width: 700, height: 700, channels: 3 } }).png().toBuffer();
  assert.ok(png.length > 512 * 1024);
  const upload = await service.uploadAttachment(conversation, { type: "image", mediaType: "image/png", data: png.toString("base64") });
  const value = await resolveImageInputs(service.repo, service.artifacts, conversation, { referenceImageId: String(upload.attachment.attachmentId) });
  assert.equal(value[0].width, 700); assert.equal(value[0].height, 700);
  await assert.rejects(service.uploadAttachment(conversation, { type: "file", data: png.toString("base64") }), { code: "ATTACHMENT_ENCODING" });
  await assert.rejects(service.uploadAttachment(conversation, { type: "image", mediaType: "image/png", data: "AAAA====" }), { code: "ATTACHMENT_ENCODING" });
}));

test("cancelled image viewing aborts the provider, releases its session and never caches a false observation", () => fixture(async (service, png) => {
  const { project, conversation } = service.createProject("cancel", "article", "cancel");
  const asset = await saveImage(service, project.id, png);
  const abort = new AbortController(); let called!: () => void;
  const started = new Promise<void>(resolve => { called = resolve; });
  globalThis.fetch = (async (_url, init) => {
    called();
    return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  }) as typeof fetch;
  const tool = service.tools(conversation).image_view;
  const running = tool.execute(tool.schema.parse({ assetIds: [asset.id], question: "describe" }), abort.signal);
  await started; abort.abort(new Error("cancelled"));
  await assert.rejects(running, /cancelled/);
  assert.equal([...service.repo.scan("image_view")].length, 0);
  assert.equal(service.repo.db.prepare("SELECT COUNT(*) n FROM studio_leases WHERE resource LIKE 'image-view:%'").get()?.n, 0);
}));

test("HTTP permits image upload bodies without widening ordinary message or MCP request limits", async () => {
  const upload = new Request("http://127.0.0.1/api/studio/projects/p/conversations/attachments?conversationId=c", { method: "POST", body: "x".repeat(1100000) });
  assert.equal(studioRequestLimit(upload), 12 * 1024 * 1024);
  assert.ok(await boundedRequest(upload, studioRequestLimit(upload)));
  for (const path of ["/api/studio/projects/p/conversations/messages", "/mcp", "/api/studio/unknown/attachments"]) {
    const ordinary = new Request(`http://127.0.0.1${path}`, { method: "POST", body: "x".repeat(1100000) });
    assert.equal(studioRequestLimit(ordinary), 1024 * 1024);
    assert.equal(await boundedRequest(ordinary, studioRequestLimit(ordinary)), undefined);
  }
  assert.equal(studioRequestLimit(new Request("http://127.0.0.1/api/studio/research/runs/r/conversation/attachments", { method: "POST" })), 12 * 1024 * 1024);
  assert.equal(studioRequestLimit(new Request("http://127.0.0.1/projects/p/conversations/attachments", { method: "POST" })), 12 * 1024 * 1024);
});
