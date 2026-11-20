"use client";
import { useEffect, useRef, useState } from "react";
import { MessageSquare, Sparkles } from "lucide-react";
import { post, studioRequest } from "./api";
import HarnessChat from "../../lib/dsh-ui/HarnessChat";
type Event = { seq: number; id: string; kind: string; data: unknown };
import HarnessComposer from "../../lib/dsh-ui/HarnessComposer";
import HarnessFrame from "../../lib/dsh-ui/HarnessFrame";
import { useConversationContext } from "./useConversationContext";
import { TodoPanel } from "../../lib/dsh-ui/vendor/packages/client/ui-conversation/src/client/skeleton/TodoPanel.js";
import { zh } from "../../lib/dsh-ui/vendor/packages/client/ui-conversation/src/client/locales.js";
import { translate } from "../../lib/dsh-ui/bindings";
const conversationText = translate(zh);
const creationStarters = [
  { label: "收集资料写文章", text: "帮我收集关于【主题】的公开资料，核对事实，找到普通人关心的角度，写一篇文章。" },
  { label: "把链接变成文章", text: "请研究这个公开链接：【链接】，补充支持与反证，写一篇普通人能看懂的文章。" },
  { label: "制作视频", text: "围绕【主题】收集资料，创作适合口播的视频，完成分镜与制作。" },
];

import type { Question } from "../../lib/dsh-ui/HarnessQuestion";
async function fitClipboardImage(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.size <= 8 * 1024 * 1024) return file;
  const bitmap = await createImageBitmap(file);
  try {
    for (const edge of [2048, 1600, 1200, 900, 640]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("无法处理图片。");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.88, 0.72, 0.55]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob && blob.size <= 8 * 1024 * 1024) return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "粘贴图片"}.jpg`, { type: "image/jpeg" });
      }
    }
    throw new Error("图片压缩后仍超过 8MB，请裁剪后重试。");
  } finally { bitmap.close(); }
}
export default function Conversation({ ownerType, ownerId, initialText = "", readOnly = false }: { ownerType: "project" | "research"; ownerId: string; initialText?: string; readOnly?: boolean }) {
  const [sessionId,setSessionId]=useState<string>(), [sessions,setSessions]=useState<{id:string;title?:string;createdAt:string;archived:boolean}[]>([]), [sessionError,setSessionError]=useState(""),[sessionBusy,setSessionBusy]=useState(false);
  const [researchRoundId,setResearchRoundId]=useState("");
  const sessionOperation=useRef(false);
  const sessionRoot=`/projects/${ownerId}/chat-sessions`;
  const refreshSessions=async()=>{if(ownerType!=="project")return;const data=await studioRequest<{items:typeof sessions;activeId:string}>(sessionRoot);setSessions(data.items??[]);};
  useEffect(()=>{let cancelled=false;setSessionId(undefined);setSessions([]);if(ownerType==='project')void studioRequest<{items:typeof sessions;activeId:string}>(sessionRoot).then(data=>{if(!cancelled){setSessions(data.items??[]);setSessionId(data.activeId);}}).catch(e=>{if(!cancelled)setSessionError((e as Error).message);});return()=>{cancelled=true;};},[ownerType,ownerId]);
  const conversationPath = ownerType === "project" ? `/projects/${ownerId}/conversations` : `/research/runs/${ownerId}/conversation`;
  const base=conversationPath+(sessionId?`?conversationId=${encodeURIComponent(sessionId)}`:"");
  const endpoint=(suffix="",query="")=>`${conversationPath}${suffix}${sessionId||query?"?":""}${[sessionId?`conversationId=${encodeURIComponent(sessionId)}`:"",query].filter(Boolean).join("&")}`;
  const [events, setEvents] = useState<Event[]>([]), [text, setText] = useState(initialText), [error, setError] = useState(""), [status, setStatus] = useState("历史记录"), [showCapabilities, setShowCapabilities] = useState(false);
  const [capability, setCapability] = useState<{ status?: string; tools: { name: string; description: string }[]; skills: { name: string }[]; projections?: { values?: { goal?: { goal: { phase: string }; roundsStarted: number }; userQuestions?: { active?: Question[]; settled?: { callId: string; answers: { id: string; selected: string[]; custom?: string }[] }[] }; contextPressure?: { projectedTokens?: number; contextWindow?: number } } } }>();
  const cursor = useRef(0), olderRequest = useRef<() => Promise<void>>(async () => {});
  const [hasMore, setHasMore] = useState(false), [loadingOlder, setLoadingOlder] = useState(false), [historyError, setHistoryError] = useState("");
  const [loading, setLoading] = useState(true), [loadError, setLoadError] = useState("");
  const [attachments, setAttachments] = useState<{ type: "image" | "file"; attachment: { attachmentId: string; name?: string; bytes: number } }[]>([]), [uploading, setUploading] = useState(false);
  async function upload(file: File) {
    if (attachments.length >= 4) { setError("每条消息最多 4 个附件。"); return; }
    setUploading(true);
    try {
      file = await fitClipboardImage(file);
      if (file.size > (file.type.startsWith("image/") ? 8 * 1024 * 1024 : 512 * 1024)) throw new Error("图片支持8MB以内，文本附件支持512KB以内。");
      const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1]); reader.onerror = () => reject(new Error("附件读取失败。")); reader.readAsDataURL(file); });
      const result = await post<(typeof attachments)[number]>(endpoint("/attachments"), { type: file.type.startsWith("image/") ? "image" : "file", mediaType: file.type, name: file.name, data }); setAttachments(old => [...old, result]); setError("");
    } catch (error) { setError((error as Error).message); } finally { setUploading(false); }
  }
  useEffect(() => {
    if(ownerType==='project'&&!sessionId)return;
    type Page = { events: Event[]; cursor: number; latestCursor: number; before: number; hasMore: boolean };
    let stopped = false, stream: EventSource | undefined, before = 0, paging = false, syncing = false, measuring = false;
    const abort = new AbortController();
    setEvents([]); setLoading(true); setLoadError(""); setCapability(undefined); setText(initialText); setAttachments([]); cursor.current = 0; setError(""); setHasMore(false); setLoadingOlder(false); setHistoryError("");
    const merge = (incoming: Event[]) => { if (stopped) return; setEvents(old => { const byId = new Map(old.map(event => [event.id, event])); let changed = false; for (const event of incoming) if (event.kind !== "chat.cursor" && !byId.has(event.id)) { byId.set(event.id, event); changed = true; } return changed ? [...byId.values()].sort((a, b) => a.seq - b.seq) : old; }); };
    const capabilities = async () => {
      if (measuring || stopped) return; measuring = true;
      try { const value = await studioRequest<NonNullable<typeof capability>>(endpoint("/capabilities"), { signal: abort.signal }); if (!stopped) setCapability(value); }
      catch { /* Keep saved history available during a reconnect. */ } finally { measuring = false; }
    };
    // Initial history and older pages never advance each other's cursor. The
    // live cursor always starts at the atomic snapshot's high watermark.
    olderRequest.current = async () => {
      if (paging || stopped || !before) return;
      paging = true; setLoadingOlder(true); setHistoryError("");
      try {
        const page = await studioRequest<Page>(endpoint("",`before=${before}`), { signal: abort.signal });
        if (!stopped) { merge(page.events); before = page.before; setHasMore(page.hasMore); }
      } catch (error) { if (!stopped) setHistoryError((error as Error).message); }
      finally { paging = false; if (!stopped) setLoadingOlder(false); }
    };
    const sync = async () => {
      if (syncing || stopped || !stream) return; syncing = true;
      try {
        // SSE handles the normal path. Poll only after a broken connection.
        if (stream.readyState !== EventSource.OPEN) {
          const page = await studioRequest<Page>(endpoint("",`after=${cursor.current}`), { signal: abort.signal });
          if (!stopped) { merge(page.events); cursor.current = Math.max(cursor.current, page.cursor); }
        }
        await capabilities();
      } catch { /* EventSource reconnects using its durable Last-Event-ID. */ }
      finally { syncing = false; }
    };
    void (async () => {
      try {
        const page = await studioRequest<Page>(base, { signal: abort.signal });
        if (stopped) return;
        merge(page.events); before = page.before; setHasMore(page.hasMore); cursor.current = page.cursor; setLoading(false);
        stream = new EventSource(`/api/studio${endpoint("/events",`after=${cursor.current}`)}`);
        stream.onopen = () => { if (!stopped) { setStatus("记录已保存"); void capabilities(); } };
        stream.addEventListener("update", message => {
          if (stopped) return;
          const event = JSON.parse((message as MessageEvent).data) as Event;
          cursor.current = Math.max(cursor.current, event.seq); merge([event]);
          if(event.kind==='conversation.created')void refreshSessions().then(()=>setSessionId((event.data as {conversationId:string}).conversationId));
          if (event.kind === "harness.status") void capabilities();
          if (event.kind === 'input.accepted' || event.kind === 'harness.event' && (event.data as {type?:string}).type === 'session/title') void refreshSessions();
        });
        stream.onerror = () => { if (!stopped) setStatus("正在重连，记录已保存"); };
        void capabilities();
      } catch (error) { if (!stopped) { setLoading(false); setLoadError((error as Error).message); } }
    })();
    const poll = setInterval(() => { void sync(); }, 5000);
    return () => { stopped = true; abort.abort(); stream?.close(); clearInterval(poll); olderRequest.current = async () => {}; };
  }, [base]);
  const statusRecord = events.findLast(event => event.kind === "harness.status");
  // Historical failures stay in the transcript, but must not remain pinned
  // below a later request (including after reopening or loading older pages).
  const latestRequest = events.findLast(event => event.kind === "input.accepted" || event.kind === "harness.event" && (event.data as { type?: string }).type === "user/message")?.seq ?? 0;
  const currentInputError = events.findLast(event => event.kind === "input.error" && event.seq > latestRequest);
  const statusEvent = statusRecord?.data as { status?: string; waitingForUser?: boolean } | undefined;
  const questions = capability?.projections?.values?.userQuestions?.active ?? [];
  const execution = (capability as { execution?: { active: boolean; cursor: number } } | undefined)?.execution;
  // A more recent idle event wins over an older capabilities response.
  const running = Boolean(execution?.active && !(statusRecord && statusRecord.seq > execution.cursor && (statusEvent?.status !== "running" || statusEvent.waitingForUser)));
  const contextEvent = events.findLast(event => event.kind === "harness.status" || event.kind === "harness.event" && ["user/message", "assistant/message", "tool/result", "compaction/start", "compaction/end", "turn/end", "request/context", "step/end"].includes(String((event.data as { type?: string }).type)))?.seq ?? 0;
  const contextReading = useConversationContext(base, contextEvent);
  const pressure = contextReading.snapshot?.pressure ?? capability?.projections?.values?.contextPressure;
  const goal = capability?.projections?.values?.goal;
  const latestTodo = events.findLast(event => event.kind === "harness.event" && (event.data as any).type === "todo/write")?.data as any;
  async function send(message: string, ids: string[]) { const selected = attachments.filter(value => ids.includes(value.attachment.attachmentId)); await post(endpoint("/messages"), { text: message, attachments: selected.map(value => ({ type: value.type, attachmentId: value.attachment.attachmentId })), idempotencyKey: crypto.randomUUID() }); setAttachments(old => old.filter(value => !ids.includes(value.attachment.attachmentId))); setStatus("已受理，正在执行"); void refreshSessions(); }
  async function command(name: string) { await post(endpoint(`/${name}`), {}); await contextReading.refresh(); }
  async function newSession(archiveCurrent:boolean){if(sessionOperation.current)return;sessionOperation.current=true;setSessionBusy(true);try{const chat=await post<{id:string}>(sessionRoot,{archiveCurrent,conversationId:sessionId,idempotencyKey:crypto.randomUUID()});setSessionId(chat.id);await refreshSessions();setSessionError("");}catch(e){setSessionError((e as Error).message);}finally{sessionOperation.current=false;setSessionBusy(false);}}
  async function switchSession(id:string){try{if(!sessions.find(item=>item.id===id)?.archived)await post(`${sessionRoot}/${id}/select`,{});setSessionId(id);setSessionError('');}catch(e){setSessionError((e as Error).message);}}
  const archived=sessions.find(item=>item.id===sessionId)?.archived??false;
  const budget=(capability as {budget?:{inputTokens:number;outputTokens:number;reservedTokens:number;startedAt:string;deadline:string}}|undefined)?.budget;
  if (researchRoundId) return <Conversation key={researchRoundId} ownerType="research" ownerId={researchRoundId}/>;
  return <section className="ds-conversation" aria-label="小墨对话"><header><div><span className="ds-avatar">墨</span><div className="ds-chat-identity"><strong>小墨</strong><small>{questions.length ? "等待关键决策" : running ? "正在工作 · 进度自动保存" : status === "正在重连，记录已保存" ? status : "记录已保存"}{goal ? ` · 目标${({ active: "进行中", paused: "已暂停", blocked: "遇到阻塞", complete: "已完成" } as Record<string, string>)[goal.goal.phase] ?? "模式"}` : ""}</small></div></div><button className="ds-icon-button" aria-label="查看小墨能力" aria-expanded={showCapabilities} onClick={() => setShowCapabilities(old => !old)}><Sparkles size={17}/></button></header>
    {ownerType === "research" && !readOnly && <div className="ds-session-toolbar"><button type="button" disabled={running || sessionBusy} onClick={async () => { setSessionBusy(true); try { const result = await post<{run:{id:string}}>(`/research/runs/${encodeURIComponent(ownerId)}/reopen`, { idempotencyKey: crypto.randomUUID() }); setResearchRoundId(result.run.id); setSessionError(""); } catch (error) { setSessionError((error as Error).message); } finally { setSessionBusy(false); } }}>新开一轮研究</button><small>复用本轮最新简报和依据，保留原研究记录</small></div>}
    {ownerType==="project"&&<div className="ds-session-toolbar">
      <select aria-label="选择对话" value={sessionId??""} onChange={event=>void switchSession(event.target.value)}><option value="" disabled>加载对话…</option>{sessions.map(item=><option key={item.id} value={item.id}>{item.title || "新对话"} {item.archived?"· 已归档":""}</option>)}</select>
      <button type="button" disabled={running||sessionBusy||!sessionId} onClick={()=>void newSession(false)}>新建对话</button><button type="button" disabled={running||sessionBusy||!sessionId} title="归档所选聊天并开启空白上下文，作品和素材保留" onClick={()=>void newSession(true)}>归档并新开</button>
    </div>}
    {budget&&<small className="ds-execution-usage" title="输入包含缓存。用量仅作统计，不是停止阈值；目标10分钟，最长30分钟。缺少服务商用量时统计可能不完整，非费用账单。">本轮输入 {budget.inputTokens.toLocaleString()} · 输出 {budget.outputTokens.toLocaleString()} token · 目标 10 分钟 · 最长 30 分钟</small>}
    {sessionError&&<p role="alert" className="ds-error">{sessionError}</p>}
    {capability && showCapabilities && <details className="ds-capabilities" open><summary>已发现 {capability.tools.length} 个工具 · {capability.skills.length} 个技能</summary>{capability.tools.map(tool => <p key={tool.name}><code>{tool.name}</code><small>{tool.description}</small></p>)}<p>{capability.skills.map(skill => skill.name).join("、")}</p></details>}
    <HarnessFrame composer={<>
      {ownerType === "project" && !readOnly && !loading && !loadError && !running && !events.some(event => event.kind === "input.accepted" || event.kind === "harness.event" && (event.data as { type?: string }).type === "user/message") && <div className="ds-creation-starters" aria-label="创作起点"><small>从这里开始 · 点击填入，可修改后发送</small><div>{creationStarters.map(item => <button type="button" key={item.label} onClick={() => setText(item.text)}>{item.label}</button>)}</div></div>}
      <TodoPanel todos={latestTodo?.data.todos ?? []} t={conversationText}/>
      {error && <p role="alert" className="ds-error">{error}</p>}
      {readOnly || archived ? <p className="ds-muted" style={{ padding: "8px 16px" }}>{archived?"此对话已归档，记录保留。可新建对话继续创作。":"知识源维护记录 · 任务由识别队列执行，可在知识源卡片中停止或重新识别。"}</p> : <HarnessComposer key={base} base={base} seed={text} running={running} uploading={uploading} attachments={attachments} pressure={pressure} contextError={contextReading.error} compacting={contextReading.snapshot?.compacting} onUpload={upload} onRemove={id => setAttachments(old => old.filter(value => value.attachment.attachmentId !== id))} onSend={send} onStop={() => command("cancel").catch(error => setError((error as Error).message))} onCompact={() => command("compact")}/>}
    </>}>
      {!loading && !loadError && !events.length && <div className="ds-chat-empty"><MessageSquare size={28}/><h3>{readOnly ? "等待小墨开始识别" : "一起把问题讲清楚"}</h3><p>{readOnly ? "开始后会在这里显示真实工具调用和识别结论。" : "告诉小墨你想探索什么，或者给它一个公开链接。"}</p>{!readOnly && ownerType !== "project" && <button onClick={() => setText("帮我研究这个问题的支持与反证，找一个值得写的角度。")}>先研究一个问题</button>}</div>}
      <HarnessChat key={base} hasMore={hasMore} loadingOlder={loadingOlder} onLoadOlder={() => olderRequest.current()} events={events} base={base} running={running} loading={loading} loadError={loadError} questions={archived?undefined:capability?.projections?.values?.userQuestions}/>
      {historyError && <p role="alert" className="ds-error">较早记录加载失败：{historyError}，可再次向上加载。</p>}
      {currentInputError && <p role="status" className="ds-error">{String((currentInputError.data as { error: string }).error)}</p>}
    </HarnessFrame>

  </section>;
}
