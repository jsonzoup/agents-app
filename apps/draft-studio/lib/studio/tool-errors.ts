import { z } from 'zod';
import { StudioError } from './repository';

/** The MCP bridge preserves error text, so the text is the same machine-readable
 * envelope as structuredContent. Never include request headers or private config. */
export function toolFailure(error: unknown) {
  const code = error instanceof StudioError ? error.code : error instanceof z.ZodError ? 'INVALID_TOOL_ARGUMENTS' : 'TOOL_FAILED';
  const issues = error instanceof z.ZodError ? error.issues.map(issue => ({ path: issue.path.join('.') || '$', code: issue.code, message: issue.message })) : error instanceof StudioError ? error.issues : [];
  const retryMode = /VERSION_CONFLICT/.test(code) ? 'prepare_again' : error instanceof StudioError && error.status >= 500 || /TIMEOUT|UNAVAILABLE|RATE_LIMIT/.test(code) ? 'later' : /INVALID|INCOMPLETE|MISSING|REQUIRED|NOT_READ|MISMATCH|REVIEW_STALE|PROMISE_NOT_FULFILLED|EMOTION_NOT_GROUNDED/.test(code) ? 'correct_input' : 'none';
  return { code, message: error instanceof StudioError || error instanceof z.ZodError ? error.message : '操作失败，未标记成功。', issues,
    retryable: false, retryMode, nextAction: retryMode === 'prepare_again' ? 'workflow_prepare 后合并最新版本；不要覆盖已有修改。' : retryMode === 'correct_input' ? issues.length ? '按 issues 修正对应字段；必要时 tool_contract_read。依赖未满足先修前置，不提交下游。' : '根据 message 中的具体原因修正输入或前置条件；必要时 tool_contract_read。不要原样重试。' : retryMode === 'later' ? '保留原操作和已知任务；确认服务状态后有限重试，不修改内容来掩盖服务故障。' : '当前路径不可执行；保留已完成成果和具体阻塞，不原样重试。' };
}
