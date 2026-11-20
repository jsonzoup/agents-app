import { chatEvent } from "./chat-transport";
import type { StudioRepository } from "./repository";

/** Only native attachment uploads need room for an 8MB image encoded as JSON. */
export function studioRequestLimit(request: Request) {
  const upload = request.method === 'POST' && /^\/(?:api\/studio\/)?(?:projects\/[^/]+\/conversations|research\/runs\/[^/]+\/conversation)\/attachments$/.test(new URL(request.url).pathname);
  return (upload ? 12 : 1) * 1024 * 1024;
}

/** Count actual bytes, including chunked requests with no Content-Length. */
export async function boundedRequest(request: Request, maximum = 1024 * 1024): Promise<Request | undefined> {
  if (!request.body) return request;
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maximum) { await reader.cancel(); return undefined; }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new Request(request.url, { method: request.method, headers: request.headers, body: bytes, signal: request.signal });
}

/** Pull one bounded page at a time. Closing a slow or disconnected browser
 * never affects the background agent; durable cursor replay catches it up. */
export function conversationEvents(repo: StudioRepository, conversationId: string, after: number, signal: AbortSignal, heartbeatMs = 15_000, chatOnly = false) {
  let cursor = Math.max(0, Number.isSafeInteger(after) ? after : 0), ended = false;
  let wake: (() => void) | undefined;
  const encoder = new TextEncoder();
  const abort = () => { ended = true; wake?.(); };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const cleanup = () => { ended = true; signal.removeEventListener("abort", abort); wake?.(); };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (!ended) {
          const events = repo.events(conversationId, cursor, 50);
          if (events.length) {
            const text = events.map(event => `id: ${event.seq}\nevent: update\ndata: ${JSON.stringify(chatOnly ? chatEvent(event, repo) : event)}\n\n`).join("");
            cursor = events.at(-1)!.seq; controller.enqueue(encoder.encode(text)); return;
          }
          await new Promise<void>(resolve => {
            const timer = setTimeout(done, heartbeatMs);
            function done() { clearTimeout(timer); wake = undefined; resolve(); }
            wake = done;
            if (ended) done();
          });
          if (!ended) { controller.enqueue(encoder.encode(": heartbeat\n\n")); return; }
        }
        cleanup(); controller.close();
      } catch (error) { cleanup(); controller.error(error); }
    },
    cancel() { cleanup(); },
  }, { highWaterMark: 0 });
}
