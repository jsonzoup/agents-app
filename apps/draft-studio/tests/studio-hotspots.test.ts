import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioHotspots, collectHotBoards } from "../lib/studio/hotspots";
import { archiveDocument, digest } from "../lib/studio/domain";
import { StudioService } from "../lib/studio/service";

async function fixture() {
  const home = await mkdtemp(path.join(tmpdir(), "draft-hotspots-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let admitted = 0; const recognitions: string[] = [];
  const h = new StudioHotspots(repo, { create: () => { const id = `run-${++admitted}`; return { run: repo.put("research", id, { status: "queued" }, 0), conversation: repo.conversation("research", id) }; }, accept() {}, store: async doc => archiveDocument(repo, doc), recognize: ids => recognitions.push(...ids) });
  const setup = (id: string) => { repo.put("hotspot_boards", id, { leads: [{ id: "lead" }] }, 0); h.topics(id, [{ id: "topic", title: "AI agents real changes", keywords: ["agents"], reason: "Measured changes across public rankings", leadIds: ["lead"] }], 0); };
  return { home, repo, h, setup, recognitions, count: () => admitted, close: async () => { repo.close(); await rm(home, { recursive: true, force: true }); } };
}

test("Shanghai 08/18 scheduling survives restart, disables and admits at most one overlapping run", async () => {
  const f = await fixture();
  try {
    const now = Date.parse("2026-11-02T23:59:00Z"), s = f.h.settings(now);
    expect(s.data.nextAt).toBe("2026-11-03T00:00:00.000Z");
    expect(f.h.tick(now + 60000)).toBe("run-1");
    expect(f.h.settings().data.nextAt).toBe("2026-11-03T10:00:00.000Z");
    f.h.tick(Date.parse("2026-11-03T10:00:00Z")); expect(f.count()).toBe(1);
    expect(f.h.run("again").run.id).toBe("run-1");
    const old = f.h.settings(); f.h.save({ enabled: false, times: old.data.times, promotionThreshold: 10 }, old.revision);
    expect(f.h.tick(Date.parse("2026-11-05T10:00:00Z"))).toBeUndefined();
    expect(() => f.h.save({ enabled: true, times: ["25:00"] }, old.revision)).toThrow();
  } finally { await f.close(); }
});

test("real feed formats retain ranks and errors; non-AI headlines are excluded", async () => {
  const result = await collectHotBoards(new AbortController().signal, async (url: string) => {
    if (url.includes('aihot.news')) return { url, bytes: Buffer.from(JSON.stringify({ items: [{ title: '新模型发布', rank: 3, links: { story: 'https://aihot.news/story/test-event' } }] })), contentType: 'application/json' };
    if (url.includes('gl=CN')) throw new Error('unreachable');
    const raw = url.includes('algolia') ? JSON.stringify({ hits: [{ title: "Gardening tips", url: "https://example.org/gardening" }, { title: "OpenAI releases AI agents", url: "https://example.org/ai", points: 123, num_comments: 45 }] }) : '<rss><channel><item><title>AI agents learn to work</title><link>https://example.org/news</link><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>';
    return { url, bytes: Buffer.from(raw), contentType: 'application/json' };
  });
  expect(result.leads).toHaveLength(3); expect(result.leads[0].rank).toBe(3); expect(result.leads[0].points).toBeUndefined(); expect(result.leads[1].rank).toBe(2); expect(result.leads[1].points).toBe(123); expect(result.errors).toHaveLength(1);
});

test("reading stages originals; only useful quoted knowledge is archived, caps at three and rejects fabricated topics", async () => {
  const f = await fixture();
  try {
    const id = f.h.run("first").run.id; f.setup(id);
    expect(() => f.h.topics(id, [{ id: "bad", title: "AI bogus topic", keywords: ["AI"], reason: "Not really on any actual rankings", leadIds: ["fake"] }], 1)).toThrow();
    const stage = (n: number) => f.h.stage(id, { url: `https://example.org/ai/${n}`, title: "AI mechanisms", publisher: "example", text: `Concrete AI methods number ${n}.\n\nLimitations and data explained.` }, `https://example.org/ai/${n}`);
    const rejected = stage(0); expect(f.repo.list("document").total).toBe(0);
    await f.h.article(id, "topic", rejected.data, { useful: false, reason: "No independently useful data or methods", quote: "" }); expect(f.repo.list("document").total).toBe(0);
    await expect(f.h.article(id, "topic", stage(1).data, { useful: true, reason: "Contains useful data on AI mechanisms", quote: "fabricated quote" })).rejects.toThrow();
    for (let n = 1; n <= 3; n++) { const doc = stage(n); await f.h.article(id, "topic", doc.data, { useful: true, reason: "Contains useful data on AI mechanisms", quote: doc.data.paragraphs[0].text }); }
    expect(f.repo.list("document").total).toBe(3); expect(f.repo.list("hotspot_contribution").total).toBe(3);
    await expect(f.h.article(id, "topic", stage(4).data, { useful: true, reason: "Contains useful data on AI mechanisms", quote: "Concrete AI methods number 4." })).rejects.toThrow();
    expect(f.repo.list("document").total).toBe(3);
  } finally { await f.close(); }
});

test("ten distinct contributions promote once with AI verification; reposts and disabled sites do not inflate or re-enable", async () => {
  const f = await fixture();
  try {
    for (let n = 0; n < 10; n++) {
      const id = f.h.run(`r${n}`).run.id; f.setup(id);
      const input = { url: `https://example.org/ai/${n}`, title: "AI mechanisms", publisher: "example", text: `Original AI scientific data ${n} and limitations.` };
      const doc = f.h.stage(id, input, input.url);
      await f.h.article(id, "topic", doc.data, { useful: true, reason: "Useful original measurements and method", quote: input.text });
      const r = f.repo.get("research", id)!; f.repo.put("research", id, { ...r.data, status: "completed", finishedAt: new Date().toISOString() }, r.revision);
    }
    expect(f.repo.list("source_feed").total).toBe(1); expect(f.recognitions).toHaveLength(1);
    const source = f.repo.list<any>("source_feed").items[0]; expect(source.data.enabled).toBe(false); expect(source.data.status).toBe("pending");
    const id = f.h.run("repost").run.id; f.setup(id);
    const repost = f.h.stage(id, { url: "https://repost.org/ai-copy", title: "AI mechanisms", publisher: "repost", text: "Original AI scientific data 0 and limitations." }, "https://repost.org/ai-copy");
    await f.h.article(id, "topic", repost.data, { useful: true, reason: "Useful original measurements and method", quote: repost.data.text });
    expect(f.repo.list("hotspot_contribution").total).toBe(10); expect(f.repo.list("document").total).toBe(10);
    f.repo.put("source_feed", source.id, { ...source.data, disabledByUser: true }, source.revision);
    f.h.promote("example.org", 10); expect(f.recognitions).toHaveLength(1);
  } finally { await f.close(); }
});

test("Harness hotspot sessions expose common search and scoped tools without creation/archive bypasses", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-hotspot-scope-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const target = service.createResearch("AI hotspot inspection", "inspect"); repo.put("hotspot_run", target.run.id, { promotionThreshold: 10 }, 0);
    const tools = service.tools(target.conversation);
    expect(tools.web_search).toBeDefined(); expect(tools.web_read).toBeDefined(); expect(tools.hotspot_article_save).toBeDefined();
    expect(tools.document_archive).toBeUndefined(); expect(tools.topic_submit).toBeUndefined(); expect(tools.article_save).toBeUndefined();
    await expect(tools.hotspot_article_save.execute({ topicId: "t", documentId: digest("unknown"), useful: true, quote: "fake", reason: "fake usefulness" }, new AbortController().signal)).rejects.toThrow();
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("concurrent articles reserve three slots, and a crash after archive retains contribution on retry", async () => {
  const f = await fixture();
  try {
    const id = f.h.run("concurrent").run.id; f.setup(id);
    const docs = [1, 2, 3, 4].map(n => f.h.stage(id, { url: `https://concurrent.org/ai/${n}`, title: "AI original", publisher: "example", text: `Unique AI dataset ${n}.` }, `https://concurrent.org/ai/${n}`));
    const results = await Promise.allSettled(docs.map(doc => f.h.article(id, "topic", doc.data, { useful: true, reason: "Contains a unique AI dataset", quote: doc.data.text })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(3); expect(f.repo.list("document").total).toBe(3);
    const run = f.repo.get("research", id)!; f.repo.put("research", id, { ...run.data, status: "completed", finishedAt: new Date().toISOString() }, run.revision);
    const next = f.h.run("crash").run.id; f.setup(next);
    let crash = true;
    const h = new StudioHotspots(f.repo, { create() { throw new Error(); }, accept() {}, recognize() {}, store: async doc => { const saved = archiveDocument(f.repo, doc); if (crash) { crash = false; throw new Error("process lost after archive"); } return saved; } });
    const doc = h.stage(next, { url: "https://crash.org/ai", title: "AI scientific data", publisher: "example", text: "Unique AI methodology with reproducible results." }, "https://crash.org/ai");
    const decision = { useful: true, reason: "Useful concrete reproducible methods", quote: doc.data.text };
    await expect(h.article(next, "topic", doc.data, decision)).rejects.toThrow();
    await h.article(next, "topic", doc.data, decision);
    expect(f.repo.list("hotspot_contribution", { equals: { host: "crash.org" } }).total).toBe(1);
    const finish = h.finish(next, "Only one original available", "completed"); expect(finish.data.status).toBe("partial");
  } finally { await f.close(); }
});

test('edited multiple daily times recalculate next run, survive reopen and trigger each time once',async()=>{
 const f=await fixture();try{
  const now=Date.parse('2026-11-02T00:00:00Z'),old=f.h.settings(now);
  const saved=f.h.save({enabled:true,times:['21:45','09:30','18:00','09:30'],promotionThreshold:10},old.revision,now);
  expect(saved.data.times).toEqual(['09:30','18:00','21:45']);expect(saved.data.nextAt).toBe('2026-11-02T01:30:00.000Z');
  expect(()=>f.h.save({enabled:true,times:['10:00']},old.revision,now)).toThrow();
  const reopened=new StudioRepository(path.join(f.home,'db.sqlite'));expect(reopened.get<any>('hotspot_schedule','default')?.data.times).toEqual(saved.data.times);reopened.close();
  const slots=['2026-11-02T01:30:00Z','2026-11-02T10:00:00Z','2026-11-02T13:45:00Z'];
  for(const slot of slots){const at=Date.parse(slot);expect(f.h.tick(at-1)).toBeUndefined();const id=f.h.tick(at)!;expect(id).toBeDefined();expect(f.h.tick(at)).toBeUndefined();const run=f.repo.get('research',id)!;f.repo.put('research',id,{...run.data,status:'completed',finishedAt:slot},run.revision);}
  expect(f.count()).toBe(3);expect(f.h.settings().data.nextAt).toBe('2026-11-03T01:30:00.000Z');
  for(const times of [[],['24:00'],Array(25).fill('08:00')])expect(()=>f.h.save({enabled:true,times},f.h.settings().revision,now)).toThrow();
 }finally{await f.close();}
});


test("independent hotspot tasks keep direction, schedule and run identities separate",async()=>{
 const f=await fixture();try {const now=Date.parse("2026-11-02T23:00:00Z");f.h.settings(now);const a=f.h.save({enabled:true,direction:"AI 教育",times:["08:00"],promotionThreshold:10},0,now,"education");const b=f.h.save({enabled:true,direction:"AI 医疗",times:["08:00"],promotionThreshold:10},0,now,"health");expect(a.data.direction).toBe("AI 教育");expect(b.data.direction).toBe("AI 医疗");f.h.tick(Date.parse("2026-11-03T00:00:00Z"));const first=f.repo.get<any>("hotspot_schedule","education")!,second=f.repo.get<any>("hotspot_schedule","health")!;expect(first.data.lastRunId).toBeTruthy();expect(second.data.lastRunId).toBeTruthy();expect(first.data.lastRunId).not.toBe(second.data.lastRunId);expect(f.repo.get("hotspot_run",first.data.lastRunId)?.data.direction).toBe("AI 教育");expect(f.h.run("again",Date.now(),"education").run.id).toBe(first.data.lastRunId); }finally{await f.close();}
});


test("global direction is explicit, old blank schedules migrate without changing timing, and blank saves are rejected", async()=>{
 const f=await fixture();try{
  const first=f.h.settings(Date.parse("2026-11-02T23:00:00Z"));expect(first.data.direction).toBe("AI 全局热点");
  const old=f.repo.put("hotspot_schedule","default",{...first.data,direction:"",nextAt:"2026-11-03T10:00:00.000Z",lastRunId:"previous"},first.revision);
  const migrated=f.h.settings();expect(migrated.data.direction).toBe("AI 全局热点");expect(migrated.data.nextAt).toBe(old.data.nextAt);expect(migrated.data.lastRunId).toBe("previous");
  expect(()=>f.h.save({enabled:true,direction:"   ",times:["08:00"],promotionThreshold:10},migrated.revision)).toThrow();
  const changed=f.h.save({enabled:true,direction:"AI 教育与产业",times:["08:00"],promotionThreshold:10},migrated.revision);expect(changed.data.direction).toBe("AI 教育与产业");
 }finally{await f.close();}
});


test("hotspot schedules switch between interval and timezone-aware daily execution", async()=>{
 const f=await fixture();try{
  const now=Date.parse("2026-11-02T00:00:00Z"),old=f.h.settings(now);
  const interval=f.h.save({enabled:true,direction:"AI 教育",mode:"interval",intervalHours:3,timeZone:"Asia/Shanghai",promotionThreshold:10},old.revision,now);
  expect(interval.data.nextAt).toBe("2026-11-02T03:00:00.000Z");expect(f.h.tick(now+3*3600000)).toBe("run-1");
  const after=f.h.settings();expect(after.data.nextAt).toBe("2026-11-02T06:00:00.000Z");
  const unchanged=f.h.save({enabled:true,direction:"AI 产品",mode:"interval",intervalHours:3,timeZone:"Asia/Shanghai",promotionThreshold:10},after.revision,now+1000);expect(unchanged.data.nextAt).toBe(after.data.nextAt);
  const daily=f.h.save({enabled:true,direction:"AI 产品",mode:"daily",times:["09:00"],timeZone:"UTC",promotionThreshold:10},unchanged.revision,now);expect(daily.data.nextAt).toBe("2026-11-02T09:00:00.000Z");
  expect(()=>f.h.save({enabled:true,direction:"AI",mode:"interval",intervalHours:0,promotionThreshold:10},daily.revision,now)).toThrow();
 }finally{await f.close();}
});
