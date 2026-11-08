import { test, expect, afterEach } from 'bun:test';
import { embeddingConfig, embedTexts } from '../lib/embeddings';
const fetchOriginal = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetchOriginal; });
const config = (extra = {}) => embeddingConfig({ EMBEDDING_API_KEY: 'test-only', EMBEDDING_DIMENSIONS: '2', ...extra });

test('dedicated credentials, safe endpoints and configuration fingerprints', () => {
  expect(embeddingConfig({ OPENAI_API_KEY: 'image-only', QWEN_TTS_API_KEY: 'speech-only' })).toBeUndefined();
  expect(() => config({ EMBEDDING_API_URL: 'http://example.com/embeddings' })).toThrow('HTTPS');
  expect(() => config({ EMBEDDING_DIMENSIONS: '1.5' })).toThrow('维度');
  expect(config().fingerprint).toBe(config({ EMBEDDING_API_KEY: 'rotated-key' }).fingerprint);
  expect(config().fingerprint).not.toBe(config({ EMBEDDING_DIMENSIONS: '3' }).fingerprint);
});

test('batches, restores response order and normalizes real semantic vectors', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body); calls.push(body);
    return Response.json({ model: body.model, data: body.input.map((_, index) => ({ index, embedding: [3, 4] })).reverse() });
  };
  const output = await embedTexts(Array.from({ length: 12 }, (_, i) => `文本 ${i}`), config());
  expect(calls.map(call => call.input.length)).toEqual([10, 2]);
  expect(output).toHaveLength(12); expect(output[0]).toEqual([0.6, 0.8]);
});

test('rejects wrong dimensions, repeated indexes, zero vectors and model mismatch', async () => {
  for (const payload of [
    { data: [{ index: 0, embedding: [1] }] },
    { data: [{ index: 0, embedding: [0, 0] }] },
    { model: 'unexpected', data: [{ index: 0, embedding: [1, 1] }] },
    { data: [{ index: 4, embedding: [1, 1] }] },
  ]) {
    globalThis.fetch = async () => Response.json(payload);
    await expect(embedTexts(['测试'], config())).rejects.toThrow();
  }
  globalThis.fetch = async () => Response.json({ data: [{ index: 0, embedding: [1, 1] }, { index: 0, embedding: [1, 1] }] });
  await expect(embedTexts(['a', 'b'], config())).rejects.toThrow('重复');
});

test('provider errors never expose input or credentials', async () => {
  globalThis.fetch = async () => new Response('secret-token and private input', { status: 401 });
  await expect(embedTexts(['私有资料'], config())).rejects.toThrow('HTTP 401');
  await expect(embedTexts(['私有资料'], config())).rejects.not.toThrow('secret-token');
});

test('long chunks fail explicitly instead of silently discarding source text', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return Response.json({ data: [] }); };
  await expect(embedTexts(['长'.repeat(8001)], config())).rejects.toThrow('未截断原文');
  expect(called).toBe(false);
});
