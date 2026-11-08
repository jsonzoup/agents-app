import type { EventEntry, StudioRepository } from "./repository";
import { eventMessage, type NativeEvent } from "./transcript";
import { publicRequest, publicGoalValue } from "./task-prompt";

const internalTools = new Set(["skill", "skill_resource_read"]);
const toolName = (name: unknown) => String(name ?? "").replace(/^mcp__draft_studio__/, "");
/** Keep the durable cursor, never ship prompt/skill/replay payloads to Chat.
 * Raw records remain authoritative for native recovery and quality checks. */
export function chatEvent(event: EventEntry, repo?: StudioRepository): EventEntry {
  const hidden = () => ({ ...event, kind: "chat.cursor", data: {} });
  if (event.kind === "input.accepted") {
    const data = event.data as { text: string; messageId: string; source?: string };
    return data.source && data.source !== "user" || internalInput(repo, event.conversationId, data.messageId) ? hidden() : { ...event, data: { text: publicRequest(repo, event.conversationId, data.messageId, data.text), messageId: data.messageId, source: "user" } };
  }
  if (event.kind === "input.cancelled") return { ...event, data: { messageId: (event.data as { messageId?: string }).messageId } };
  if (event.kind === "harness.status" || event.kind === "input.error") return event;
  if (event.kind === "harness.stream") {
    const { frame } = event.data as { frame?: Record<string, unknown> };
    if (!frame) return hidden();
    const identity = { type: frame.type, attemptId: frame.attemptId, index: frame.index, turn: frame.turn, step: frame.step };
    if (frame.type !== "chunk") return { ...event, data: { frame: identity } };
    const chunk = frame.chunk as { type: string; block?: { type: string; text?: string }; [key: string]: unknown };
    if (!["text-delta", "reasoning-delta", "block-start", "block-end"].includes(chunk.type)) return hidden();
    if (chunk.type === "block-end" && !["text", "reasoning"].includes(chunk.block?.type ?? "")) return hidden();
    if (chunk.type === "block-start" && !["text", "reasoning"].includes(String(chunk.blockType))) return hidden();
    const safeChunk = { type: chunk.type, index: chunk.index, ...(chunk.type === "block-start" ? { blockType: chunk.blockType } : {}), ...(typeof chunk.text === "string" ? { text: chunk.text } : {}), ...(chunk.type === "block-end" ? { block: { type: chunk.block?.type, text: chunk.block?.text } } : {}) };
    return { ...event, data: { frame: { ...identity, chunk: safeChunk } } };
  }
  if (event.kind !== "harness.event") return hidden();
  const native = event.data as NativeEvent, data = native.data;
  const withData = (value: unknown) => ({ ...event, data: { seq: native.seq, type: native.type, time: (native as NativeEvent & { time?: number }).time ?? Date.parse(event.createdAt), ...((native as NativeEvent & { surfaceOp?: unknown }).surfaceOp === undefined ? {} : { surfaceOp: (native as NativeEvent & { surfaceOp?: unknown }).surfaceOp }), data: value } });
  if (native.type === "user/message" && (data.source as { kind?: string })?.kind === "compact-checkpoint") {
    const source = data.source as { compactionId?: string; sourceCommandId?: string };
    return withData({ id: data.id, role: "user", source: { kind: "compact-checkpoint", compactionId: source.compactionId, ...(source.sourceCommandId === undefined ? {} : { sourceCommandId: source.sourceCommandId }) }, content: [] });
  }
  if (native.type === "user/message" || native.type === "assistant/message") {
    const message = eventMessage(native);
    if (!message || native.type === "user/message" && internalInput(repo, event.conversationId, message.id)) return hidden();
    const originalText = message.content.filter(block => block.type === "text").map(block => block.text ?? "").join("\n");
    const request = message.role === "user" ? publicRequest(repo, event.conversationId, message.id, originalText) : originalText;
    const content = message.content.filter(block => ["text", "reasoning", "image", "file"].includes(block.type));
    const safe = { id: message.id, role: message.role, content: request === originalText ? content : [{ type: "text", text: request }, ...content.filter(block => block.type !== "text")], source: message.role === "user" ? { kind: "user" } : { kind: "model", provider: (message.source as { provider?: string })?.provider ?? "", model: (message.source as { model?: string })?.model ?? "" } };
    return withData(native.type === "user/message" ? safe : { turn: data.turn, step: data.step, message: safe, stream: [], interrupted: data.interrupted });
  }
  if (native.type === "tool/result") {
    const message = data.message as { toolCallId: string; isError?: boolean; content?: unknown[] };
    const row = repo?.db.prepare("SELECT json_extract(data,'$.data.name') name FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type') IN ('tool/call','tool/ptc-dispatch-start') AND (json_extract(data,'$.data.callId')=? OR json_extract(data,'$.data.subCallId')=?) ORDER BY seq DESC LIMIT 1").get(event.conversationId, message.toolCallId, message.toolCallId) as { name: string } | undefined;
    return withData({ turn: data.turn, step: data.step, ...(data.error ? { error: { code: (data.error as { code?: string }).code } } : {}), message: { toolCallId: message.toolCallId, source: { kind: "tool", callId: message.toolCallId }, isError: message.isError, content: internalTools.has(toolName(row?.name)) ? [{ type: "text", text: message.isError ? "技能加载失败。" : "技能已加载。" }] : ["create_goal", "get_goal", "update_goal"].includes(toolName(row?.name)) ? publicGoalValue(repo, event.conversationId, message.content) : message.content } });
  }
  if (native.type === "tool/ptc-dispatch") return withData({ ...data, ...(internalTools.has(toolName(data.name)) ? { content: [{ type: "text", text: data.isError ? "技能加载失败。" : "技能已加载。" }] } : ["create_goal", "get_goal", "update_goal"].includes(toolName(data.name)) ? { content: publicGoalValue(repo, event.conversationId, data.content) } : {}) });
  if (["turn/start", "turn/end", "step/start", "step/end", "tool/call", "tool/ptc-dispatch-start", "todo/write"].includes(native.type)) return withData(["create_goal", "get_goal", "update_goal"].includes(toolName(data.name)) ? publicGoalValue(repo, event.conversationId, data) : data);
  if (native.type === "llm/retry") return withData({ retryId: data.retryId, turn: data.turn, step: data.step, provider: data.provider, mode: data.mode, policyKey: data.policyKey, retry: data.retry, maxRetries: data.maxRetries, delayMs: data.delayMs, failure: { code: (data.failure as { code?: string })?.code, message: "模型请求暂时失败，正在重试。" } });
  if (native.type === "llm/retry-started") return withData({ retryId: data.retryId, turn: data.turn, step: data.step, retry: data.retry });
  if (native.type === "compaction/summary") return withData({ compactionId: data.compactionId, sourceCommandId: data.sourceCommandId, summary: [], shadowedSeqs: data.shadowedSeqs, shadowedTokenCount: data.shadowedTokenCount });
  if (native.type === "compaction/start" || native.type === "compaction/end") return withData({ compactionId: data.compactionId, sourceCommandId: data.sourceCommandId, status: native.type.endsWith("start") ? "running" : "completed" });
  return hidden();
}

/** Pre-refactor job/recovery prompts were incorrectly tagged as human input.
 * Hide only exact persisted IDs, never guess by matching prose. */
function internalInput(repo: StudioRepository | undefined, conversationId: string, messageId: string) {
  return Boolean(repo?.db.prepare("SELECT 1 FROM studio_records WHERE (kind='intent' AND json_extract(data,'$.conversation.id')=? AND json_extract(data,'$.message.id')=? AND json_extract(data,'$.source')='job' AND json_extract(data,'$.task') IS NULL) OR (kind='session_recovery' AND json_extract(data,'$.message.id')=?) LIMIT 1").get(conversationId, messageId, messageId));
}

/** Explicit public capability DTO. Session projection internals may contain
 * system-prompt snapshots; never serialize the entire projection registry. */
export function chatCapabilities(value: { sessionId: string; status: string; tools: unknown; skills: { name: string; description: string }[]; projections: { values: Record<string, unknown> }; kernel?: unknown }, repo?: StudioRepository, conversationId?: string) {
  const values = value.projections.values;
  return { sessionId: value.sessionId, status: value.status, kernel: value.kernel, tools: value.tools, skills: value.skills.map(skill => ({ name: skill.name, description: skill.description })), projections: { values: { userQuestions: values.userQuestions, contextPressure: values.contextPressure, goal: conversationId ? publicGoalValue(repo, conversationId, values.goal) : values.goal } } };
}
