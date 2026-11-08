import { StudioRepository } from "./repository";
import { executionTiming } from './execution-budget';

export const researchTiming = { softMs: executionTiming.softMs, hardMs: executionTiming.hardMs };
export type ResearchExecution = { policy?: 'time-first-v2'; startedAt: string; softDeadline: string; deadline: string; status: "active" | "settled"; noticeAt?: string; reason?: string };
export const researchEfficiency = "研究执行节奏：先从知识库与已验证目录选出最强的1—2个问题，不逐个遍历七种视角。额度是上限，不是工作量指标；先交付一个通过独立审校的选题，再按剩余时间决定是否继续。以10分钟内完整产出为目标，8分钟开始收尾、30分钟为硬时限；project_read/progress_read中包含持久截止时间，重启不重置。收尾时保存已有简报、准确原句和缺口，调用research_finish；没有合格结果也如实结束。不为凑数量扩大范围。后台Job有自动结果投递；job_wait未完成时结束当前回答等待通知，禁止反复短轮询。修复以审校列出的实际问题为准；连续无新证据或无改善时改变验证路径或收窄论点，确实无法解决再如实保留缺口。";

/** Separate from reading quotas: wall-clock windows survive host restarts. */
export class ResearchExecutionClock {
  constructor(private repo: StudioRepository) {}
  start(ownerId: string, admittedAt: string) {
    const run = this.repo.get("research", ownerId);
    if (!run) return;
    const old = this.repo.get<ResearchExecution>("research_execution", ownerId);
    if (old?.data.status === "active") { this.status(ownerId); return this.repo.get<ResearchExecution>('research_execution',ownerId)!; }
    const start = Date.parse(admittedAt);
    return this.repo.put<ResearchExecution>("research_execution", ownerId, { policy:'time-first-v2', startedAt: admittedAt, softDeadline: new Date(start + researchTiming.softMs).toISOString(), deadline: new Date(start + researchTiming.hardMs).toISOString(), status: "active" }, old?.revision ?? 0);
  }
  settle(ownerId: string, reason: string) {
    const old = this.repo.get<ResearchExecution>("research_execution", ownerId);
    if (old?.data.status === "active") this.repo.put("research_execution", ownerId, { ...old.data, status: "settled", reason }, old.revision);
  }
  status(ownerId: string, now = Date.now()) {
    const row = this.repo.get<ResearchExecution>("research_execution", ownerId);
    let value=row?.data;
    if(row&&value?.status==='active'&&!value.policy){const start=Date.parse(value.startedAt);value=this.repo.put<ResearchExecution>('research_execution',ownerId,{...value,policy:'time-first-v2',softDeadline:new Date(start+researchTiming.softMs).toISOString(),deadline:new Date(start+researchTiming.hardMs).toISOString()},row.revision).data;}
    return value && { ...value, elapsedMs: Math.max(0, now - Date.parse(value.startedAt)), remainingMs: Math.max(0, Date.parse(value.deadline) - now), phase: value.status === "settled" ? "settled" : now >= Date.parse(value.deadline) ? "expired" : now >= Date.parse(value.softDeadline) ? "finishing" : "exploring" };
  }
}
