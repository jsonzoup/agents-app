// Isolated temporary data only: no user workspace, external models or running server.
import { test, expect, afterAll } from 'bun:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceDatabase } from '../lib/workspace-database';

const root = await mkdtemp(path.join(tmpdir(), 'draft-sqlite-'));
const originalHome = process.env.DRAFT_STUDIO_HOME;
process.env.DRAFT_STUDIO_HOME = root;
const store = await import('../lib/store');
const { monthFolder } = await import('../lib/storage-layout');
const { artifactPath } = await import('../lib/artifact-storage');
const empty = () => ({ version: 2, sources: [], topics: [], drafts: [], sites: [], runs: [], topicRuns: [], entities: [], relations: [], settings: { frequencyHours: 24, topicsPerRun: 6, topicMix: {}, autoCollect: false } });
const draft = () => ({ id: 'draft-1', title: '中文文章', body: '第一版', updatedAt: '2026-11-01', imageFile: 'draft-1-cover.png', copilotMessages: [{ id: 'msg-1', role: 'assistant', text: '工作记录', createdAt: '2026-11-01', status: '完成', toolEvents: [{ id: 'tool-1', action: 'get_context', status: '完成' }] }] });
afterAll(async () => {
  if (originalHome === undefined) delete process.env.DRAFT_STUDIO_HOME; else process.env.DRAFT_STUDIO_HOME = originalHome;
  await rm(root, { recursive: true, force: true });
});

test('SQLite persists independent entities, messages, events, media references and article versions', () => {
  const file = path.join(root, 'records.sqlite');
  let database = new WorkspaceDatabase(file);
  const workspace = empty(); workspace.drafts.push(draft());
  database.initialize(workspace);
  expect(database.read().workspace).toEqual(workspace);
  database.close(); database = new WorkspaceDatabase(file);
  let snapshot = database.read(); snapshot.workspace.drafts[0].copilotMessages[0].text = '新进度';
  database.save(snapshot.workspace, snapshot.revision);
  const raw = new DatabaseSync(file);
  expect(raw.prepare('SELECT COUNT(*) AS n FROM article_versions').get().n).toBe(1);
  expect(raw.prepare('SELECT COUNT(*) AS n FROM media_files').get().n).toBe(1);
  expect(JSON.parse(raw.prepare("SELECT payload FROM workspace_records WHERE collection='drafts'").get().payload).copilotMessages).toEqual([]);
  snapshot = database.read(); snapshot.workspace.drafts[0].body = '第二版'; database.save(snapshot.workspace, snapshot.revision);
  expect(raw.prepare('SELECT COUNT(*) AS n FROM article_versions').get().n).toBe(2);
  expect(database.read().workspace.drafts[0].copilotMessages[0].toolEvents).toHaveLength(1);
  raw.close(); database.close();
});

test('stale writes and invalid batches roll back without losing committed content', () => {
  const file = path.join(root, 'rollback.sqlite');
  const first = new WorkspaceDatabase(file), second = new WorkspaceDatabase(file);
  first.initialize(empty());
  const stale = second.read(), latest = first.read();
  latest.workspace.topics.push({ id: 'topic-1', title: '已提交' }); first.save(latest.workspace, latest.revision);
  expect(() => second.save(stale.workspace, stale.revision)).toThrow('另一个进程');
  const snapshot = first.read(); snapshot.workspace.topics.push({ id: 'topic-1', title: '重复' });
  expect(() => first.save(snapshot.workspace, snapshot.revision)).toThrow('重复 ID');
  expect(first.read().workspace.topics).toEqual([{ id: 'topic-1', title: '已提交' }]);
  first.close(); second.close();
});

test('invalid initial data never commits the initialized marker; retry can import intact data', () => {
  const database = new WorkspaceDatabase(path.join(root, 'invalid-import.sqlite'));
  const invalid = empty(); invalid.topics.push({ id: 'same' }, { id: 'same' });
  expect(() => database.initialize(invalid)).toThrow('重复 ID');
  expect(database.initialized).toBe(false);
  database.initialize(empty()); expect(database.read().workspace).toEqual(empty());
  database.close();
});

test('legacy JSON is backed up verbatim once, subsequent writes only update SQLite', async () => {
  const legacy = { ...empty(), settings: { frequencyHours: 24, topicsPerRun: 6, autoCollect: false } };
  const text = JSON.stringify(legacy);
  await writeFile(path.join(root, 'workspace.json'), text);
  await store.ensureHome();
  const status = await store.workspaceStorageStatus();
  expect(status.engine).toBe('SQLite');
  expect(await readFile(path.join(root, status.migration.backup), 'utf8')).toBe(text);
  await store.readWorkspace();
  await Promise.all(Array.from({ length: 12 }, () => store.updateWorkspace(w => { w.settings.topicsPerRun += 1; }, { writeMirrors: false })));
  expect((await store.readWorkspace()).settings.topicsPerRun).toBe(18);
  expect(await readFile(path.join(root, 'workspace.json'), 'utf8')).toBe(text);
  const backupFolders = await readdir(path.join(root, 'backups'));
  expect(await readdir(path.join(root, 'backups', backupFolders[0]))).toHaveLength(1);
});

test('new artifacts use indexed UTC month paths, old files are read without moving or scanning', async () => {
  const media = path.join(root, 'media');
  await mkdir(media, { recursive: true });
  await writeFile(path.join(media, 'old.png'), 'legacy');
  expect(await artifactPath(media, 'old.png')).toBe(path.join(media, 'old.png'));
  const target = await artifactPath(media, 'new.png', true);
  expect(target).toBe(path.join(media, monthFolder(), 'new.png'));
  await writeFile(target, 'new');
  expect(await artifactPath(media, 'new.png')).toBe(target);
  // A recorded past month is resolved directly; it never depends on today's date.
  const database = new WorkspaceDatabase(store.workspaceDatabasePath);
  database.registerArtifact('media', 'past.png', '2020/01/past.png'); database.close();
  await mkdir(path.join(media, '2020', '01'), { recursive: true });
  await writeFile(path.join(media, '2020', '01', 'past.png'), 'past');
  expect(await readFile(await artifactPath(media, 'past.png'), 'utf8')).toBe('past');
  expect(monthFolder(new Date('2026-12-31T23:59:59Z'))).toBe('2026/12');
  expect(monthFolder(new Date('2027-01-01T00:00:00Z'))).toBe('2027/01');
  await expect(artifactPath(media, '../escape.png', true)).rejects.toThrow('无效');
  await expect(artifactPath(media, 'C:\\escape.png', true)).rejects.toThrow('无效');
});

test('a copied Home resolves archived paths without machine-specific absolute references', async () => {
  const copy = path.join(root, 'relocated');
  await mkdir(copy);
  // Every connection is closed; no WAL data is omitted by this offline copy.
  await mkdir(path.join(copy, 'db')); await cp(store.workspaceDatabasePath, path.join(copy, 'db', 'workspace.sqlite'));
  await cp(path.join(root, 'media'), path.join(copy, 'media'), { recursive: true });
  expect(await readFile(await artifactPath(path.join(copy, 'media'), 'new.png'), 'utf8')).toBe('new');
});
