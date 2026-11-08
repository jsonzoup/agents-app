import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { StudioRepository } from "../lib/studio/repository";
import { StudioJobs } from "../lib/studio/jobs";
import { StudioEngine } from "../lib/studio/engine";
import { embeddingProxy } from "../lib/studio/embedding-proxy";
import { embeddingConfig, semanticIndexName } from "../lib/embeddings";
import { archiveDocument } from "../lib/studio/domain";
import { weKnoraConnectionId } from "../lib/studio/weknora";
import type { BuiltinWeKnoraState } from "../lib/weknora-runtime";

test("knowledge lifecycle rejects stale settings and queued sync races across UI and Harness", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-engine-")), repo = new StudioRepository(path.join(home, "db.sqlite")), jobs = new StudioJobs(repo);
  let config = { mode: "builtin" as "builtin" | "external", enabled: true, baseUrl: "", tenantId: "", knowledgeBaseIds: [] as string[], updatedAt: "v1", apiKeyConfigured: false }, starts = 0, stops = 0;
  let state = { status: "stopped", stage: "Stopped", detail: "fixture", installed: true } as BuiltinWeKnoraState;
  const engine = new StudioEngine(repo, jobs, {
    config: async () => config, state: () => state,
    save: async value => { config = { ...config, mode: value.mode, enabled: value.enabled, updatedAt: "v2" }; return config; },
    start: async () => { starts++; state = { ...state, status: "running" }; return state; },
    stop: async () => { stops++; state = { ...state, status: "stopped" }; return state; },
  });
  try {
    await engine.restore(8794); expect(starts).toBe(1);
    await engine.stop(); starts = 0; stops = 0;
    config.enabled = false; await engine.restore(8794); expect(starts).toBe(0);
    config.enabled = true;
    await expect(engine.save({ ...config, apiKeyConfigured: undefined })).rejects.toThrow();
    const input = { mode: "builtin", enabled: true, baseUrl: "", tenantId: "", knowledgeBaseIds: [], expectedUpdatedAt: "v1" };
    await engine.save(input); await expect(engine.save(input)).rejects.toThrow("已更新");
    await engine.start(8794); expect(starts).toBe(1);
    await expect(engine.save({ ...input, enabled: false, expectedUpdatedAt: "v2" })).rejects.toThrow("先停止");
    const first = engine.sync("same-key") as { id: string };
    expect(engine.sync("same-key")).toEqual(first);
    expect(() => engine.sync("other-key")).toThrow("同步尚未结束");
    const chat = repo.conversation("project", "p"); expect(() => engine.sync("harness-key", chat)).toThrow("同步尚未结束");
    await expect(engine.stop()).rejects.toThrow("同步尚未结束");
    await expect(engine.save({ ...input, expectedUpdatedAt: "v2" })).rejects.toThrow("同步尚未结束");
    expect(stops).toBe(0); jobs.cancel(first.id); await engine.stop(); expect(stops).toBe(1);
    const holder = "competing-config"; repo.acquire("knowledge-control", holder);
    expect(() => engine.sync("blocked")).toThrow("正在调整"); repo.release("knowledge-control", holder);
    const harness = engine.sync("harness-key", chat) as { data: { conversationId: string } }; expect(harness.data.conversationId).toBe(chat.id);
    expect(JSON.stringify(await engine.status())).not.toContain("apiKey\"");
  } finally { await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("automatic engine waits for readiness, syncs changed originals once and preserves manual pause across restart", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-engine-auto-")), repo = new StudioRepository(path.join(home, "db.sqlite")), jobs = new StudioJobs(repo);
  let state = { status: "stopped", stage: "fixture", detail: "fixture", installed: true, knowledgeBaseId: "kb" } as BuiltinWeKnoraState;
  let starts = 0;
  const config = { mode: "builtin" as const, enabled: true, baseUrl: "", tenantId: "", knowledgeBaseIds: [], apiKeyConfigured: false };
  const deps = { config: async () => config, state: () => state, save: async () => config,
    start: async () => { starts++; if (state.status === "stopped") state = { ...state, status: "starting" }; return state; },
    stop: async () => (state = { ...state, status: "stopped" }) };
  let engine = new StudioEngine(repo, jobs, deps);
  try {
    archiveDocument(repo, { title: "original", url: "https://example.com/auto", publisher: "fixture", text: "A supported fact." });
    await engine.tick(8794); expect(starts).toBe(1); expect(repo.list("job").total).toBe(0);
    const abort = new AbortController(); const waiting = engine.ready(8794, abort.signal); abort.abort(); await expect(waiting).rejects.toThrow();
    state = { ...state, status: "running" };
    await Promise.all([engine.tick(8794), engine.tick(8794)]); expect(repo.list("job").total).toBe(1);
    let job = repo.list<any>("job").items[0]; jobs.update(job.id, { state: "succeeded" });
    await engine.tick(8794); expect(repo.list("job").total).toBe(1);
    engine = new StudioEngine(repo, jobs, deps); await engine.tick(8794); expect(repo.list("job").total).toBe(1);
    archiveDocument(repo, { title: "original", url: "https://example.com/auto", publisher: "fixture", text: "A newly supported fact." });
    await engine.tick(8794); expect(repo.list("job").total).toBe(2);
    for (job of repo.list<any>("job").items) jobs.update(job.id, { state: "succeeded" });
    await engine.stop(); const pausedStarts = starts;
    engine = new StudioEngine(repo, jobs, deps); await engine.restore(8794); await engine.tick(8794); expect(starts).toBe(pausedStarts);
    expect((await engine.status()).automation.enabled).toBe(false);
    await engine.start(8794); expect((await engine.status()).automation.enabled).toBe(true);
    state = { ...state, status: "running" };
    archiveDocument(repo, { title: "another", url: "https://example.com/other", publisher: "fixture", text: "Another fact." });
    const long = archiveDocument(repo, { title: "legacy", url: "https://example.com/long", publisher: "fixture", text: "a".repeat(210000) }).data;
    repo.put("weknora_sync", "legacy-rejected-oversize", { status: "submitting", documentId: long.documentId, version: long.version }, 0);
    await engine.tick(8794); expect(repo.list("job").total).toBe(3);
    for (job of repo.list<any>("job").items) jobs.update(job.id, { state: "succeeded" });
    archiveDocument(repo, { title: "another", url: "https://example.com/other", publisher: "fixture", text: "Another new fact." });
    repo.put("weknora_sync", "uncertain", { status: "submitting", knowledgeBaseId: "kb" }, 0);
    await engine.tick(8794); expect(repo.list("job").total).toBe(3);
    config.enabled = false; await engine.tick(8794); expect(repo.list("job").total).toBe(3);
  } finally { await jobs.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("standalone embedding proxy authenticates before forwarding and rejects mixed model generations", async () => {
  const config = embeddingConfig({ NODE_ENV: "test", EMBEDDING_API_KEY: "fixture-provider-secret", EMBEDDING_DIMENSIONS: "2", EMBEDDING_API_URL: "http://127.0.0.1:1/embeddings", EMBEDDING_MODEL: "fixture-embedding" })!;
  let calls = 0;
  const dependencies = { secret: async () => "local-engine-secret", config: async () => config, embed: async (texts: string[]) => { calls++; return texts.map(() => [1, 0]); } };
  const request = (body: unknown, authorization = "Bearer local-engine-secret", host = "127.0.0.1:8794") => new Request(`http://${host}/api/internal/embeddings/v1/embeddings`, { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body) });
  const model = semanticIndexName(config, 8794);
  expect((await embeddingProxy(request({ input: "test", model }, "Bearer incorrect"), dependencies)).status).toBe(401);
  expect((await embeddingProxy(request({ input: "test", model }, undefined, "remote.example"), dependencies)).status).toBe(403);
  expect((await embeddingProxy(request({ input: "test", model: "old-index" }), dependencies)).status).toBe(409);
  expect((await embeddingProxy(request({ input: [" ", "test"], model }), dependencies)).status).toBe(422);
  expect(calls).toBe(0);
  const response = await embeddingProxy(request({ input: ["test", "second"], model }), dependencies);
  expect(response.status).toBe(200); const result = await response.json();
  expect(result.data).toHaveLength(2); expect(result.model).toBe(model); expect(calls).toBe(1);
  expect(JSON.stringify(result)).not.toContain(config.apiKey);
  expect((await embeddingProxy(request({ input: "test", model }), { ...dependencies, config: async () => undefined })).status).toBe(503);
  const failed = await embeddingProxy(request({ input: "test", model }), { ...dependencies, embed: async () => { throw new Error(config.apiKey); } });
  expect(failed.status).toBe(502); expect(await failed.text()).not.toContain(config.apiKey);
});


test("automatic sync retries only bounded safe checkpoints, ignores obsolete targets and reports verified external semantic readiness", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-engine-retry-")), repo = new StudioRepository(path.join(home,"db.sqlite")), jobs = new StudioJobs(repo);
  const config={mode:"builtin" as "builtin"|"external",enabled:true,baseUrl:"",tenantId:"",knowledgeBaseIds:["kb"],apiKeyConfigured:false};
  const state={status:"running",stage:"fixture",detail:"fixture",knowledgeBaseId:"kb",installed:true} as BuiltinWeKnoraState;
  const engine=new StudioEngine(repo,jobs,{config:async()=>config,state:()=>state,save:async()=>config,start:async()=>state,stop:async()=>state});
  const originalNow=Date.now;let now=originalNow();Date.now=()=>now;
  try {
    const doc=archiveDocument(repo,{title:"fixture",url:"https://example.com/retry",publisher:"fixture",text:"An original fact."}).data;
    repo.put("weknora_sync","obsolete-target",{status:"submitting",knowledgeBaseId:"obsolete",documentId:doc.documentId,version:1},0);
    await engine.tick(8794);expect(repo.list("job").total).toBe(1);
    const job=repo.list<any>("job").items[0];
    jobs.update(job.id,{state:"failed",errorCode:"WEKNORA_REQUEST_FAILED",submission:"submitted",remoteId:"kb",checkpoint:{documents:[]}});
    await engine.tick(8794);expect(jobs.read(job.id).data.state).toBe("failed");
    jobs.register("knowledge_sync",async()=>({synced:true}),{resumeRemote:true});
    now+=61000;await engine.tick(8794);await jobs.wait(job.id,1000);expect(jobs.read(job.id).data.state).toBe("succeeded");expect(jobs.read(job.id).data.attempt).toBe(1);
    jobs.update(job.id,{state:"failed",errorCode:"WEKNORA_REQUEST_FAILED",submission:"unknown"});
    now+=240000;await engine.tick(8794);expect(jobs.read(job.id).data.state).toBe("failed");
    jobs.update(job.id,{submission:"submitted",state:"cancelled"});await engine.tick(8794);expect(jobs.read(job.id).data.state).toBe("cancelled");
    jobs.update(job.id,{state:"failed",attempt:3});await engine.tick(8794);expect(jobs.read(job.id).data.attempt).toBe(3);
    config.mode="external";
    repo.put("knowledge_generation","active",{knowledgeBaseId:"kb",connectionId:weKnoraConnectionId(config),semantic:true},0);
    expect((await engine.status()).readiness.code).toBe("ready");
    config.baseUrl="https://different.example";
    expect((await engine.status()).readiness.code).toBe("semantic_unavailable");
    config.knowledgeBaseIds=["other"];
    expect((await engine.status()).readiness.code).toBe("semantic_unavailable");
  } finally {Date.now=originalNow;await jobs.close();repo.close();await rm(home,{recursive:true,force:true});}
});
