import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { StudioRepository } from '../lib/studio/repository';
import { StudioRuntime } from '../lib/studio/runtime';
import { StudioExecutionBudget } from '../lib/studio/execution-budget';
import { compactionRetryReady, compactionThreshold, hasWorkSinceCompaction, studioCompactionConfig } from '../lib/studio/compaction-policy';

class Adapter extends LlmAdapter {
  requests: GenerateOptions[] = [];
  truncated = false;
  mainAnswer = '已记录。';
  finishMain?: () => void;
  beforeSummary?: () => Promise<void>;
  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: model, context: { contextWindow: 32000 }, defaultMaxTokens: 1000 };
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options);
    const summary = options.purpose === 'compaction';
    if (summary) await this.beforeSummary?.();
    const input = Math.ceil(options.messages.reduce((n, m) => n + m.content.reduce((a, b) => a + ('text' in b ? b.text.length : 0), 0), 0) / 4) + 20;
    yield { type: 'usage', usage: { inputTokens: input, outputTokens: 20 } };
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: summary ? '目标：继续当前研究。证据已保存；远端任务状态未知，不重提。' : this.mainAnswer } };
    if (!summary) this.finishMain?.();
    yield { type: 'finish', reason: { kind: summary && this.truncated ? 'max-tokens' : 'stop' } };
  }
}
async function fixture(run: (runtime: StudioRuntime, repo: StudioRepository, adapter: Adapter) => Promise<void>, auto = true) {
  const home = await mkdtemp(path.join(tmpdir(), 'studio-auto-compact-'));
  const repo = new StudioRepository(path.join(home, 'db.sqlite')), adapter = new Adapter();
  const runtime = await StudioRuntime.create({ home, repository: repo, adapter, provider: 'test', model: 'test', skillRoots: [],
    compaction: { auto, headroomTokens: 1000, maxTokens: 1000, retainTokens: 1000 } });
  try { await run(runtime, repo, adapter); }
  finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}
async function maintenance(runtime: StudioRuntime, chatId: string) {
  // Wait for the actual maintenance promise, including the idle microtask that
  // starts it; whenIdle alone may resolve just before maintenance admission.
  await new Promise(resolve => setTimeout(resolve, 10));
  await (runtime as any).idleCompactions.get(chatId);
}

test('90% default compacts the final idle boundary, preserves history and does not reset a finished work budget', () => fixture(async (runtime, repo, adapter) => {
  assert.equal(studioCompactionConfig.thresholdRatio, 0.9);
  assert.equal(compactionThreshold(512_000, 32_768, studioCompactionConfig), 460_800);
  const chat = repo.conversation('project', 'p'), budget = new StudioExecutionBudget(repo);
  budget.start(chat); const startedAt = budget.status(chat)!.startedAt;
  adapter.finishMain = () => budget.settle(chat, 'finished');
  await runtime.prompt(chat, 'Evidence '.repeat(12900));
  const { agent } = await runtime.get(chat); await agent.whenIdle(); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 1, JSON.stringify({context:await runtime.contextStatus(chat),status:agent.status,events:repo.events(chat.id,0,100).filter(e=>e.kind==='context.maintenance'||e.kind==='harness.status')}));
  assert.equal(adapter.requests.filter(r => r.purpose !== 'compaction').length, 1, JSON.stringify(agent.session.snapshotEvents().findLast(e => e.type === 'turn/end')?.data));
  const events = agent.session.snapshotEvents();
  const start = events.find(e => e.type === 'compaction/start');
  assert.ok(start && start.type === 'compaction/start'); assert.equal(start.data.turn, null);
  assert.ok(events.some(e => e.type === 'compaction/summary'));
  assert.ok(events.some(e => e.type === 'user/message' && JSON.stringify(e.data).includes('Evidence Evidence')));
  assert.ok((await runtime.contextStatus(chat)).pressure.projectedTokens! < 32000 * 0.9);
  assert.equal(budget.status(chat)!.startedAt, startedAt); assert.equal(budget.status(chat)!.status, 'settled');
  assert.equal(budget.status(chat)!.reason, 'finished');
  // Repeated idle checks cannot recursively summarize the same checkpoint.
  (runtime as any).scheduleIdleCompaction(chat, agent); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 1);
}));

test('a final response below 90% is left alone when there is enough output space', () => fixture(async (runtime, repo, adapter) => {
  const chat = repo.conversation('project', 'p');
  await runtime.prompt(chat, 'Evidence '.repeat(11000)); await (await runtime.get(chat)).agent.whenIdle(); await maintenance(runtime, chat.id);
  const pressure = (await runtime.contextStatus(chat)).pressure;
  assert.ok(pressure.projectedTokens! < 32000 * 0.9);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 0);
}));

test('DSH starts automatic pressure compaction before the next step admits user input', () => fixture(async (runtime, repo, adapter) => {
  // Reviewer sessions use DSH's live pressure check without idle maintenance.
  const chat = repo.conversation('project', 'review:pressure-test');
  adapter.mainAnswer = 'Explanation. '.repeat(3400);
  await runtime.prompt(chat, 'Evidence '.repeat(8500));
  const { agent } = await runtime.get(chat); await agent.whenIdle(); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.length, 1);
  assert.ok((await runtime.contextStatus(chat)).pressure.projectedTokens! >= 32000 * 0.9);

  adapter.mainAnswer = '已继续。';
  const input = 'Keep these new requirements verbatim.';
  await runtime.prompt(chat, input); await agent.whenIdle();
  const events = agent.session.snapshotEvents();
  const start = events.find(e => e.type === 'compaction/start');
  const step = events.find(e => e.type === 'step/start' && e.data.turn === 2);
  assert.ok(start && step && start.seq < step.seq);
  assert.deepEqual(adapter.requests.map(r => r.purpose ?? 'main'), ['main', 'compaction', 'main']);
  assert.ok(JSON.stringify(adapter.requests[2].messages).includes(input));
}));

test('new input that crosses the window triggers compaction before dispatch and survives the rebuilt request verbatim', () => fixture(async (runtime, repo, adapter) => {
  const chat = repo.conversation('project', 'p');
  const old = 'Earlier evidence. '.repeat(4400), input = 'Newest requirements. '.repeat(2800);
  await runtime.prompt(chat, old);
  const { agent } = await runtime.get(chat); await agent.whenIdle(); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.length, 1, JSON.stringify(agent.session.snapshotEvents().findLast(e => e.type === 'turn/end')?.data));

  await runtime.prompt(chat, input); await agent.whenIdle(); await maintenance(runtime, chat.id);
  assert.deepEqual(adapter.requests.map(r => r.purpose ?? 'main'), ['main', 'compaction', 'main']);
  const prompt = JSON.stringify(adapter.requests[2].messages);
  assert.ok(prompt.includes(input));
  assert.ok(!prompt.includes(old));
  assert.ok(agent.session.snapshotEvents().some(event => event.type === 'user/message' && JSON.stringify(event.data).includes(old)));
}));

test('a single input too large for the window stops before the adapter is called', () => fixture(async (runtime, repo, adapter) => {
  const chat = repo.conversation('project', 'p');
  await runtime.prompt(chat, 'Evidence '.repeat(15000));
  const { agent } = await runtime.get(chat); await agent.whenIdle(); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.length, 0);
  const end = agent.session.snapshotEvents().findLast(e => e.type === 'turn/end');
  assert.ok(end?.data.reason.kind === 'error');
  assert.equal(end.data.reason.error.code, 'STUDIO_CONTEXT_TOO_LARGE', end.data.reason.error.message);
}));

test('new pressure is compacted immediately after a successful checkpoint, without waiting three steps', () => fixture(async (runtime, repo, adapter) => {
  const chat = repo.conversation('project', 'p');
  for (let i = 0; i < 2; i++) {
    await runtime.prompt(chat, 'Evidence '.repeat(12500)); await (await runtime.get(chat)).agent.whenIdle(); await maintenance(runtime, chat.id);
  }
  assert.ok(adapter.requests.filter(r => r.purpose === 'compaction').length >= 2,
    JSON.stringify({ context: await runtime.contextStatus(chat),
      events: (await runtime.get(chat)).agent.session.snapshotEvents().filter(e => e.type === 'compaction/end' || e.type === 'turn/end').map(e => e.data) }));
}));

test('failed idle summaries back off, with no eight-step requirement and no recursive retry', () => fixture(async (runtime, repo, adapter) => {
  adapter.truncated = true;
  const chat = repo.conversation('project', 'p');
  await runtime.prompt(chat, 'Evidence '.repeat(12900)); const { agent } = await runtime.get(chat);
  await agent.whenIdle(); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 1);
  assert.equal(compactionRetryReady(agent), false);
  const end = agent.session.snapshotEvents().findLast(e => e.type === 'compaction/end')!;
  assert.equal(compactionRetryReady(agent, end.time + 120001), true);
  assert.equal(hasWorkSinceCompaction(agent), false);
  (runtime as any).scheduleIdleCompaction(chat, agent); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 1);
}));

test('the durable cooldown clears after success even with zero subsequent steps', () => {
  const agent = { session: { snapshotEvents: () => [
    { type: 'compaction/start', seq: 1, time: 100, data: { compactionId: 'c' } },
    { type: 'compaction/end', seq: 2, time: 101, data: { compactionId: 'c' } },
  ] } } as unknown as Agent;
  assert.equal(compactionRetryReady(agent, 102), true);
});

test('a restored DSH session can compact again after an unmatched marker from its previous lifecycle', () => {
  const events = [{ type: 'compaction/start', seq: 1, time: 100, data: { compactionId: 'c' } }];
  const agent = { session: { snapshotEvents: () => events } } as unknown as Agent;
  assert.equal(compactionRetryReady(agent), false);
  events.push({ type: 'session/end-seed', seq: 2, time: 101, data: { compactionId: '' } });
  assert.equal(compactionRetryReady(agent), true);
});

test('concurrent idle notifications share one compaction and show its live state', () => fixture(async (runtime, repo, adapter) => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const ready = new Promise<void>(resolve => { release = resolve; });
  adapter.beforeSummary = () => { entered(); return ready; };
  const chat = repo.conversation('project', 'p');
  try {
    await runtime.prompt(chat, 'Evidence '.repeat(12900)); await started;
    const { agent } = await runtime.get(chat);
    for (let i = 0; i < 5; i++) (runtime as any).scheduleIdleCompaction(chat, agent);
    assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 1);
    assert.equal((await runtime.contextStatus(chat)).compacting, true);
  } finally { release(); await maintenance(runtime, chat.id); }
  assert.equal((await runtime.contextStatus(chat)).compacting, false);
}));

test('explicitly disabled automatic compaction stays disabled at the idle boundary', () => fixture(async (runtime, repo, adapter) => {
  const chat = repo.conversation('project', 'p');
  await runtime.prompt(chat, 'Evidence '.repeat(12900)); await (await runtime.get(chat)).agent.whenIdle(); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 0);
}, false));
