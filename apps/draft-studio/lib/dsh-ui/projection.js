// This module is an application transport adapter. Projection and grouping belong to DSH.
import { inspectSystemPrompt } from './vendor/packages/client/ui-conversation/src/client/contract/system-prompt.js';
import { inspectRequestPrompt } from './vendor/packages/client/ui-conversation/src/client/contract/request-inspection.js';
import { Context } from '@deepseek-ai/cordis';
import { ConversationNodeAssembler } from './vendor/packages/client/ui-conversation/src/client/conversation/assembler.js';
import { ConversationEventRegistry } from './vendor/packages/client/ui-conversation/src/client/conversation/event-registry.js';
import { ConversationViewRegistry } from './vendor/packages/client/ui-conversation/src/client/conversation/view-registry.js';
import { ConversationGroupRegistry } from './vendor/packages/client/ui-conversation/src/client/conversation/group-registry.js';
import { registerConversationNodes } from './vendor/packages/client/ui-chat/src/client/conversation-nodes/register.js';
import { createChatStore } from './vendor/packages/client/ui-chat/src/client/stores.js';
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import { registerTodoHistory } from './vendor/packages/client/ui-tool/src/client/tool/models/todo-history.js';

/** Durable application acceptance -> native local echo. Identity, never prose, settles it. */
export function pendingSubmissions(records) {
  const admitted = new Set(records.filter(record => record.kind === 'harness.event' && record.data.type === 'user/message').map(record => record.data.data.id));
  for (const record of records) if (record.kind === 'input.cancelled') admitted.add(record.data.messageId);
  return records.filter(record => record.kind === 'input.accepted' && record.data.source === 'user' && !admitted.has(record.data.messageId)).map(record => ({
    requestId: record.data.messageId, placement: 'transcript', time: Date.parse(record.createdAt) || 0, text: record.data.text, attachments: [],
  }));
}

export function createConversationProjection() {
  const ctx = new Context(), events = new ConversationEventRegistry(ctx), views = new ConversationViewRegistry(ctx), groups = new ConversationGroupRegistry(ctx, views);
  // Only the definition registry is mounted; no workspace/CLI/filesystem services.
  const owner = { uiConversation: { events, views, groups, inspectSystemPrompt, inspectRequestPrompt } };
  registerConversationNodes(owner);
  registerTodoHistory(owner);
  const assembler = new ConversationNodeAssembler(events, views, groups);
  assembler.activateTarget('chat');
  assembler.activateTarget('tool-todo-history');
  const source = createSnapshotStore(assembler.get('chat'));
  const conversation = createSnapshotStore({ views: assembler });
  const store = createChatStore().create();
  const transientEntries = new WeakMap();
  const displayEvents = new WeakMap();
  function displayEvent(event) {
    if (!['tool/call', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch'].includes(event.type) || !event.data.name?.startsWith('mcp__draft_studio__')) return event;
    let display = displayEvents.get(event);
    if (!display) {
      // Namespacing is a transport concern: native activity grouping recognizes
      // web_search etc. This view-only copy never changes persisted/wire events.
      display = { ...event, data: { ...event.data, name: event.data.name.slice('mcp__draft_studio__'.length) } };
      displayEvents.set(event, display);
    }
    return display;
  }
  let previous = [];
  function update(records) {
    const entries = [], attempts = new Map(), committed = new Set();
    for (const record of records) {
      if (record.kind === 'harness.event' && record.data.type === 'assistant/message') committed.add(`${record.data.data.turn}:${record.data.data.step}`);
    }
    let lastSeq = -1, gap = 0;
    for (const record of records) {
      if (record.kind === 'harness.event') {
        lastSeq = record.data.seq; gap = 0;
        entries.push({ type: 'event', event: displayEvent(record.data) });
      } else if (record.kind === 'harness.stream') {
        const frame = record.data.frame;
        if (frame.type === 'start') attempts.set(frame.attemptId, { turn: frame.turn, step: frame.step, seen: new Set() });
        const attempt = attempts.get(frame.attemptId);
        if (!attempt || frame.type !== 'chunk' || !frame.chunk || committed.has(`${attempt.turn}:${attempt.step}`) || attempt.seen.has(frame.index)) continue;
        attempt.seen.add(frame.index); gap++;
        const seq = lastSeq + 1 - 1/(gap+1);
        let entry = transientEntries.get(record);
        if (!entry || entry.event.seq !== seq) {
          entry = { type: 'transient', event: { type: 'assistant/live-chunk', seq, time: Date.parse(record.createdAt) || 0, data: { attemptId: frame.attemptId, turn: attempt.turn, step: attempt.step, chunk: frame.chunk } } };
          transientEntries.set(record, entry);
        }
        entries.push(entry);
      }
    }
    // Keep native node identities on append; settlements retire their transient window atomically.
    const appendOnly = entries.length >= previous.length && previous.every((entry, index) => entry.event === entries[index].event);
    if (appendOnly) for (const entry of entries.slice(previous.length)) assembler.append(entry);
    else assembler.replaceWindow(entries, false);
    assembler.flush(); previous = entries;
    source.set(assembler.get('chat')); conversation.set({ views: assembler });
  }
  return { ctx, assembler, source, conversation, store, update, dispose: () => ctx.fiber.dispose() };
}
