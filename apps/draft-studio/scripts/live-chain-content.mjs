import { api, report, record } from './live-chain-api.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const prefix = 'live-full-chain:' + report.startedAt;
let lastStatus;
async function waitFor(label, inspect, minutes = 15) {
  const deadline = Date.now() + minutes * 60_000;
  while (Date.now() < deadline) {
    const result = await inspect();
    if (result.done) return result.value;
    const status = label + ': ' + result.status;
    if (status !== lastStatus) { console.log(new Date().toISOString(), status); lastStatus = status; }
    await pause(10_000);
  }
  throw new Error(label + ': timed out; original tasks and records retained');
}

try {
  let created;
  if (report.articleProjectId) {
    created = await api('/projects/' + report.articleProjectId);
    console.log('RESUME', created.project.id, created.conversation.sessionId);
  } else {
  const topic = await waitFor('research', async () => {
    const topics = await api('/topics?researchRunId=' + report.researchRunId);
    if (topics.items?.length) return { done: true, value: topics.items[0] };
    const history = await api('/research-history?q=' + report.researchRunId);
    const run = history.items?.find(item => item.id === report.researchRunId);
    if (run && ['completed', 'rejected', 'needs_research'].includes(run.data.status)) throw new Error('Research ended without qualified topic: ' + run.data.status + ' ' + run.data.summary);
    return { status: `${run?.data.status}/${run?.executionStatus}` };
  }, 20);
  report.topicId = topic.id;
  await record('topic-real-result', { topic });
  const intent = '这是本地真实链路验收。请读取最新项目与选题交接证据，真实加载创作、editorial、quality及审校所需技能。复用现有简报和证据，不重新大范围探索。写一篇面向普通读者的通用文章，正文600—900字，围绕同一选题说明具体处境、机制、实际建议与边界；不要虚构亲历、数字或引文。保存创作卡与正文，然后提交独立文本审校，按具体问题最小修复并复检，零未解决问题后调用 delivery_save 保存纯文字本地交付包。此轮只验文字，不创建 visual_spec，不生成图片视频，不声称视觉听音通过。无需询问用户，不对外发布。失败保留真实错误，不绕过审校或自行批准。';
  created = await api('/projects', { title: topic.data.title, channel: 'article', topicId: topic.id, idempotencyKey: prefix + ':article', intent });
  }
  const id = created.project.id;
  report.articleProjectId = id;
  report.articleSessionId = created.conversation.sessionId;
  await record('article-admitted', { projectId: id, sessionId: report.articleSessionId, topicId: report.topicId });

  for (const channel of ['article', 'xiaohongshu', 'wechat', 'toutiao']) {
    const prior = (await api('/projects/' + id + '/deliveries')).items?.find(item => item.data.channel === channel);
    if (prior) { console.log('ALREADY DELIVERED', channel, prior.id); continue; }
    if (channel !== 'article') {
      await waitFor('writer-idle', async () => ({ done: (await api('/projects/' + id + '/conversations/capabilities')).status === 'idle', status: 'waiting for previous channel to settle' }), 2);
      const before = await api('/projects/' + id);
      const selected = await api('/projects/' + id + '/channels/select', { channel, expectedRevision: before.project.revision, idempotencyKey: prefix + ':select:' + channel });
      if (selected.conversation.sessionId !== report.articleSessionId) throw new Error('Channel switched the primary session');
      const label = { xiaohongshu: '小红书', wechat: '公众号', toutiao: '头条' }[channel];
      await api('/projects/' + id + '/conversations/messages', { text: `继续同题同一主会话，当前渠道已通过正式接口切换为${channel}（${label}）。以这条新要求为准：正文600—900字。复用冻结证据，写出适合${label}的完整新版本，不能只改标题或照搬原稿；自然通俗、保留事实与时效边界，不虚构亲测。保存正文和当前创作卡，独立文本审校、修复、复检后调用 delivery_save 生成当前渠道的纯文字本地交付包。只验文字，不保存视觉规格，不生成图片或视频，不声称看图听音通过。遇到失败读取真实错误，不绕过质量门禁。`, idempotencyKey: prefix + ':write:' + channel });
    }
    const delivery = await waitFor(channel, async () => {
      const [{ project }, deliveries, reviews] = await Promise.all([api('/projects/' + id), api('/projects/' + id + '/deliveries'), api('/projects/' + id + '/reviews')]);
      const found = deliveries.items?.find(item => item.data.contentHash === project.data.contentHash && item.data.channel === channel);
      // Older manifests identify the channel through their exact content revision.
      const matching = found ?? deliveries.items?.find(item => item.data.contentHash === project.data.contentHash && item.data.reportId === project.data.reviewId && project.data.status === 'delivered');
      if (project.data.channel === channel && matching) return { done: true, value: { project, delivery: matching, reviews: reviews.items } };
      return { status: `revision=${project.revision}, chars=${[...project.data.body].length}, latestReview=${reviews.items?.[0]?.data.status ?? 'none'}, deliveries=${deliveries.total}` };
    }, 20);
    await record('channel-real-delivery', { channel, projectId: id, sessionId: report.articleSessionId, ...delivery });
    console.log('DELIVERED', channel, delivery.project.id, delivery.delivery.id);
  }
  await record('text-chain-complete', { projectId: id, sessionId: report.articleSessionId, channels: ['article', 'xiaohongshu', 'wechat', 'toutiao'] });
} catch (error) {
  await record('content-runner-stopped', { error: error.message });
  console.error(error.message);
  process.exitCode = 1;
}
