import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";

test("research outcome is independent of live execution; stale running events are unknown without a host", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-research-state-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("research", "r", { title: "证据不足", status: "needs_research" }, 0);
    const chat = repo.conversation("research", "r");
    expect(repo.researchHistory().items[0]).toMatchObject({ data: { status: "needs_research" }, executionStatus: "idle" });
    repo.append(chat.id, "harness.status", { status: "running" });
    expect(repo.executionStatus("research", "r")).toBe("unknown");
    repo.acquire("studio-host", "test");
    expect(repo.researchHistory().items[0]).toMatchObject({ data: { status: "needs_research" }, executionStatus: "running" });
    repo.append(chat.id, "harness.status", { status: "idle" });
    expect(repo.executionStatus("research", "r")).toBe("idle");
    repo.put("intent", "i", { state: "queued", conversation: chat }, 0);
    expect(repo.executionStatus("research", "r")).toBe("queued");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("research history finds stable IDs beyond pages, includes empty runs and counts linked topics once", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-history-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    for (let i = 0; i < 45; i++) repo.put("research", `run-${i}`, { title: `研究 ${i}`, status: "completed" }, 0);
    repo.put("research", "maintenance", { title: "维护" }, 0); repo.put("skill_maintenance", "maintenance", {}, 0);
    repo.put("research", "source", { title: "信源" }, 0); repo.put("source_recognition", "source", {}, 0);
    repo.put("topic", "a", { title: "A", researchRunId: "run-1" }, 0);
    repo.put("topic", "b", { title: "B", researchRunId: "run-1" }, 0);
    repo.put("topic_research", "link", { topicId: "a", researchRunId: "run-1" }, 0);
    repo.put("topic_research", "shared", { topicId: "b", researchRunId: "run-2" }, 0);
    expect(repo.researchHistory({ limit: 20 }).total).toBe(45);
    expect(repo.researchHistory({ q: "run-1" }).items[0].topicCount).toBe(2);
    expect(repo.researchHistory({ q: "run-2" }).items[0].topicCount).toBe(1);
    expect(repo.researchHistory({ q: "run-44" }).items[0].topicCount).toBe(0);
    expect(repo.researchHistory({ offset: 40, limit: 20 }).items).toHaveLength(5);
    expect(repo.researchHistory({ q: "%" }).total).toBe(0);
    const pinned = repo.researchHistory({ pinnedId: "run-0", limit: 20 });
    expect(pinned.items[0].id).toBe("run-0"); expect(pinned.total).toBe(45);
    const pages = [0, 20, 40].flatMap(offset => repo.researchHistory({ pinnedId: "run-0", offset, limit: 20 }).items);
    expect(pages).toHaveLength(45); expect(new Set(pages.map(item => item.id)).size).toBe(45);
    expect(repo.researchHistory({ q: "研究 44", pinnedId: "run-0" }).items.map(item => item.id)).toEqual(["run-44"]);
    expect(repo.researchHistory({ pinnedId: "maintenance" }).total).toBe(45);
    repo.remove("topic", "b", 1);
    expect(repo.researchHistory({ q: "run-1" }).items[0].topicCount).toBe(1);
    expect(repo.researchHistory({ q: "run-2" }).items[0].topicCount).toBe(0);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("workbench paginates combined histories and derives tasks from real agent, inbox and job state", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-workbench-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    for (let i = 0; i < 42; i++) repo.put(i % 2 ? "project" : "research", String(i), { title: `记录 ${i}`, status: "draft" }, 0);
    const first = repo.activities({ limit: 30 }), next = repo.activities({ offset: 30 });
    expect(first.total).toBe(42); expect(next.items).toHaveLength(12);
    expect(new Set([...first.items, ...next.items].map(row => `${row.type}:${row.id}`)).size).toBe(42);
    const chat = repo.conversation("project", "1");
    // Independent reviewers are represented by their parent's actual Job,
    // never as phantom user research tasks from a stale waiting projection.
    const reviewer = repo.conversation("research", "review:research:finished");
    repo.append(reviewer.id, "harness.status", { status: "idle", waitingForUser: true });
    repo.append(chat.id, "harness.status", { status: "running" });
    repo.append(chat.id, "harness.event", { type: "assistant/message", data: { message: { content: [{ type: "reasoning", text: "private analysis" }, { type: "text", text: "正在整理证据" }] } } });
    for (let i = 0; i < 10; i++) repo.append(chat.id, "harness.stream", { frame: i });
    expect(repo.latestMessage(chat.id)).toBe("正在整理证据"); expect(repo.runningTasks().total).toBe(1);
    repo.append(chat.id, "harness.status", { status: "idle" }); expect(repo.runningTasks().total).toBe(0);
    repo.put("intent", "pending", { conversation: chat, state: "dispatching" }, 0);
    repo.put("job", "background", { ownerType: "research", ownerId: "2", state: "waiting" }, 0);
    const tasks = repo.runningTasks({ limit: 1 }); expect(tasks.total).toBe(2); expect(tasks.items).toHaveLength(1);
    expect(repo.runningTasks({ offset: 1, limit: 1 }).items[0].id).not.toBe(tasks.items[0].id);
    repo.put("job", "project-job", { ownerType: "project", ownerId: "1", state: "running" }, 0);
    const merged = repo.runningTasks(); expect(merged.total).toBe(2);
    expect(merged.items.find(task => task.ownerId === "1")?.status).toBe("running");
    repo.put("job", "project-job", { ownerType: "project", ownerId: "1", state: "succeeded" }, 1);
    repo.put("intent", "pending", { conversation: chat, state: "accepted" }, 1);
    expect(repo.runningTasks().items.map(task => task.id)).toEqual(["research:2"]);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("topic filters query all rows, escape subjects, and locate stable IDs beyond the first page", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-topic-location-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    for (let i = 0; i < 95; i++) repo.put("topic", `topic-${String(i).padStart(3, "0")}`, { title: `主题 ${i}`, status: "accepted", topics: [i === 4 ? "工程/部署成本" : i === 5 ? "工程%/细分" : "商业"], lenses: [i % 2 ? "investor" : "developer"] }, 0);
    expect(repo.topics({ subject: "工程" }).items.map(row => row.id)).toEqual(["topic-004"]);
    expect(repo.topics({ subject: "工程%" }).items.map(row => row.id)).toEqual(["topic-005"]);
    expect(repo.topics({ subject: "工程_" }).total).toBe(0);
    const all = [0, 30, 60, 90].flatMap(offset => repo.topics({ offset }).items);
    expect(new Set(all.map(row => row.id)).size).toBe(95);
    const id = all[75].id, location = repo.topicLocation(id);
    expect(location.offset).toBe(60); expect(repo.topics({ offset: location.offset }).items.some(row => row.id === id)).toBe(true);
    expect(repo.topics({ q: "主题 94", lens: "developer" }).items.map(row => row.id)).toEqual(["topic-094"]);
    expect(() => repo.topicLocation("missing")).toThrow("选题不存在");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});


test("workbench category filters apply before pagination and exclude unrelated research",async()=>{
 const home=await mkdtemp(path.join(tmpdir(),"studio-work-categories-")),repo=new StudioRepository(path.join(home,"db.sqlite"));
 try{for(const id of ["topic","hot","source","entity","build"])repo.put("research",id,{title:id,...(id==="entity"?{purpose:"entity-profile"}:{})},0);repo.put("hotspot_run","hot",{},0);repo.put("source_recognition","source",{},0);repo.put("knowledge_build_batch","build",{},0);repo.put("project","work",{title:"work"},0);expect(repo.activities({category:"topic"}).items.map(x=>x.id)).toEqual(["topic"]);expect(repo.activities({category:"hotspot"}).items.map(x=>x.id)).toEqual(["hot"]);expect(repo.activities({category:"source"}).total).toBe(1);expect(repo.activities({category:"knowledge",limit:1}).total).toBe(2);expect(repo.activities({category:"project"}).items.map(x=>x.id)).toEqual(["work"]);}finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test("topic article links include all nondeleted projects with body and exclude drafts without body",async()=>{
 const home=await mkdtemp(path.join(tmpdir(),"studio-topic-articles-")),repo=new StudioRepository(path.join(home,"db.sqlite"));
 try {
  repo.put("topic","t",{title:"选题",status:"accepted"},0);
  repo.put("project","draft",{title:"空草稿",topicId:"t",body:"  ",status:"draft"},0);
  repo.put("project","one",{title:"文章一",topicId:"t",body:"正文一",status:"draft"},0);
  repo.put("project","two",{title:"文章二",topicId:"t",body:"正文二",status:"delivered"},0);
  repo.put("project","deleted",{title:"已删除",topicId:"t",body:"正文",status:"draft"},0);
  repo.put("deleted_owner","project:deleted",{},0);
  const topic=repo.topics().items[0];
  expect(topic.articles.map(article=>article.id).sort()).toEqual(["one","two"]);
  expect(repo.topicArticles("t").map(article=>article.id).sort()).toEqual(["one","two"]);
  expect(topic.adoption).toBe("delivered");
 } finally {repo.close();await rm(home,{recursive:true,force:true});}
});
