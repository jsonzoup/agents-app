import { test, expect } from "bun:test";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioRuntime } from "../lib/studio/runtime";
import { StudioJobs } from "../lib/studio/jobs";
import { StudioSettings } from "../lib/studio/settings";

test('media lanes allow speech past a queued image batch while respecting per-kind limits',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-job-lanes-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 const jobs=new StudioJobs(repo,6,undefined,{image_generate:2,voice_generate:3,video_render:1});
 const started:string[]=[];let release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});
 for(const kind of ['image_generate','voice_generate','video_render'])jobs.register(kind,async()=>{started.push(kind);await barrier;return{};});
 try{
  for(const [kind,count] of [['image_generate',105],['voice_generate',9],['video_render',1]] as const)for(let n=0;n<count;n++)jobs.submit({kind,ownerType:'project',ownerId:'p',input:{n},config:{}},`${kind}:${n}`);
  await jobs.drain();await new Promise(r=>setTimeout(r,20));
  expect(started.filter(k=>k==='image_generate')).toHaveLength(2);expect(started.filter(k=>k==='voice_generate')).toHaveLength(3);expect(started.filter(k=>k==='video_render')).toHaveLength(1);
 }finally{release();await jobs.close();repo.close();await rm(home,{recursive:true,force:true});}
});


class Echo extends LlmAdapter {
  count = 0;
  async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.count++;
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "block-end", index: 0, block: { type: "text", text: "done" } };
    yield { type: "finish", reason: { kind: "stop" } };
  }
}
test("recovery reconciles exact input identity and does not replay an admitted turn", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-reconcile-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const adapter = new Echo(), options = { home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [] };
  let runtime = await StudioRuntime.create(options);
  try {
    const chat = repo.conversation("project", "one");
    const message = createUserMessage({ content: [{ type: "text", text: "same text" }], source: { kind: "user" } });
    await runtime.prompt(chat, "same text", message); await (await runtime.get(chat)).agent.whenIdle();
    await runtime.close(); runtime = await StudioRuntime.create(options);
    await runtime.prompt(repo.conversation("project", "one"), "same text", message); await (await runtime.get(chat)).agent.whenIdle();
    expect(adapter.count).toBe(1);
    const users = repo.events(chat.id, 0, 500).filter(event => event.kind === "harness.event" && (event.data as { type: string }).type === "user/message");
    expect(users.filter(event => (event.data as { data: { id: string } }).data.id === message.id)).toHaveLength(1);
    // A genuinely new input with the same text is still a new turn.
    await runtime.prompt(chat, "same text"); await (await runtime.get(chat)).agent.whenIdle(); expect(adapter.count).toBe(2);
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("host suspension resumes a native turn while explicit user cancellation stays stopped", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-suspension-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  class Interrupted extends Echo {
    started!: () => void;
    ready = new Promise<void>(resolve => { this.started = resolve; });
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      this.count++;
      if (this.count === 1) {
        this.started();
        await new Promise<void>(resolve => { if (options.signal?.aborted) resolve(); else options.signal?.addEventListener("abort", () => resolve(), { once: true }); });
        options.signal?.throwIfAborted();
      }
      yield { type: "block-start", index: 0, blockType: "text" };
      yield { type: "block-end", index: 0, block: { type: "text", text: "resumed" } };
      yield { type: "finish", reason: { kind: "stop" } };
    }
  }
  const adapter = new Interrupted(), options = { home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [] };
  let runtime = await StudioRuntime.create(options);
  try {
    const chat = repo.conversation("project", "suspended"), message = createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "finish task" }] });
    await runtime.prompt(chat, "", message); await adapter.ready;
    await runtime.suspendLoaded(chat); await runtime.close(); runtime = await StudioRuntime.create(options);
    await runtime.prompt(chat, "", message); await (await runtime.get(chat)).agent.whenIdle();
    expect(adapter.count).toBe(2); expect([...repo.scan("session_suspension")]).toHaveLength(1);
    const cancelled = new Interrupted(), other = repo.conversation("project", "cancelled");
    await runtime.close(); runtime = await StudioRuntime.create({ ...options, adapter: cancelled });
    const stopMessage = createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "stop me" }] });
    await runtime.prompt(other, "", stopMessage); await cancelled.ready; await runtime.cancel(other);
    await runtime.close(); runtime = await StudioRuntime.create({ ...options, adapter: cancelled });
    await runtime.prompt(other, "", stopMessage); await (await runtime.get(other)).agent.whenIdle(); expect(cancelled.count).toBe(1);
    await runtime.prompt(other, "new task"); await (await runtime.get(other)).agent.whenIdle(); expect(cancelled.count).toBe(2);
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 15000);

test("jobs preserve unknown submission across restart beyond the first hundred records", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-jobs-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const jobs = new StudioJobs(repo);
    for (let i = 0; i < 121; i++) repo.put("job", `j-${i}`, { kind: "remote", ownerType: "project", ownerId: "p", state: "running", input: {}, config: {}, submission: "unknown", checkpoint: { request: i } }, 0);
    let executions = 0; jobs.register("remote", async () => { executions++; }); jobs.recover();
    expect([...repo.scan("job")].every(job => job.data.state === "interrupted")).toBe(true);
    expect(executions).toBe(0); expect(repo.get("job", "j-120")?.data.checkpoint).toEqual({ request: 120 });
    const local = new StudioJobs(repo, 1); local.register("local", async (_input, ctx) => { ctx.checkpoint({ step: 1 }); return "result"; });
    const job = local.submit({ kind: "local", ownerType: "project", ownerId: "p", input: {}, config: {} }, "single");
    expect(local.submit({ kind: "local", ownerType: "project", ownerId: "p", input: {}, config: {} }, "single").id).toBe(job.id);
    expect((await local.wait(job.id, 2000)).data.state).toBe("succeeded");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("dependent jobs leave worker slots available and continue once their predecessor settles", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-dependent-jobs-")), repo = new StudioRepository(path.join(home, "db.sqlite")), jobs = new StudioJobs(repo, 2);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), started: string[] = [];
  jobs.register("sequence", async input => { const { name } = input as { name: string }; started.push(name); if (name === "first") await gate; return name; });
  try {
    const enqueue = (name: string, previousJobId?: string) => jobs.submit({ kind: "sequence", ownerType: "research", ownerId: name, input: { name, previousJobId }, config: {} }, name);
    const first = enqueue("first"), second = enqueue("second", first.id), third = enqueue("third", first.id), independent = enqueue("independent");
    expect((await jobs.wait(independent.id, 2000)).data.state).toBe("succeeded");
    expect(started).toEqual(["first", "independent"]);
    expect(jobs.read(second.id).data.state).toBe("queued");
    jobs.cancel(third.id); release();
    expect((await jobs.wait(second.id, 2000)).data.state).toBe("succeeded");
    expect(started).toEqual(["first", "independent", "second"]);
    expect(jobs.read(third.id).data.state).toBe("cancelled");
  } finally { release(); await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("server secrets stay private, blank preserves, clear persists, bound configuration survives restart", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-settings-"));
  const previousKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "environment-fixture-only";
  try {
    let settings = new StudioSettings(home);
    const value = { model: "test-chat", url: "https://example.com/chat/completions", apiKey: "private-test-value" };
    await settings.save({ chat: value });
    const old = await settings.bindSession("draft-test-session");
    expect(JSON.stringify(await settings.public())).not.toContain(value.apiKey);
    await settings.save({ chat: { ...value, apiKey: "" } }); expect((await settings.snapshot()).chat.apiKey).toBe(value.apiKey);
    await settings.save({ chat: { ...value, clearKey: true } }); expect((await settings.snapshot()).chat.apiKey).toBe("");
    await settings.save({ chat: { ...value, apiKey: "" } }); expect((await settings.snapshot()).chat.apiKey).toBe("");
    settings = new StudioSettings(home);
    expect((await settings.bindSession("draft-test-session")).chat.apiKey).toBe(old.chat.apiKey);
    expect((await settings.bindSession("draft-next-session")).chat.apiKey).toBe("");
    expect(JSON.stringify(settings.describe(old))).not.toContain(value.apiKey);
    await settings.save({ inspection: { model: "", url: "https://example.com", clearKey: true } });
    expect((await settings.snapshot()).inspection.model).toBe("");
    await expect(settings.save({ inspection: { model: "", url: "https://example.com", apiKey: "fixture" } })).rejects.toThrow();
  } finally { if (previousKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = previousKey; await rm(home, { recursive: true, force: true }); }
});

test("concurrent snapshot publishers share complete immutable bytes and reject corrupt persisted shape", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-config-publish-"));
  try {
    const a = new StudioSettings(home), b = new StudioSettings(home), c = new StudioSettings(home);
    const snapshots = await Promise.all(Array.from({ length: 24 }, (_, i) => [a, b, c][i % 3].bindSession("draft-concurrent")));
    expect(snapshots.every(item => JSON.stringify(item) === JSON.stringify(snapshots[0]))).toBe(true);
    await expect(b.freezeSession("draft-concurrent", { ...snapshots[0], chat: { ...snapshots[0].chat, model: "conflict" } })).rejects.toThrow("不一致");
    const file = path.join(home, "config", "sessions", "draft-concurrent.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(JSON.parse(JSON.stringify(snapshots[0])));
    await writeFile(file, JSON.stringify({ chat: {} }));
    await expect(c.bindSession("draft-concurrent")).rejects.toThrow("损坏");
    expect(await readFile(file, "utf8")).toBe(JSON.stringify({ chat: {} }));
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("shutdown waits for an in-flight outbox acknowledgement before storage closes", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-outbox-close-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const jobs = new StudioJobs(repo, 1, async () => { entered(); await gate; });
  try {
    const conversation = repo.conversation("project", "p");
    repo.put("job", "completed", { kind: "local", ownerType: "project", ownerId: "p", conversationId: conversation.id, state: "running", input: {}, config: {} }, 0);
    jobs.update("completed", { state: "succeeded" });
    const delivery = jobs.deliver(); await started;
    let closed = false; const closing = jobs.close().then(() => { closed = true; });
    await new Promise(resolve => setTimeout(resolve, 20)); expect(closed).toBe(false);
    release(); await delivery; await closing;
    expect(repo.get("job_outbox", "completed:succeeded")?.data.status).toBe("delivered");
  } finally { release(); await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("unregistered queued kinds do not starve runnable work and registration wakes durable jobs", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-job-starvation-")), repo = new StudioRepository(path.join(home, "db.sqlite")), jobs = new StudioJobs(repo, 1);
  try {
    for (let i = 0; i < 105; i++) repo.put("job", `unavailable-${i}`, { kind: "unavailable", ownerType: "project", ownerId: "p", state: "queued", input: {}, config: {} }, 0);
    const job = jobs.submit({ kind: "available", ownerType: "project", ownerId: "p", input: {}, config: {} }, "late-handler");
    await jobs.drain(); expect(jobs.read(job.id).data.state).toBe("queued");
    jobs.register("available", async () => "ran");
    expect((await jobs.wait(job.id, 2000)).data.result).toBe("ran");
    expect(repo.get("job", "unavailable-104")?.data.state).toBe("queued");
  } finally { await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("host shutdown flushes active cancellation without dispatching queued work or losing remote uncertainty", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-shutdown-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const jobs = new StudioJobs(repo, 1); let starts = 0;
    jobs.register("remote", async (_raw, context) => {
      starts++; context.submitting(); context.checkpoint({ phase: "request_sent" });
      await new Promise<void>(resolve => { if (context.signal.aborted) resolve(); else context.signal.addEventListener("abort", () => resolve(), { once: true }); });
      context.signal.throwIfAborted();
    });
    const first = jobs.submit({ kind: "remote", ownerType: "project", ownerId: "p", input: {}, config: {} }, "first");
    const second = jobs.submit({ kind: "remote", ownerType: "project", ownerId: "p", input: {}, config: {} }, "second");
    await new Promise(resolve => setTimeout(resolve, 20)); await jobs.close();
    expect(starts).toBe(1); expect(jobs.read(first.id).data.state).toBe("interrupted");
    expect(jobs.read(first.id).data.errorCode).toBe("HOST_SUSPENDED");
    expect(jobs.read(first.id).data.submission).toBe("unknown"); expect(jobs.read(second.id).data.state).toBe("queued");
    expect(() => jobs.retry(first.id, "unsafe")).toThrow("正在停止");
    expect(() => jobs.submit({ kind: "remote", ownerType: "project", ownerId: "p", input: {}, config: {} }, "third")).toThrow("正在停止");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("terminal job outbox survives notification failure and restart without re-executing work", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-outbox-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const conversation = repo.conversation("project", "p"); let executions = 0;
    const first = new StudioJobs(repo, 1, async () => { throw new Error("host died before acknowledgement"); });
    first.register("local", async () => { executions++; return { preserved: true }; });
    const job = first.submit({ kind: "local", ownerType: "project", ownerId: "p", conversationId: conversation.id, input: {}, config: {} }, "once");
    await first.wait(job.id, 2000); await first.deliver();
    expect(repo.get("job_outbox", `${job.id}:succeeded`)?.data.status).toBe("pending");
    await first.close();
    // The durable retry delay is respected across hosts; advance it only in this isolated fixture.
    repo.db.prepare('UPDATE studio_effects SET due=0').run();
    const received = new Set<string>();
    const restarted = new StudioJobs(repo, 1, async result => { received.add(result.id); expect(result.data.result).toEqual({ preserved: true }); });
    await restarted.deliver(); await restarted.deliver();
    expect(executions).toBe(1); expect([...received]).toEqual([job.id]);
    expect(repo.get("job_outbox", `${job.id}:succeeded`)?.data.status).toBe("delivered");
    await restarted.close();
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("only declared deterministic local jobs recover checkpoints and never replay uncertain submissions", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-local-resume-")), repo = new StudioRepository(path.join(home, "db.sqlite")), jobs = new StudioJobs(repo, 1);
  let runs = 0;
  try {
    jobs.register("local-render", async (_input, context) => { runs++; expect(context.savedCheckpoint).toEqual({ stage: "rendered" }); return { reused: true }; }, { resumeLocal: true });
    const seed = (id: string, submission?: "unknown") => repo.put("job", id, { kind: "local-render", ownerType: "project", ownerId: "p", state: "running", input: {}, config: {}, checkpoint: { stage: "rendered" }, ...(submission ? { submission } : {}) }, 0);
    seed("safe"); seed("uncertain", "unknown"); jobs.recover();
    expect((await jobs.wait("safe", 2000)).data.state).toBe("succeeded");
    expect(jobs.read("uncertain").data.state).toBe("interrupted"); expect(runs).toBe(1);
    expect(() => jobs.retry("uncertain", "must-not-replay")).toThrow("不能盲目重试");
    repo.put("job", "manual", { kind: "local-render", ownerType: "project", ownerId: "p", state: "interrupted", input: {}, config: {}, checkpoint: { stage: "rendered" } }, 0);
    jobs.retry("manual", "resume"); expect((await jobs.wait("manual", 2000)).data.state).toBe("succeeded"); expect(runs).toBe(2);
  } finally { await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("safe retries retain remote identity and deliver each attempt once, ambiguous submissions are rejected", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-job-retry-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const conversation = repo.conversation("project", "p"), delivered: string[] = [];
    const jobs = new StudioJobs(repo, 1, async job => { delivered.push(`${job.data.state}:${job.data.attempt ?? 0}`); });
    jobs.register("remote", async (_input, context) => { expect(context.remoteId).toBe("existing"); return "resumed"; }, { resumeRemote: true });
    repo.put("job", "safe", { kind: "remote", ownerType: "project", ownerId: "p", conversationId: conversation.id, state: "running", remoteId: "existing", submission: "submitted", checkpoint: { done: 1 }, input: {}, config: {} }, 0);
    jobs.update("safe", { state: "failed" });
    const queued = jobs.retry("safe", "retry");
    expect(jobs.retry("safe", "retry")).toEqual(queued);
    expect((await jobs.wait("safe", 2000)).data.state).toBe("succeeded");
    await jobs.deliver(); expect(delivered).toContain("failed:0"); expect(delivered).toContain("succeeded:1");
    expect(delivered.filter(value => value === "succeeded:1")).toHaveLength(1);
    repo.put("job", "unknown", { kind: "remote", ownerType: "project", ownerId: "p", state: "interrupted", submission: "unknown", input: {}, config: {} }, 0);
    expect(() => jobs.retry("unknown", "retry")).toThrow("不能盲目重试");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("an executor that loses its lease cannot overwrite a successor even when it ignores cancellation", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-job-fence-")), repo = new StudioRepository(path.join(home, "db.sqlite")), jobs = new StudioJobs(repo, 1);
  let release!: () => void, entered!: () => void, lost = false;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  try {
    jobs.register("slow", async (_input, ctx) => {
      ctx.checkpoint({ stage: "original" }); entered(); await gate;
      try { ctx.checkpoint({ stage: "obsolete" }); } catch { lost = true; }
      return "obsolete result";
    });
    const job = jobs.submit({ kind: "slow", ownerType: "project", ownerId: "p", input: {}, config: {} }, "one");
    await started;
    repo.db.prepare("UPDATE studio_leases SET holder=? WHERE resource=?").run("successor", `job:${job.id}`);
    jobs.update(job.id, { state: "succeeded", checkpoint: { stage: "successor" }, result: "successor result" });
    release(); await jobs.close();
    expect(lost).toBe(true); expect(jobs.read(job.id).data).toMatchObject({ state: "succeeded", checkpoint: { stage: "successor" }, result: "successor result" });
  } finally { release(); await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("graceful host suspension resumes safe local checkpoints while explicit cancellation stays stopped", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-graceful-resume-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let jobs = new StudioJobs(repo, 1), started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  try {
    jobs.register("render", async (_input, ctx) => {
      ctx.checkpoint({ stage: "rendered" }); started();
      await new Promise<void>(resolve => { if (ctx.signal.aborted) resolve(); else ctx.signal.addEventListener("abort", () => resolve(), { once: true }); });
      ctx.signal.throwIfAborted();
    }, { resumeLocal: true });
    const job = jobs.submit({ kind: "render", ownerType: "project", ownerId: "p", input: {}, config: {} }, "suspend");
    await ready; await jobs.close();
    expect(jobs.read(job.id).data).toMatchObject({ state: "interrupted", errorCode: "HOST_SUSPENDED", checkpoint: { stage: "rendered" } });
    repo.put("job", "explicit-cancel", { ...jobs.read(job.id).data, state: "cancelled", errorCode: "JOB_CANCELLED" }, 0);
    jobs = new StudioJobs(repo, 1); let resumed = 0;
    jobs.register("render", async (_input, ctx) => { resumed++; expect(ctx.savedCheckpoint).toEqual({ stage: "rendered" }); return "continued original job"; }, { resumeLocal: true });
    jobs.recover(); expect((await jobs.wait(job.id, 2000)).data.result).toBe("continued original job");
    expect(jobs.read("explicit-cancel").data.state).toBe("cancelled"); expect(resumed).toBe(1);
  } finally { await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("a durable stop request interrupted by a crash becomes cancelled and never starts the old job", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-cancel-recover-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const jobs = new StudioJobs(repo); let executions = 0;
  try {
    const conversation = repo.conversation("project", "p");
    repo.put("job", "cancel-in-crash", { kind: "render", ownerType: "project", ownerId: "p", conversationId: conversation.id, state: "cancelling", checkpoint: { stage: 1 }, submission: "unknown", input: {}, config: {} }, 0);
    jobs.register("render", async () => { executions++; }, { resumeLocal: true });
    jobs.recover();
    expect(jobs.read("cancel-in-crash").data).toMatchObject({ state: "cancelled", errorCode: "JOB_CANCELLED", submission: "unknown" });
    expect(executions).toBe(0); expect(repo.runningTasks().total).toBe(0);
    expect(() => jobs.retry("cancel-in-crash", "unsafe")).toThrow("不能盲目重试");
  } finally { await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

