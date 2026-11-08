import { z } from 'zod';
import { StudioError } from './repository';

/** The MCP bridge preserves error text, so the text is the same machine-readable
 * envelope as structuredContent. Never include request headers or private config. */
export function toolFailure(error: unknown) {
  const code = error instanceof StudioError ? error.code : error instanceof z.ZodError ? 'INVALID_TOOL_ARGUMENTS' : 'TOOL_FAILED';
  const issues = error instanceof z.ZodError ? error.issues.map(issue => ({ path: issue.path.join('.') || '$', code: issue.code, message: issue.message })) : [];
  const retryMode = /VERSION_CONFLICT/.test(code) ? 'prepare_again' : /INVALID|INCOMPLETE|MISSING|REQUIRED|MISMATCH/.test(code) ? 'correct_input' : /TIMEOUT|UNAVAILABLE|RATE_LIMIT/.test(code) ? 'later' : 'none';
  return { code, message: error instanceof StudioError || error instanceof z.ZodError ? error.message : '操作失败，未标记成功。', issues,
    retryable: false, retryMode, nextAction: retryMode === 'prepare_again' ? 'workflow_prepare 后合并最新版本；不要覆盖已有修改。' : retryMode === 'correct_input' ? '按 issues 修正对应字段；必要时 tool_contract_read。依赖未满足先修前置，不提交下游。' : retryMode === 'later' ? '保留原操作和已知任务；确认状态后有限重试。' : '当前路径不可执行；保留已完成成果和具体阻塞，不原样重试。' };
}
