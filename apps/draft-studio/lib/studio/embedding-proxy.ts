import { timingSafeEqual } from "node:crypto";
import { boundedRequest } from "./http";
import { configuredEmbeddingConfig, embedTexts, semanticIndexName, type EmbeddingConfig } from "../embeddings";

export async function embeddingProxy(request: Request, dependencies?: {
  secret: () => Promise<string>; config: () => Promise<EmbeddingConfig | undefined>;
  embed: typeof embedTexts;
}) {
  const host = request.headers.get("host") ?? new URL(request.url).host;
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) return Response.json({ error: "仅允许本机引擎访问。" }, { status: 403 });
  const deps = dependencies ?? { secret: async () => (await import("../weknora-runtime")).internalEmbeddingSecret(), config: configuredEmbeddingConfig, embed: embedTexts };
  const authorization = Buffer.from(request.headers.get("authorization") ?? ""), expected = Buffer.from(`Bearer ${await deps.secret()}`);
  if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) return Response.json({ error: "嵌入服务凭据无效。" }, { status: 401 });
  const bounded = await boundedRequest(request); if (!bounded) return Response.json({ error: "请求过大。" }, { status: 413 });
  try {
    const config = await deps.config(); if (!config) return Response.json({ error: "尚未配置语义向量服务。" }, { status: 503 });
    const body = await bounded.json() as Record<string, unknown>;
    const input = typeof body.input === "string" ? [body.input] : body.input;
    if (!Array.isArray(input) || !input.length || input.length > 256 || input.some(value => typeof value !== "string" || !value.trim())) return Response.json({ error: "input 需要 1–256 段非空文本。" }, { status: 422 });
    const model = semanticIndexName(config, Number(new URL(request.url).port || process.env.PORT || 8794));
    if (body.model !== model) return Response.json({ error: "索引配置已改变，不能混用向量。" }, { status: 409 });
    const vectors = await deps.embed(input, config);
    return Response.json({ object: "list", model, dimensions: config.dimensions, data: vectors.map((embedding, index) => ({ object: "embedding", index, embedding })) });
  } catch { return Response.json({ error: "语义服务请求失败，未使用替代或虚构向量。" }, { status: 502 }); }
}
