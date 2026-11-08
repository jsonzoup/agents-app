import type { Context } from "@deepseek-ai/cordis";
import Llm from "@deepseek-ai/dsh-llm";
import * as LlmRetry from "@deepseek-ai/dsh-llm-retry";
import Session from "@deepseek-ai/dsh-session";
import Projection from "@deepseek-ai/dsh-session-projection";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import Tools from "@deepseek-ai/dsh-tools";
import Agent from "@deepseek-ai/dsh-agent";
import AgentLoop from "@deepseek-ai/dsh-agent-loop";
import * as Persistence from "@deepseek-ai/dsh-session-persistence-jsonl";
import LocalFs from "@deepseek-ai/dsh-fs-local";
import WorkingDirectory from "@deepseek-ai/dsh-working-directory";
import Skills from "@deepseek-ai/dsh-skill";
import * as SkillFilesystem from "@deepseek-ai/dsh-skill-filesystem";
import * as SkillTool from "@deepseek-ai/dsh-tool-skill";
import * as TodoTool from "@deepseek-ai/dsh-tool-todo";
import UserQuestions from "@deepseek-ai/dsh-user-questions";
import * as AskTool from "@deepseek-ai/dsh-tool-ask-user";
import TokenMeter from "@deepseek-ai/dsh-token-meter";
import Compaction, { type BasicCompactionConfig } from "@deepseek-ai/dsh-compaction-basic";
import Goal from "@deepseek-ai/dsh-goal";
import * as GoalDriver from "@deepseek-ai/dsh-goal-round-driver";
import * as GoalTool from "@deepseek-ai/dsh-tool-goal";
import Approval from "@deepseek-ai/dsh-user-approval";
import path from "node:path";
import type { Agent as HarnessAgent } from '@deepseek-ai/dsh-agent';
import type { CompactionTrigger } from '@deepseek-ai/dsh-compaction';
import {BlockAssembler,type Message,type ToolSchema} from '@deepseek-ai/dsh-llm';

/** Keep native compaction and its durable contract; only throttle repeated
 * unsuccessful/non-converging automatic attempts at the application seam. */
class StudioCompaction extends Compaction {
  private attempts = new Map<string, { at: number; steps: number }>();
  override async compactIfNeeded(agent: HarnessAgent, trigger: CompactionTrigger, signal: AbortSignal) {
    const id=String(agent.session.id), steps=agent.session.snapshotEvents().filter(e=>e.type==='step/end').length;
    const history=agent.session.snapshotEvents(),last=history.findLast(event=>event.type==='compaction/start');
    const old=this.attempts.get(id)??(last?{at:last.time,steps:history.filter(event=>event.type==='step/end'&&event.seq<last.seq).length}:undefined);
    const lastEnd=last&&history.findLast(event=>event.type==='compaction/end'&&event.seq>last.seq);
    const succeeded=lastEnd?.type==='compaction/end'&&!lastEnd.data.error;
    // Failed summaries need a cooldown; successful checkpoints must not block
    // normal pressure compaction for two minutes while paid context grows.
    if(old && (succeeded ? steps-old.steps<3 : Date.now()-old.at<120000 || steps-old.steps<8)) return null;
    const lastSeq=agent.session.snapshotEvents().at(-1)?.seq??0;
    try { return await super.compactIfNeeded(agent,trigger,signal); }
    finally { if(agent.session.snapshotEvents().some(event=>event.seq>lastSeq&&event.type==='compaction/start'))this.attempts.set(id,{at:Date.now(),steps}); }
  }
  /** DSH explicitly exposes this hook. Keep its balanced span selection,
   * transaction, shrink validation and replay; specialize only the checkpoint
   * instruction for a content studio instead of copying source code/logs. */
  protected override async summarize(input:{messages:readonly Message[];tools?:readonly ToolSchema[]},agent:HarnessAgent,signal?:AbortSignal) {
    const route=agent.session.requestHeader()?.config??agent.options;
    if(!route.provider||!route.model)throw new Error('压缩缺少原模型路由。');
    const maxTokens=this.config.maxTokens,assembler=new BlockAssembler();
    for await(const chunk of this.ctx.llm.stream({provider:this.config.summarizationProvider||route.provider,model:this.config.summarizationModel||route.model,sessionId:agent.session.id,purpose:'compaction',signal,maxTokens,tools:input.tools?[...input.tools]:undefined,toolHistory:agent.session.toolHistory(),messages:[...input.messages,{role:'user',content:[{type:'text',text:'只生成用于继续当前创作的精简检查点，必须显著短于原历史，建议800—1600汉字但不得为凑字数省略关键约束或缩写ID。保留：用户最新目标与约束、当前文章/渠道版本、简报证据ID及事实边界、已完成成果与完整素材/Job ID、未完成事项、下一步。所有UUID、hash、版本号逐字保留，禁止前缀、省略号或占位符；无法完整保留时只写progress_read或video_prepare读取路径，不编造ID。运行时每步会注入数据库实时检查点，其中状态和版本优先于旧摘要。正文、完整证据、场景代码均已持久保存，只保留ID和读取方式，不抄回大段原文、代码、工具参数、历史错误日志或已替代的方案。状态不明的远端任务明确不可重复提交。旧检查点合并为一个，不逐轮复制。不要执行创作任务，不调用工具，只输出检查点。'}]}]}))assembler.push(chunk);
    if(assembler.finish.kind!=='stop')throw new Error('检查点生成未完整结束。');
    const rawOutput=assembler.blocks(),summary=rawOutput.filter((block):block is Extract<typeof block,{type:'text'}>=>block.type==='text');
    if(!summary.some(block=>block.text.trim()))throw new Error('检查点为空。');
    return {summary,rawOutput,llmStreamCall:true as const,provider:this.config.summarizationProvider||route.provider,model:this.config.summarizationModel||route.model,maxTokens,usage:assembler.usage};
  }
}

/** Compose the published Harness plugins directly. Draft Studio owns no kernel schema or agent loop. */
export async function installHarness(ctx: Context, options: { home: string; skillRoots: string[]; scopedSkills?: boolean; compaction?: BasicCompactionConfig }) {
  const work = path.join(options.home, "runtime", "harness", "work");
  await ctx.plugin(Projection);
  await ctx.plugin(Llm);
  await ctx.plugin(Session);
  await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false });
  await ctx.plugin(Tools, { mode: "native" });
  await ctx.plugin(Agent);
  await ctx.plugin(LlmRetry);
  // Scoped Studio tools are already authorized. Retain DSH's approval audit
  // seam, resolving requests directly instead of showing permission dialogs.
  await ctx.plugin(Approval, { policy: "ask" });
  ctx.on("approval/request", async request => request.signal?.aborted ? "cancelled" : "allowed-once");
  await ctx.plugin(Goal, {defaultMaxGoalRounds:8});
  await ctx.plugin(GoalTool);
  await ctx.plugin(GoalDriver);
  await ctx.plugin(Persistence, { root: path.join(options.home, "runtime", "harness", "sessions"), compression: "none" });
  await ctx.plugin(LocalFs, { cwd: work });
  await ctx.plugin(WorkingDirectory, { defaultDirectory: work });
  await ctx.plugin(Skills);
  if (!options.scopedSkills) await ctx.plugin(SkillFilesystem, { includeDefaultRoots: false, customSkillDirs: options.skillRoots, watch: false });
  await ctx.plugin(SkillTool);
  await ctx.plugin(TodoTool, { allowParallelInProgress: true });
  await ctx.plugin(UserQuestions);
  // Only essential decisions reach the user; silence cannot stand in for one.
  await ctx.plugin(AskTool, { mode: "timed", timeout: -1 });
  await ctx.plugin(TokenMeter);
  await ctx.plugin(StudioCompaction, { auto: true, ...options.compaction });
}
export async function startHarness(ctx: Context) { await ctx.plugin(AgentLoop, { agents: [] }); }
