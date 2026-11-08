import { test, expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StudioRepository } from '../lib/studio/repository';
import { StudioService } from '../lib/studio/service';
import { StudioRuntime } from '../lib/studio/runtime';
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { chatEvent } from '../lib/studio/chat-transport';
import { createConversationProjection } from '../lib/dsh-ui/projection.js';

const fixture = async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'draft-history-'));
  return { home, repo: new StudioRepository(path.join(home, 'db/workspace.sqlite')) };
};
test('latest 100 messages, older windows, native boundaries and live tail survive token noise without gaps', async () => {
  const { home, repo } = await fixture(), chat = repo.conversation('project', 'long'); let nativeSeq = 0;
  const add = (type: string, data: object, surface = false) => repo.append(chat.id, 'harness.event', { seq: ++nativeSeq, time: nativeSeq, type, data, ...(surface ? { surfaceOp: 'append' } : {}) });
  const model = createConversationProjection();
  try {
    repo.transaction(() => {
    for (let i = 1; i <= 151; i++) {
      add('turn/start', { turn: i }); add('step/start', { turn: i, step: 1 });
      add('user/message', { id: `u${i}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `Question ${i}` }] }, true);
      repo.append(chat.id, 'harness.stream', { frame: { type: 'start', attemptId: `a${i}`, turn: i, step: 1 } });
      for (let n = 0; n < 100; n++) repo.append(chat.id, 'harness.stream', { frame: { type: 'chunk', attemptId: `a${i}`, index: n, chunk: { type: 'text-delta', index: 0, text: 'noise' } } });
      add('assistant/message', { turn: i, step: 1, message: { id: `a${i}`, role: 'assistant', source: { kind: 'model', provider: 'test', model: 'test' }, content: [{ type: 'text', text: `Answer ${i}` }] } }, true);
      add('step/end', { turn: i, step: 1, reason: { kind: 'completed' } }); add('turn/end', { turn: i, reason: { kind: 'completed' } });
    }
    });
    add('turn/start', { turn: 152 }); add('step/start', { turn: 152, step: 1 });
    repo.append(chat.id, 'harness.stream', { frame: { type: 'start', attemptId: 'live', turn: 152, step: 1 } });
    repo.append(chat.id, 'harness.stream', { frame: { type: 'chunk', attemptId: 'live', index: 0, chunk: { type: 'text-delta', index: 0, text: 'Current response' } } });
    const messageRows = (events: any[]) => events.filter(row => row.kind === 'harness.event' && ['user/message', 'assistant/message'].includes(row.data.type));
    let page = repo.history(chat.id), events = [...page.events];
    expect(messageRows(events)).toHaveLength(100); expect(page.hasMore).toBe(true);
    expect(events.filter(row => row.kind === 'harness.stream')).toHaveLength(2);
    expect(events.length).toBeLessThan(450);
    expect((messageRows(events)[0].data as any).data.id).toBe('u102');
    model.update(events.map(row => chatEvent(row, repo)));
    const snap = model.source.getSnapshot();
    expect(snap.order.map((key: string) => snap.nodes.get(key)).some((node: any) => node.kind === 'assistant-step' && node.data.blocks.some((block: any) => block.text === 'Current response'))).toBe(true);
    const tail = page.cursor;
    while (page.hasMore) { page = repo.history(chat.id, page.before); events = [...new Map([...page.events, ...events].map(row => [row.id, row])).values()].sort((a,b) => a.seq-b.seq); }
    expect(messageRows(events)).toHaveLength(302);
    model.update(events.map(row => chatEvent(row, repo)));
    expect(repo.events(chat.id, tail)).toHaveLength(0);
    const delta = add('assistant/message', { turn: 152, step: 1, message: { id: 'done', role: 'assistant', content: [{ type: 'text', text: 'Done' }] } }, true);
    expect(repo.events(chat.id, tail).map(row => row.id)).toEqual([delta.id]);
  } finally { await model.dispose(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 30000);

test('read-only status never initializes or resumes an unloaded session; stale running event cannot show Stop', async () => {
  const { home, repo } = await fixture(), service = new StudioService(home, repo);
  try {
    const chat = repo.conversation('project', 'idle');
    repo.append(chat.id, 'harness.status', { status: 'running' });
    service.getRuntime = async () => { throw new Error('A read tried to initialize execution'); };
    const before = repo.cursor(chat.id);
    for (let n = 0; n < 3; n++) {
      expect((await service.conversationView(chat)).execution.active).toBe(false);
      expect((await service.conversationContext(chat)).pressure).toEqual({});
    }
    expect(repo.cursor(chat.id)).toBe(before); expect(repo.conversation('project', 'idle').state).toBe('new');
    repo.put('job', 'work', { kind: 'image_generate', ownerType: 'project', ownerId: chat.ownerId, conversationId:chat.id, state: 'running' }, 0);
    expect((await service.conversationView(chat)).execution.active).toBe(true);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

class Adapter extends LlmAdapter {
  calls = 0;
  async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls++;
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Saved response' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}
test('live reads preserve exact session and model request count; released sessions stay unloaded', async () => {
  const { home, repo } = await fixture(), adapter = new Adapter();
  const runtime = await StudioRuntime.create({ home, repository: repo, adapter, provider: 'test', model: 'test', skillRoots: [] });
  try {
    const chat = repo.conversation('project', 'one');
    expect(await runtime.inspectLoaded(chat)).toBeUndefined();
    expect(adapter.calls).toBe(0);
    await runtime.prompt(chat, 'Write'); await (await runtime.get(chat)).agent.whenIdle();
    expect(adapter.calls).toBe(1); const cursor = repo.cursor(chat.id);
    for (let n=0; n<3; n++) { expect((await runtime.inspectLoaded(chat))?.sessionId).toBe(chat.sessionId); await runtime.contextLoaded(chat); }
    expect(adapter.calls).toBe(1); expect(repo.cursor(chat.id)).toBe(cursor);
    await runtime.release(chat); const released = repo.cursor(chat.id);
    expect(await runtime.inspectLoaded(chat)).toBeUndefined(); expect(await runtime.contextLoaded(chat)).toBeUndefined();
    expect(repo.cursor(chat.id)).toBe(released); expect(adapter.calls).toBe(1);
  } finally { await runtime.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 20000);
