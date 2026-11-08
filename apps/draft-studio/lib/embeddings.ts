import { createHash } from "node:crypto";

export type EmbeddingConfig = {
  url: string; model: string; dimensions: number; apiKey: string;
  batchSize: number; maxCharacters: number; fingerprint: string;
};

/** Dedicated credentials: never silently borrow image, text or TTS keys. */
export function embeddingConfig(env: NodeJS.ProcessEnv = process.env): EmbeddingConfig | undefined {
  const apiKey = env.EMBEDDING_API_KEY?.trim();
  if (!apiKey) return undefined;
  const url = new URL(env.EMBEDDING_API_URL?.trim() || "https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
    throw new Error("Embedding 地址需要 HTTPS，本机服务可使用 HTTP。");
  if (url.username || url.password || url.search || url.hash) throw new Error("Embedding 地址不能包含凭据、查询参数或片段。");
  const model = env.EMBEDDING_MODEL?.trim() || "text-embedding-v4";
  const dimensions = Number(env.EMBEDDING_DIMENSIONS || 1024);
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4096) throw new Error("Embedding 维度必须是 1–4096 的整数。");
  const descriptor = { url: url.toString(), model, dimensions, batchSize: 10, maxCharacters: 8000, preprocessing: "nfkc-trim-v1", normalize: true };
  return { ...descriptor, apiKey, fingerprint: createHash("sha256").update(JSON.stringify(descriptor)).digest("hex").slice(0, 24) };
}

export function embeddingStatus() {
  const config = embeddingConfig();
  return config ? { configured: true, model: config.model, dimensions: config.dimensions, fingerprint: config.fingerprint }
    : { configured: false, model: null, dimensions: null, fingerprint: null };
}

/** Settings and the inherited engine use the same server-only configuration.
 * Explicitly cleared keys must not fall back to an environment credential. */
export async function configuredEmbeddingConfig(): Promise<EmbeddingConfig | undefined> {
  const [{ StudioSettings }, { home }] = await Promise.all([import("./studio/settings"), import("./storage-layout")]);
  const value = (await new StudioSettings(home).snapshot()).embedding;
  return embeddingConfig({ NODE_ENV: process.env.NODE_ENV, EMBEDDING_API_KEY: value.apiKey, EMBEDDING_API_URL: value.url, EMBEDDING_MODEL: value.model, EMBEDDING_DIMENSIONS: String(value.dimensions ?? 1024) });
}

export function semanticIndexName(config: EmbeddingConfig, appPort: number): string {
  return `draft-studio-semantic-${config.fingerprint}-${appPort}`;
}

export async function embedTexts(texts: string[], config = embeddingConfig()): Promise<number[][]> {
  if (!config) throw new Error("尚未配置真实 Embedding；关键词和图谱检索仍可使用。");
  if (!texts.length || texts.length > 256 || texts.some(text => typeof text !== "string" || !text.trim())) throw new Error("Embedding 输入需要 1–256 段非空文本。");
  const result: number[][] = [];
  for (let offset = 0; offset < texts.length; offset += config.batchSize) {
    const input = texts.slice(offset, offset + config.batchSize).map(text => text.normalize("NFKC").trim());
    if (input.some(text => text.length > config.maxCharacters)) throw new Error("Embedding 分块过长，请缩小知识库分块后重试；未截断原文。");
    let response: Response;
    try {
      response = await fetch(config.url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
        headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: config.model, input, dimensions: config.dimensions, encoding_format: "float" }),
      });
    } catch { throw new Error("Embedding 服务连接失败或超时。"); }
    // Provider errors may echo credentials/input. Never include their raw body.
    if (!response.ok) throw new Error(`Embedding 服务返回 HTTP ${response.status}。`);
    let payload: { model?: string; data?: { index: number; embedding: number[] }[] };
    try { payload = await response.json(); } catch { throw new Error("Embedding 服务返回无效 JSON。"); }
    if (payload.model && payload.model !== config.model) throw new Error("Embedding 返回模型与配置不符，拒绝写入索引。");
    if (!Array.isArray(payload.data) || payload.data.length !== input.length) throw new Error("Embedding 返回数量不符。");
    const batch: number[][] = new Array(input.length);
    for (const item of payload.data) {
      if (!Number.isInteger(item.index) || item.index < 0 || item.index >= input.length || batch[item.index]) throw new Error("Embedding 返回索引缺失或重复。");
      if (!Array.isArray(item.embedding) || item.embedding.length !== config.dimensions || item.embedding.some(value => typeof value !== "number" || !Number.isFinite(value)))
        throw new Error("Embedding 实际向量维度或数值无效，拒绝写入索引。");
      const norm = Math.hypot(...item.embedding);
      if (!norm) throw new Error("Embedding 返回零向量。");
      batch[item.index] = item.embedding.map(value => value / norm);
    }
    result.push(...batch);
  }
  return result;
}
