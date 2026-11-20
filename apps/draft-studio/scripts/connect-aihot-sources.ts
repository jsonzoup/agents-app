import path from 'node:path';
import { homedir } from 'node:os';
import { StudioRepository } from '../lib/studio/repository';
import { sourceCatalog, discoverFeed, discoveredArticleUrl, saveDiscoveredCandidates, verifyFeed, type SourceFeed } from '../lib/studio/sources';
import { verifyAIHotConnection } from '../lib/studio/aihot-verification';

// Explicit user-requested integration only; no generation/model calls or catalog-wide migrations.
if (!process.argv.includes('--apply')) throw new Error('Use --apply to add these two sources and verify a public AiNews article.');
const repo = new StudioRepository(path.join(process.env.DRAFT_STUDIO_HOME || path.join(homedir(), 'xhs-home'), 'db/workspace.sqlite'));
try {
  for (const id of ['aihot', 'ainews']) {
    const catalog = sourceCatalog.find(item => item.id === id)!;
    const old = repo.get<SourceFeed>('source_feed', id) ?? repo.list<SourceFeed>('source_feed', { equals: { url: catalog.data.url }, limit: 1 }).items[0];
    if (repo.isDeleted('source_feed', id) || old?.data.disabledByUser) { console.log(JSON.stringify({ id, status: 'user_disabled_preserved' })); continue; }
    const source = old ?? repo.put<SourceFeed>('source_feed', id, catalog.data, 0);
    if (id === 'aihot') {
      const result = await verifyAIHotConnection(repo, AbortSignal.timeout(70000));
      console.log(JSON.stringify({ id, ...result }));
      continue;
    }
    const signal = AbortSignal.timeout(60000);
    const links = (await discoverFeed(source.data, signal)).filter(link => discoveredArticleUrl(source.data, link.url));
    saveDiscoveredCandidates(repo, source.id, links);
    if (!links.length) throw new Error('AiNews has no eligible public article.');
    const feed = await verifyFeed(repo, source.id, links[0].url, signal);
    const document = repo.get<{ title: string; text: string }>('document_version', feed.data.verifiedDocument!)!;
    console.log(JSON.stringify({ id: source.id, status: feed.data.status, enabled: feed.data.enabled, discovered: links.length,
      sample: links[0].url, title: document.data.title, characters: document.data.text.length }));
  }
} finally { repo.close(); }
