import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../lib/studio/repository";
import { StudioRuntime } from "../lib/studio/runtime";

class Ask extends LlmAdapter {
  count = 0;
  async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.count++;
    if (this.count === 1) {
      yield { type: "block-start", index: 0, blockType: "tool-call" };
      yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId("question-one"), name: "ask_user_question", arguments: JSON.stringify({ questions: [{ id: "audience", question: "文章面向哪类读者？", options: [{ label: "普通读者" }, { label: "研究人员" }] }], timeout: 1 }) } };
      yield { type: "finish", reason: { kind: "tool-calls" } };
    } else {
      yield { type: "block-start", index: 0, blockType: "text" };
      yield { type: "block-end", index: 0, block: { type: "text", text: "继续工作" } };
      yield { type: "finish", reason: { kind: "stop" } };
    }
  }
}
test("native pending question survives restart, accepts a late native reply exactly once and rejects changed answers", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-question-")), repo = new StudioRepository(path.join(home, "db.sqlite")), adapter = new Ask();
  const options = { home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [] };
  let runtime = await StudioRuntime.create(options);
  try {
    const conversation = repo.conversation("project", "p");
    await runtime.prompt(conversation, "明确读者");
    await (await runtime.get(conversation)).agent.whenIdle();
    expect((await runtime.inspect(conversation)).projections.values.userQuestions?.active[0].state).toBe("continued");
    expect(repo.runningTasks().items.find(task => task.ownerId === "p")?.status).toBe("waiting");
    await runtime.close(); runtime = await StudioRuntime.create(options);
    const answer = { answers: [{ id: "audience", selected: ["普通读者"] }] };
    await runtime.answer(conversation, "question-one", answer);
    await (await runtime.get(conversation)).agent.whenIdle();
    await runtime.answer(conversation, "question-one", answer);
    await expect(runtime.answer(conversation, "question-one", { answers: [{ id: "audience", selected: ["研究人员"] }] })).rejects.toThrow("不同答案");
    const events = (await runtime.get(conversation)).agent.session.snapshotEvents();
    expect(events.filter(event => event.type === "user/message" && event.data.source.kind === "user-question-reply")).toHaveLength(1);
    expect((await runtime.inspect(conversation)).projections.values.userQuestions?.active).toHaveLength(0);
    expect(repo.runningTasks().total).toBe(0);
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 15000);
