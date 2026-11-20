import { writeFile } from "node:fs/promises";
import path from "node:path";
import { PublicHttpError, retryPublicGet } from "../lib/studio/public-network";

export type VoiceWord = { text: string; begin_time: number; end_time: number; begin_index?: number; end_index?: number };
export type VoiceResult = { file: string; words: VoiceWord[]; requestId?: string; model: string; voice: string; rate: number };
type VoiceEvent = { code?: string; request_id?: string; output?: { finish_reason?: string; audio?: { url?: string }; sentence?: { index?: number; words?: VoiceWord[] } } };

/** Parse SSE multiline data fields; timestamp events may repeat the same sentence. */
function voiceEventParser() {
  const words = new Map<string, VoiceWord>();
  let url = "", finished = false, requestId: string | undefined;
  const push = (block: string) => {
    const data = block.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") return;
    const event = JSON.parse(data) as VoiceEvent;
    if (event.code) throw new Error(`语音服务返回错误（${event.code}）。`);
    requestId = event.request_id || requestId;
    const output = event.output;
    if (output?.finish_reason === "stop") finished = true;
    if (output?.audio?.url) url = output.audio.url;
    for (const word of output?.sentence?.words ?? []) {
      if (!word.text || !Number.isFinite(word.begin_time) || !Number.isFinite(word.end_time) || word.begin_time < 0 || word.end_time <= word.begin_time) throw new Error("语音字时间戳无效。");
      words.set(`${output?.sentence?.index ?? 0}:${word.begin_index ?? word.begin_time}:${word.end_index ?? word.end_time}`, word);
    }
  };
  const complete = () => finished && !!url && words.size > 0;
  const result = () => {
    if (!finished || !url || !words.size) throw new Error("语音流不完整，缺少完成标记、完整音频或字时间戳。");
    const result = [...words.values()].sort((a, b) => a.begin_time - b.begin_time);
    // Provider timestamps must be request-global; sentence-local resets are ambiguous.
    const ordered = [...words.values()];
    if (ordered.some((word, index) => index > 0 && word.begin_time < ordered[index - 1].begin_time)) throw new Error("语音时间戳跨句回退，不能可靠同步。");
    return { url, words: result, requestId };
  };
  return { push, complete, result };
}

export function parseVoiceEvents(text: string): { url: string; words: VoiceWord[]; requestId?: string } {
  const parser = voiceEventParser();
  for (const block of text.replace(/\r\n/g, "\n").split("\n\n")) parser.push(block);
  return parser.result();
}

/** A finished SSE event is the protocol boundary; EOF may be delayed or reset.
 * Never repeat the paid POST to recover an already completed synthesis. */
export async function readVoiceEvents(response: Response, limit = 32 * 1024 * 1024) {
  if (!response.body) throw new Error("语音服务返回空响应。");
  const reader = response.body.getReader(), decoder = new TextDecoder(), parser = voiceEventParser();
  let pending = "", size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        pending += decoder.decode();
        if (pending.trim()) parser.push(pending.replace(/\r\n/g, "\n"));
        return parser.result();
      }
      size += value.byteLength;
      if (size > limit) throw new Error("语音响应超过大小限制。");
      pending += decoder.decode(value, { stream: true });
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(pending))) {
        parser.push(pending.slice(0, boundary.index).replace(/\r\n/g, "\n"));
        pending = pending.slice(boundary.index + boundary[0].length);
      }
      if (parser.complete()) return parser.result();
    }
  } finally {
    // A remote cancellation handshake must not hold up the saved result.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function limitedVoiceBody(response: Response, limit: number): Promise<Buffer> {
  if (!response.body) throw new Error("语音服务返回空响应。");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("语音响应超过大小限制。");
      chunks.push(value);
    }
  } catch (error) { void reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}

export function voiceSettings() {
  const workspace = process.env.QWEN_TTS_WORKSPACE || "llm-qmorzghvt3s1kusf";
  if (!/^llm-[a-z0-9]+$/.test(workspace)) throw new Error("语音业务空间配置无效。");
  const rate = Number(process.env.QWEN_TTS_RATE || 1);
  if (!Number.isFinite(rate) || rate < 0.5 || rate > 2) throw new Error("语音语速必须在0.5至2之间。");
  return { workspace, model: process.env.QWEN_TTS_MODEL || "qwen-audio-3.1-tts-flash", voice: process.env.QWEN_TTS_VOICE || "longxiaoxia_v3.1", rate };
}

/** Only narration is sent to the configured Bailian workspace; credentials never enter artifacts. */
export type VoiceConnection = { apiKey: string; url: string; model: string; voice: string; rate: number };
export async function requestVoice(text: string, config: VoiceConnection, signal?: AbortSignal) {
  const apiKey = config.apiKey;
  if (!apiKey) throw new Error("请配置服务端 QWEN_TTS_API_KEY 后生成配音视频。");
  if (!text.trim() || [...text].length > 3000) throw new Error("单幕口播为空或过长。");
  const response = await fetch(config.url, {
    method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-DashScope-SSE": "enable" },
    body: JSON.stringify({ model: config.model, input: { text, voice: config.voice, format: "wav", sample_rate: 24000, rate: config.rate, language_hints: ["zh"], word_timestamp_enabled: true } }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000), redirect: "error",
  });
  if (!response.ok) throw new Error(`语音合成失败（HTTP ${response.status}），请检查业务空间、模型与音色权限。`);
  return readVoiceEvents(response);
}
export async function downloadVoice(parsed: { url: string }, signal?: AbortSignal) {
  const url = new URL(parsed.url);
  if (!/^dashscope-result-[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname) || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) throw new Error("语音下载地址不属于可信阿里云结果存储。");
  // The API may return HTTP signed OSS URLs; always download over TLS with no auth header.
  url.protocol = "https:";
  const deadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000);
  // Retry only this idempotent download, never the paid synthesis request.
  const bytes = await retryPublicGet(async () => {
    const audio = await fetch(url, { signal: deadline, redirect: "error" });
    if (!audio.ok) {
      await audio.body?.cancel();
      throw new PublicHttpError(audio.status, audio.headers.get("retry-after") ?? undefined);
    }
    return limitedVoiceBody(audio, 40 * 1024 * 1024);
  }, deadline);
  if (bytes.subarray(0, 4).toString() !== "RIFF" || bytes.subarray(8, 12).toString() !== "WAVE") throw new Error("语音服务未返回有效WAV音频。");
  return bytes;
}
export async function synthesizeVoice(text: string, directory: string, index: number): Promise<VoiceResult> {
  const settings = voiceSettings();
  const parsed = await requestVoice(text, { ...settings, apiKey: process.env.QWEN_TTS_API_KEY ?? "", url: process.env.QWEN_TTS_URL || `https://${settings.workspace}.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer` });
  const bytes = await downloadVoice(parsed);
  const file = path.join(directory, `voice-${index}.wav`);
  await writeFile(file, bytes, { mode: 0o600 });
  return { file, words: parsed.words, requestId: parsed.requestId, model: settings.model, voice: settings.voice, rate: settings.rate };
}

/** Short readable cues following actual word timestamps, including cover and scene offsets. */
export function voiceCues(words: VoiceWord[], offset: number): Array<{ text: string; start: number; end: number }> {
  const cues: Array<{ text: string; start: number; end: number }> = [];
  let text = "", start = 0, end = 0;
  const flush = () => {
    if (text) cues.push({ text, start: offset + start, end: offset + end });
    text = "";
  };
  for (const word of words) {
    // Qwen can attach the previous sentence's punctuation to the next spoken word.
    const leading = word.text.match(/^[，。！？；：、,.!?;:]+/)?.[0] || "";
    const spoken = word.text.slice(leading.length);
    if (leading && text) {
      text += leading;
      if (/[。！？；.!?;]/.test(leading) || [...text].length >= 14) flush();
    } else if (leading && cues.length) cues[cues.length - 1].text += leading;
    if (!spoken) continue;
    if (text && ([...text].length + [...spoken].length > 28 || end - start >= 5)) flush();
    if (!text) start = word.begin_time / 1000;
    text += spoken; end = word.end_time / 1000;
    if (/[。！？；.!?;]$/.test(spoken) || (/[，、,:：]$/.test(spoken) && [...text].length >= 14)) flush();
  }
  flush();
  return cues;
}

export function voiceSrt(cues: Array<{ text: string; start: number; end: number }>): string {
  const stamp = (seconds: number) => new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23).replace(".", ",");
  return cues.map((cue, index) => `${index + 1}\n${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.text}\n`).join("\n");
}
