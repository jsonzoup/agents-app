import { test, expect } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LlmAdapter, type GenerateOptions, type StreamChunk, type UserMessage } from "@deepseek-ai/dsh-llm";
import { StudioRepository, type Conversation } from "../lib/studio/repository";
import { StudioRuntime } from "../lib/studio/runtime";

class RecoveryAdapter extends LlmAdapter {
  requests: GenerateOptions[] = [];
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options);
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "block-end", index: 0, block: { type: "text", text: "Original submission is unknown; retained without resubmitting." } };
    yield { type: "finish", reason: { kind: "stop" } };
  }
}
test("hard process death resumes the original native session once and preserves unknown tool outcome", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-crash-"));
  let child: ChildProcess | undefined, repo: StudioRepository | undefined, runtime: StudioRuntime | undefined;
  try {
    child = spawn("node", ["--import", "tsx", "tests/fixtures/studio-crash-worker.ts", home], { cwd: process.cwd(), windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let diagnostic = ""; child.stderr?.on("data", bytes => { diagnostic = (diagnostic + String(bytes)).slice(-4000); });
    let ready = false;
    for (let i = 0; i < 150; i++) {
      if (child.exitCode !== null) throw new Error(`Crash worker exited before native tool dispatch: ${diagnostic}`);
      try { ready = (await stat(path.join(home, "crash-ready"))).isFile(); } catch {}
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    expect(ready).toBe(true);
    const exited = new Promise(resolve => child!.once("exit", resolve)); child.kill("SIGKILL"); await exited;
    repo = new StudioRepository(path.join(home, "db.sqlite"));
    const { conversation, message } = repo.get<{ conversation: Conversation; message: UserMessage }>("crash_input", "original")!.data;
    const adapter = new RecoveryAdapter(), options = { home, repository: repo, adapter, provider: "fixture", model: "fixture", skillRoots: [] };
    runtime = await StudioRuntime.create(options);
    // Simulate lease expiry in this isolated Home only; a live owner must block.
    await expect(runtime.get(conversation)).rejects.toThrow("另一个执行宿主");
    repo.db.prepare("UPDATE studio_leases SET expires_at=0").run();
    await runtime.inspect(conversation); expect(adapter.requests).toHaveLength(0);
    await runtime.prompt(conversation, "", message); await (await runtime.get(conversation)).agent.whenIdle();
    await runtime.prompt(conversation, "", message); await (await runtime.get(conversation)).agent.whenIdle();
    expect(adapter.requests).toHaveLength(1);
    const events = (await runtime.get(conversation)).agent.session.snapshotEvents();
    expect(events.filter(event => event.type === "user/message" && event.data.id === message.id)).toHaveLength(1);
    expect(events.some(event => event.type === "turn/end" && event.data.reason.kind === "interrupted")).toBe(true);
    expect(events.some(event => event.type === "tool/result" && event.data.error?.code === "TOOL_OUTCOME_UNKNOWN")).toBe(true);
    expect([...repo.scan("session_recovery")]).toHaveLength(1);
    expect(JSON.stringify(adapter.requests[0].messages)).toContain("结果未知");
    expect(await readFile(path.join(home, "submission-count"), "utf8")).toBe("submitted\n");
    await runtime.close(); runtime = await StudioRuntime.create(options);
    await runtime.prompt(repo.conversation("project", "original"), "", message); await (await runtime.get(conversation)).agent.whenIdle();
    expect(adapter.requests).toHaveLength(1); expect((await runtime.inspect(conversation)).sessionId).toBe(conversation.sessionId);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { const exited = new Promise(resolve => child!.once("exit", resolve)); child.kill("SIGKILL"); await exited; }
    await runtime?.close(); repo?.close();
    const resolved = path.resolve(home); if (path.dirname(resolved).toLowerCase() !== path.resolve(tmpdir()).toLowerCase() || !path.basename(resolved).startsWith("draft-crash-")) throw new Error("Unsafe fixture cleanup");
    await rm(resolved, { recursive: true, force: true });
  }
}, 30000);

test("Node host releases its native MCP transport and exits without force termination", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-shutdown-node-"));
  const child = spawn("node", ["--import", "tsx", "tests/fixtures/studio-shutdown-worker.ts", home], { cwd: process.cwd(), env: { ...process.env, DRAFT_STUDIO_HOME: home }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "", timedOut = "", ready = false;
  // Loading the real graph WASM is startup work, not shutdown. Give startup
  // its own deadline; keep a separate bounded disposal assertion after idle.
  let timer = setTimeout(() => { timedOut = "startup"; child.kill("SIGKILL"); }, 45000);
  child.stdout?.on("data", value => {
    output += String(value);
    if (!ready && /(?:^|\n)idle\r?\n/.test(output)) {
      ready = true; clearTimeout(timer);
      timer = setTimeout(() => { timedOut = "shutdown"; child.kill("SIGKILL"); }, 15000);
    }
  }); child.stderr?.on("data", value => { output += String(value); });
  const exit = new Promise<number | null>(resolve => child.once("exit", resolve));
  try { const code = await exit; if (timedOut) throw new Error(`Node ${timedOut} timed out: ${output}`); expect(ready).toBe(true); expect(code).toBe(0); expect(output).toContain("host-closed"); expect(output).toContain("closed"); }
  finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exit; } await rm(home, { recursive: true, force: true }); }
}, 65000);
