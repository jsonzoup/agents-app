import { test, expect } from "bun:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { StudioAttachments } from "../lib/studio/attachments";
import { StudioMedia } from "../lib/studio/media";
import { LlmAdapter, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";

test('reference images are sent as bytes to image edits and restricted to their conversation', async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-image-reference-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo),original=globalThis.fetch;
 const png=await sharp({create:{width:40,height:40,channels:3,background:'red'}}).png().toBuffer();let calls=0;
 try{
  await service.settings.save({image:{url:'https://example.test/v1/images/generations',model:'gpt-image-2',apiKey:'fixture'}});
  const project=service.createProject('reference','article','p'),other=service.createProject('other','article','p2');
  const upload=await service.uploadAttachment(project.conversation,{type:'image',mediaType:'image/png',data:png.toString('base64')});
  const id=String(upload.attachment.attachmentId);
  globalThis.fetch=(async(url:any,init:any)=>{calls++;expect(String(url)).toBe('https://example.test/v1/images/edits');const body=JSON.parse(String(init.body));expect(body.async).toBe(true);expect(body.image[0]).toStartWith('data:image/png;base64,');expect(await sharp(Buffer.from(body.image[0].split(',')[1],'base64')).metadata()).toMatchObject({width:40,height:40});return new Response(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));}) as typeof fetch;
  const media=new StudioMedia(repo,service.artifacts,service.settings),context={signal:new AbortController().signal,submitting:()=>{},checkpoint:()=>{}};
  const input={projectId:project.project.id,sessionId:project.conversation.sessionId,contentRevision:project.project.revision,prompt:'保留主体并调整背景',role:'illustration' as const,size:'1536x1024' as const,referenceImageId:id};
  await media.image(input,context);expect(calls).toBe(1);
  await expect(media.image({...input,projectId:other.project.id,sessionId:other.conversation.sessionId},context)).rejects.toThrow('不属于当前聊天');expect(calls).toBe(1);
 }finally{globalThis.fetch=original;await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('MiMo native image upload reaches OpenAI image_url serialization; foreign and changed references are rejected before fetch',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-mimo-image-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 const original=globalThis.fetch;const requests:any[]=[];
 globalThis.fetch=(async(url:any,init:any)=>{
  if(String(url)!=='https://token-plan-cn.xiaomimimo.com/v1/chat/completions')throw Error('Unexpected endpoint');
  requests.push(JSON.parse(init.body));return new Response('data: {"choices":[{"delta":{"content":"red square"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
 }) as typeof fetch;
 try{
  await service.settings.save({chat:{url:'https://token-plan-cn.xiaomimimo.com/v1',model:'mimo-v2.6-flash',apiKey:'tp-fixture'}});
  const chat=repo.conversation('research','review:vision'),other=repo.conversation('research','review:other');
  const png=await sharp({create:{width:100,height:100,channels:3,background:'red'}}).png().toBuffer();
  const upload=await service.uploadAttachment(chat,{type:'image',mediaType:'image/png',data:png.toString('base64')});
  const blocks=await service.messageAttachments(chat,[{type:'image',attachmentId:String(upload.attachment.attachmentId)}]);
  const intent=service.accept(chat,'Describe the image.','vision',blocks);
  for(let n=0;n<100&&repo.get('intent',intent.id)?.data.state!=='accepted';n++)await new Promise(r=>setTimeout(r,20));
  const runtime=await service.getRuntime();await(await runtime.get(chat)).agent.whenIdle();expect(requests).toHaveLength(1);
  const content=requests[0].messages.find((m:any)=>Array.isArray(m.content)&&m.content.some((p:any)=>p.type==='image_url')).content;expect(content).toContainEqual({type:'text',text:'Describe the image.'});
  const data=content.find((p:any)=>p.type==='image_url').image_url.url;expect(data).toStartWith('data:image/png;base64,');expect(await sharp(Buffer.from(data.split(',')[1],'base64')).metadata()).toMatchObject({width:100,height:100});
  const before=requests.length;await expect(service.messageAttachments(other,[{type:'image',attachmentId:String(upload.attachment.attachmentId)}])).rejects.toThrow('当前会话');
  const store=runtime.ctx.attachments as StudioAttachments;
  if(upload.type!=='image')throw Error('Expected image');await expect(store.readImage({...upload.attachment,bytes:1})).rejects.toThrow('已变化');expect(requests).toHaveLength(before);
 }finally{globalThis.fetch=original;await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},15000);

class TextOnly extends LlmAdapter {
  requests: GenerateOptions[] = [];
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options);
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "block-end", index: 0, block: { type: "text", text: "Attachment handle retained; no claim of seeing pixels." } };
    yield { type: "finish", reason: { kind: "stop" } };
  }
}
test("native attachments persist bytes and exact references, reject cross-session reads, and text routes never claim vision", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-attachments-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new TextOnly();
  let service = new StudioService(home, repo, { adapter });
  try {
    const chat = repo.conversation("research", "review:attachment-fixture"), other = repo.conversation("research", "review:other");
    const png = await sharp({ create: { width: 28, height: 16, channels: 3, background: "#bada55" } }).png().toBuffer();
    const image = await service.uploadAttachment(chat, { type: "image", name: "C:\\fakepath\\photo.png", mediaType: "image/png", data: png.toString("base64") });
    expect(image.attachment.name).toBe("photo.png");
    await expect(service.readAttachment(other, "image", String(image.attachment.attachmentId))).rejects.toThrow("当前会话");
    const file = await service.uploadAttachment(chat, { type: "file", name: "notes.txt", data: Buffer.from("明确导入的资料。\n来源待核实。").toString("base64") });
    const refs = [{ type: "image" as const, attachmentId: String(image.attachment.attachmentId) }, { type: "file" as const, attachmentId: String(file.attachment.attachmentId) }];
    const blocks = await service.messageAttachments(chat, refs);
    const intent = service.accept(chat, "请读附件，不虚构视觉检查。", "attachments", blocks);
    for (let i = 0; i < 50 && repo.get("intent", intent.id)?.data.state !== "accepted"; i++) await new Promise(resolve => setTimeout(resolve, 20));
    const runtime = await service.getRuntime(); await (await runtime.get(chat)).agent.whenIdle();
    expect(adapter.requests).toHaveLength(1);
    const input = JSON.stringify(adapter.requests[0].messages);
    expect(input).toContain("notes.txt"); expect(input).toContain("photo.png");
    const events = (await runtime.get(chat)).agent.session.snapshotEvents();
    expect(events.some(event => event.type === "user/message" && event.data.content.some(block => block.type === "image" && block.attachment.attachmentId === image.attachment.attachmentId))).toBe(true);
    const text = await service.tools(chat).attachment_read.execute({ type: "file", attachmentId: file.attachment.attachmentId, offset: 0 }, new AbortController().signal) as { text: string };
    expect(text.text).toContain("明确导入的资料");
    const budget = repo.get<any>("execution_budget", chat.id)!;
    repo.put("execution_budget", budget.id, { ...budget.data, status: "settled", reason: "token_limit" }, budget.revision);
    expect((await service.tools(chat).attachment_read.execute({ type: "file", attachmentId: file.attachment.attachmentId, offset: 0 }, new AbortController().signal) as { text: string }).text).toContain("明确导入的资料");
    await expect(service.tools(chat).web_search.execute({ query: "AI", questionId: "blocked" }, new AbortController().signal)).rejects.toThrow("本轮已停止");
    const store = runtime.ctx.attachments as StudioAttachments;
    if (image.type !== "image") throw new Error("Expected native image");
    await expect(store.readImage({ ...image.attachment, bytes: image.attachment.bytes + 1 })).rejects.toThrow("已变化");
    await expect(service.uploadAttachment(chat, { type: "image", mediaType: "image/jpeg", data: png.toString("base64") })).rejects.toThrow("格式");
    await expect(service.uploadAttachment(chat, { type: "file", data: "invalid+++" })).rejects.toThrow("编码");
    const asset = [...repo.scan("asset")][0]; expect(await readFile(path.join(home, String(asset.data.relativePath)))).toBeDefined();
    await service.close(); service = new StudioService(home, repo, { adapter });
    expect((await service.readAttachment(chat, "file", String(file.attachment.attachmentId))).bytes.toString()).toContain("来源待核实");
    expect((await service.messageAttachments(chat, refs))).toEqual(blocks);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 15000);
