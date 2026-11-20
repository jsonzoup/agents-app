import { studio } from "../../../../server/studio";
import { boundedRequest, studioRequestLimit } from "../../../../lib/studio/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handler(request: Request) {
  const url = new URL(request.url);
  const maximum = studioRequestLimit(request);
  const bounded = await boundedRequest(request, maximum);
  if (!bounded) return Response.json({ error: `请求超过 ${maximum / 1024 / 1024} MiB 上限。` }, { status: 413 });
  url.pathname = url.pathname.replace(/^\/api\/studio/, "");
  return studio.fetch(new Request(url, bounded));
}
export { handler as GET, handler as POST, handler as PATCH, handler as PUT, handler as DELETE };
