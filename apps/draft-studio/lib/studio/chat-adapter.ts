import { LlmAdapter, LlmError, attributionHeaders, ToolCallId, offloadedImageText, resolveRetryPolicy, type GenerateOptions, type StreamChunk, type ResolvedRetryPolicy } from "@deepseek-ai/dsh-llm";
import type {ImageAttachmentRef} from '@deepseek-ai/dsh-attachment';
import { isMiMoEndpoint, textModelLimits } from './text-models';
import {miMoToolSchema} from './model-schema';

/** Classify at the transport boundary so the official Harness retry plugin can
 * recover the failed model step without replaying completed business tools. */
function connectionError(error: unknown, signal: AbortSignal): LlmError {
  const code = signal.aborted ? "TIMEOUT" : "TRANSPORT";
  const networkCode = (error as { cause?: { code?: unknown } })?.cause?.code;
  const hint = typeof networkCode === "string" && ["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"].includes(networkCode) ? `（${networkCode}）` : "";
  return new LlmError(code === "TIMEOUT" ? "文本模型连接或响应超时，请稍后继续原研究。" : `文本模型连接中断${hint}，请检查网络后继续原研究；已有资料与进度已保留。`, code);
}

/** Only known structured codes become public diagnostics; provider prose may
 * echo credentials, prompts or article text and must never enter session logs. */
function contentRejection(error: unknown, bigmodel: boolean, status?: number): LlmError | undefined {
  if (!error || typeof error !== 'object') return;
  const { code, type } = error as { code?: unknown; type?: unknown };
  const rejected = (bigmodel && String(code) === '1301') || [code, type].some(value => value === 'content_filter' || value === 'content_policy_violation');
  if (rejected) return new LlmError(`文本模型因内容安全检查拒绝了本次请求${bigmodel && String(code) === '1301' ? '（智谱 1301）' : ''}，本轮已停止；已有正文与进度已保留。服务未指出具体触发片段，请核查原始资料及相关表述后再继续。`, 'CONTENT_FILTER', { status });
}

async function providerErrorBody(response: Response): Promise<unknown> {
  if (!response.body) return;
  const reader = response.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([(async () => {
      const chunks: Uint8Array[] = []; let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 16_384) return;
        chunks.push(value);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return body && typeof body === 'object' ? body.error : undefined;
    })(), new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1500); })]);
  } catch { return undefined; }
  finally { clearTimeout(timer); void reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

async function responseError(response: Response, bigmodel: boolean): Promise<LlmError> {
  const status = response.status;
  const rejection = contentRejection(await providerErrorBody(response), bigmodel, status);
  if (rejection && [400, 403, 422].includes(status)) return rejection;
  const code = status === 429 ? "RATE_LIMIT" : status === 408 || status === 504 ? "TIMEOUT" : status >= 500 ? "SERVER" : [401, 403].includes(status) ? "INVALID_CREDENTIAL" : "INVALID_REQUEST";
  const message = code === "INVALID_CREDENTIAL" ? "文本模型认证或权限失败，请检查设置中的密钥与服务权限。" : code === "RATE_LIMIT" ? "文本模型请求受限（HTTP 429），请稍后继续原研究。" : `文本模型请求失败（HTTP ${status}），已有资料与进度已保留。`;
  const raw = response.headers.get("retry-after"), seconds = raw && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) * 1000 : raw ? Date.parse(raw) - Date.now() : 0;
  return new LlmError(message, code, { status, ...(Number.isFinite(seconds) && seconds > 0 ? { providerRetryAfterMs: seconds } : {}) });
}

export type ChatConnection = { baseURL: string; apiKey: string; model: string; contextWindow?: number; toolChoice?: string; inspectionImages?: { mediaType: string; data: string; label: string }[] };
/** OpenAI-compatible prompt totals include cache hits; DSH usage buckets do not. */
export function compatibleUsage(raw: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }) {
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  const prompt = raw.prompt_tokens, output = raw.completion_tokens;
  if (!count(prompt) || !count(output)) return undefined;
  const detail = raw.prompt_tokens_details?.cached_tokens, hit = raw.prompt_cache_hit_tokens;
  const cached = count(detail) ? detail : count(hit) ? hit : undefined;
  if (cached === undefined || cached > prompt || (count(detail) && count(hit) && detail !== hit) || (count(raw.prompt_cache_miss_tokens) && cached + raw.prompt_cache_miss_tokens !== prompt)) return { inputTokens: prompt, outputTokens: output, totalTokens: prompt + output };
  return { inputTokens: prompt - cached, outputTokens: output, cacheReadTokens: cached, totalTokens: prompt + output };
}
/** Transport adapter only: all tool selection, turns and history stay inside Harness. */
export class StudioChatAdapter extends LlmAdapter {
  constructor(private connection: (options?: GenerateOptions) => ChatConnection,
    private readImage?: (ref:ImageAttachmentRef,options:GenerateOptions)=>Promise<{mediaType:string;data:Uint8Array}>) { super(); }
  private supportsImages(connection:ChatConnection,model:string) {return Boolean(connection.inspectionImages?.length)||/^mimo-v2\.6-(?:flash|pro|pro-ultraspeed)$/.test(model);}
  /** Provider 429s often carry a queue or quota wait longer than the Harness
   * default 10 seconds. Keep the retry bounded, but accept a provider delay up
   * to two minutes and allow a few more attempts before ending the round. */
  override providerRetryPolicy(provider: string): ResolvedRetryPolicy {
    return resolveRetryPolicy({
      mode: "normal",
      maxRetries: provider === "draft-studio-inspection" ? 3 : 8,
      backoff: { initialDelayMs: 1000, maxDelayMs: 120_000, jitterRatio: 0.15 },
    }, `draft-studio: provider "${provider}" retryPolicy`);
  }
  override async resolveModel(provider: string, model: string) {
    const config = this.connection();
    const limits = textModelLimits(model);
    return { provider, id: model, name: model, inputModalities: this.supportsImages(config,model) ? ["text", "image"] as const : ["text"] as const, context: { contextWindow: config.contextWindow ?? limits.contextWindow }, defaultMaxTokens: limits.maxOutputTokens };
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const connection = this.connection(options);
    if (!connection.apiKey) throw new LlmError("请在设置中配置文本模型密钥。", "INVALID_CREDENTIAL");
    const messages: Record<string, unknown>[] = [];
    if (options.system) messages.push({ role: "system", content: options.system });
    let imageBytes=0;
    for (const message of options.messages) {
      const texts = message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
      if (message.content.some(block => block.type === 'file')) throw new LlmError('文件须由 Harness 投影为附件句柄后读取。','UNSUPPORTED_CONTENT');
      const parts:Record<string,unknown>[]=[];
      for(const block of message.content){
        if(block.type==='text')parts.push({type:'text',text:block.text});
        if(block.type==='image'){
          if(block.offloaded){parts.push({type:'text',text:offloadedImageText(block.attachment)});continue;}
          if(message.role!=='user'||!this.supportsImages(connection,options.model)||!this.readImage)throw new LlmError('当前连接或附件服务不支持图片理解，图片未发送。','UNSUPPORTED_CONTENT');
          const image=await this.readImage(block.attachment,options);imageBytes+=image.data.byteLength;
          if(imageBytes>16*1024*1024)throw new LlmError('本轮图片合计超过16MB，请减少图片。','UNSUPPORTED_CONTENT');
          parts.push({type:'image_url',image_url:{url:`data:${image.mediaType};base64,${Buffer.from(image.data).toString('base64')}`}});
        }
      }
      if (message.role === "tool") { messages.push({ role: "tool", tool_call_id: message.toolCallId, content: texts }); continue; }
      const calls = message.content.filter(block => block.type === "tool-call");
      const reasoning = message.content.filter(block => block.type === "reasoning").map(block => block.text).join("");
      if (message.role === "developer" && !texts) continue;
      messages.push({ role: message.role === "developer" ? "user" : message.role, content: message.content.some(block=>block.type==='image')?parts:texts || null,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })) } : {}) });
    }
    if (connection.inspectionImages?.length) {
      const lastUser = messages.findLast(message => message.role === "user");
      if (!lastUser) throw new Error("媒体审校缺少冻结输入。");
      lastUser.content = [...(Array.isArray(lastUser.content)?lastUser.content:[{ type: "text", text: String(lastUser.content ?? "") }]), ...connection.inspectionImages.flatMap(image => [
        { type: "text", text: image.label }, { type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.data}`, detail: "high" } },
      ])];
    }
    const base = connection.baseURL.replace(/\/$/, "");
    const endpoint = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
    const mimo = isMiMoEndpoint(endpoint);
    const bigmodel = new URL(endpoint).hostname === 'open.bigmodel.cn';
    // Some compatible gateways keep the SSE connection open after [DONE].
    // Protocol completion, rather than TCP EOF, ends a Harness step. Bound a
    // stalled gateway as well, including the response headers and reader.
    const timeout = new AbortController();
    // A complete evidence bundle can legitimately take more than three minutes
    // to stream. Keep the idle watchdog strict, while allowing useful progress
    // to finish instead of repeatedly discarding a nearly complete tool call.
    const signal = AbortSignal.any([...(options.signal ? [options.signal] : []), timeout.signal, AbortSignal.timeout(600_000)]);
    let idleTimer: ReturnType<typeof setTimeout>;
    const touch = (ms = 90_000) => { clearTimeout(idleTimer); idleTimer = setTimeout(() => timeout.abort(new Error("文本服务响应超时。")), ms); idleTimer.unref?.(); };
    // Queueing and prefill can be slower than inter-token progress. Do not
    // discard every request at 45s before the provider has started responding.
    touch(120_000);
    let response: Response;
    try { response = await fetch(endpoint, { method: "POST", signal, headers: {
      "content-type": "application/json", authorization: `Bearer ${connection.apiKey}`, ...attributionHeaders(),
    }, redirect: "error", body: JSON.stringify({ model: options.model, messages, stream: true, stream_options: { include_usage: true },
      ...(mimo ? { max_completion_tokens: Math.min(options.maxTokens ?? textModelLimits(options.model).maxOutputTokens, textModelLimits(options.model).maxOutputTokens), thinking: { type: 'disabled' } } : { max_tokens: options.maxTokens ?? textModelLimits(options.model).maxOutputTokens, ...(new URL(endpoint).hostname === 'open.bigmodel.cn' && options.model === 'glm-5.3-flash' ? { thinking: { type: 'disabled' } } : {}) }),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.tools?.length ? { tools: options.tools.map(tool => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: mimo?miMoToolSchema(tool.parameters):tool.parameters } })) } : {}),
      ...(connection.toolChoice&&options.tools?.some(tool=>tool.name===connection.toolChoice)?{tool_choice:{type:'function',function:{name:connection.toolChoice}}}:{}),
    }) }); } catch (error) { clearTimeout(idleTimer!); options.signal?.throwIfAborted(); throw connectionError(error, signal); }
    if (!response.ok || !response.body) { clearTimeout(idleTimer!); const failure = response.ok ? new LlmError("文本模型没有返回响应正文。", "INVALID_RESPONSE") : await responseError(response, bigmodel); options.signal?.throwIfAborted(); throw failure; }
    touch();
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let pending = "", nextIndex = 0, finish: "stop" | "tool-calls" | "max-tokens" = "stop", ended = false;
    const blocks = new Map<string, { index: number; kind: "text" | "reasoning" | "tool-call"; text: string; id: string; name: string }>();
    try {
      stream: while (true) {
        if (signal.aborted) { options.signal?.throwIfAborted(); throw connectionError(signal.reason, signal); }
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        // finish_reason is a protocol completion marker. Collect the trailing
        // usage frame briefly, but never retry a complete answer because a
        // gateway leaves the socket open or resets it before [DONE].
        let trailerTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          const reading = reader.read();
          const next = ended ? await Promise.race([reading, new Promise<null>(resolve => { trailerTimer = setTimeout(() => resolve(null), 1500); })]) : await reading;
          if (!next) break;
          chunk = next;
        } catch (error) { options.signal?.throwIfAborted(); if (ended) break; throw connectionError(error, signal); }
        finally { clearTimeout(trailerTimer); }
        touch();
        pending += decoder.decode(chunk.value, { stream: !chunk.done });
        const lines = pending.split(/\r?\n/); pending = lines.pop() ?? "";
        if (chunk.done && pending) { lines.push(pending); pending = ""; }
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const value = line.slice(5).trim();
          if (value === "[DONE]") { ended = true; break stream; }
          if (!value) continue;
          let item: { error?: unknown; usage?: Parameters<typeof compatibleUsage>[0]; choices?: { finish_reason?: string; delta?: { content?: string; reasoning_content?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[] };
          try { item = JSON.parse(value); } catch { throw new LlmError("文本模型返回无法解析的流式数据，未保存为成功回复。", "INVALID_RESPONSE"); }
          if (item?.error) throw contentRejection(item.error, bigmodel) ?? new LlmError("文本模型返回错误或无效数据，未保存为成功回复。", "INVALID_RESPONSE");
          if (!item || typeof item !== "object" || Array.isArray(item)) throw new LlmError("文本模型返回错误或无效数据，未保存为成功回复。", "INVALID_RESPONSE");
          if (item.usage) { const usage = compatibleUsage(item.usage); if (usage) yield { type: "usage", usage }; }
          for (const choice of item.choices ?? []) {
            if (choice.finish_reason === 'content_filter') throw contentRejection({ code: 'content_filter' }, bigmodel)!;
            if (choice.finish_reason) { ended = true; finish = choice.finish_reason === "tool_calls" ? "tool-calls" : choice.finish_reason === "length" ? "max-tokens" : "stop"; }
            for (const [key, text] of [["reasoning", choice.delta?.reasoning_content], ["text", choice.delta?.content]] as const) {
              if (!text) continue;
              let block = blocks.get(key);
              if (!block) { block = { index: nextIndex++, kind: key, text: "", id: "", name: "" }; blocks.set(key, block); yield { type: "block-start", index: block.index, blockType: key }; }
              block.text += text;
              yield key === "text" ? { type: "text-delta", index: block.index, text } : { type: "reasoning-delta", index: block.index, text };
            }
            for (const call of choice.delta?.tool_calls ?? []) {
              const key = `tool:${call.index}`;
              let block = blocks.get(key);
              if (!block) { block = { index: nextIndex++, kind: "tool-call", text: "", id: "", name: "" }; blocks.set(key, block); yield { type: "block-start", index: block.index, blockType: "tool-call" }; }
              block.id = call.id ?? block.id; block.name += call.function?.name ?? ""; block.text += call.function?.arguments ?? "";
              if (block.id) yield { type: "tool-call-delta", index: block.index, id: ToolCallId(block.id), ...(block.name ? { name: block.name } : {}), argumentsDelta: call.function?.arguments ?? "" };
            }
          }
        }
        if (chunk.done) break;
      }
      if (!ended) throw new LlmError("文本模型响应中断，未收到结束标记；已有资料与进度已保留。", "TRANSPORT");
      for (const block of blocks.values()) {
        if (block.kind === "tool-call") { if (!block.id || !block.name) throw new Error("工具调用不完整。"); yield { type: "block-end", index: block.index, block: { type: "tool-call", id: ToolCallId(block.id), name: block.name, arguments: block.text } }; }
        else yield { type: "block-end", index: block.index, block: { type: block.kind, text: block.text } };
      }
      yield { type: "finish", reason: { kind: finish } };
    } finally { clearTimeout(idleTimer!); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
}
