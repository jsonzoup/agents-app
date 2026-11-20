import {handoff} from "./fixtures/editorial";
import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { archiveDocument } from "../lib/studio/domain";
import { toolFailure } from "../lib/studio/tool-errors";

test("partial research updates preserve the hypothesis and evidence, require current revision, and reject incomplete creation", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "draft-question-update-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const { conversation, run } = service.createResearch("自动验收为什么仍然困难", "run"), tools = service.tools(conversation), signal = new AbortController().signal;
    const tool = tools.research_question_save;
    const input = { id: "q1", question: "自动验收为什么仍然困难？", hypothesis: "任务的成功标准未必能被测试完整表达。", method: "mechanism", connectionReason: "分析执行能力与交付可靠性之间的差异。", readerSituation: "小团队需要核对自动任务结果", alternatives: ["模型执行能力仍不足"], falsification: "若无需验收也能在可靠样本上稳定交付，则假设不成立。", gaps: ["缺少独立证据"], supports: [], refutes: [], status: "exploring", conclusion: "", expectedRevision: 0, idempotencyKey: "create" };
    const first = await tool.execute(tool.schema.parse(input), signal) as { revision: number; data: Record<string, unknown> };
    const change = tool.schema.parse({ id: "q1", status: "unresolved", conclusion: "目前只能确认边界，不能外推。", expectedRevision: first.revision, idempotencyKey: "update" });
    const updated = await tool.execute(change, signal) as typeof first;
    expect(updated.data.hypothesis).toBe(input.hypothesis); expect(updated.data.gaps).toEqual(input.gaps);
    expect(updated.data.status).toBe("unresolved"); expect(updated.revision).toBe(2);
    const fullId = await tool.execute({ id: `${run.id}:q1`, status: "supported", expectedRevision: 2, idempotencyKey: "full-id" }, signal) as typeof first;
    expect(fullId.revision).toBe(3); expect(fullId.data.questionId).toBe("q1");
    await expect(tool.execute({ ...change, idempotencyKey: "stale" }, signal)).rejects.toThrow("currentRevision=3");
    try {
      await tool.execute(tool.schema.parse({ id: "q2", status: "exploring", expectedRevision: 0, idempotencyKey: "incomplete" }), signal);
      throw new Error("expected validation failure");
    } catch (error) {
      const failure = toolFailure(error);
      expect(failure.code).toBe("RESEARCH_QUESTION_INCOMPLETE");
      expect(failure.issues.map(issue => issue.path)).toContain("falsification");
      expect(failure.issues.map(issue => issue.path)).toContain("connectionReason");
    }
    expect(repo.list("research_question", { equals: { ownerId: run.id } }).total).toBe(1);
    const {conclusion:_conclusion,status:_status,gaps:_gaps,supports:_supports,refutes:_refutes,...early}=input;
    const exploring=await tool.execute(tool.schema.parse({...early,id:'early',idempotencyKey:'early'}),signal) as typeof first;
    expect(exploring.data).toMatchObject({status:'exploring',conclusion:'',gaps:[],supports:[],refutes:[]});
    expect(exploring.data.hypothesis).toBe(input.hypothesis);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("brief patches preserve frozen evidence and explicit bounds, replay once, and reject stale, foreign or invalid changes", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "draft-brief-update-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const { conversation } = service.createResearch("执行完成与交付的差异", "run"), tools = service.tools(conversation), signal = new AbortController().signal;
    const doc = archiveDocument(repo, { url: "https://example.org/report", title: "交付观察", publisher: "research", text: "执行完成不代表成果已经经过验收。" });
    const ref = { documentId: doc.data.documentId, documentVersion: 1, paragraphId: doc.data.paragraphs[0].id, quote: doc.data.text };
    const brief = { editorial:handoff([ref]), question: "执行完成是否意味着可以交付？", thesis: "执行完成与实际验收是不同的检查对象。", mechanism: "执行成功并不能覆盖所有真实的验收条件。", readerValue: "帮助读者区分工具完成与交付检查的差异。", readerSituation: "需要核对自动成果的小团队", method: "mechanism", connectionReason: "比较执行状态与成果本身的可交付条件。", alternatives: ["任务难度存在差异"], bounds: ["仅限所引原文观察，不作因果外推"], gaps: ["仍缺独立来源"], supports: [ref], refutes: [], searchHistory: [], titles: [1, 2, 3].map(n => ({ text: `执行完成以后的验收问题${n}`, reason: "保留事实与样本边界" })), lenses: ["developer"], kind: "analysis", status: "needs_research", decisionReason: "尚待核对独立证据" };
    const first = await tools.research_create.execute(tools.research_create.schema.parse({ brief, idempotencyKey: "first" }), signal) as { id: string; revision: number; data: Record<string, unknown> };
    const patch = tools.research_patch.schema.parse({ id: first.id, brief: { titles: brief.titles.map(t => ({ ...t, text: t.text + "（修订）" })) }, expectedRevision: 1, idempotencyKey: "patch" });
    const updated = await tools.research_patch.execute(patch, signal) as typeof first;
    expect(updated.data.supports).toEqual([ref]); expect(updated.data.gaps).toEqual(brief.gaps); expect(updated.data.bounds).toEqual(brief.bounds); expect(updated.data.evidenceHash).toBe(first.data.evidenceHash);
    expect((await tools.research_patch.execute(patch, signal) as typeof first).revision).toBe(2);
    expect((await tools.research_brief_read.execute({ id: first.id }, signal) as typeof first).revision).toBe(2);
    await expect(tools.research_patch.execute({ ...patch, idempotencyKey: "stale" }, signal)).rejects.toThrow("currentRevision=2");
    await expect(tools.research_patch.execute({ ...patch, brief: { supports: [{ ...ref, quote: "捏造引文" }] }, expectedRevision: 2, idempotencyKey: "bad-quote" }, signal)).rejects.toThrow("引用不存在");
    expect((await tools.research_create.execute({ brief: { thesis: brief.thesis }, idempotencyKey: "incomplete" }, signal) as any).saved).toBe(false);
    const foreign = service.createResearch("其他独立研究不能读取此简报", "foreign");
    await expect(service.tools(foreign.conversation).research_brief_read.execute({ id: first.id }, signal)).rejects.toThrow("其他会话");
    await expect(service.tools(foreign.conversation).research_patch.execute({ ...patch, expectedRevision: 2 }, signal)).rejects.toThrow("来源简报只读");
    expect(repo.get("brief", first.id)?.revision).toBe(2);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
