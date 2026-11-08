import { embeddingProxy } from "../../../../../../lib/studio/embedding-proxy";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = (request: Request) => embeddingProxy(request);
