import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { api, report } from './live-chain-api.mjs';

// Read-only verification of packages produced by the real application. This
// script never writes content, reviews or delivery records to the service.
const id = process.env.LIVE_PROJECT_ID || report.articleProjectId;
if (!id) throw new Error('No admitted article project');
const result = await api('/projects/' + id + '/deliveries');
const project = await api('/projects/' + id);
if (project.conversation.sessionId !== (process.env.LIVE_SESSION_ID || report.articleSessionId)) throw new Error('Primary session changed');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const checks = [];
for (const row of result.items) {
  const bundle = row.data.assets.find(asset => asset.role === 'delivery_bundle');
  if (!bundle) throw new Error('Delivery has no bundle: ' + row.id);
  const response = await fetch(report.origin + '/api/studio/assets/' + bundle.id);
  if (!response.ok) throw new Error('Bundle download failed: ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hash(bytes) !== bundle.sha256) throw new Error('Bundle hash mismatch');
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const manifest = JSON.parse(await zip.file('manifest.json').async('string'));
  const markdown = await zip.file('article.md').async('string');
  if (manifest.channel !== row.data.channel || manifest.contentHash !== row.data.contentHash || manifest.reportId !== row.data.reportId) throw new Error('Manifest does not match delivery');
  if (markdown !== '# ' + row.data.title + '\n\n' + row.data.body + '\n') throw new Error('Article bytes do not match delivery');
  if (hash(JSON.stringify({ title: row.data.title, body: row.data.body })) !== manifest.contentHash) throw new Error('Content hash mismatch');
  const markdownAsset = manifest.artifacts.find(asset => asset.role === 'article_delivery');
  if (!markdownAsset || hash(markdown) !== markdownAsset.sha256) throw new Error('Markdown asset hash mismatch');
  let quotes = 0;
  for (const ref of [...manifest.evidence.supports, ...manifest.evidence.refutes]) {
    const document = JSON.parse(await zip.file(`evidence/${ref.documentId}-${ref.documentVersion}.json`).async('string'));
    if (document.version !== ref.documentVersion || hash(document.text) !== document.hash || !document.paragraphs.some(p => p.id === ref.paragraphId && p.text.includes(ref.quote))) throw new Error('Bundled evidence is not exact');
    quotes++;
  }
  if (!quotes || !manifest.coverage.text || manifest.coverage.video || manifest.coverage.audio) throw new Error('Invalid text-only coverage');
  checks.push({ deliveryId: row.id, channel: manifest.channel, contentHash: manifest.contentHash, bundleHash: hash(bytes), bytes: bytes.length, quotes, textCharacters: [...row.data.body].length, bodyCharacters: [...row.data.body.replace(/\s/g, '')].length, reportId: manifest.reportId, sessionId: project.conversation.sessionId });
}
for (const channel of ['article', 'xiaohongshu', 'wechat', 'toutiao']) if (!checks.some(check => check.channel === channel)) console.log('PENDING', channel);
for (const check of checks) if (checks.some(other => other.channel !== check.channel && other.contentHash === check.contentHash)) throw new Error('Channels reused identical content');
const output = { verifiedAt: new Date().toISOString(), projectId: id, sessionId: project.conversation.sessionId, complete: ['article', 'xiaohongshu', 'wechat', 'toutiao'].every(channel => checks.some(check => check.channel === channel)), checks };
await fs.writeFile(new URL('../' + (process.env.LIVE_PACKAGES_FILE || 'LIVE_FULL_CHAIN_PACKAGES.json'), import.meta.url), JSON.stringify(output, null, 2));
console.log(JSON.stringify(output));
