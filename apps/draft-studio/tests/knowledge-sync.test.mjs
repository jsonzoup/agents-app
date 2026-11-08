// Independent Bun process: fake WeKnora and temporary Home, no paid requests.
import { test, expect, mock, afterAll } from 'bun:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
const root = await mkdtemp(path.join(tmpdir(), 'draft-index-sync-'));
const previousHome = process.env.DRAFT_STUDIO_HOME;
process.env.DRAFT_STUDIO_HOME = root;
const connection = { baseUrl: 'http://127.0.0.1:47821', token: 'mock-token', knowledgeBaseId: 'old', embeddingModelId: '' };
let pending = true, activated = 0, fail = false, emptyRecall = false, writes = [], searches = [], docs = new Map();
mock.module('../lib/weknora-runtime', () => ({
  builtinWeKnoraConnection: async () => connection,
  builtinWeKnoraSyncConnection: async () => ({ ...connection, knowledgeBaseId: pending ? 'new' : connection.knowledgeBaseId }),
  builtinWeKnoraState: () => ({ status: 'running', semanticAvailable: false, pendingKnowledgeBaseId: pending ? 'new' : undefined }),
  refreshBuiltinSession: async () => connection,
  activateBuiltinIndex: async id => { connection.knowledgeBaseId = id; pending = false; activated++; },
}));
mock.module('../lib/knowledge-graph', () => ({ queryKnowledgeGraph: async () => ({ sources: [], entities: [] }) }));
const store = await import('../lib/store');
await store.ensureHome();
await mkdir(path.join(root, 'archive'), { recursive: true });
await writeFile(path.join(root, 'archive', 'original.txt'), '完整原文与证据段落。'.repeat(15000));
await writeFile(path.join(root, 'plugin-settings.json'), JSON.stringify({ mode: 'builtin', enabled: true, baseUrl: '', knowledgeBaseIds: [] }));
await store.updateWorkspace(w => w.sources.push({ id: 'source-1', title: '资料', kind: '资料摘录', eventDate: '', url: 'https://example.com/source', publisher: '测试', publishedAt: '', capturedAt: '2026-11-01', direction: '科研', excerpt: '摘要', facts: '事实', interpretation: '', unknowns: '', verification: '待核实', contentFile: 'original.txt' }));
const fetchOriginal = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const endpoint = new URL(url).pathname;
  if (endpoint.endsWith('/knowledge-search')) { searches.push(JSON.parse(init.body)); return Response.json({ data: emptyRecall ? [] : [{ id: 'chunk', knowledge_id: 'doc-1', content: '证据段落' }] }); }
  if (init.method === 'POST' || init.method === 'PUT') {
    const body = JSON.parse(init.body); writes.push(body);
    const id = `doc-${writes.length}`; docs.set(id, body);
    if (init.method === 'PUT') return Response.json({ data: {} });
    return Response.json({ data: { id } });
  }
  if (endpoint.includes('/knowledge/')) return Response.json({ data: { parse_status: fail ? 'failed' : 'completed' } });
  throw Error(`Unexpected mock request: ${endpoint}`);
};
const plugins = await import('../lib/knowledge-plugins');
afterAll(async () => {
  globalThis.fetch = fetchOriginal;
  if (previousHome === undefined) delete process.env.DRAFT_STUDIO_HOME; else process.env.DRAFT_STUDIO_HOME = previousHome;
  await rm(root, { recursive: true, force: true });
});
async function sync() {
  await plugins.startWorkspaceToBuiltinWeKnora(await store.readWorkspace());
  for (let i = 0; i < 200; i++) {
    const run = plugins.weKnoraSyncState();
    if (run.status !== '运行中') return run;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('sync timeout');
}
test('indexes archived full text without summary truncation, switches only when ready, skips unchanged inputs', async () => {
  const run = await sync();
  expect(run.status).toBe('完成'); expect(activated).toBe(1);
  expect(writes[0].content.length).toBeGreaterThan(80000);
  expect(writes[0].content).toContain('完整原文与证据段落');
  expect((await store.readWorkspace()).sources[0].externalKnowledgeBaseId).toBe('new');
  const again = await sync();
  expect(again.skipped).toBe(1); expect(writes).toHaveLength(1);
});
test('failed indexing retains active generation and retries rather than skipping a failed fingerprint', async () => {
  connection.knowledgeBaseId = 'old'; pending = true; fail = true;
  await writeFile(path.join(root, 'archive', 'original.txt'), '原文更新，需要重建。');
  const before = activated;
  expect((await sync()).status).toBe('失败');
  expect(connection.knowledgeBaseId).toBe('old'); expect(activated).toBe(before);
  fail = false;
  expect((await sync()).status).toBe('完成');
  expect(writes).toHaveLength(3);
  expect(connection.knowledgeBaseId).toBe('new');
});
test('without semantic service, retrieval explicitly uses keyword path and reports reduced capability', async () => {
  const result = await plugins.searchKnowledgePlugins(await store.readWorkspace(), '证据');
  expect(searches.at(-1).disable_vector_match).toBe(true);
  expect(result.warnings.join('')).toContain('关键词');
});

test('empty sample recall prevents activation even when parser says completed', async () => {
  connection.knowledgeBaseId = 'old'; pending = true; emptyRecall = true;
  const before = activated;
  expect((await sync()).status).toBe('失败');
  expect(plugins.weKnoraSyncState().errors.join('')).toContain('抽样检索');
  expect(activated).toBe(before); expect(connection.knowledgeBaseId).toBe('old');
});
