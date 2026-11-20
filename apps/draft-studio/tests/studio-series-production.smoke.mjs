import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";

const home = await mkdtemp(path.join(tmpdir(), "draft-series-production-"));
let child;
let debuggerUrl;
async function stop() {
  if (!child || child.exitCode !== null) return;
  if (debuggerUrl) {
    const ws = new WebSocket(debuggerUrl);
    try {
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
      const response = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Isolated host shutdown timed out")), 20000);
        ws.onmessage = event => { const value = JSON.parse(event.data); if (value.id === 1) { clearTimeout(timer); resolve(value); } };
      });
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "(async()=>{const s=globalThis.__studioService;if(s)await s.close();return !s||s.shutdownPhase==='closed';})()", awaitPromise: true, returnByValue: true } }));
      const result = await response;
      assert.equal(result.result?.result?.value, true, "Temporary host must release its lease before restart");
    } finally { ws.close(); }
  }
  const exited = new Promise(resolve => child.once("exit", resolve));
  child.kill("SIGTERM"); await exited; child = undefined;
}
try {
  await mkdir(path.join(home, "config"));
  await writeFile(path.join(home, "config", "model-settings.json"), JSON.stringify(Object.fromEntries(["chat", "image", "embedding", "tts", "search", "inspection"].map(name => [name, { url: "http://127.0.0.1:1", model: "isolated-no-provider", apiKey: "" }]))));
  const socket = net.createServer(); await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  async function start() {
    debuggerUrl = undefined;
    child = spawn(process.execPath, ["--inspect=127.0.0.1:0", "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], { windowsHide: true, env: { ...process.env, DRAFT_STUDIO_DIST_DIR: process.env.DRAFT_STUDIO_DIST_DIR || ".next-series-20261117", DRAFT_STUDIO_HOME: home, WEKNORA_ENABLED: "false", PORT: String(port), NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", bytes => { output = (output + bytes).slice(-4000); debuggerUrl ??= output.match(/Debugger listening on (ws:\/\/[^\s]+)/)?.[1]; });
    for (let attempt = 0; attempt < 120; attempt++) {
      if (child.exitCode !== null) throw new Error(`Isolated server exited: ${output}`);
      try { if ((await fetch(origin + "/api/studio/session")).ok) return; } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error("Isolated production server did not become ready");
  }
  async function request(url, method = "GET", body) {
    const session = await (await fetch(origin + "/api/studio/session")).json();
    return fetch(origin + "/api/studio" + url, { method, headers: { "content-type": "application/json", origin, "x-draft-studio-token": session.token }, ...(body ? { body: JSON.stringify(body) } : {}) });
  }
  await start();
  const page = await fetch(origin + "/studio"); assert.equal(page.status, 200); assert.match(await page.text(), /系列内容/);
  assert.equal((await request("/series")).status, 200);
  const value = { title: "从零学习 Transformer", goal: "按章节帮助新手理解注意力机制", audience: "初学者", mode: "ongoing", references: "开放教材和原始论文", readerFeedback: "首次出现术语时用具体例子解释", outline: [], time: "09:00", timeZone: "Asia/Shanghai", enabled: false, generation: { channels: ["article"], outputs: ["title", "text", "cover_toutiao"], instruction: "每期一个具体例子" } };
  assert.equal((await request("/series/course", "PUT", { value, expectedRevision: 0 })).status, 200);
  assert.equal((await request("/series/course", "PUT", { value, expectedRevision: 0 })).status, 409);
  assert.equal((await request("/series/course", "PUT", { value: { ...value, timeZone: "Mars/Olympus" }, expectedRevision: 1 })).status, 422);
  const context = await (await request("/series/course/context")).json(); assert.equal(context.mode,"ongoing");
  assert.equal((await (await request("/series/course/episodes")).json()).total, 0);
  assert.equal((await request("/series/course/next", "POST", { idempotencyKey: "invalid-sequence", expectedSequence: 0 })).status, 422);
  await stop(); await start();
  const restored = await request("/series/course"); assert.equal(restored.status, 200);
  const saved = await restored.json(); assert.equal(saved.data.enabled, false); assert.equal(saved.data.currentIndex, 0);
  assert.deepEqual(saved.data.generation.outputs, value.generation.outputs);
  assert.equal(saved.data.references, value.references); assert.equal(saved.data.readerFeedback, value.readerFeedback);
  assert.equal((await (await request("/series")).json()).total, 1);
  console.log("Series production smoke passed: page, validation, persistence, restart and saved generation scope. No provider calls.");
} finally { await stop(); await rm(home, { recursive: true, force: true }); }
