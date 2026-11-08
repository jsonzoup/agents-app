import { studio } from "../../../../server/studio";
import { boundedRequest } from "../../../../lib/studio/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handler(request: Request) {
  const bounded = await boundedRequest(request);
  if (!bounded) return Response.json({ error: "请求超过 1 MiB 上限。" }, { status: 413 });
  const url = new URL(request.url); url.pathname = url.pathname.replace(/^\/api\/studio/, "");
  return studio.fetch(new Request(url, bounded));
}
export { handler as GET, handler as POST, handler as PATCH, handler as PUT, handler as DELETE };
