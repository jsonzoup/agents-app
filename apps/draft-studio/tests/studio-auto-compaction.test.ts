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
import { compactionRetryReady, hasWorkSinceCompaction, studioCompactionConfig } from '../lib/studio/compaction-policy';

class Adapter extends LlmAdapter {
  requests: GenerateOptions[] = [];
  truncated = false;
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
    yield { type: 'block-end', index: 0, block: { type: 'text', text: summary ? '目标：继续当前研究。证据已保存；远端任务状态未知，不重提。' : '已记录。' } };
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

test('85% default compacts the final idle boundary, preserves history and does not reset a finished work budget', () => fixture(async (runtime, repo, adapter) => {
  assert.equal(studioCompactionConfig.thresholdRatio, 0.85);
  const chat = repo.conversation('project', 'p'), budget = new StudioExecutionBudget(repo);
  budget.start(chat); const startedAt = budget.status(chat)!.startedAt;
  adapter.finishMain = () => budget.settle(chat, 'finished');
  await runtime.prompt(chat, 'Evidence '.repeat(12500));
  const { agent } = await runtime.get(chat); await agent.whenIdle(); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 1, JSON.stringify({context:await runtime.contextStatus(chat),status:agent.status,events:repo.events(chat.id,0,100).filter(e=>e.kind==='context.maintenance'||e.kind==='harness.status')}));
  assert.equal(adapter.requests.filter(r => r.purpose !== 'compaction').length, 1);
  const events = agent.session.snapshotEvents();
  const start = events.find(e => e.type === 'compaction/start');
  assert.ok(start && start.type === 'compaction/start'); assert.equal(start.data.turn, null);
  assert.ok(events.some(e => e.type === 'compaction/summary'));
  assert.ok(events.some(e => e.type === 'user/message' && JSON.stringify(e.data).includes('Evidence Evidence')));
  assert.ok((await runtime.contextStatus(chat)).pressure.projectedTokens! < 32000 * 0.85);
  assert.equal(budget.status(chat)!.startedAt, startedAt); assert.equal(budget.status(chat)!.status, 'settled');
  assert.equal(budget.status(chat)!.reason, 'finished');
  // Repeated idle checks cannot recursively summarize the same checkpoint.
  (runtime as any).scheduleIdleCompaction(chat, agent); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 1);
}));

test('a final response below 85% is left alone', () => fixture(async (runtime, repo, adapter) => {
  const chat = repo.conversation('project', 'p');
  await runtime.prompt(chat, 'Evidence '.repeat(11000)); await (await runtime.get(chat)).agent.whenIdle(); await maintenance(runtime, chat.id);
  const pressure = (await runtime.contextStatus(chat)).pressure;
  assert.ok(pressure.projectedTokens! < 32000 * 0.85);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 0);
}));

test('new pressure is compacted immediately after a successful checkpoint, without waiting three steps', () => fixture(async (runtime, repo, adapter) => {
  const chat = repo.conversation('project', 'p');
  for (let i = 0; i < 2; i++) {
    await runtime.prompt(chat, 'Evidence '.repeat(12500)); await (await runtime.get(chat)).agent.whenIdle(); await maintenance(runtime, chat.id);
  }
  assert.ok(adapter.requests.filter(r => r.purpose === 'compaction').length >= 2);
}));

test('failed idle summaries back off, with no eight-step requirement and no recursive retry', () => fixture(async (runtime, repo, adapter) => {
  adapter.truncated = true;
  const chat = repo.conversation('project', 'p');
  await runtime.prompt(chat, 'Evidence '.repeat(12500)); const { agent } = await runtime.get(chat);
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

test('concurrent idle notifications share one compaction and show its live state', () => fixture(async (runtime, repo, adapter) => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const ready = new Promise<void>(resolve => { release = resolve; });
  adapter.beforeSummary = () => { entered(); return ready; };
  const chat = repo.conversation('project', 'p');
  try {
    await runtime.prompt(chat, 'Evidence '.repeat(12500)); await started;
    const { agent } = await runtime.get(chat);
    for (let i = 0; i < 5; i++) (runtime as any).scheduleIdleCompaction(chat, agent);
    assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 1);
    assert.equal((await runtime.contextStatus(chat)).compacting, true);
  } finally { release(); await maintenance(runtime, chat.id); }
  assert.equal((await runtime.contextStatus(chat)).compacting, false);
}));

test('explicitly disabled automatic compaction stays disabled at the idle boundary', () => fixture(async (runtime, repo, adapter) => {
  const chat = repo.conversation('project', 'p');
  await runtime.prompt(chat, 'Evidence '.repeat(12500)); await (await runtime.get(chat)).agent.whenIdle(); await maintenance(runtime, chat.id);
  assert.equal(adapter.requests.filter(r => r.purpose === 'compaction').length, 0);
}, false));
