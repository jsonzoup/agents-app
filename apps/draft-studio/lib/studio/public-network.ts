import { setTimeout as delay } from "node:timers/promises";
import { StudioError } from "./repository";

/** Only safe, idempotent public GETs use this policy. Never retry denials. */
export class PublicHttpError extends StudioError {
  constructor(readonly httpStatus: number, readonly retryAfter?: string) {
    super(httpStatus === 429 ? "SOURCE_RATE_LIMITED" : httpStatus === 401 || httpStatus === 403 ? "SOURCE_ACCESS_DENIED" : "SOURCE_UNAVAILABLE",
      `公开原文读取失败（HTTP ${httpStatus}）。${httpStatus === 429 ? "网站限流，请稍后重试。" : httpStatus === 401 || httpStatus === 403 ? "网站拒绝访问，不代表文章收费。" : ""}`, 422);
  }
}
const transientCodes = new Set(["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "EPIPE", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET"]);
function transientNetworkError(error: unknown): boolean {
  // Node fetch wraps the socket/DNS error in TypeError.cause. Inspect only a
  // bounded cause chain, rather than retrying every generic `fetch failed`.
  const seen = new Set<unknown>();
  for (let current = error, depth = 0; current instanceof Error && depth < 5 && !seen.has(current); depth++) {
    seen.add(current);
    if (transientCodes.has((current as NodeJS.ErrnoException).code ?? "") || current.name === "TimeoutError") return true;
    current = current.cause;
  }
  return false;
}
export async function retryPublicGet<T>(operation: () => Promise<T>, signal?: AbortSignal,
  wait: (ms: number, signal?: AbortSignal) => Promise<void> = async (ms, signal) => { await delay(ms, undefined, { signal }); }) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try { return await operation(); }
    catch (error) {
      signal?.throwIfAborted();
      const http = error instanceof PublicHttpError;
      const retryable = http ? [408, 429, 500, 502, 503, 504].includes(error.httpStatus)
        : transientNetworkError(error);
      if (!retryable || attempt >= 2) throw error;
      const header = http ? error.retryAfter : undefined;
      const seconds = header && /^\d+$/.test(header) ? Number(header) * 1000 : header ? Date.parse(header) - Date.now() : 0;
      // Do not ignore a server asking us to wait longer than this request's budget.
      if (seconds > 10_000) throw error;
      await wait(Math.max(1000 * 2 ** attempt, Number.isFinite(seconds) ? seconds : 0), signal);
    }
  }
}

const nextRequest = new Map<string, number>();
/** arXiv requests share one three-second start interval across categories. */
export async function pacePublicHost(host: string, signal?: AbortSignal) {
  if (host !== "arxiv.org" && !host.endsWith(".arxiv.org")) return;
  signal?.throwIfAborted();
  const now = Date.now(), start = Math.max(now, nextRequest.get("arxiv") ?? now);
  nextRequest.set("arxiv", start + 3000);
  if (start > now) await delay(start - now, undefined, { signal });
  signal?.throwIfAborted();
}
