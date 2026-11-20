import { randomUUID } from "node:crypto";
import { StudioRepository, StudioError } from "./repository";
import { digest, type validateReview } from "./domain";
type Report = ReturnType<typeof validateReview>;
type Cycle = { generation: string; attempts: number; infrastructureFailures?: number; status: "active" | "passed" | "stopped"; bestScore?: number; bestReportId?: string; bestRevision?: number; noImprovement: number; reason?: string; lastReportId?: string };

/** Quality policy only. Harness still decides how to research or repair each
 * issue; the host never generates substitute content. */
export class StudioQuality {
  constructor(private repo: StudioRepository) {}
  reset(projectId: string) {
    const old = this.repo.get<Cycle>("quality_cycle", projectId);
    return this.repo.put<Cycle>("quality_cycle", projectId, { generation: randomUUID(), attempts: 0, status: "active", noImprovement: 0 }, old?.revision ?? 0);
  }
  /** A follow-up renews quotas, not the validity of unchanged reviewed work.
   * Content/card edits still use reset and invalidate downstream approval. */
  restartForMessage(projectId: string) {
    return this.repo.transaction(() => {
      const project=this.repo.get('project',projectId),card=this.repo.get('creative_brief',projectId);
      const report=this.repo.list('quality_report',{equals:{projectId},limit:1}).items[0];
      const cycle=this.reset(projectId);
      if(!project||!card||card.data.stale||!report||report.data.status!=='passed'||report.data.stale||report.data.contentRevision!==project.revision||report.data.contentHash!==project.data.contentHash||report.data.evidenceHash!==project.data.evidenceHash||report.data.editorialCardHash!==digest(card.data))return cycle;
      return this.repo.put<Cycle>('quality_cycle',projectId,{...cycle.data,status:'passed',lastReportId:report.id,bestReportId:report.id,bestRevision:project.revision,bestScore:0},cycle.revision);
    });
  }
  /** Failed reviewer transport/protocol is not a verdict on the manuscript.
   * Refund each persisted failed job once, but stop after two such failures. */
  reconcileFailures(projectId: string) {
    return this.repo.transaction(() => {
      let cycle = this.repo.get<Cycle>('quality_cycle', projectId);
      if (!cycle || cycle.data.status !== 'active') return cycle;
      for (const job of this.repo.scan<import('./repository').StudioJob>('job', { ownerId: projectId, kind: 'quality_review' })) {
        const input=job.data.input as {generation?:string;revision?:number;reviewInputHash?:string;editorialCardHash?:string};
        if (input.generation !== cycle.data.generation || job.data.state !== 'failed' || !['REVIEW_PROTOCOL_LIMIT','REVIEW_RESPONSE_INVALID','REVIEW_LOCATION_INVALID','SKILL_NOT_LOADED','INVALID_EVIDENCE','REVIEW_STAGE_TIMEOUT'].includes(job.data.errorCode ?? '')) continue;
        const id=`${cycle.data.generation}:${job.id}`;
        if (this.repo.get('quality_failure_refund',id)) continue;
        this.repo.put('quality_failure_refund',id,{projectId,jobId:job.id,errorCode:job.data.errorCode},0);
        const attemptId: string=`${projectId}:${cycle.data.generation}:${input.revision??job.id}:${input.reviewInputHash??input.editorialCardHash??''}`;
        const refund: boolean=!this.repo.get('quality_attempt_refund',attemptId);
        if(refund)this.repo.put('quality_attempt_refund',attemptId,{jobId:job.id},0);
        const failures: number=(cycle.data.infrastructureFailures??0)+1;
        cycle=this.repo.put<Cycle>('quality_cycle',projectId,{...cycle.data,attempts:Math.max(0,cycle.data.attempts-(refund?1:0)),infrastructureFailures:failures,...(failures>=2?{status:'stopped' as const,reason:'独立审校服务连续两次未能完成有效检查，已停止；不把服务故障算作正文不合格。新的用户请求可开启新轮次。'}:{})},cycle.revision);
      }
      return cycle;
    });
  }
  begin(projectId: string, revision: number, inputHash?:string) {
    let cycle = this.reconcileFailures(projectId) ?? this.reset(projectId);
    if (cycle.data.status === "stopped") throw new StudioError("QUALITY_CYCLE_STOPPED", cycle.data.reason ?? "审校修复已停止，结果未通过。", 422);
    if (cycle.data.attempts >= 2) throw new StudioError("QUALITY_REPAIR_LIMIT", "已完成两轮审校，结果未通过。", 422);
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
      const status = report.status === "passed" ? "passed" : cycle.data.attempts >= 2 ? "stopped" : "active";
      const reason = status !== "stopped" ? undefined : "第二轮审校仍未达标，停止本次生成；保留当前作品和问题。";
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
    return { generation: cycle.data.generation, attempts: cycle.data.attempts, policyHash: digest({ maxReviews: 2, threshold: 90 }) };
  }
  retryFailed(projectId: string, revision: number, generation: string, inputHash?:string) {
    return this.repo.transaction(() => {
      const cycle = this.repo.get<Cycle>("quality_cycle", projectId);
      const attemptId = `${projectId}:${generation}:${revision}${inputHash?`:${inputHash}`:""}`;
      const retries = this.repo.get<{ count: number }>("quality_transport_retry", attemptId);
      if (!cycle || cycle.data.generation !== generation || cycle.data.status !== "active" || !this.repo.get("quality_attempt", attemptId) || (retries?.data.count ?? 0) >= 1) throw new StudioError("REVIEW_RETRY_LIMIT", "审校故障最多补试一次；重试额度已耗尽、版本未提交或轮次已改变。保留已有成果和原因，未放行，不换key重审。", 422);
      this.repo.put("quality_transport_retry", attemptId, { count: (retries?.data.count ?? 0) + 1 }, retries?.revision ?? 0);
      return generation;
    });
  }
}
