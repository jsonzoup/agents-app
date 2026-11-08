import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LlmAdapter, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioRuntime } from "../lib/studio/runtime";
import { archiveDocument } from "../lib/studio/domain";
import { chatEvent } from "../lib/studio/chat-transport";
import { createConversationProjection } from "../lib/dsh-ui/projection.js";

class CompactAdapter extends LlmAdapter {
  requests: GenerateOptions[] = [];
  beforeSummary?: () => Promise<void>;
  override async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 32000 }, defaultMaxTokens: 1000 }; }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options);
    if (options.purpose === "compaction") await this.beforeSummary?.();
    const text = options.purpose === "compaction" ? "约束：不能虚构亲测。证据 doc-v1 / p1 原句需回查。待办：核对反证；Job remote-1 状态不明不能重提。" : "已记录。";
    // The provider's input measurement grows with this isolated conversation.
    yield { type: "usage", usage: { inputTokens: options.purpose === "compaction" ? 200 : this.requests.length * 1500, outputTokens: 8 } };
    yield { type: "block-start", index: 0, blockType: "text" }; yield { type: "block-end", index: 0, block: { type: "text", text } }; yield { type: "finish", reason: { kind: "stop" } };
  }
}
test("native compaction persists checkpoint and reloads authoritative constraints, evidence and budget without deleting originals", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-compaction-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new CompactAdapter();
  const context = () => JSON.stringify({ constraint: "不能虚构亲测", evidence: "doc-v1 / p1", todo: "核对反证", job: "remote-1 状态不明不能重提", revision: 7 });
  const options = { home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [], context, compaction: { auto: false, headroomTokens: 1000, maxTokens: 1000, retainTokens: 100 } };
  let runtime = await StudioRuntime.create(options);
  try {
    const chat = repo.conversation("project", "p");
    const doc = archiveDocument(repo, { title: "原文", publisher: "机构", url: "https://example.com/doc", text: "原句不能因上下文压缩丢失。" });
    repo.consume("p", "documents", 60);
    for (let i = 0; i < 5; i++) { await runtime.prompt(chat, `${i}: ${"long factual research context. ".repeat(160)}`); await (await runtime.get(chat)).agent.whenIdle(); }
    const before = await runtime.contextStatus(chat);
    let started!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const summaryReady = new Promise<void>(resolve => { release = resolve; });
    adapter.beforeSummary = () => { started(); return summaryReady; };
    const compact = runtime.compact(chat);
    await entered;
    let compacting;
    try { compacting = (await runtime.contextStatus(chat)).compacting; } finally { release(); }
    const result = await compact; expect(result).not.toBeNull();
    expect(compacting).toBe(true);
    const after = await runtime.contextStatus(chat);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.pressure.projectedTokens!).toBeLessThan(before.pressure.projectedTokens!);
    expect(after.pressure.contextWindow).toBe(32000); expect(after.compacting).toBe(false);
    expect(adapter.requests.some(request => request.purpose === "compaction")).toBe(true);
    expect(repo.get("document_version", doc.id)).toEqual(doc); expect(repo.usage("p")[0].used).toBe(1);
    await runtime.close(); runtime = await StudioRuntime.create(options);
    await runtime.prompt(chat, "继续未完成的研究"); await (await runtime.get(chat)).agent.whenIdle();
    const request = adapter.requests.at(-1)!;
    const envelope = JSON.stringify({ system: request.system, messages: request.messages });
    expect(envelope).toContain("doc-v1"); expect(envelope).toContain("不能虚构亲测"); expect(envelope).toContain("remote-1");
    expect((await runtime.inspect(chat)).context).toBeDefined();
    expect(repo.events(chat.id, 0, 500).some(event => event.kind === "harness.event" && (event.data as { type: string }).type === "compaction/summary")).toBe(true);
    const display = repo.events(chat.id, 0, 5000).map(event => chatEvent(event, repo));
    const summary = display.find(event => event.kind === "harness.event" && (event.data as { type: string }).type === "compaction/summary")!;
    expect(JSON.stringify(summary)).not.toContain("不能虚构亲测");
    const projection = createConversationProjection();
    try {
      projection.update(display);
      const view = projection.source.getSnapshot();
      const marker = view.order.map((key: string) => view.nodes.get(key)).find((node: any) => node.kind === "compaction");
      expect(marker).toBeDefined(); expect(marker.data.summary).toBeNull();
      expect(marker.data.shadowedItemCount).toBeGreaterThan(0);
    } finally { await projection.dispose(); }
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 30000);

test('successful automatic compaction can reduce new pressure again without the failure cooldown',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-compact-success-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 class Accurate extends CompactAdapter{
  override async *stream(options:GenerateOptions):AsyncIterable<StreamChunk>{
   this.requests.push(options);
   const text=options.purpose==='compaction'?'已保存证据原文，继续当前问题；勿重复搜索。':'已记录。';
   yield{type:'block-start',index:0,blockType:'text'};yield{type:'block-end',index:0,block:{type:'text',text}};yield{type:'finish',reason:{kind:'stop'}};
  }
 }
 const adapter=new Accurate(),runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'test',model:'test',skillRoots:[],compaction:{auto:true,thresholdRatio:0.2,headroomTokens:1000,maxTokens:1000,retainTokens:100}});
 try{
  const chat=repo.conversation('project','p');
  for(let i=0;i<12;i++){await runtime.prompt(chat,'Evidence '.repeat(3500));await(await runtime.get(chat)).agent.whenIdle();}
  expect(adapter.requests.filter(request=>request.purpose==='compaction').length).toBeGreaterThanOrEqual(2);
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('failed automatic compaction is not retried at every step and cooldown survives session restart',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-compact-loop-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 class Truncated extends CompactAdapter{
  override async *stream(options:GenerateOptions):AsyncIterable<StreamChunk>{
   if(options.purpose!=='compaction'){yield*super.stream(options);return;}
   this.requests.push(options);yield{type:'block-start',index:0,blockType:'text'};yield{type:'block-end',index:0,block:{type:'text',text:'too long'}};yield{type:'finish',reason:{kind:'max-tokens'}};
  }
 }
 const adapter=new Truncated(),options={home,repository:repo,adapter,provider:'test',model:'test',skillRoots:[],compaction:{auto:true,thresholdRatio:0.1,headroomTokens:1000,maxTokens:1000,retainTokens:100}};
 let runtime=await StudioRuntime.create(options);
 try{
  const chat=repo.conversation('project','p');for(let n=0;n<5;n++){await runtime.prompt(chat,'Evidence '.repeat(1500));await(await runtime.get(chat)).agent.whenIdle();}
  const signal=new AbortController().signal;
  await runtime.prompt(chat,'Continue current work');await(await runtime.get(chat)).agent.whenIdle();
  const count=adapter.requests.filter(r=>r.purpose==='compaction').length;expect(count).toBe(1);
  expect(await runtime.ctx.compaction.compactIfNeeded((await runtime.get(chat)).agent,'pressure',signal)).toBeNull();
  await runtime.close();runtime=await StudioRuntime.create(options);
  expect(await runtime.ctx.compaction.compactIfNeeded((await runtime.get(chat)).agent,'pressure',signal)).toBeNull();
  expect(adapter.requests.filter(r=>r.purpose==='compaction')).toHaveLength(1);
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});
