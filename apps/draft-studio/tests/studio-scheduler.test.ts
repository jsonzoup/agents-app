import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioScheduler, type ResearchSchedule } from "../lib/studio/scheduler";
import { researchBudget, digest } from "../lib/studio/domain";
import { defaultResearchQuestion, researchQuestionSchema, researchScheduleSchema } from "../lib/studio/scheduler";
import { nextDailyOccurrence } from "../lib/studio/schedule-time";

test("default pool is seeded enabled only once, blank direction falls back, multiple directions retain independent budgets and manual runs are idempotent", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-schedule-default-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let admissions = 0;
  const scheduler = new StudioScheduler(repo, {
    create: (question, key, budget) => { const run = repo.put("research", key, { question, budget }, 0); return { run, conversation: repo.conversation("research", run.id) }; },
    accept: (conversation, text, _key, task) => { admissions++; repo.append(conversation.id, "harness.status", { status: "running" }); expect(text).not.toContain("先加载"); expect(task?.instructions).toContain("最多 3 个"); },
  });
  try {
    const seeded = scheduler.ensureDefault(); expect(seeded.data.enabled).toBe(true); expect(seeded.data.budget.topics).toBe(6);
    scheduler.save("default", { question: "", intervalHours: 24, enabled: false }, seeded.revision);
    expect(scheduler.ensureDefault().data.enabled).toBe(false);
    expect(researchQuestionSchema.parse("")).toBe(defaultResearchQuestion);
    expect(() => researchQuestionSchema.parse("短")).toThrow();
    scheduler.save("custom", { question: "AI 如何影响普通人的工作", intervalHours: 2, enabled: false, budget: { ...researchBudget, topics: 3 } }, 0);
    const result = scheduler.runNow("custom", "once");
    expect(result.run.id).toBe(scheduler.runNow("custom", "once").run.id);
    expect(scheduler.runNow("custom", "another").run.id).toBe(result.run.id);
    expect(admissions).toBe(1); expect(repo.list("research_schedule").total).toBe(2);
    expect(repo.get("research", result.run.id)?.data.budget).toMatchObject({ topics: 3 });
    expect(scheduler.tick(Date.now() + 30 * 3600000)).toEqual([]);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("daily wall clocks validate, normalize, and retain timezone across midnight and DST transitions", () => {
  const base = { enabled: true, question: "研究公开 AI 知识", mode: "daily", timeZone: "Asia/Shanghai", times: ["18:30", "09:00", "09:00"] };
  expect(researchScheduleSchema.parse(base)).toMatchObject({ times: ["09:00", "18:30"] });
  for (const times of [[], ["24:00"], ["9:00"], ["12:60"], [""], Array(25).fill("09:00")]) expect(researchScheduleSchema.safeParse({ ...base, times }).success).toBe(false);
  expect(researchScheduleSchema.safeParse({ ...base, timeZone: "Mars/Olympus" }).success).toBe(false);
  const next = (times: string[], zone: string, after: string) => new Date(nextDailyOccurrence(times, zone, Date.parse(after))).toISOString();
  expect(next(["09:00", "18:30"], "Asia/Shanghai", "2026-11-01T00:59:59Z")).toBe("2026-11-01T01:00:00.000Z");
  expect(next(["09:00", "18:30"], "Asia/Shanghai", "2026-11-01T01:00:00Z")).toBe("2026-11-01T10:30:00.000Z");
  expect(next(["09:00"], "Asia/Shanghai", "2026-12-31T20:00:00Z")).toBe("2027-01-01T01:00:00.000Z");
  expect(next(["02:30"], "America/New_York", "2026-03-08T05:00:00Z")).toBe("2026-03-09T06:30:00.000Z");
  expect(next(["01:30"], "America/New_York", "2026-11-01T04:00:00Z")).toBe("2026-11-01T05:30:00.000Z");
  expect(next(["01:30"], "America/New_York", "2026-11-01T05:30:00Z")).toBe("2026-11-02T06:30:00.000Z");
  expect(next(["08:15"], "Asia/Kathmandu", "2026-11-01T00:00:00Z")).toBe("2026-11-01T02:30:00.000Z");
  expect(next(["02:15"], "Australia/Lord_Howe", "2026-10-03T13:00:00Z")).toBe("2026-10-04T15:15:00.000Z");
});

test("scheduled and immediate research reuse a run awaiting review jobs or a key user decision", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-schedule-wait-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  let admissions = 0;
  const scheduler = new StudioScheduler(repo, {
    create: (_question, key) => { const run = repo.put("research", key, { title: "研究" }, 0); return { run, conversation: repo.conversation("research", run.id) }; },
    accept: conversation => { admissions++; repo.append(conversation.id, "harness.status", { status: "idle", waitingForUser: false }); },
  });
  try {
    scheduler.save("daily", { enabled: true, question: "研究公开资料", intervalHours: 1 }, 0, 0);
    const first = scheduler.runNow("daily", "first"), conversation = repo.conversation("research", first.run.id);
    repo.put("job", "review", { ownerType: "research", ownerId: first.run.id, kind: "research_review", state: "running" }, 0);
    expect(scheduler.runNow("daily", "while-reviewing").run.id).toBe(first.run.id);
    expect(scheduler.tick(3600000)).toEqual([first.run.id]); expect(admissions).toBe(1);
    repo.put("job", "review", { ownerType: "research", ownerId: first.run.id, kind: "research_review", state: "succeeded" }, 1);
    repo.append(conversation.id, "harness.status", { status: "idle", waitingForUser: true });
    expect(scheduler.runNow("daily", "while-waiting").run.id).toBe(first.run.id); expect(admissions).toBe(1);
    repo.append(conversation.id, "harness.status", { status: "idle", waitingForUser: false });
    expect(scheduler.runNow("daily", "after-answer").run.id).not.toBe(first.run.id); expect(admissions).toBe(2);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("multiple daily times persist, admit atomically once, skip duplicate active runs, and preserve timing on unrelated edits", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-daily-")), file = path.join(home, "db.sqlite");
  let repo = new StudioRepository(file), admissions = 0, fail = false;
  const callbacks = {
    create: (question: string, key: string, budget: typeof researchBudget) => { const run = repo.put("research", key, { question, budget }, 0); return { run, conversation: repo.conversation("research", run.id) }; },
    accept: (conversation: import("../lib/studio/repository").Conversation) => { if (fail) throw new Error("offline"); admissions++; repo.append(conversation.id, "harness.status", { status: "running" }); },
  };
  try {
    let scheduler = new StudioScheduler(repo, callbacks);
    const value = { enabled: true, question: "研究 AI 工作流", mode: "daily", times: ["18:30", "09:00"], timeZone: "Asia/Shanghai" }, now = Date.parse("2026-11-01T00:00:00Z");
    const saved = scheduler.save("daily", value, 0, now);
    expect(saved.data.nextAt).toBe("2026-11-01T01:00:00.000Z");
    expect(scheduler.tick(now)).toEqual([]);
    const due = Date.parse(saved.data.nextAt); fail = true;
    expect(() => scheduler.tick(due)).toThrow("offline"); expect(repo.list("research").total).toBe(0);
    expect(repo.get("research_schedule", "daily")?.revision).toBe(saved.revision); fail = false;
    const ids = scheduler.tick(due); expect(ids).toHaveLength(1); expect(admissions).toBe(1);
    expect(repo.get("research_schedule", "daily")?.data.nextAt).toBe("2026-11-01T10:30:00.000Z");
    expect(scheduler.tick(due)).toEqual([]);
    // Evening slot reuses the still-running research instead of starting another.
    expect(scheduler.tick(Date.parse("2026-11-01T10:30:00Z"))).toEqual(ids); expect(admissions).toBe(1);
    repo.append(repo.conversation("research", ids[0]).id, "harness.status", { status: "idle" });
    repo.close(); repo = new StudioRepository(file); scheduler = new StudioScheduler(repo, callbacks);
    const current = repo.get<ResearchSchedule>("research_schedule", "daily")!;
    const edited = scheduler.save("daily", { ...value, question: "研究 AI 开源工作流", times: ["09:00", "18:30", "09:00"] }, current.revision, Date.parse("2026-11-02T00:00:00Z"));
    expect(edited.data.nextAt).toBe(current.data.nextAt);
    // Days offline admit one catch-up, then the next future wall-clock slot.
    expect(scheduler.tick(Date.parse("2026-11-06T02:00:00Z"))).toHaveLength(1); expect(admissions).toBe(2);
    expect(repo.get("research_schedule", "daily")?.data.nextAt).toBe("2026-11-06T10:30:00.000Z");
    expect(scheduler.tick(Date.parse("2026-11-06T02:00:00Z"))).toEqual([]);
    let latest = repo.get<ResearchSchedule>("research_schedule", "daily")!;
    scheduler.save("daily", { ...value, enabled: false }, latest.revision, now);
    expect(scheduler.tick(Date.parse("2026-11-10T02:00:00Z"))).toEqual([]);
    latest = repo.get<ResearchSchedule>("research_schedule", "daily")!;
    const resumed = scheduler.save("daily", value, latest.revision, Date.parse("2026-11-10T02:00:00Z"));
    expect(resumed.data.nextAt).toBe("2026-11-10T10:30:00.000Z");
    const interval = scheduler.save("daily", { enabled: true, question: value.question, mode: "interval", intervalHours: 2 }, resumed.revision, now);
    expect(interval.data.nextAt).toBe("2026-11-01T02:00:00.000Z"); expect("times" in interval.data).toBe(false);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("scheduled research atomically admits one intent, survives restart, preserves budget and does not replay missed intervals", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-scheduler-")), file = path.join(home, "db.sqlite");
  let repo = new StudioRepository(file), admissions = 0, fail = false;
  const callbacks = {
    create: (question: string, key: string, budget: typeof researchBudget) => repo.once("scheduled-test", key, digest(question), () => {
      const run = repo.put("research", key, { question, budget }, 0); return { run, conversation: repo.conversation("research", run.id) };
    }),
    accept: () => { if (fail) throw new Error("admission unavailable"); admissions++; },
  };
  try {
    let scheduler = new StudioScheduler(repo, callbacks);
    const now = Date.now(); const value = { enabled: true, question: "研究开源模型的真实使用成本", intervalHours: 2, budget: { ...researchBudget, documents: 20, supplementalReserve: 5 } };
    const schedule = scheduler.save("daily", value, 0, now);
    expect(scheduler.tick(now)).toEqual([]);
    const due = now + 2 * 3600000;
    fail = true; expect(() => scheduler.tick(due)).toThrow("unavailable"); expect(repo.list("research").total).toBe(0); expect(repo.get("research_schedule", "daily")?.revision).toBe(schedule.revision);
    fail = false; const ids = scheduler.tick(due); expect(ids).toHaveLength(1); expect(admissions).toBe(1);
    expect(repo.get("research", ids[0])?.data.budget).toEqual(value.budget);
    expect(scheduler.tick(due)).toEqual([]);
    repo.close(); repo = new StudioRepository(file); scheduler = new StudioScheduler(repo, callbacks);
    expect(scheduler.tick(due)).toEqual([]);
    expect(scheduler.tick(now + 100 * 3600000)).toHaveLength(1); expect(admissions).toBe(2);
    expect(scheduler.tick(now + 100 * 3600000)).toEqual([]);
    const current = repo.get<ResearchSchedule>("research_schedule", "daily")!;
    scheduler.save("daily", { ...value, enabled: false }, current.revision, now);
    expect(scheduler.tick(now + 200 * 3600000)).toEqual([]);
    expect(() => scheduler.save("daily", value, current.revision, now)).toThrow("更新");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});


test("knowledge schedules invoke entity research without producing topic research", async () => {
 const home=await mkdtemp(path.join(tmpdir(),"studio-schedule-knowledge-")),repo=new StudioRepository(path.join(home,"db.sqlite")); let topicCalls=0,knowledgeCalls=0;
 const scheduler=new StudioScheduler(repo,{create:()=>{topicCalls++;throw new Error("unexpected topic");},accept:()=>{},knowledge:(name,key)=>{knowledgeCalls++;const run=repo.put("research",key,{title:name,purpose:"entity-profile"},0);return {run,conversation:repo.conversation("research",run.id)};}});
 try {const saved=scheduler.save("entity",{type:"knowledge",question:"AI",enabled:true,intervalHours:1},0,0);expect(saved.data.question).toBe("AI");const run=scheduler.runNow("entity","manual");expect(repo.get("research",run.run.id)?.data.purpose).toBe("entity-profile");expect(knowledgeCalls).toBe(1);expect(topicCalls).toBe(0);expect(()=>scheduler.save("empty",{type:"knowledge",question:"",enabled:true,intervalHours:1},0)).toThrow();} finally {repo.close();await rm(home,{recursive:true,force:true});}
});
