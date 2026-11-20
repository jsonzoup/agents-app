type Tone = "pending" | "running" | "success" | "excluded" | "warning" | "muted" | "enabled" | "stopping" | "waiting";

const states: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "待验证", tone: "pending" },
  verifying: { label: "验证中", tone: "running" },
  verified: { label: "正文已验证", tone: "success" },
  connected: { label: "线索源 · 已接入", tone: "success" },
  rejected: { label: "已排除", tone: "excluded" },
  degraded: { label: "需重新检查", tone: "warning" },
  disabled: { label: "已停用", tone: "muted" },
  enabled: { label: "已启用", tone: "enabled" },
  not_enabled: { label: "未启用", tone: "muted" },
  queued: { label: "等待识别", tone: "pending" },
  running: { label: "正在识别", tone: "running" },
  completed: { label: "规则已生效", tone: "success" },
  needs_adapter: { label: "待适配", tone: "warning" },
  excluded: { label: "已排除", tone: "excluded" },
  failed: { label: "未完成", tone: "excluded" },
  cancelled: { label: "已停止", tone: "muted" },
  cancelling: { label: "停止中", tone: "stopping" },
  waiting: { label: "等待", tone: "waiting" },
  succeeded: { label: "已结束", tone: "success" },
  interrupted: { label: "中断", tone: "warning" },
};

export default function SourceStatus({ status, label, count }: { status: string; label?: string; count?: number }) {
  const state = states[status];
  return <span className="ds-source-status" data-tone={state?.tone ?? "muted"}>
    <span className="ds-source-status-dot" aria-hidden="true"/>
    {label ?? state?.label ?? status}{count === undefined ? "" : ` ${count}`}
  </span>;
}
