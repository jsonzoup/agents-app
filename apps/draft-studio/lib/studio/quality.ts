import { randomUUID } from "node:crypto";
import { StudioRepository, StudioError } from "./repository";
import { digest, type validateReview } from "./domain";
type Report = ReturnType<typeof validateReview>;
type Cycle = { generation: string; attempts: number; status: "active" | "passed" | "stopped"; bestScore?: number; bestReportId?: string; bestRevision?: number; noImprovement: number; reason?: string; lastReportId?: string };

/** Quality policy only. Harness still decides how to research or repair each
 * issue; the host never generates substitute content. */
export class StudioQuality {
  constructor(private repo: StudioRepository) {}
  reset(projectId: string) {
    const old = this.repo.get<Cycle>("quality_cycle", projectId);
    return this.repo.put<Cycle>("quality_cycle", projectId, { generation: randomUUID(), attempts: 0, status: "active", noImprovement: 0 }, old?.revision ?? 0);
  }
  begin(projectId: string, revision: number, inputHash?:string) {
    let cycle = this.repo.get<Cycle>("quality_cycle", projectId) ?? this.reset(projectId);
    if (cycle.data.status === "stopped") throw new StudioError("QUALITY_CYCLE_STOPPED", cycle.data.reason ?? "审校修复已停止，结果未通过。", 422);
    if (cycle.data.attempts >= 5) throw new StudioError("QUALITY_REPAIR_LIMIT", "已完成初审及最多四轮修复，结果未通过。", 422);
    const duplicate = this.repo.get("quality_attempt", `${projectId}:${cycle.data.generation}:${revision}${inputHash?`:${inputHash}`:""}`);
    if (duplicate) throw new StudioError("QUALITY_DUPLICATE_REVISION", "这个内容版本已经提交审校，请读取原任务结果。", 422);
    this.repo.put("quality_attempt", `${projectId}:${cycle.data.generation}:${revision}${inputHash?`:${inputHash}`:""}`, { generation: cycle.data.generation, contentRevision: revision }, 0);
    cycle = this.repo.put("quality_cycle", projectId, { ...cycle.data, attempts: cycle.data.attempts + 1 }, cycle.revision);
    return cycle.data.generation;
  }
  record(projectId: string, generation: string, reportId: string, report: Report, stale: boolean) {
    return this.repo.transaction(() => {
      const cycle = this.repo.get<Cycle>("quality_cycle", projectId);
      if (!cycle || generation !== cycle.data.generation || stale) return { ignored: true, reason: "审校轮次或内容已经更新。" };
      const score = report.issues.reduce((sum, issue) => sum + ({ blocking: 100, major: 10, minor: 1 }[issue.severity]), 0) + (report.status === "incomplete" ? 1000 : 0);
      const last=cycle.data.lastReportId&&this.repo.get<any>('quality_report',cycle.data.lastReportId);
      const currentIds=new Set(report.issues.map(issue=>issue.id));
      const resolved=last&&last.data.issues?.some((issue:any)=>!currentIds.has(issue.id))&&report.issues.every(issue=>last.data.issues?.some((prior:any)=>prior.id===issue.id))&&score<=(cycle.data.bestScore??Infinity);
      const improved = cycle.data.bestScore === undefined || score < cycle.data.bestScore || Boolean(resolved);
      const noImprovement = improved ? 0 : cycle.data.noImprovement + 1;
      const status = report.status === "passed" ? "passed" : noImprovement >= 2 || cycle.data.attempts >= 5 ? "stopped" : "active";
      const reason = status !== "stopped" ? undefined : noImprovement >= 2 ? "连续两轮没有改善，保留最佳候选及当前结果，审校未通过。" : "四轮修复额度已耗尽，保留最佳候选及当前结果，审校未通过。";
      if (improved) {
        const content = this.repo.version("project", projectId, report.contentRevision), previous = this.repo.get("quality_candidate", `${projectId}:${generation}`);
        this.repo.put("quality_candidate", `${projectId}:${generation}`, { projectId, generation, reportId, contentRevision: report.contentRevision, contentHash: report.contentHash, evidenceHash: report.evidenceHash, content: content?.data, score, approved: report.status === "passed" }, previous?.revision ?? 0);
      }
      return this.repo.put<Cycle>("quality_cycle", projectId, { ...cycle.data, noImprovement, bestScore: Math.min(cycle.data.bestScore ?? Infinity, score), ...(improved ? { bestReportId: reportId, bestRevision: report.contentRevision } : {}), status, reason, lastReportId: reportId }, cycle.revision);
    });
  }
  eligible(projectId: string, reportId: string) {
    const cycle = this.repo.get<Cycle>("quality_cycle", projectId);
    if (!cycle || cycle.data.status !== "passed" || cycle.data.lastReportId !== reportId) throw new StudioError("QUALITY_NOT_PASSED", "当前审校轮次未通过，不能交付。", 422);
    return { generation: cycle.data.generation, attempts: cycle.data.attempts, policyHash: digest({ maxRepairs: 4, stopAfterUnchanged: 2 }) };
  }
  retryFailed(projectId: string, revision: number, generation: string, inputHash?:string) {
    return this.repo.transaction(() => {
      const cycle = this.repo.get<Cycle>("quality_cycle", projectId);
      const attemptId = `${projectId}:${generation}:${revision}${inputHash?`:${inputHash}`:""}`;
      const retries = this.repo.get<{ count: number }>("quality_transport_retry", attemptId);
      if (!cycle || cycle.data.generation !== generation || cycle.data.status !== "active" || !this.repo.get("quality_attempt", attemptId) || (retries?.data.count ?? 0) >= 2) throw new StudioError("REVIEW_RETRY_LIMIT", "审校故障重试额度已耗尽、版本未提交或轮次已改变，未放行。", 422);
      this.repo.put("quality_transport_retry", attemptId, { count: (retries?.data.count ?? 0) + 1 }, retries?.revision ?? 0);
      return generation;
    });
  }
}
