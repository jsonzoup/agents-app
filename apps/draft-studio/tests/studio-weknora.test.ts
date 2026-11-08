import { test, expect } from "bun:test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioWeKnora, weKnoraConnectionId } from "../lib/studio/weknora";
import { archiveDocument } from "../lib/studio/domain";
import type { JobContext } from "../lib/studio/jobs";

test("external engines isolate matching remote IDs, checkpoints and readiness by service and tenant", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-external-index-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let submissions = 0;
  const text = "An immutable original fact.";
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume request */ }
    res.setHeader("content-type", "application/json");
    if (req.url?.endsWith("/knowledge/manual")) { submissions++; res.end(JSON.stringify({ data: { id: "same-remote" } })); }
    else if (req.url?.endsWith("/knowledge-search")) res.end(JSON.stringify({ data: [{ knowledge_id: "same-remote", content: text }] }));
    else res.end(JSON.stringify({ data: { parse_status: "completed" } }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    let connection = { baseUrl, apiKey: "fixture", mode: "external" as const, tenantId: "one", knowledgeBaseIds: ["kb"], enabled: true, semantic: true };
    const doc = archiveDocument(repo, { title: "fixture", url: "https://example.com/fact", publisher: "fixture", text }).data;
    const adapter = new StudioWeKnora(repo, async () => connection);
    let checkpoint: unknown;
    const context = (): JobContext => ({ signal: new AbortController().signal, savedCheckpoint: checkpoint, submitting() {}, checkpoint(value) { checkpoint = value; } });
    const first = await adapter.syncAll(context());
    expect(first.data.connectionId).toBe(weKnoraConnectionId(connection));
    expect((await adapter.search("fact")).references).toHaveLength(1);
    expect(weKnoraConnectionId(connection)).toBe(weKnoraConnectionId({ ...connection, baseUrl: baseUrl + "/api/v1/" }));
    connection = { ...connection, tenantId: "two" };
    expect((await adapter.search("fact")).references).toHaveLength(0);
    await expect(adapter.syncAll(context())).rejects.toThrow("索引目标已改变");
    expect(submissions).toBe(1);
    checkpoint = undefined;
    await adapter.syncAll(context());
    expect(submissions).toBe(2); expect(repo.list("weknora_document").total).toBe(2);
    await adapter.sync(doc); expect(submissions).toBe(2);
    expect((await adapter.search("fact")).references).toHaveLength(1);
    connection = { ...connection, baseUrl: baseUrl + "/other-service" };
    expect((await adapter.search("fact")).references).toHaveLength(0);
    // A legacy record has no provable service ownership: never migrate it by
    // silently resubmitting the same original to an assumed endpoint.
    const builtin = new StudioWeKnora(repo, async () => ({ ...connection, mode: "builtin" }));
    await builtin.sync(doc);
    await expect(adapter.sync(doc)).rejects.toThrow("没有服务归属");
    expect(submissions).toBe(3);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("oversize originals are partitioned without truncation and retain the original version mapping", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-weknora-long-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const parts: string[] = [];
  const server = createServer(async (req, res) => {
    req.setEncoding("utf8");
    let raw = ""; for await (const chunk of req) raw += chunk;
    res.setHeader("content-type", "application/json");
    if (req.method === "POST") { const body = JSON.parse(raw); expect(body.content.length).toBeLessThan(200000); parts.push(body.content); res.end(JSON.stringify({ data: { id: `part-${parts.length}` } })); }
    else res.end(JSON.stringify({ data: { parse_status: "completed" } }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const text = "long original 事实。".repeat(30000), document = archiveDocument(repo, { title: "Oversize", url: "https://example.com/long", publisher: "fixture", text }).data;
    const adapter = new StudioWeKnora(repo, async () => ({ baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, apiKey: "fixture", mode: "builtin", knowledgeBaseIds: ["kb"], enabled: true, semantic: true }));
    expect((await adapter.sync(document)).data.status).toBe("indexed"); expect(parts.join("")).toBe(text); expect(parts.length).toBeGreaterThan(1);
    for (const mapping of repo.scan("weknora_document")) expect(mapping.data).toMatchObject({ documentId: document.documentId, version: 1 });
    await adapter.sync(document); expect(parts.join("")).toBe(text);
    expect(repo.list("document_version").total).toBe(1);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("WeKnora adapter submits whole original once, resumes indexing and resolves only registered immutable quotes", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-weknora-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const text = "原始全文。".repeat(1500); let submissions = 0, received = "", indexed = false, vectorFailures = 0;
  const server = createServer(async (req, res) => {
    req.setEncoding("utf8");
    let raw = ""; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url?.endsWith("/knowledge/manual")) { submissions++; received = body.content; res.end(JSON.stringify({ data: { id: "remote-one" } })); }
    else if (req.url?.endsWith("/knowledge/remote-one")) res.end(JSON.stringify({ data: { parse_status: indexed ? "completed" : "processing" } }));
    else if (req.url?.endsWith("/knowledge-search")) {
      if (!body.disable_vector_match) { vectorFailures++; res.statusCode = 503; res.end("{}"); }
      else res.end(JSON.stringify({ data: [{ knowledge_id: "remote-one", content: text }, { knowledge_id: "foreign", content: "未知来源内容" }] }));
    } else { res.statusCode = 404; res.end("{}"); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  try {
    const document = archiveDocument(repo, { title: "长篇原文", url: "https://example.com/paper", publisher: "example", text }).data;
    const options = async () => ({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "test", mode: "builtin" as const, knowledgeBaseIds: ["kb"], enabled: true, semantic: true });
    let adapter = new StudioWeKnora(repo, options);
    expect((await adapter.sync(document)).data.status).toBe("indexing");
    expect(received).toBe(text); indexed = true;
    adapter = new StudioWeKnora(repo, options);
    expect((await adapter.sync(document)).data.status).toBe("indexed");
    expect(submissions).toBe(1);
    const result = await adapter.search("原始全文");
    expect(result.references).toEqual([{ documentId: document.documentId, documentVersion: 1, paragraphId: document.paragraphs[0].id }]);
    expect(vectorFailures).toBe(1); expect(result.warnings).toHaveLength(1);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("staged index only activates after exact-version recall, failed probes and source changes retain old index", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-index-generation-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  const documents = new Map<string, string>(); let submitted = 0, activated = "old", empty = true, mutate = false;
  const server = createServer(async (req, res) => {
    req.setEncoding("utf8");
    let raw = ""; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {}; res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url?.endsWith("/knowledge/manual")) {
      const id = `remote-${++submitted}`; documents.set(id, body.content); res.end(JSON.stringify({ data: { id } }));
    } else if (req.url?.includes("/knowledge/remote-")) res.end(JSON.stringify({ data: { parse_status: "completed" } }));
    else if (req.url?.endsWith("/knowledge-search")) {
      if (mutate) { mutate = false; archiveDocument(repo, { title: "同步期间新增", url: "https://example.com/new", publisher: "机构", text: "新增原文证据。" }); }
      res.end(JSON.stringify({ data: empty ? [] : [...documents].map(([knowledge_id, content]) => ({ knowledge_id, content })) }));
    } else { res.statusCode = 404; res.end("{}"); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    archiveDocument(repo, { title: "已有原文", url: "https://example.com/old", publisher: "机构", text: "已有公开全文证据。" });
    const connection = { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, apiKey: "fixture", mode: "builtin" as const, knowledgeBaseIds: ["new"], enabled: true, semantic: false };
    let savedCheckpoint: unknown;
    const context = (): JobContext => ({ signal: new AbortController().signal, savedCheckpoint, submitting() {}, checkpoint(value) { savedCheckpoint = value; } });
    let adapter = new StudioWeKnora(repo, async () => ({ ...connection, knowledgeBaseIds: ["old"] }), { connection: async () => connection, activate: async id => { activated = id; } });
    await expect(adapter.syncAll(context())).rejects.toThrow("未召回");
    expect(activated).toBe("old"); expect(submitted).toBe(1);
    empty = false;
    adapter = new StudioWeKnora(repo, async () => connection, { connection: async () => connection, activate: async id => { activated = id; } });
    const result = await adapter.syncAll(context());
    expect(result.data.knowledgeBaseId).toBe("new"); expect(activated).toBe("new"); expect(submitted).toBe(1);
    activated = "old"; mutate = true;
    await expect(adapter.syncAll(context())).rejects.toThrow("新增或更新");
    expect(activated).toBe("old");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
});


test("interrupted remote parse resumes existing ID once without duplicate original submission", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-index-interrupted-")), repo = new StudioRepository(path.join(home,"db.sqlite"));
  const originalFetch = globalThis.fetch; let submissions=0, reparses=0, completed=false;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const url=String(_url);
    if(url.endsWith("/reparse")){reparses++;return Response.json({success:true});}
    if(init?.method==="POST"){submissions++;return Response.json({data:{id:"same-remote"}});}
    return Response.json({data:{parse_status:completed?"completed":"failed",error_message:"Task interrupted due to application restart"}});
  }) as unknown as typeof fetch;
  try {
    const doc=archiveDocument(repo,{title:"fixture",url:"https://example.com/interrupted",publisher:"fixture",text:"original fact"}).data;
    const adapter=new StudioWeKnora(repo,async()=>({baseUrl:"http://localhost",apiKey:"fixture",mode:"builtin",knowledgeBaseIds:["kb"],enabled:true,semantic:false}));
    expect((await adapter.sync(doc)).data.status).toBe("indexing");
    await expect(adapter.sync(doc)).rejects.toThrow();expect(reparses).toBe(1);expect(submissions).toBe(1);
    completed=true;expect((await adapter.sync(doc)).data.status).toBe("indexed");expect(submissions).toBe(1);
  } finally {globalThis.fetch=originalFetch;repo.close();await rm(home,{recursive:true,force:true});}
});
