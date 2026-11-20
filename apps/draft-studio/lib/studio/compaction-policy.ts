import type { BasicCompactionConfig } from '@deepseek-ai/dsh-compaction-basic';
import type { Agent } from '@deepseek-ai/dsh-agent';

export const automaticCompactionRatio = 0.85;
export const studioCompactionConfig: BasicCompactionConfig = {
  auto: true, thresholdRatio: automaticCompactionRatio,
  headroomTokens: 8192, maxTokens: 4096, retainTokens: 12000, compactionRetries: 0,
};

/** A failed summary needs backoff, not eight more potentially oversized requests.
 * Successful replacement is already shrink-validated by the native engine. */
export function compactionRetryReady(agent: Agent, now = Date.now()) {
  const events = agent.session.snapshotEvents();
  const start = events.findLast(event => event.type === 'compaction/start');
  if (!start) return true;
  const end = events.findLast(event => event.type === 'compaction/end' && event.data.compactionId === start.data.compactionId);
  return Boolean(end?.type === 'compaction/end' && (!end.data.error || now - end.time >= 120_000));
}

/** Maintenance must not recursively summarize its own checkpoint on every idle
 * notification. Only new model-visible work makes another success useful. */
export function hasWorkSinceCompaction(agent: Agent) {
  const events = agent.session.snapshotEvents();
  const end = events.findLast(event => event.type === 'compaction/end');
  return !end || events.some(event => event.seq > end.seq &&
    ['user/message', 'assistant/message', 'tool/result'].includes(event.type));
}
