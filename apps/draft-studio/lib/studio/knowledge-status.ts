export function knowledgeStatus(value: { enabled: boolean; mode: string; status: string; embeddingConfigured: boolean; semanticAvailable: boolean; pending: boolean }) {
  if (!value.enabled) return { code: "disabled", label: "本地检索", detail: "知识引擎未启用；已归档资料仍可按关键词和图谱检索。", action: "settings" };
  if (value.mode === "builtin" && !value.embeddingConfigured) return { code: "embedding_missing", label: "关键词与图谱可用", detail: "尚未配置知识语义检索的 Embedding 密钥。现有资料可正常检索；配置后同步即可启用语义检索。", action: "embedding" };
  if (value.mode === "builtin" && ["preparing", "starting", "not_installed"].includes(value.status)) return { code: "engine_starting", label: "知识引擎正在准备", detail: "本机知识引擎自动启动后会同步已登记资料，期间可使用关键词与图谱检索。", action: "none" };
  if (value.mode === "builtin" && value.status !== "running") return { code: "engine_offline", label: "本地检索可用", detail: value.status === "error" ? "知识引擎启动失败，将自动重试；可在设置中查看具体原因。" : "知识引擎已停止，当前使用关键词与图谱；可在设置中重新启动。", action: "start" };
  if (value.pending) return { code: "index_pending", label: "新索引待同步", detail: "新语义索引还需完整同步和召回验证，旧索引及原文保留。", action: "sync" };
  return value.semanticAvailable ? { code: "ready", label: "语义检索已就绪", detail: "语义、关键词与图谱共同检索已登记原文。", action: "none" } : { code: "semantic_unavailable", label: "关键词与图谱可用", detail: "语义连接暂不可用，请检查知识引擎配置。", action: "settings" };
}
