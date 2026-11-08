import fs from 'node:fs/promises';
const origin = process.env.STUDIO_ORIGIN || 'http://127.0.0.1:8794';
const reportFile = new URL('../LIVE_FULL_CHAIN_VERIFICATION.json', import.meta.url);
export const report = await fs.readFile(reportFile, 'utf8').then(JSON.parse).catch(() => ({ startedAt: new Date().toISOString(), origin, stages: [] }));
export async function record(stage, value) {
  const latest = await fs.readFile(reportFile, 'utf8').then(JSON.parse).catch(() => ({ stages: [] }));
  const stages = [...latest.stages, ...report.stages].filter((item, index, all) => all.findIndex(other => other.stage === item.stage && other.at === item.at) === index);
  Object.assign(report, { ...latest, ...report, stages });
  report.stages.push({ stage, at: new Date().toISOString(), ...value });
  await fs.writeFile(reportFile, JSON.stringify(report, null, 2));
}
export async function api(route, body, method = body === undefined ? 'GET' : 'POST') {
  const token = body === undefined ? undefined : (await (await fetch(origin + '/api/studio/session')).json()).token;
  const response = await fetch(origin + '/api/studio' + route, { method, headers: { ...(token ? { origin, 'x-draft-studio-token': token } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(120_000) });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(`${route}: ${response.status} ${value.code || ''} ${value.error || ''}`), { response: value, status: response.status });
  return value;
}
if (process.argv[2] === 'collect') {
  const old = (await api('/collection')).settings;
  const configuration = { sourceIds: ['hf-blog', 'anthropic-engineering'], perSource: 1, totalLimit: 2, refreshDays: 7, sourceLimits: {}, enabled: false, mode: 'interval', intervalHours: 24 };
  const saved = await api('/collection', { value: configuration, expectedRevision: old.revision }, 'PUT');
  try {
    const job = await api('/collection/run', { idempotencyKey: `live-full-chain:collection:${report.startedAt}` });
    report.collectionJobId = job.id; await record('collection-admitted', { jobId: job.id, sources: configuration.sourceIds }); console.log(JSON.stringify({ collectionJobId: job.id }));
  } finally {
    const latest = (await api('/collection')).settings;
    if (latest.data.sourceIds.join() === saved.data.sourceIds.join()) {
      const { title, nextAt, lastAt, lastJobId, ...value } = old.data;
      await api('/collection', { value, expectedRevision: latest.revision }, 'PUT');
    }
  }
}
if (process.argv[2] === 'research') {
  const question = '【真实全链路验收】AI 智能体能调用工具、写代码，为什么普通人仍不能把结果直接交差？请围绕“执行能力不等于可靠结果”探索一个值得写的选题。优先复用刚采集的 Hugging Face、Anthropic Engineering 原文和知识库，明确历史日期，实际联网核对新线索与反证；至少两份独立公开原文，不把同厂博客或转载算独立来源。面向普通创作者和小团队，给出具体生活/工作处境、机制、替代解释与边界。只产出一个合格选题，调用独立选题审校，保存完整简报、准确原句证据和三个标题并入池，然后 research_finish；不生成文章，不为凑数量牺牲证据。预算不足就如实保存缺口。';
  const run = await api('/research', { question, budget: { documents: 20, questions: 3, searchesPerQuestion: 6, readsPerQuestion: 8, topics: 1, concurrency: 2, supplementalReserve: 4 }, idempotencyKey: `live-full-chain:research:${report.startedAt}` });
  report.researchRunId = run.run.id; report.researchConversationId = run.conversation.id;
  await record('research-admitted', { runId: run.run.id, conversationId: run.conversation.id }); console.log(JSON.stringify({ researchRunId: run.run.id }));
}
if (process.argv[2] === 'status') {
  if (report.collectionJobId) { const j = await api('/jobs/' + report.collectionJobId); console.log(JSON.stringify({ collection: { id: j.id, state: j.data.state, progress: j.data.checkpoint, result: j.data.result, error: j.data.error } })); }
  if (report.researchRunId) {
    const history = await api('/research-history?q=' + report.researchRunId), topics = await api('/topics?researchRunId=' + report.researchRunId);
    console.log(JSON.stringify({ research: history.items[0], topics: topics.items.map(t => ({ id: t.id, title: t.data.title })) }));
  }
}
