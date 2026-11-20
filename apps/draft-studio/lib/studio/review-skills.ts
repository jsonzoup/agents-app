import { StudioError, type Conversation, type StudioRepository } from "./repository";

export const textReviewSkills = ["draft-studio-editorial-v2", "draft-studio-quality", "grill-with-docs", "grilling", "domain-modeling", "humanizer-zh"] as const;
export const topicReviewSkills = ["draft-studio-editorial-v2", "draft-studio-research", "draft-studio-editorial", "draft-studio-quality", "grill-with-docs", "grilling", "domain-modeling", "humanizer-zh"] as const;

/** Reject early so the reviewer can actually load missing skills before submitting. */
export function requireReviewSkills(repo: StudioRepository, conversation: Conversation, required: readonly string[]) {
  const rows = repo.db.prepare("SELECT data FROM studio_events WHERE conversation_id=? AND kind='skill.loaded'").all(conversation.id) as {data:string}[];
  const loaded = new Set(rows.flatMap(row => { try { const value = JSON.parse(row.data)?.value; return typeof value?.name === "string" && typeof value?.content === "string" && value.content.trim() ? [value.name] : []; } catch { return []; } }));
  const missing = required.filter(name => !loaded.has(name));
  if (missing.length) throw new StudioError("SKILL_NOT_LOADED", `请先在当前审校会话中调用 skill 实际加载：${missing.join("、")}，再提交审校结论。`, 422);
}
