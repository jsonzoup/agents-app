import { test, expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StudioAIHot, aihotRequest, aihotQuerySchema } from '../lib/studio/aihot';
import { StudioRepository } from '../lib/studio/repository';
import { StudioService } from '../lib/studio/service';
import { digest } from '../lib/studio/domain';
import { sourceCatalog, discoveredArticleUrl, extractPublicHtml } from '../lib/studio/sources';
import { checkAIHotCategories, verifyAIHotConnection } from '../lib/studio/aihot-verification';
import { aihotCategories } from '../lib/studio/aihot-categories';
import { sourceEnablement } from '../lib/studio/source-management';

const categoryResponse = (category: string) => ({query:{mode:'all',category,window:'7d'},items:[{title:'真实分类条目',category,links:{aihot:'https://aihot.news/items/example',original:'https://example.com/original'},source:{name:'原始作者'},publishedAt:'2026-11-11T10:00:00Z'}]});
test('category verification checks real data shape, does not approve mismatches, and never enables full-text collection', async()=>{
 const signal=new AbortController().signal,seen:string[]=[];
 const call=async(request:ReturnType<typeof aihotRequest>)=>{const category=String(request.arguments.category);seen.push(category);return categoryResponse(category);};
 const home=await mkdtemp(path.join(tmpdir(),'aihot-verify-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try{
  const feed=sourceCatalog.find(item=>item.id==='aihot')!;repo.put('source_feed','aihot',{...feed.data,disabledByUser:true},0);
  const result=await verifyAIHotConnection(repo,signal,call);expect(result.status).toBe('connected');expect(seen).toEqual(aihotCategories.map(item=>item.id));
  expect(repo.get('source_connection','aihot')?.data).toEqual(result);
  const saved=repo.get<any>('source_feed','aihot')!;expect(saved.data).toMatchObject({status:'connected',enabled:false,disabledByUser:true});expect(sourceEnablement(repo,'aihot',saved.data).canEnable).toBe(false);
  const bad=await checkAIHotCategories(signal,async request=>{const c=String(request.arguments.category);return c==='opinion'?categoryResponse('paper'):c==='tip'?{query:{mode:'all',category:c,window:'7d'},items:[]}:categoryResponse(c);});
  expect(bad.status).toBe('degraded');expect(bad.categories.filter(item=>item.status==='failed').map(item=>item.category)).toEqual(['tip','opinion']);
  expect(bad.categories.filter(item=>item.status==='passed')).toHaveLength(4);
  const before=repo.get('source_connection','aihot')!.revision;
  await expect(verifyAIHotConnection(repo,signal,async request=>{const old=repo.get<any>('source_feed','aihot')!;repo.put('source_feed',old.id,old.data,old.revision);return categoryResponse(String(request.arguments.category));})).rejects.toThrow('检测期间');
  expect(repo.get('source_connection','aihot')!.revision).toBe(before);
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test('AIHot validates action arguments and preserves official MCP parameter names', () => {
  const query = (raw: object) => aihotRequest(aihotQuerySchema.parse({ questionId: 'same-problem', ...raw }));
  expect(query({ action: 'search', q: 'Karpathy', category: 'opinion' })).toEqual({ name: 'aihot_search', arguments: { q: 'Karpathy', category: 'opinion', limit: 8 } });
  expect(query({ action: 'hot', limit: 30 }).arguments.limit).toBe(10);
  expect(query({ action: 'models' })).toEqual({ name: 'web_models', arguments: {} });
  expect(query({action:'latest',category:'opinion'}).arguments.mode).toBe('all');
  expect(query({action:'latest',category:'opinion',mode:'selected'}).arguments.mode).toBe('selected');
  expect(() => query({ action: 'prices', q: 'wrong' })).toThrow('不适用');
  expect(() => query({ action: 'search' })).toThrow('需要');
  expect(() => query({ action: 'daily', q: 'unrelated' })).toThrow('不适用');
});

test('all six AI activity categories reach the official all-items MCP feed', () => {
  for (const category of ['tip', 'ai-products', 'industry', 'paper', 'ai-models', 'opinion']) {
    const request = aihotRequest(aihotQuerySchema.parse({ questionId: 'same-problem', action: 'latest', mode: 'all', window: '7d', category, limit: 8 }));
    expect(request).toEqual({ name: 'aihot_get_latest', arguments: { mode: 'all', window: '7d', category, limit: 8 } });
  }
});

test('AIHot cache is shared across questions, expires, and never caches failures or aborted work', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'studio-aihot-')), repo = new StudioRepository(path.join(home, 'db.sqlite'));
  let calls = 0;
  const a = new StudioAIHot(repo, async () => { calls++; return { items: [{ links: { story: 'https://aihot.news/story/event-one' } }] }; });
  try {
    const signal = new AbortController().signal;
    await expect(a.query({ questionId: 'q', action: 'story', publicId: 'guessed' }, signal)).rejects.toThrow('先获取');
    expect(calls).toBe(0);
    await a.query({ questionId: 'q', action: 'hot' }, signal);
    expect((await a.query({ questionId: 'q2', action: 'hot' }, signal)).cached).toBe(true);
    expect(calls).toBe(1);
    await a.query({ questionId: 'q', action: 'story', publicId: 'event-one' }, signal);
    const hot = repo.list<any>('aihot_cache', { limit: 10 }).items.find(item => item.id === digest(aihotRequest(aihotQuerySchema.parse({ questionId: 'q', action: 'hot' }))))!;
    repo.put('aihot_cache', hot.id, { ...hot.data, fetchedAt: '2000-01-01T00:00:00Z' }, hot.revision);
    await a.query({ questionId: 'q', action: 'hot' }, signal); expect(calls).toBe(3);
    const failing = new StudioAIHot(repo, async () => { throw new Error('offline'); });
    await expect(failing.query({ questionId: 'q', action: 'search', q: 'OpenAI' }, signal)).rejects.toThrow('offline');
    expect(repo.list('aihot_cache').total).toBe(2);
    const abort = new AbortController(); abort.abort();
    await expect(a.query({ questionId: 'q', action: 'hot' }, abort.signal)).rejects.toThrow();
    expect(calls).toBe(3);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test('AiNews extracts visible article body without unused login translations and retains real paywall gates', () => {
  const url = 'https://www.ainews.com/p/ai-in-business';
  const body = 'AI changes the economics of a business. '.repeat(30);
  const markup = `<script>{"translation":"Please subscribe to continue"}</script><div class="dream-post-content-doc"><p>${body}</p></div><footer>Subscribe</footer>`;
  expect(extractPublicHtml(markup, url)).toBe(body.trim());
  expect(() => extractPublicHtml(markup + '<div class="paywall">Please subscribe to continue</div>', url)).toThrow('限制');
  expect(() => extractPublicHtml(markup + '<script type="application/ld+json">{"isAccessibleForFree":false}</script>', url)).toThrow('限制');
  const feed = sourceCatalog.find(item => item.id === 'ainews')!.data;
  expect(discoveredArticleUrl(feed, url)).toBe(true);
  expect(discoveredArticleUrl(feed, 'https://www.ainews.com/hello-agents')).toBe(false);
  expect(discoveredArticleUrl(sourceCatalog.find(item => item.id === 'aihot')!.data, 'https://aihot.news/items/a')).toBe(false);
});

test('AIHot is available in work scopes and skill snapshots, while frozen reviews cannot query it', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'studio-aihot-scopes-')), repo = new StudioRepository(path.join(home, 'db.sqlite')), service = new StudioService(home, repo);
  try {
    const research = service.createResearch('AI research', 'r');
    const batch=service.recognizeSources(['aihot'],'aihot-no-fulltext');
    expect(batch.items).toHaveLength(0);expect(batch.skipped[0].id).toBe('aihot');
    expect(service.tools(research.conversation).aihot_query).toBeDefined();
    expect(service.personaBinding(research.conversation).skills).toContain('draft-studio-aihot');
    const saved = repo.get<any>('assistant_binding', research.conversation.id)!;
    const legacy = { ...saved.data }; delete legacy.sourceToolsVersion;
    repo.put('assistant_binding', research.conversation.id, legacy, saved.revision);
    const migrated = service.personaBinding(research.conversation);
    expect(migrated.root).not.toBe(legacy.root);
    expect(migrated.sourceToolsVersion).toBe('aihot-v1');
    expect(repo.get<any>('assistant_binding_history', research.conversation.id)?.data.root).toBe(legacy.root);
    const project = service.createProject('AI article', 'article', 'p');
    expect(service.tools(project.conversation).aihot_query).toBeDefined();
    repo.put('hotspot_run', research.run.id, { status: 'draft' }, 0);
    const review = repo.conversation('research', 'review:aihot');
    expect(service.tools(review).aihot_query).toBeUndefined();
    const profile = service.persona.current();
    profile.data.areas.common.tools = profile.data.areas.common.tools.filter(name => name !== 'aihot_query');
    service.persona.save(profile.data, profile.revision, Object.values(profile.data.areas).flatMap(area => area.tools));
    service.persona.enableNewHotspotTools();
    expect(service.persona.current().data.areas.common.tools).not.toContain('aihot_query');
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 15000);
