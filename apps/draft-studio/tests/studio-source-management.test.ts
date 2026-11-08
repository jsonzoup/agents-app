import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { addSource, nominateSource, editSource, validateSources, setSourceEnabled, sourceEnablement } from "../lib/studio/source-management";
import { archiveDocument } from "../lib/studio/domain";
import { sourcePolicyVersion } from "../lib/studio/source-policy";
import { StudioRepository, StudioError } from "../lib/studio/repository";
import { StudioSettings } from "../lib/studio/settings";
import { sourceCatalog, verifyFeed, discoverFeed, saveDiscoveredCandidates, seedCatalog, type SourceFeed } from "../lib/studio/sources";

test("paper sources can enable verified full texts despite legacy category discovery flags", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-paper-capability-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    seedCatalog(repo);
    const old = repo.get<SourceFeed>("source_feed", "arxiv-ai")!;
    repo.put("source_feed", old.id, { ...old.data, discoveryOnly: true }, old.revision);
    seedCatalog(repo);
    expect(repo.get<SourceFeed>("source_feed", old.id)!.data.discoveryOnly).toBe(false);
    await verifyFeed(repo, old.id, "https://arxiv.org/abs/2610.12345", undefined, async () => ({ url: "https://arxiv.org/pdf/2610.12345", title: "AI paper", text: "Public full paper methods and results", publisher: "arxiv.org" }));
    const verified = repo.get<SourceFeed>("source_feed", old.id)!;
    expect(sourceEnablement(repo, old.id, { ...verified.data, discoveryOnly: true }).canEnable).toBe(true);
    expect(setSourceEnabled(repo, old.id, { enabled: true, expectedRevision: verified.revision }).data.enabled).toBe(true);
    expect(repo.get<SourceFeed>("source_feed", "icml")!.data.discoveryOnly).toBe(true);
    expect(sourceEnablement(repo, "icml", { ...verified.data, discoveryOnly: false }).canEnable).toBe(false);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("manual sources are public, deduplicated and cannot bypass full text verification", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-source-add-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const source = addSource(repo, { title: " Public blog ", url: "https://example.com/blog/" });
    expect(source.data).toMatchObject({ title: "Public blog", status: "pending", enabled: false });
    expect(() => addSource(repo, { title: "duplicate", url: source.data.url })).toThrow("已经添加");
    for (const url of ["http://localhost/blog", "http://127.0.0.1", "http://192.168.1.2", "file:///local", "https://user:secret@example.com/"]) expect(() => addSource(repo, { title: "private", url })).toThrow();
    expect(repo.list("source_feed").total).toBe(1);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("catalog additions skip an existing manual column and preserve distinct same-site columns", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-catalog-additions-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const manual = addSource(repo, { title: "My Rundown", url: "https://www.therundown.ai/news/" });
    seedCatalog(repo); seedCatalog(repo);
    expect(repo.get("source_feed", "the-rundown")).toBeUndefined();
    expect(repo.get("source_feed", manual.id)?.data.title).toBe("My Rundown");
    expect(repo.list("source_feed").total).toBe(sourceCatalog.length);
    for (const id of ["anthropic-news", "anthropic-engineering", "anthropic-research", "venturebeat-ai", "ai-business", "the-neuron"]) expect(repo.get("source_feed", id)).toBeDefined();
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("source edits retain identity, reject stale/private/duplicate inputs and invalidate changed crawl entries", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-source-edit-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const a = addSource(repo, { title: "A", url: "https://example.com/blog", feedUrl: "https://example.com/rss" });
    const verified = repo.put("source_feed", a.id, { ...a.data, status: "verified", enabled: true, verifiedDocument: "old:1", verifiedPolicyVersion: "old", smartRuleId: "rule", cursor: { seen: ["old"], checkedAt: "old" } }, a.revision);
    const named = editSource(repo, a.id, { title: "New", url: a.data.url, feedUrl: a.data.feedUrl, type: "web", expectedRevision: verified.revision });
    expect(named.data.enabled).toBe(true); expect(named.data.verifiedDocument).toBe("old:1");
    expect(() => editSource(repo, a.id, { title: "stale", url: a.data.url, expectedRevision: 1 })).toThrow("更新");
    const edited = editSource(repo, a.id, { title: "New", url: "https://example.com/research", feedUrl: null, type: "web", expectedRevision: named.revision });
    expect(edited.id).toBe(a.id); expect(edited.data).toMatchObject({ status: "pending", enabled: false });
    for (const key of ["feedUrl", "verifiedDocument", "verifiedPolicyVersion", "smartRuleId", "cursor"]) expect((edited.data as any)[key]).toBeUndefined();
    addSource(repo, { title: "B", url: "https://other.example/blog" });
    for (const url of ["http://127.0.0.1", "https://other.example/blog"]) expect(() => editSource(repo, a.id, { title: "bad", url, expectedRevision: edited.revision })).toThrow();
    expect(repo.get("source_feed", a.id)?.revision).toBe(edited.revision);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("source switches preserve verification, reject stale enablement and persist manual disable through revalidation and restart", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-source-toggle-")); let repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const initial = addSource(repo, { title: "Toggle", url: "https://example.com/blog" });
    expect(sourceEnablement(repo, initial.id, initial.data).canEnable).toBe(false);
    expect(() => setSourceEnabled(repo, initial.id, { enabled: true, expectedRevision: 1 })).toThrow("通过后才能启用");
    let paused = setSourceEnabled(repo, initial.id, { enabled: false, expectedRevision: 1 });
    expect(paused.data.disabledByUser).toBe(true);
    const read = async (url: string) => ({ url, title: "AI model research", text: "AI model research describes inference performance and evaluation. ".repeat(15), publisher: "fixture" });
    const checked = await verifyFeed(repo, initial.id, "https://example.com/blog/ai-research", undefined, read);
    expect(checked.data).toMatchObject({ enabled: false, status: "verified", disabledByUser: true });
    expect(sourceEnablement(repo, checked.id, checked.data).canEnable).toBe(true);
    expect(() => setSourceEnabled(repo, checked.id, { enabled: true, expectedRevision: paused.revision })).toThrow("更新");
    const enabled = setSourceEnabled(repo, checked.id, { enabled: true, expectedRevision: checked.revision });
    expect(enabled.data).toMatchObject({ enabled: true, disabledByUser: false, verifiedDocument: checked.data.verifiedDocument });
    paused = setSourceEnabled(repo, enabled.id, { enabled: false, expectedRevision: enabled.revision });
    const renamed = editSource(repo, paused.id, { title: "Paused name", url: paused.data.url, feedUrl: null, type: paused.data.type, expectedRevision: paused.revision });
    const rechecked = await verifyFeed(repo, renamed.id, "https://example.com/blog/ai-research", undefined, read);
    expect(rechecked.data).toMatchObject({ enabled: false, disabledByUser: true });
    repo.close(); repo = new StudioRepository(path.join(home, "db.sqlite"));
    expect(repo.get<SourceFeed>("source_feed", rechecked.id)?.data.disabledByUser).toBe(true);
    const stale = repo.put<SourceFeed>("source_feed", rechecked.id, { ...rechecked.data, verifiedPolicyVersion: "old" }, rechecked.revision);
    expect(() => setSourceEnabled(repo, stale.id, { enabled: true, expectedRevision: stale.revision })).toThrow("通过后才能启用");
    const missing = repo.put<SourceFeed>("source_feed", stale.id, { ...stale.data, verifiedPolicyVersion: sourcePolicyVersion, verifiedDocument: "missing:1" }, stale.revision);
    expect(sourceEnablement(repo, missing.id, missing.data).canEnable).toBe(false);
    const during = verifyFeed(repo, missing.id, "https://example.com/blog/ai-research", undefined, async url => {
      const verifying = repo.get<SourceFeed>("source_feed", missing.id)!;
      const disabled = setSourceEnabled(repo, missing.id, { enabled: false, expectedRevision: verifying.revision });
      expect(disabled.data.status).toBe("pending");
      return read(url);
    });
    await expect(during).rejects.toThrow("设置已改变");
    expect(repo.get<SourceFeed>("source_feed", missing.id)?.data).toMatchObject({ enabled: false, disabledByUser: true, status: "pending" });
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("batch validates later samples, checkpoints, resumes and respects a user pause", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-source-batch-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const a = addSource(repo, { title: "A", url: "https://example.com/blog" }), b = addSource(repo, { title: "B", url: "https://example.org/blog" });
    let checkpoint: unknown, calls = 0;
    const context = { signal: new AbortController().signal, checkpoint: (value: unknown) => { checkpoint = structuredClone(value); }, submitting() {} };
    const discover = async (feed: SourceFeed) => [{ title: "bad", url: `${feed.url}/bad` }, { title: "good", url: `${feed.url}/good` }];
    const verify = async (id: string, sample: string, signal: AbortSignal) => { calls++; return verifyFeed(repo, id, sample, signal, async () => { if (sample.endsWith("bad")) throw new Error("summary only"); return { url: sample, title: "full body", publisher: "fixture", text: "AI registered full body with clear original" }; }); };
    const result = await validateSources(repo, { ids: [a.id, b.id, a.id] }, context, verify, discover);
    expect(result.total).toBe(2);
    expect(result.verified).toBe(2); expect(calls).toBe(4);
    expect(repo.get<SourceFeed>("source_feed", a.id)?.data.enabled).toBe(true);
    calls = 0;
    expect((await validateSources(repo, { ids: [a.id, b.id] }, { ...context, savedCheckpoint: checkpoint }, verify, discover)).verified).toBe(2);
    expect(calls).toBe(0);
    const c = addSource(repo, { title: "C", url: "https://example.net/blog" });
    await validateSources(repo, { ids: [c.id] }, context, verify, async feed => {
      repo.put("source_feed", c.id, { ...c.data, status: "disabled", enabled: false }, c.revision);
      return discover(feed);
    });
    expect(calls).toBe(0); expect(repo.get<SourceFeed>("source_feed", c.id)?.data.status).toBe("disabled");
    const excluded = sourceCatalog.find(item => item.data.status === "rejected")!; repo.put("source_feed", excluded.id, excluded.data, 0);
    await expect(verifyFeed(repo, excluded.id, excluded.data.url + "/article")).rejects.toThrow();
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("Qwen credential reuse is explicit and never exposed in public model settings", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-qwen-settings-"));
  try {
    const settings = new StudioSettings(home);
    await settings.save({ tts: { model: "qwen-audio-3.1-tts-flash", url: "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer", apiKey: "test-private-qwen" } });
    const visible = await settings.useQwenEmbedding();
    expect(JSON.stringify(visible)).not.toContain("test-private-qwen");
    expect((await settings.snapshot()).embedding).toMatchObject({ apiKey: "test-private-qwen", model: "text-embedding-v4", dimensions: 1024 });
    const restarted = new StudioSettings(home); expect((await restarted.snapshot()).embedding.apiKey).toBe("test-private-qwen");
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("sibling article paths require actual column discovery, failed RSS falls back to its public page", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-source-routing-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    seedCatalog(repo);
    const sample = "https://techcrunch.com/2026/11/01/public-ai-story/";
    await expect(verifyFeed(repo, "techcrunch", sample)).rejects.toThrow("尚未由该栏目发现");
    saveDiscoveredCandidates(repo, "techcrunch", [{ title: "From actual category", url: sample }, { title: "Wrong section", url: "https://techcrunch.com/about/" }]);
    expect(repo.list("source_candidate").total).toBe(1);
    const checked = await verifyFeed(repo, "techcrunch", sample, undefined, async () => ({ url: sample, title: "Public AI story", publisher: "fixture", text: "Public full original" }));
    expect(checked.data.status).toBe("verified");
    const requests: string[] = [];
    const feed = { ...sourceCatalog[0].data, url: "https://example.com/blog", feedUrl: "https://example.com/feed" };
    const links = await discoverFeed(feed, undefined, async url => { requests.push(url); if (url === feed.feedUrl) throw new Error("HTTP 404"); return { url, contentType: "text/html", bytes: Buffer.from('<a href="/blog/full-article">A public full article</a>') }; });
    expect(requests).toEqual([feed.feedUrl, feed.url]); expect(links[0].url).toBe("https://example.com/blog/full-article");
    const old = repo.get<SourceFeed>("source_feed", "techcrunch")!;
    await expect(verifyFeed(repo, "techcrunch", sample, undefined, async () => { throw new Error("temporary TLS failure"); })).rejects.toThrow("TLS");
    expect(repo.get<SourceFeed>("source_feed", "techcrunch")!.data).toMatchObject({ enabled: true, status: "verified", verifiedDocument: old.data.verifiedDocument });
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("sample failures stay retryable, old rejected statuses migrate without enabling, excluded sources remain excluded", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-source-retry-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    seedCatalog(repo);
    const original = repo.get<SourceFeed>("source_feed", "lilian-weng")!;
    repo.put("source_feed", original.id, { ...original.data, status: "rejected", catalogVersion: "old", reason: "parser failure" }, original.revision);
    seedCatalog(repo); expect(repo.get<SourceFeed>("source_feed", original.id)!.data).toMatchObject({ status: "degraded", enabled: false, reason: "parser failure" });
    const source = addSource(repo, { title: "Retry source", url: "https://example.com/column" });
    const result = await validateSources(repo, { ids: [source.id] }, { signal: new AbortController().signal, submitting() {}, checkpoint() {} },
      (id, sample, signal) => verifyFeed(repo, id, sample, signal, async () => { throw new StudioError("NOT_PUBLIC", "sample needs subscription", 422); }),
      async () => [{ title: "One paid sample does not condemn its publisher", url: "https://example.com/column/paid" }]);
    expect(result.completed[0].status).toBe("degraded"); expect(result.completed[0].attempts).toHaveLength(1);
    expect(repo.get<SourceFeed>("source_feed", source.id)!.data).toMatchObject({ status: "degraded", enabled: false });
    expect(repo.get<SourceFeed>("source_feed", "ft")!.data).toMatchObject({ status: "rejected", enabled: false });
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("cancelled discovery never writes late candidates or advances the cursor", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-source-batch-cancel-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const source = addSource(repo, { title: "Cancel", url: "https://example.com/blog" });
    const controller = new AbortController(); let verified = false;
    await expect(validateSources(repo, { ids: [source.id] }, { signal: controller.signal, checkpoint() {}, submitting() {} },
      async () => { verified = true; throw new Error("unexpected verification"); },
      async () => { controller.abort(); return [{ title: "Late AI result", url: "https://example.com/blog/ai" }]; })).rejects.toThrow();
    expect(verified).toBe(false);
    expect(repo.list("source_candidate").total).toBe(0);
    expect(repo.get<SourceFeed>("source_feed", source.id)?.revision).toBe(source.revision);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});


test("research source nominations require a reading and exact evidence, deduplicate, and stay disabled", async () => {
  const home=await mkdtemp(path.join(tmpdir(),"source-nomination-")),repo=new StudioRepository(path.join(home,"db.sqlite"));
  try {
    const doc=archiveDocument(repo,{url:"https://example.org/research/ai-release",title:"AI release",publisher:"Example",text:"The lab published a new AI model and an evaluation report."}).data;
    const evidence={documentId:doc.documentId,documentVersion:doc.version,paragraphId:doc.paragraphs[0]!.id,quote:"published a new AI model"};
    const input={title:"Example research",url:"https://example.org/research/",evidence,reason:"持续发布可核实的模型研究原文"};
    expect(()=>nominateSource(repo,input,"chat-1")).toThrow("实际阅读");
    repo.put("research_read","read-1",{conversationId:"chat-1",documentId:doc.documentId,version:doc.version},0);
    expect(()=>nominateSource(repo,{...input,url:"https://other.example/research/"},"chat-1")).toThrow("同源");
    expect(()=>nominateSource(repo,{...input,evidence:{...evidence,quote:"invented quote"}},"chat-1")).toThrow();
    const first=nominateSource(repo,input,"chat-1"),second=nominateSource(repo,input,"chat-1");
    expect(first.created).toBe(true);expect(second.created).toBe(false);expect(first.feed.id).toBe(second.feed.id);
    expect(first.feed.data.status).toBe("pending");expect(first.feed.data.enabled).toBe(false);expect(sourceEnablement(repo,first.feed.id,first.feed.data).canEnable).toBe(false);
  } finally {repo.close();await rm(home,{recursive:true,force:true});}
});
