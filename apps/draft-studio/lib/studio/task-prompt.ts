import type { StudioRepository, Conversation } from "./repository";
import { StudioError } from "./repository";

/** Server-authored instructions, never accepted from the public messages API. */
export type TaskPrompt = { kind: string; version: 1; instructions: string; context?: string };

export function bindTaskPrompt(repo: StudioRepository, conversation: Conversation, messageId: string, task?: TaskPrompt) {
  const id = `${conversation.id}:${messageId}`;
  const previous = repo.get<{ task: TaskPrompt | null }>("task_prompt", id);
  if (previous && task && JSON.stringify(previous.data.task) !== JSON.stringify(task)) throw new StudioError("TASK_PROMPT_CONFLICT", "同一消息的任务规范快照不一致，已停止投递。", 409);
  if (!previous) repo.put("task_prompt", id, { conversationId: conversation.id, messageId, task: task ?? null }, 0);
}

/** Select by native admitted input, not the latest HTTP request. Queued input
 * must not change the rules of a model step that has not consumed it yet. */
export function currentTaskPrompt(repo: StudioRepository, conversation: Conversation, messageIds: string[]): TaskPrompt | undefined {
  let followup = false;
  for (const messageId of messageIds.toReversed()) {
    const binding = repo.get<{ task: TaskPrompt | null }>("task_prompt", `${conversation.id}:${messageId}`);
    if (!binding) continue;
    if (!binding.data.task) {
      const internal = repo.db.prepare("SELECT 1 FROM studio_records WHERE kind='intent' AND json_extract(data,'$.conversation.id')=? AND json_extract(data,'$.message.id')=? AND json_extract(data,'$.source')='job' LIMIT 1").get(conversation.id,messageId);
      // A job receipt continues the admitted task. Only an ordinary human
      // message may replace its scope; automatic notices carry no new goal.
      if (!internal) followup = true;
      continue;
    }
    const task = binding.data.task;
    // Research/source conversations keep their scene when the human supplies
    // clues. A new ordinary project chat drops the preceding generation scope.
    return !followup || conversation.ownerType === "research" ? task : undefined;
  }
  return undefined;
}
export function taskInstructions(repo: StudioRepository, conversation: Conversation, messageIds: string[]) {
  return currentTaskPrompt(repo, conversation, messageIds)?.instructions ?? "";
}

/** Historical display only: match a registered application operation as well
 * as its exact template boundary. Never shorten arbitrary human messages. */
export function publicRequest(repo: StudioRepository | undefined, conversationId: string, messageId: string, text: string) {
  if (!repo) return text;
  const row = repo.db.prepare("SELECT id,data FROM studio_records WHERE kind='intent' AND json_extract(data,'$.conversation.id')=? AND json_extract(data,'$.message.id')=? LIMIT 1").get(conversationId, messageId) as { id: string; data: string } | undefined;
  if (!row) return text;
  const intent = JSON.parse(row.data) as { text: string; task?: TaskPrompt; conversation: Conversation };
  if (intent.task || intent.text !== text) return text;
  const owner = intent.conversation.ownerId;
  if (intent.conversation.ownerType === "project" && repo.get("project", owner)?.data.topicId && text === "请读取最新项目与交接证据，加载相关创作技能，按照当前渠道完成研究、创作、独立审校、自动修复和本地交付；video 渠道优先口播分镜，不强制其他渠道文章。") return "请根据当前选题和所选渠道完成创作。";
  const research = repo.get("research", owner);
  if (!research) return text;
  if (String(research.data.title).startsWith("知识条目补全：") && text.startsWith("为知识库研究并补全实体「") && text.includes("。先加载 draft-studio-research；")) return text.split("。先加载 draft-studio-research；")[0];
  if (repo.get("hotspot_run", owner) && text.startsWith("本轮是热点嗅探，不写文章，不生成选题简报。先调用hotspot_boards")) return "嗅探 AI 热点，筛选 Top 5，并收集每个热点最多 3 篇有用的公开原文。";
  if (text === `研究并探索这个问题：${research.data.title}。先加载研究技能；复用知识库，主动寻找反证，输出有价值的简报与证据包，通过门槛才提交选题。不要生成文章，不凑数量。`) return `研究并探索这个问题：${research.data.title}`;
  if (text.startsWith(`研究方向：${research.data.title}。先加载研究技能并读取 source_list`) && text.endsWith("无合格选题也保存完整研究记录。")) return `研究方向：${research.data.title}`;
  return text;
}

/** Native goal tools may echo the old objective inside nested JSON text. */
export function publicGoalValue(repo: StudioRepository | undefined, conversationId: string, value: unknown, depth = 0): unknown {
  if (!repo || depth > 12) return value;
  if (typeof value === "string") {
    if (!/^[\s]*[\[{]/.test(value)) return value;
    try {
      const parsed: unknown = JSON.parse(value), projected = publicGoalValue(repo, conversationId, parsed, depth + 1);
      return projected === parsed ? value : JSON.stringify(projected);
    } catch { return value; }
  }
  if (Array.isArray(value)) {
    const projected = value.map(item => publicGoalValue(repo, conversationId, item, depth + 1));
    return projected.every((item, index) => item === value[index]) ? value : projected;
  }
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value), projected = entries.map(([name, item]) => {
    if (name === "objective" && typeof item === "string") {
      const row = repo.db.prepare("SELECT json_extract(data,'$.message.id') messageId FROM studio_records WHERE kind='intent' AND json_extract(data,'$.conversation.id')=? AND json_extract(data,'$.text')=? LIMIT 1").get(conversationId, item) as { messageId: string } | undefined;
      return [name, row ? publicRequest(repo, conversationId, row.messageId, item) : item];
    }
    return [name, publicGoalValue(repo, conversationId, item, depth + 1)];
  });
  return projected.every((entry, index) => entry[1] === entries[index][1]) ? value : Object.fromEntries(projected);
}
