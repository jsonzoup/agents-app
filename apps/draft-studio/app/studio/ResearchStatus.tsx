export default function ResearchStatus({ status, executionStatus, stopReason }: { status: unknown; executionStatus?: string; stopReason?: unknown }) {
  const result = stopReason === "execution_error" ? "执行已停止 · 可继续原会话" : stopReason === "time_limit" ? "本轮限时收尾 · 成果已保留" : ({ queued: "尚未收尾", running: "尚未收尾", completed: "研究已结束", needs_research: "证据不足 · 待补研", rejected: "未入选题池", failed: "研究失败" } as Record<string, string>)[String(status)] ?? String(status);
  const execution = ({ queued: "排队中", running: "后台运行中", waiting: "等待结果或回答", idle: "当前未运行", unknown: "运行状态待恢复确认" } as Record<string, string>)[executionStatus ?? ""];
  return <span className="ds-tag" title="研究结果与执行状态分别显示；查看记录不会提交继续研究指令。">{result}{execution ? ` · ${execution}` : ""}</span>;
}
