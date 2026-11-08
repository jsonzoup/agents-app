import {seedEditorial,narrative,observations} from "./fixtures/editorial";
import { test, expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StudioRepository, type StudioJob } from '../lib/studio/repository';
import { StudioService } from '../lib/studio/service';

test('cross-conversation progress exposes safe actions; unknown retry is a stable blocked result', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'studio-voice-discovery-'));
  const repo = new StudioRepository(path.join(home, 'db.sqlite')), service = new StudioService(home, repo);
  try {
    const { project, conversation } = service.createProject('fixture', 'article', 'create');
    seedEditorial(service,project.id);
    const chat = repo.newConversation('project', project.id), signal = new AbortController().signal;
    repo.put('job', 'unknown', { kind: 'voice_generate', ownerType: 'project', ownerId: project.id, conversationId: conversation.id, state: 'failed', submission: 'unknown', input: { sceneId: 's1', contentRevision: 1 }, config: {}, checkpoint: { secret: 'signed-url' } }, 0);
    repo.put('job', 'foreign', { kind: 'voice_generate', ownerType: 'project', ownerId: 'another', state: 'failed', input: {}, config: {} }, 0);
    const tools = service.tools(chat), args = tools.progress_read.schema.parse({ kind: 'voice_generate' });
    const progress = await tools.progress_read.execute(args, signal) as { jobs: { total: number; items: any[] } };
    expect(progress.jobs.total).toBe(1);
    expect(progress.jobs.items[0]).toMatchObject({ id: 'unknown', target: { sceneId: 's1' }, retry: { allowed: false } });
    expect(JSON.stringify(progress)).not.toContain('signed-url');
    for (let i = 0; i < 3; i++) expect(await tools.job_retry.execute({ jobId: 'unknown', idempotencyKey: `retry-${i}` }, signal)).toMatchObject({ blocked: true, data: { state: 'failed' } });
    expect(repo.get('job', 'unknown')?.revision).toBe(1);
    expect(() => service.jobs.retry('unknown', 'direct')).toThrow('不能盲目重试');
    await expect(tools.job_read.execute({ jobId: 'foreign' }, signal)).rejects.toThrow('不能访问');
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});

test('identical narration reuses intact prior-version bytes despite newer unknown task; no network or synthesis', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'studio-voice-reuse-'));
  const repo = new StudioRepository(path.join(home, 'db.sqlite')), service = new StudioService(home, repo);
  const original = globalThis.fetch; let requests = 0;
  globalThis.fetch = (async () => { requests++; throw new Error('No network allowed'); }) as unknown as typeof fetch;
  try {
    await service.settings.save({ tts: { apiKey: 'fixture', model: 'fixture', url: 'http://127.0.0.1:1/tts' } });
    const { project, conversation } = service.createProject('fixture', 'article', 'create');
    const config = service.settings.describe(await service.settings.bindSession(conversation.sessionId));
    const words = [{ text: 'same', begin_time: 0, end_time: 1000 }];
    const wav = Buffer.alloc(44); wav.write('RIFF'); wav.write('WAVE', 8);
    const save = (bytes: Buffer, role: string) => service.artifacts.save({ ownerType: 'project', ownerId: project.id, bytes, role, title: role, extension: 'bin', mime: 'application/octet-stream', sourceRevision: 1 });
    const audio = await save(wav, 'narration'), timing = await save(Buffer.from(JSON.stringify({ sceneId: 's1', words })), 'word_timestamps');
    const input = { projectId: project.id, sessionId: conversation.sessionId, contentRevision: 1, sceneId: 's1', narration: 'same', voice: 'fixture', rate: 1, operationId: 'old' };
    repo.put<StudioJob>('job', 'paid', { kind: 'voice_generate', ownerType: 'project', ownerId: project.id, conversationId: conversation.id, state: 'succeeded', input, config, result: { audioAssetId: audio.id, timestampAssetId: timing.id } }, 0);
    const next = repo.put('project', project.id, project.data, project.revision);
    repo.put('video_script', project.id, { scenes: [{ id: 's1', narration: 'same' }] }, 0);
    repo.put<StudioJob>('job', 'unknown', { kind: 'voice_generate', ownerType: 'project', ownerId: project.id, state: 'failed', submission: 'unknown', input: { ...input, contentRevision: next.revision }, config }, 0);
    seedEditorial(service,project.id);
    const chat = repo.newConversation('project', project.id), tools = service.tools(chat), signal = new AbortController().signal;
    const args = { sceneId: 's1', narration: 'same', voice: 'fixture', rate: 1, expectedRevision: next.revision, idempotencyKey: 'recover' };
    const submitted = ((await service.recoverExistingVoices(project.id, ['s1'])).results[0]) as { id: string };
    const result = await service.jobs.wait(submitted.id, 3000);
    expect(result.data.state).toBe('succeeded');
    expect((result.data.input as any).reuseFromJobId).toBe('paid');
    const ids = result.data.result as { audioAssetId: string; timestampAssetId: string; subtitleAssetId: string };
    for (const id of Object.values(ids).filter(id => typeof id === 'string' && repo.get('asset', id))) expect(repo.get('asset', id)?.data.sourceRevision).toBe(next.revision);
    expect((await service.artifacts.read(ids.audioAssetId)).bytes).toEqual(wav);
    expect(JSON.parse((await service.artifacts.read(ids.timestampAssetId)).bytes.toString()).words).toEqual(words);
    expect(requests).toBe(0);
    expect(repo.get('job', 'unknown')?.data.submission).toBe('unknown');
    expect((await (service as any).buildTools(conversation).voice_generate_submit.execute({ ...args, idempotencyKey: 'again' }, signal) as any).id).toBe(submitted.id);
    const script = repo.get('video_script', project.id)!;
    repo.put('video_script', project.id, { scenes: [{ id: 's1', narration: 'different' }] }, script.revision);
    expect(await (service as any).buildTools(conversation).voice_generate_submit.execute({ ...args, narration: 'different', reuseOnly: true, idempotencyKey: 'no-new-charge' }, signal)).toMatchObject({ blocked: true });
    expect(requests).toBe(0);
  } finally { globalThis.fetch = original; await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
