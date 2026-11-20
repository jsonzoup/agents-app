"use client";
import React, { useEffect, useRef, useState } from "react";
import { X, LoaderCircle } from "lucide-react";
import { Context } from "@deepseek-ai/cordis";
import { InputBar } from "./vendor/packages/client/ui-conversation/src/client/skeleton/InputBar.js";
import { SessionInputShell } from "./vendor/packages/client/ui-conversation/src/client/input/facade.js";
import { zh } from "./vendor/packages/client/ui-conversation/src/client/locales.js";
import { translate, useSource } from "./bindings";
import HarnessContext, { type ContextPressure } from "./HarnessContext";

export type DraftAttachment = { type: "image" | "file"; attachment: { attachmentId: string; name?: string; bytes: number } };
type Props = {
  base: string; seed: string; running: boolean; uploading: boolean; attachments: DraftAttachment[];
  pressure?: ContextPressure;
  contextError?: string; compacting?: boolean;
  onUpload: (file: File) => Promise<void>; onRemove: (id: string) => void;
  onSend: (text: string, ids: string[]) => Promise<void>; onStop: () => Promise<void>; onCompact: () => Promise<void>;
};
const t = translate({ copy: "复制", close: "关闭", retry: "重试", ...zh, "input.commands": "添加附件" });
const NativeInputBar = InputBar as React.ComponentType<Record<string, any>>;

/** Native editor + submit machine; application callbacks own authorized persistence and uploads. */
export default function HarnessComposer(props: Props) {
  const current = useRef(props); current.current = props;
  const [binding] = useState(() => {
    const ctx = new Context();
    const input = new SessionInputShell({
      actx: ctx,
      defaultSink: async (text: string, ids: string[]) => {
        try { await current.current.onSend(text || "请查看我上传的附件。", ids); return { kind: "success" }; }
        catch (error) { return { kind: "error", text: (error as Error).message }; }
      },
      commandAttachments: { serialize: async () => [], release: () => {}, unsupportedNotice: () => "这里支持研究与创作指令，请直接描述任务。" },
    });
    return { ctx, input };
  });
  const { input } = binding;
  const lifetime = useRef(0);
  useEffect(() => { const token = ++lifetime.current; return () => { queueMicrotask(() => { if (lifetime.current === token) { input.dispose(); void binding.ctx.fiber.dispose(); } }); }; }, [binding, input]);
  useEffect(() => { input.setDraft(props.seed); }, [input, props.seed]);
  useEffect(() => {
    const ids = props.attachments.map(value => value.attachment.attachmentId);
    input.pruneAttachments(ids); input.addAttachments(ids.filter(id => !input.state.getSnapshot().attachmentIds.includes(id)));
  }, [input, props.attachments]);
  const picker = useRef<HTMLInputElement>(null);
  const useSession = (select: (value: any) => any) => select({ running: props.running, subagent: null, removed: false, promptError: null });
  const useInput = (select: (value: any) => any) => useSource(input.state, select);
  const useNotices = (select: (value: any) => any) => useSource(input.notices, select);
  const useLexicon = (select: (value: any) => any) => useSource(input.lexicon, select);
  const descriptors = props.attachments.map(value => ({ kind: "file", id: value.attachment.attachmentId, file: { name: value.attachment.name, size: value.attachment.bytes } }));
  const resolveDraftAttachments = (ids: string[]) => ids.flatMap(id => descriptors.filter(value => value.id === id));
  const addFiles = (files: File[]) => {
    if (props.uploading) return "附件正在上传，请稍候。";
    if (files.length + props.attachments.length > 4) return "每条消息最多 4 个附件。";
    // Native paste/drop intake; serialize uploads because the server-authorized
    // attachment list must settle before a draft can be submitted.
    void (async () => { for (const file of files) await current.current.onUpload(file); })();
    return null;
  };
  const renderSlot = (name: string) => {
    if (name === "conversation.input.attachments") return !!props.attachments.length && <div className="ds-attachment-chips">{props.attachments.map(value => <div className="ds-attachment-item" key={value.attachment.attachmentId}>{value.type === "image" ? <img src={`/api/studio${props.base.split("?")[0]}/attachments/image/${encodeURIComponent(value.attachment.attachmentId)}${props.base.includes("?") ? `?${props.base.split("?")[1]}` : ""}`} alt={value.attachment.name || "已粘贴图片"}/> : <span>{value.attachment.name ?? "附件"}</span>}<button type="button" onClick={() => props.onRemove(value.attachment.attachmentId)} aria-label={`移除附件 ${value.attachment.name ?? "图片"}`} title="移除附件"><X size={12}/></button></div>)}</div>;
    if (name === "conversation.input.left") return <><input ref={picker} type="file" hidden aria-label="上传附件" onChange={event => { const file = event.target.files?.[0]; if (file) void props.onUpload(file); event.target.value = ""; }}/>{props.uploading && <LoaderCircle className="ds-spin" size={16}/>}</>;
    if (name === "conversation.input.right") return <HarnessContext pressure={props.pressure} running={props.running} compacting={props.compacting} refreshError={props.contextError} onCompact={props.onCompact}/>;
    return null;
  };
  return <div className="ds-native-composer"><NativeInputBar sessionId={props.base} variant="composer" t={t} placeholder="描述任务，或贴一个公开链接…"
    useSession={useSession} useInput={useInput} inputActions={input.actions} keyboard={input}
    toggleCommandMenu={props.uploading || props.attachments.length >= 4 ? undefined : () => picker.current?.click()}
    addFiles={addFiles}
    resolveDraftAttachments={resolveDraftAttachments} removeAttachment={props.onRemove}
    stop={() => void props.onStop()} blocked={props.uploading ? "uploading" : undefined}
    useNotices={useNotices} useLexicon={useLexicon} useBusyEnter={(select: any) => select("queue")}
    useFileUploads={(select: any) => select(Object.fromEntries(props.attachments.map(value => [value.attachment.attachmentId, { status: "ready" }])))}
    useMenuLauncher={(select: any) => select(null)} useStopShortcut={(select: any) => select([])}
    useProjection={(_key: string, select: (value: any) => any = value => value) => select(undefined)} renderSlot={renderSlot}/></div>;
}
