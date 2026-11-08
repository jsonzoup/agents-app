import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { boundedRequest, conversationEvents } from "../lib/studio/http";
import { StudioRepository } from "../lib/studio/repository";

test("chunked request limits count bytes and cancel oversized input", async () => {
  let cancelled = false;
  const body = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(6)); }, cancel() { cancelled = true; } });
  const request = new Request("http://localhost/", { method: "POST", body, duplex: "half" } as RequestInit);
  expect(await boundedRequest(request, 10)).toBeUndefined(); expect(cancelled).toBe(true);
  const valid = await boundedRequest(new Request("http://localhost/", { method: "POST", body: "中文" }), 6);
  expect(await valid?.text()).toBe("中文");
});

test("event stream is pull-bounded, resumes exact cursor and disconnects without active timers", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "draft-http-")), repo = new StudioRepository(path.join(root, "db.sqlite"));
  try {
    const chat = repo.conversation("project", "p");
    for (let i = 0; i < 123; i++) repo.append(chat.id, "fixture", { i });
    const controller = new AbortController(), reader = conversationEvents(repo, chat.id, 0, controller.signal, 10).getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first.match(/event: update/g)).toHaveLength(50);
    await reader.cancel();
    const after = Number([...first.matchAll(/id: (\d+)/g)].at(-1)![1]);
    const resumed = conversationEvents(repo, chat.id, after, controller.signal, 10).getReader();
    expect(new TextDecoder().decode((await resumed.read()).value)).toContain('"i":50');
    await resumed.cancel();
    const waiting = conversationEvents(repo, chat.id, repo.cursor(chat.id), controller.signal, 30_000).getReader();
    const pending = waiting.read(); controller.abort(); expect((await pending).done).toBe(true);
  } finally { repo.close(); await rm(root, { recursive: true, force: true }); }
});
