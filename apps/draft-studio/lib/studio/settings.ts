import { mkdir, readFile, writeFile, rename, open, link, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { StudioError } from "./repository";
import { digest } from "./domain";
import { searchEndpoints } from "./search";
import { credentialEndpoint, defaultTextModel, textModelPresets, textEnvironmentKey } from './text-models';
const endpoint = z.string().url().refine(value => { const url = new URL(value); return !url.username && !url.password && !url.search && !url.hash && (url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)); }, "服务地址须使用 HTTPS；本机可用 HTTP，地址不含凭据。");
const provider = z.object({ model: z.string().min(1), url: endpoint, apiKey: z.string().optional(), clearKey: z.boolean().optional(), dimensions: z.number().int().min(1).max(4096).optional() }).strict();
const inspectionProvider = provider.extend({ model: z.string() }).refine(value => !value!.apiKey?.trim() || value.clearKey || Boolean(value!.model.trim()), "配置媒体检查密钥时还需填写支持图片的模型。");
export const settingsSchema = z.object({ chat: provider.optional(), image: provider.optional(), embedding: provider.optional(), tts: provider.optional(), search: provider.optional(), inspection: inspectionProvider.optional(), reviewer: provider.nullable().optional() }).strict();
// Private credential history shares the atomic settings write. It is never
// accepted from the public API or included in session/public snapshots.
const storedSettingsSchema=settingsSchema.extend({credentials:z.record(z.string(),z.record(z.string(),z.string())).optional()});
type Settings = z.infer<typeof storedSettingsSchema>;
export type SettingsSnapshot = z.infer<typeof snapshotSchema>;
const mappings = { chat: ["DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL", "DEEPSEEK_MODEL"], image: ["OPENAI_API_KEY", "OPENAI_IMAGE_GENERATIONS_URL", "OPENAI_IMAGE_MODEL"], embedding: ["EMBEDDING_API_KEY", "EMBEDDING_API_URL", "EMBEDDING_MODEL"], tts: ["QWEN_TTS_API_KEY", "QWEN_TTS_URL", "QWEN_TTS_MODEL"], search: ["TAVILY_API_KEY", "SEARCH_API_URL", "SEARCH_MODEL"], inspection: ["INSPECTION_API_KEY", "INSPECTION_API_URL", "INSPECTION_MODEL"] } as const;
const searchEnvironmentKey = (model: string) => model === "duckduckgo" ? "" : process.env.SEARCH_API_KEY ?? (model === "deepseek" ? process.env.DEEPSEEK_SEARCH_API_KEY : process.env.TAVILY_API_KEY) ?? "";
const snapshotProvider = z.object({ model: z.string(), url: endpoint, apiKey: z.string(), dimensions: z.number().int().min(1).max(4096).optional() }).strict();
const snapshotSchema = z.object({ reviewer:snapshotProvider.optional(), chat: snapshotProvider, image: snapshotProvider, embedding: snapshotProvider, tts: snapshotProvider, search: snapshotProvider, inspection: snapshotProvider }).strict();
async function readSnapshot(file: string): Promise<SettingsSnapshot> {
  try { return snapshotSchema.parse(JSON.parse(await readFile(file, "utf8"))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error; throw new StudioError("CONFIG_SNAPSHOT_INVALID", "会话配置损坏，不能替换原配置。"); }
}
/** Publish complete bytes without replacing a snapshot another host already froze. */
async function publishSnapshot(file: string, snapshot: SettingsSnapshot) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(snapshotSchema.parse(snapshot))); await handle.sync(); } finally { await handle.close(); }
    try { await link(temporary, file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  } finally { await unlink(temporary); }
  return readSnapshot(file);
}
export class StudioSettings {
  private cached?: Settings;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(readonly home: string) {}
  async read(): Promise<Settings> {
    if (this.cached) return structuredClone(this.cached);
    try { this.cached = storedSettingsSchema.parse(JSON.parse(await readFile(path.join(this.home, "config", "model-settings.json"), "utf8"))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new StudioError("SETTINGS_INVALID", "本地模型配置无法读取，已停止使用。", 500); this.cached = {}; }
    return structuredClone(this.cached);
  }
  async snapshot():Promise<SettingsSnapshot> {
    const saved = await this.read();
    const chatUrl = saved.chat?.url ?? process.env.MIMO_BASE_URL ?? (process.env.MIMO_API_KEY ? textModelPresets['xiaomimimo-tokenplan'].url : process.env.DEEPSEEK_BASE_URL ?? (process.env.DEEPSEEK_API_KEY ? 'https://api.deepseek.com' : defaultTextModel.url));
    const chatModel = saved.chat?.model ?? (process.env.MIMO_API_KEY || process.env.MIMO_BASE_URL ? process.env.MIMO_MODEL ?? textModelPresets['xiaomimimo-tokenplan'].model : process.env.DEEPSEEK_BASE_URL || process.env.DEEPSEEK_API_KEY ? process.env.DEEPSEEK_MODEL ?? 'deepseek-chat' : defaultTextModel.model);
    const searchModel = saved.search?.model ?? process.env.SEARCH_MODEL ?? (process.env.TAVILY_API_KEY ? "tavily" : "duckduckgo");
    const providers=Object.fromEntries(Object.entries(mappings).map(([key, [secret, url, model]]) => [key, { model: key === 'chat' ? chatModel : saved[key as keyof Settings]?.model ?? process.env[model] ?? ({ image: "gpt-image-2", embedding: "text-embedding-v4", tts: "qwen-audio-3.1-tts-flash", search: searchModel, inspection: "", chat: chatModel }[key]), url: key === 'chat' ? chatUrl : saved[key as keyof Settings]?.url ?? process.env[url] ?? ({ chat: chatUrl, image: "https://api.openai.com/v1/images/generations", embedding: "https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings", tts: process.env.QWEN_TTS_WORKSPACE ? `https://${process.env.QWEN_TTS_WORKSPACE}.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer` : "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer", search: searchEndpoints[searchModel as keyof typeof searchEndpoints] ?? searchEndpoints.duckduckgo, inspection: "https://api.openai.com/v1/chat/completions" }[key]), apiKey: saved[key as keyof Settings]?.apiKey ?? (key === 'chat' ? textEnvironmentKey(chatUrl) : key === "search" ? searchEnvironmentKey(searchModel) : process.env[secret]) ?? "", dimensions: saved[key as keyof Settings]?.dimensions ?? (key === "embedding" ? Number(process.env.EMBEDDING_DIMENSIONS ?? 1024) : undefined) }])) as Record<keyof typeof mappings, { model: string; url: string; apiKey: string; dimensions?: number }>;
    return {...providers,reviewer:saved.reviewer?{model:saved.reviewer.model,url:saved.reviewer.url,apiKey:saved.reviewer.apiKey??'',dimensions:saved.reviewer.dimensions}:undefined};
  }
  async public() { const snapshot = await this.snapshot(),saved=await this.read(); return Object.fromEntries(Object.entries(snapshot).filter(([,value])=>Boolean(value)).map(([key, value]) => [key, { ...value!, apiKey: undefined, savedKeyEndpoints:[...new Set([...Object.entries(saved.credentials?.[key]??{}).filter(([,secret])=>Boolean(secret)).map(([url])=>url),...(value!.apiKey?[credentialEndpoint(value!.url)]:[])])], configured: key === "search" ? value!.model === "duckduckgo" || Boolean(value!.apiKey) || value!.model === "deepseek" && new URL(value!.url).origin === "https://api.deepseek.com" && new URL(snapshot.chat.url).origin === 'https://api.deepseek.com' && Boolean(snapshot.chat.apiKey) : Boolean(value!.apiKey), audioVerified: key === "inspection" ? false : undefined }])); }
  async useQwenEmbedding() {
    const { tts } = await this.snapshot();
    if (!tts.apiKey) throw new StudioError("QWEN_KEY_MISSING", "请先配置 Qwen 语音服务密钥。", 422);
    return this.save({ embedding: { model: "text-embedding-v4", url: "https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings", dimensions: 1024, apiKey: tts.apiKey } });
  }
  /** Private task configuration survives restart without exposing credentials in events. */
  async bindSession(sessionId: string): Promise<SettingsSnapshot> {
    if (!/^draft-[a-z0-9-]+$/i.test(sessionId)) throw new StudioError("BAD_SESSION", "会话标识无效。");
    const directory = path.join(this.home, "config", "sessions"), file = path.join(directory, `${sessionId}.json`);
    try { return await readSnapshot(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new StudioError("CONFIG_SNAPSHOT_INVALID", "会话配置损坏，不能替换原配置。"); }
    await mkdir(directory, { recursive: true });
    return publishSnapshot(file, await this.snapshot());
  }
  describe(snapshot: SettingsSnapshot) {
    return { hash: digest(snapshot), providers: Object.fromEntries(Object.entries(snapshot).filter(([,value])=>Boolean(value)).map(([name, value]) => [name, { model: value!.model, url: value!.url, dimensions: value!.dimensions }])) };
  }
  async freezeSession(sessionId: string, snapshot: SettingsSnapshot) {
    if (!/^draft-[a-z0-9-]+$/i.test(sessionId)) throw new StudioError("BAD_SESSION", "会话标识无效。");
    const directory = path.join(this.home, "config", "sessions"); await mkdir(directory, { recursive: true });
    const file = path.join(directory, `${sessionId}.json`);
    const existing = await publishSnapshot(file, snapshot);
    if (digest(existing) !== digest(snapshot)) throw new StudioError("CONFIG_SNAPSHOT_CONFLICT", "审校原会话配置不一致，不能替换。");
  }
  /** Only called before a new human task on an idle session. Existing work and
   * reviewer/Job snapshots stay frozen. Refresh search too so newly configured
   * credentials work when continuing an old idle research or series session. */
  async refreshTextForTask(sessionId: string) {
    const old = await this.bindSession(sessionId), current = await this.snapshot();
    if (digest(old.chat) === digest(current.chat)&&digest(old.reviewer??null)===digest(current.reviewer??null)&&digest(old.search)===digest(current.search)) return false;
    const directory = path.join(this.home, 'config', 'sessions'), file = path.join(directory, `${sessionId}.json`);
    const history = path.join(directory, 'history'); await mkdir(history, {recursive:true});
    const backup = path.join(history, `${sessionId}-${digest(old)}.json`);
    try { await writeFile(backup, JSON.stringify(old), {mode:0o600,flag:'wx'}); } catch(error) { if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error; }
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify({...old,chat:current.chat,reviewer:current.reviewer,search:current.search}), {mode:0o600,flag:'wx'});await rename(temporary,file);
    return true;
  }
  async save(raw: unknown) {
    const input = settingsSchema.parse(raw);
    const run = this.queue.then(async () => {
      const old = await this.read();
      const snapshot=await this.snapshot();
      old.credentials??={};
      for (const name of Object.keys(input) as (keyof z.infer<typeof settingsSchema>)[]) {
        const credentials=old.credentials[name]??={};
        const previous=old[name]??snapshot[name];
        if(previous)credentials[credentialEndpoint(previous.url)]=previous.apiKey??'';
        if(name==='reviewer'&&input.reviewer===null){delete old.reviewer;continue;}
        const next = input[name]!; const { clearKey, ...values } = next;
        if (name === "search" && !Object.hasOwn(searchEndpoints, next.model)) throw new StudioError("SEARCH_PROVIDER_UNSUPPORTED", "请选择已支持的搜索服务。", 422);
        const target=credentialEndpoint(next.url);
        const apiKey=clearKey?'':next.apiKey?.trim()||(credentials[target]??(name==='chat'?textEnvironmentKey(next.url):name==='search'?searchEnvironmentKey(next.model):''));
        credentials[target]=apiKey;
        old[name] = { ...values, apiKey };
      }
      const directory = path.join(this.home, "config"); await mkdir(directory, { recursive: true });
      const file = path.join(directory, "model-settings.json"), temporary = `${file}.${crypto.randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(old), { mode: 0o600, flag: "wx" }); await rename(temporary, file); this.cached = old;
      return this.public();
    });
    this.queue = run.catch(() => undefined); return run;
  }
}
