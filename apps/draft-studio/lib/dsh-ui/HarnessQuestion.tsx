"use client";
import React, { useMemo, useRef, useSyncExternalStore } from "react";
import { SessionId } from "@deepseek-ai/dsh-session/types";
import { ToolCallId } from "@deepseek-ai/dsh-llm/brand";
import { QuestionComposer } from "./vendor/packages/client/ui-user-questions/src/client/QuestionComposer.js";
import { PendingQuestion } from "./vendor/packages/client/ui-user-questions/src/client/contract/slots.js";
import { createQuestionDraftStore } from "./vendor/packages/client/ui-user-questions/src/client/draft-store.js";
import { zh } from "./vendor/packages/client/ui-user-questions/src/client/locales.js";
import { translate, useSource } from "./bindings";
import { post } from "../../app/studio/api";
export type Question = { callId: string; state?: string; review?: { id: string; selected: string[]; custom?: string }[]; questions: { id: string; question: string; options?: { label: string; description?: string }[]; multiSelect?: boolean }[] };
const t = translate({ submit: "发送回答", submitting: "发送中…", copy: "复制", copied: "已复制", ...zh, "wait.continued": "等待你的回答" });
export default function HarnessQuestion({ value, base, reveal = 0, onDismiss }: { value: Question; base: string; reveal?: number; onDismiss?: () => void }) {
  const [hidden, setHidden] = React.useState(false);
  React.useEffect(() => { if (reveal) setHidden(false); }, [reveal]);
  const pending = useMemo(() => {
    const card = new PendingQuestion(SessionId(base), value.questions, ToolCallId(value.callId), undefined, value.review);
    if (!value.review) { card.attachRpc({ answer: async (answer: unknown) => { const [path,query]=base.split('?'); await post(`${path}/answers${query?'?'+query:''}`, { callId: value.callId, ...(answer as object) }); card.close(); return true; } }); card.setState("continued"); }
    card.attachSeat({ hide: () => { setHidden(true); onDismiss?.(); } });
    return card;
  }, [base, value.callId, value.review]);
  const store = useMemo(() => createQuestionDraftStore().create(`${base}:${value.callId}${value.review ? ":review" : ""}`), [base, value.callId, Boolean(value.review)]);
  const lifetime = useRef(0);
  React.useEffect(() => { const token = ++lifetime.current; return () => { queueMicrotask(() => { if (lifetime.current === token) pending.close(); }); }; }, [pending]);
  const useStore = (select: any) => useSource(store, select);
  const useQuestionCard = (_key: string, select: any) => select(useSyncExternalStore(pending.subscribe, pending.getSnapshot, pending.getSnapshot));
  if (hidden) return <button type="button" className="ds-question-reopen" onClick={() => setHidden(false)}>继续回答小墨的问题</button>;
  return <div className="ds-native-question"><QuestionComposer matched={pending} t={t} useStore={useStore} actions={store.actions} useQuestionCard={useQuestionCard} renderSlot={() => null}/></div>;
}
