import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository, type StudioJob } from "../lib/studio/repository";
import { StudioJobs } from "../lib/studio/jobs";
import { StudioCollection, collectionSettingsSchema, type CollectionProgress } from "../lib/studio/collection";
import { archiveDocument } from "../lib/studio/domain";
import { sourcePolicyVersion } from "../lib/studio/source-policy";
import type { SourceFeed } from "../lib/studio/sources";

async function fixture() {
  const home = await mkdtemp(path.join(tmpdir(), "draft-collection-")), repo = new StudioRepository(path.join(home, "db.sqlite")), jobs = new StudioJobs(repo);
  const doc = archiveDocument(repo, { url: "https://example.com/blog/sample", title: "AI full original", text: "Full original paper and limitations", publisher: "example" });
  repo.put<SourceFeed>("source_feed", "s", { url: "https://example.com/blog", title: "Example AI", type: "web", enabled: true, status: "verified", catalogVersion: sourcePolicyVersion, researchRef: "fixture", verifiedPolicyVersion: sourcePolicyVersion, verifiedDocument: doc.id }, 0);
  let reads = 0;
  const network = { discover: async () => [1, 2, 3].map(n => ({ title: `AI original ${n}`, url: `https://example.com/blog/${n}` })), read: async (url: string) => { reads++; return { url, title: "AI original", publisher: "example", text: `Full article on AI methods and limitations at ${url}`.repeat(10) }; } };
  const collection = new StudioCollection(repo, jobs, async doc => archiveDocument(repo, doc), network);
  collection.settings();
  return { home, repo, jobs, collection, network, reads: () => reads, close: async () => { await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); } };
}

test("collection schedules persist wall clocks, enforce optimistic edits and admit one durable job", async () => {
  const f = await fixture();
  try {
    const now = Date.parse("2026-11-01T00:59:00Z"), old = f.collection.settings();
    expect(old.data.enabled).toBe(false);
    const saved = f.collection.save({ enabled: true, mode: "daily", times: ["18:30", "09:00", "09:00"], timeZone: "Asia/Shanghai" }, old.revision, now);
    expect(saved.data.nextAt).toBe("2026-11-01T01:00:00.000Z");
    expect(() => f.collection.save(saved.data, old.revision)).toThrow();
    const id = f.collection.tick(now + 60000)!;
    expect(f.collection.tick(now + 60000)).toBeUndefined();
    expect(f.collection.run("click-again").id).toBe(id);
    f.jobs.update(id, { state: "succeeded" });
    expect(f.collection.run("click-again").id).toBe(id);
    expect(f.collection.run(`collection:${saved.data.nextAt}`).id).toBe(id);
    expect(f.repo.list("job").total).toBe(1);
    expect(collectionSettingsSchema.safeParse({ enabled: true, mode: "daily", times: ["25:00"], timeZone: "Mars/Test" }).success).toBe(false);
  } finally { await f.close(); }
});

test("collection really archives originals, deduplicates across runs and resumes frozen budgets", async () => {
  const f = await fixture();
  try {
    const settings = f.collection.settings();
    f.collection.save({ enabled: false, mode: "interval", intervalHours: 24, perSource: 3, totalLimit: 2 }, settings.revision);
    const job = f.collection.run("one"); let checkpoint: CollectionProgress | undefined;
    const first = await f.collection.execute(job.data.input, { signal: new AbortController().signal, submitting() {}, checkpoint(value) { checkpoint = structuredClone(value as CollectionProgress); } });
    expect(first.archived).toBe(2); expect(first.attempts).toBe(2); expect(f.reads()).toBe(2);
    expect(f.repo.list("collection_receipt").total).toBe(2);
    await f.collection.execute(job.data.input, { signal: new AbortController().signal, submitting() {}, checkpoint() {}, savedCheckpoint: checkpoint });
    expect(f.reads()).toBe(2);
    f.jobs.update(job.id, { state: "succeeded" });
    const second = await f.collection.execute(f.collection.run("two").data.input, { signal: new AbortController().signal, submitting() {}, checkpoint() {} });
    expect(second.duplicates).toBe(2); expect(second.archived).toBe(1); expect(f.reads()).toBe(3);
  } finally { await f.close(); }
});

test("disabled or changed feeds cannot accept late originals and cancellation is not swallowed", async () => {
  const f = await fixture();
  try {
    f.network.read = async url => {
      const old = f.repo.get<SourceFeed>("source_feed", "s")!;
      f.repo.put("source_feed", "s", { ...old.data, enabled: false }, old.revision);
      return { url, title: "AI late result", text: "AI original".repeat(100), publisher: "example" };
    };
    const result = await f.collection.execute(f.collection.run("one").data.input, { signal: new AbortController().signal, submitting() {}, checkpoint() {} });
    expect(result.archived).toBe(0); expect(f.repo.list("document").total).toBe(1);
    const controller = new AbortController(); controller.abort();
    await expect(f.collection.execute(f.collection.run("same").data.input, { signal: controller.signal, submitting() {}, checkpoint() {} })).rejects.toThrow();
  } finally { await f.close(); }
});

test("background collection completes without creating a Harness session and replays its stable key", async () => {
  const f = await fixture();
  try {
    f.jobs.register("source_collection", (input, context) => f.collection.execute(input, context), { resumeLocal: true });
    const job = f.collection.run("background");
    const done = await f.jobs.wait(job.id, 5000);
    expect(done.data.state).toBe("succeeded");
    expect((done.data.checkpoint as CollectionProgress).archived).toBe(3);
    expect(f.repo.db.prepare("SELECT count(*) n FROM studio_conversations").get()).toMatchObject({ n: 0 });
    expect(f.collection.run("background").id).toBe(job.id);
  } finally { await f.close(); }
});

test("cancel during a reserved GET preserves its budget and resumes without charging again", async () => {
  const f = await fixture();
  try {
    const old = f.collection.settings();
    f.collection.save({ enabled: false, mode: "interval", intervalHours: 24, perSource: 1, totalLimit: 1 }, old.revision);
    const job = f.collection.run("reserved"), controller = new AbortController();
    let checkpoint: CollectionProgress | undefined;
    const originalRead = f.network.read;
    f.network.read = async url => { controller.abort(); return originalRead(url); };
    await expect(f.collection.execute(job.data.input, { signal: controller.signal, submitting() {}, checkpoint(value) { checkpoint = structuredClone(value as CollectionProgress); } })).rejects.toThrow();
    expect(checkpoint!.attempts).toBe(1); expect(checkpoint!.sources[0].reservedUrl).toBeDefined();
    f.network.read = originalRead;
    const resumed = await f.collection.execute(job.data.input, { signal: new AbortController().signal, submitting() {}, checkpoint() {}, savedCheckpoint: checkpoint });
    expect(resumed.attempts).toBe(1); expect(resumed.archived).toBe(1);
  } finally { await f.close(); }
});

test("host shutdown preserves collection and recovery continues the same job and checkpoint", async () => {
  const f = await fixture(); let resumedJobs: StudioJobs | undefined;
  try {
    f.collection.save({ enabled: false, mode: "interval", intervalHours: 24, perSource: 1, totalLimit: 1 }, f.collection.settings().revision);
    const originalRead = f.network.read;
    let started!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    f.network.read = async (_url, signal?: AbortSignal) => {
      started(); await new Promise<void>((_resolve, reject) => { signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }); });
      throw new Error("unreachable");
    };
    f.jobs.register("source_collection", (input, context) => f.collection.execute(input, context), { resumeLocal: true });
    const job = f.collection.run("suspend"); await reading; await f.jobs.close();
    expect(f.jobs.read(job.id).data.errorCode).toBe("HOST_SUSPENDED");
    expect((f.jobs.read(job.id).data.checkpoint as CollectionProgress).attempts).toBe(1);
    f.network.read = originalRead;
    resumedJobs = new StudioJobs(f.repo);
    resumedJobs.register("source_collection", (input, context) => f.collection.execute(input, context), { resumeLocal: true });
    resumedJobs.recover();
    const done = await resumedJobs.wait(job.id, 5000);
    expect(done.data.state).toBe("succeeded");
    expect((done.data.checkpoint as CollectionProgress).archived).toBe(1);
    expect((done.data.checkpoint as CollectionProgress).attempts).toBe(1);
    expect(f.repo.list("job").total).toBe(1);
  } finally { await resumedJobs?.close(); await f.close(); }
});
