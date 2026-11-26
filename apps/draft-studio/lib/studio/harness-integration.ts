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
import { toolPairingBalancedAfter, type CompactionTrigger } from '@deepseek-ai/dsh-compaction';
import { BlockAssembler, isAgentLoopRequest, type Message, type ToolSchema } from '@deepseek-ai/dsh-llm';
import { estimateContent, estimateMessage, estimateToolsTokens, ROLE_OVERHEAD } from '@deepseek-ai/dsh-token-meter/estimate';
import { compactionRetryReady, compactionThreshold, hasWorkSinceCompaction, projectedContextTokens, studioCompactionConfig } from './compaction-policy';

const contextCompacted = 'STUDIO_CONTEXT_COMPACTED';

/** Keep native pre-step pressure and overflow recovery. Check the assembled
 * request too, since newly admitted input can push it over the threshold. */
class StudioCompaction extends Compaction {
  static override inject = [...Compaction.inject, 'agents', 'sessionProjections'];

  constructor(ctx: Context, config: BasicCompactionConfig) {
    super(ctx, config);
    if (!this.config.auto) return;
    const attempted = new WeakMap<HarnessAgent, number>();
    ctx.on('llm/stream', async function* (request, next) {
      const code = isAgentLoopRequest(request) && request.sessionId
        ? await checkRequest(request.sessionId, request.maxTokens ?? 0, request.signal)
        : undefined;
      if (code) {
        const message = code === contextCompacted ? '上下文已压缩，正在重新组装请求。'
          : '预计请求超出模型的上下文工作窗口，自动压缩后仍无法容纳。请缩短本次输入或拆分任务。';
        yield { type: 'finish', reason: { kind: 'error', failure: { code, message } } };
        return;
      }
      yield* next();
    });
    ctx.on('agent/request-error', async ({ failure, signal }, next) =>
      failure.code === contextCompacted && !signal.aborted ? { kind: 'retry' } : next());

    const checkRequest = async (sessionId: string, output: number, signal?: AbortSignal) => {
      const agent = ctx.agents.list().find(candidate => candidate.session.id === sessionId);
      const context = agent?.session.requestContext();
      const window = context?.contextWindow;
      if (!agent || !window) return;
      const { session } = agent;
      const pressure = ctx.sessionProjections.snapshot(session).values.contextPressure;
      const measurement = ctx.tokenMeter.measure(session);
      const tokens = projectedContextTokens(measurement.totalTokens, pressure);
      const policy = this.config.modelPolicies.find(p => p.provider === context.provider && p.model === context.model);
      const threshold = compactionThreshold(window, output, { ...this.config, ...policy });
      if (tokens < threshold) return;

      const step = session.snapshotEvents().findLast(event => event.type === 'step/start');
      if (step && attempted.get(agent) !== step.seq && compactionRetryReady(agent) && hasWorkSinceCompaction(agent, step.seq)) {
        attempted.set(agent, step.seq);
        const header = session.requestHeader();
        const tools = estimateToolsTokens(header);
        // A provider sample can price the same history higher than the heuristic.
        // Bound the summary prefix accordingly and reserve room for its own output.
        const density = Math.max(1, tokens / Math.max(1, measurement.surfaceTokens + tools));
        const summaryBudget = (window - (policy?.maxTokens ?? this.config.maxTokens)
          - (policy?.headroomTokens ?? this.config.headroomTokens)) / density;
        const nodes = measurement.nodes;
        const head = nodes[0];
        const first = head && session.eventAt(head.seq)?.type === 'system/message' ? 1 : 0;
        let prefix = tools + (first ? head?.tokens ?? 0 : 0);
        let end: (typeof nodes)[number] | undefined;
        let preferredEnd: typeof end;
        const retain = policy?.retainTokens ?? (policy?.retainRatio === undefined ? this.config.retainTokens : undefined)
          ?? (window - output) * (policy?.retainRatio ?? this.config.retainRatio ?? 0);
        for (const node of nodes.slice(first)) {
          // Everything admitted for this step stays verbatim, including steering
          // messages and runtime context. A summary never replaces new input.
          if (node.seq >= step.seq) break;
          prefix += node.tokens;
          if (prefix > summaryBudget) break;
          if (!toolPairingBalancedAfter(session, node.seq)) continue;
          end = node;
          if (measurement.surfaceTokens + tools - prefix >= retain) preferredEnd = node;
        }
        const start = nodes[first], boundary = preferredEnd ?? end;
        if (start && boundary) {
          try {
            await this.compactRegion(start.seq, boundary.seq, agent, signal);
            return contextCompacted;
          } catch (error) {
            signal?.throwIfAborted();
            ctx.logger.warn(`request compaction failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      if (tokens > window - output) return 'STUDIO_CONTEXT_TOO_LARGE';
    };
  }

  override async compactIfNeeded(agent: HarnessAgent, trigger: CompactionTrigger, signal: AbortSignal) {
    if (trigger === 'pressure' && !compactionRetryReady(agent)) return null;
    return super.compactIfNeeded(agent, trigger, signal);
  }
  /** DSH explicitly exposes this hook. Keep its balanced span selection,
   * transaction, shrink validation and replay; specialize only the checkpoint
   * instruction for a content studio instead of copying source code/logs. */
  protected override async summarize(input:{messages:readonly Message[];tools?:readonly ToolSchema[]},agent:HarnessAgent,signal?:AbortSignal) {
    const route=agent.session.requestHeader()?.config??agent.options;
    if(!route.provider||!route.model)throw new Error('压缩缺少原模型路由。');
    const policy = this.config.modelPolicies.find(p => p.provider === route.provider && p.model === route.model);
    const provider = (policy?.summarizationProvider ?? this.config.summarizationProvider) || route.provider;
    const model = (policy?.summarizationModel ?? this.config.summarizationModel) || route.model;
    const maxTokens = policy?.maxTokens ?? this.config.maxTokens;
    const tools = input.tools && [...input.tools];
    const instruction = [{ type: 'text' as const, text: '只生成用于继续当前创作的精简检查点，必须显著短于原历史，建议800—1600汉字但不得为凑字数省略关键约束或缩写ID。保留：用户最新目标与约束、当前文章/渠道版本、简报证据ID及事实边界、已完成成果与完整素材/Job ID、未完成事项、下一步。所有UUID、hash、版本号逐字保留，禁止前缀、省略号或占位符；无法完整保留时只写progress_read或video_prepare读取路径，不编造ID。运行时每步会注入数据库实时检查点，其中状态和版本优先于旧摘要。正文、完整证据、场景代码均已持久保存，只保留ID和读取方式，不抄回大段原文、代码、工具参数、历史错误日志或已替代的方案。状态不明的远端任务明确不可重复提交。旧检查点合并为一个，不逐轮复制。不要执行创作任务，不调用工具，只输出检查点。' }];
    const messages = [...input.messages, { role: 'user' as const, content: instruction }];
    const { context } = await this.ctx.llm.resolveModelInfo(provider, model, signal);
    const estimate = input.messages.reduce((total, message) => total + estimateMessage(message),
      estimateToolsTokens({ config: { provider, model }, tools }) + estimateContent(instruction) + ROLE_OVERHEAD);
    if (context && estimate + maxTokens > context.contextWindow) throw new Error('待压缩内容超过摘要模型的工作窗口。');
    const assembler = new BlockAssembler();
    for await (const chunk of this.ctx.llm.stream({ provider, model, sessionId: agent.session.id, purpose: 'compaction',
      signal, maxTokens, tools, toolHistory: agent.session.toolHistory(), messages })) assembler.push(chunk);
    if(assembler.finish.kind!=='stop')throw new Error('检查点生成未完整结束。');
    const rawOutput=assembler.blocks(),summary=rawOutput.filter((block):block is Extract<typeof block,{type:'text'}>=>block.type==='text');
    if(!summary.some(block=>block.text.trim()))throw new Error('检查点为空。');
    return {summary,rawOutput,llmStreamCall:true as const,provider,model,maxTokens,usage:assembler.usage};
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
  await ctx.plugin(StudioCompaction, { ...studioCompactionConfig, ...options.compaction });
}
export async function startHarness(ctx: Context) { await ctx.plugin(AgentLoop, { agents: [] }); }
