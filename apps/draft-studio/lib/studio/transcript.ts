/** Public transport shapes and strict human-source boundary. UI projection belongs to DSH. */
export type StudioEvent = { seq: number; id: string; kind: string; data: unknown };
export type NativeEvent = { seq: number; type: string; data: Record<string, unknown> };
export type MessageBlock = { type: string; text?: string; id?: string; name?: string; arguments?: string; url?: string; attachment?: { attachmentId: string; name?: string; bytes: number; width?: number; height?: number } };
export type TranscriptMessage = { id: string; role: string; content: MessageBlock[]; source?: { kind: string } };
export function eventMessage(event: NativeEvent): TranscriptMessage | undefined {
  if (event.type === "user/message") { const message = event.data as unknown as TranscriptMessage; return message.role === "user" && message.source?.kind === "user" ? message : undefined; }
  if (event.type === "assistant/message") { const message = event.data.message as TranscriptMessage; return message?.role === "assistant" ? message : undefined; }
  return undefined;
}
