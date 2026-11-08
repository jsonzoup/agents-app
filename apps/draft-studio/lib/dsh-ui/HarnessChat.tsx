"use client";
import React, { useMemo, useRef, type ComponentType } from "react";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import { ChatView } from "./vendor/packages/client/ui-chat/src/client/chat/ChatView.js";
import { ChatFlow } from "./vendor/packages/client/ui-chat/src/client/chat/ChatFlow.js";
import { AssistantNodeView } from "./vendor/packages/client/ui-chat/src/client/chat/AssistantNodeView.js";
import { UserMessageNodeView, CompactionNodeView, RetryNodeView, TurnErrorNodeView, TurnMaxTokensNodeView } from "./vendor/packages/client/ui-chat/src/client/chat/MessageItem.js";
import { TurnProcessNodeView } from "./vendor/packages/client/ui-chat/src/client/chat/TurnProcessNodeView.js";
import { UserContent } from "./vendor/packages/client/ui-chat/src/client/chat/UserContent.js";
import { ReasoningContent } from "./vendor/packages/client/ui-chat/src/client/chat/ReasoningContent.js";
import { ToolCallTree } from "./vendor/packages/client/ui-tool/src/client/tool/ToolCallTree.js";
import { AskQuestionRow } from "./vendor/packages/client/ui-tool/src/client/tool/toolviews/ask-question-row.js";
import { UserTextRun } from "@deepseek-ai/dsh-client-ui-primitives";
import StudioToolRow from "./StudioToolRow";
import { useDisclosure, bindDisclosure } from "./vendor/packages/client/ui-chat/src/client/chat/use-disclosure.js";
import { useFlowHidden, useMotionHidden } from "./vendor/packages/client/ui-chat/src/client/chat/flow-motion.js";
import { presentationPolicyFor } from "./vendor/packages/client/ui-chat/src/client/presentation-policy.js";
import { zh as chatZh } from "./vendor/packages/client/ui-chat/src/client/locale.js";
import { zh as conversationZh } from "./vendor/packages/client/ui-conversation/src/client/locales.js";
import { useTurnDataValue } from "./vendor/packages/client/ui-chat/src/client/chat/use-turn-data.js";
import { createConversationProjection, pendingSubmissions } from "./projection.js";
import MessageAttachment from "../../app/studio/MessageAttachment";
import HarnessQuestion, { type Question } from "./HarnessQuestion";
import type { StudioEvent } from "../studio/transcript";
import { translate, useSource } from "./bindings";

// DSH's web Slot loader is not available in Next. This seam binds its unmodified components
// to application-owned session-authorized sources/actions. All dynamic props stay here.
type Props = Record<string, any>;
const component = (Component: any, props: Props) => React.createElement(Component as ComponentType<Props>, props);
const common = { copy: "复制", copied: "已复制", submit: "发送回答", submitting: "发送中…", close: "关闭", cancel: "取消", retry: "重试", loading: "加载中…" };
const t = translate({ ...common, ...chatZh }), ct = translate({ ...common, ...conversationZh });
const policy = presentationPolicyFor("standard");
const usePresentation = (select: (value: any) => any = value => value) => select(policy);
const noFile = () => { throw new Error("请通过作品附件打开文件。"); };
const scrollPositions = new Map<string, unknown>();

export default function HarnessChat({ events, base, running, loading = false, loadError, questions, hasMore = false, loadingOlder = false, onLoadOlder = async () => {} }: { events: StudioEvent[]; base: string; running: boolean; loading?: boolean; loadError?: string; hasMore?: boolean; loadingOlder?: boolean; onLoadOlder?: () => Promise<void>; questions?: { active?: Question[]; settled?: { callId: string; answers: unknown[] }[] } }) {
  const [model] = React.useState(createConversationProjection);
  const [review, setReview] = React.useState<Question>();
  React.useEffect(() => { model.update(events); }, [model, events]);
  const lifetime = useRef(0);
  React.useEffect(() => { const token = ++lifetime.current; return () => { queueMicrotask(() => { if (lifetime.current === token) void model.dispose(); }); }; }, [model]);
  const source = useSource(model.source);
  const session = useMemo(() => createSnapshotStore<any>({ running, openState: "open", openError: null, hasMore: false, loadingOlder: false, pendingSubmissions: [] }), []);
  React.useEffect(() => { session.set({ ...session.getSnapshot(), running, hasMore, loadingOlder, openState: loading ? "loading" : loadError ? "error" : "open", openError: loadError ? { message: loadError, code: "HISTORY_UNAVAILABLE" } : null, pendingSubmissions: pendingSubmissions(events) }); }, [session, running, events, loading, loadError, hasMore, loadingOlder]);
  const useChat = (select?: any) => useSource(model.source, select);
  const useSession = (select?: any) => useSource(session, select);
  const useStore = (select?: any) => useSource(model.store, select);
  const useConversation = (select?: any) => useSource(model.conversation, select);
  const useChatNode = (key: string, select?: any) => useSource(source.nodes.source(key), select);
  const useChatNodeBottom = (key: string, select?: any) => useSource(source.nodes.bottomSource(key), select);
  const useChatNodeProcess = (key: string, select?: any) => useSource(source.nodes.processSource(key), select);
  const useChatGroup = (key: string, select?: any) => { const group = model.assembler.grouped("chat"); return useSource(group.groupSource(key), select); };
  const useProjection = (key: string, select: (value: any) => any = value => value) => select(key === "userQuestions" ? { active: questions?.active ?? [], settled: questions?.settled ?? [] } : undefined);
  const useTodoHistory = (select: (value: any) => any) => select(model.assembler.get("tool-todo-history"));
  const shared = { t, useChat, useSession, useStore, useConversation, usePresentation, useChatNode, useChatNodeBottom, useChatNodeProcess, useChatGroup, actions: model.store.actions, openFile: noFile, forkAt: undefined, inspectCall: undefined, fileMentions: () => undefined, useSessions: (select: any) => select({ byId: {} }), useProjection };
  const images = (props: Props) => <>{props.images.map((image: any, index: number) => <MessageAttachment key={index} base={base} block={{ type: "image", attachment: image.attachment }}/>)}</>;
  const renderFactorySlot = (name: string, props: Props) => {
    if (name === "conversation.chat.user.content") return <div className="ds-native-user-content">{component(UserContent, { ...props, t, renderSlot, renderFactorySlot })}</div>;
    if (name === "conversation.user.text") return <UserTextRun text={props.text}/>;
    return null;
  };
  const renderSlot = (name: string, props: Props, options?: Props): React.ReactNode => {
    if (name.endsWith(".images")) return images(props);
    if (name === "conversation.chat.reasoning.body") return component(ReasoningContent, { ...props, t });
    if (name === "tool.call.toolview") {
      if (props.toolName === "ask_user_question") {
        const pending = questions?.active?.find(question => question.callId === String(props.callId));
        return <>{component(AskQuestionRow, { ...props, t: ct, useProjection, revealPanel: () => {
          const card = document.getElementById(`question-inline:${base}:${props.callId}`);
          card?.scrollIntoView({ block: "nearest", behavior: "smooth" }); return Boolean(card);
        }, reviewPanel: (callId: string, record: any) => { setReview({ callId, questions: record.questions, review: record.answers }); return true; } })}
          {pending && <div id={`question-inline:${base}:${pending.callId}`} data-question-inline=""><HarnessQuestion key={pending.callId} value={pending} base={base}/></div>}
        </>;
      }
      if (StudioToolRow.supports(props.toolName)) return <StudioToolRow {...props} t={ct} useSession={useSession} useTodoHistory={useTodoHistory}/>;
      return options?.fallback ?? null;
    }
    if (name === "conversation.chat.flow") {
      const motion = options?.hookContext?.motion;
      const useGroupAction = (hidden: boolean, reveal: () => void) => useFlowHidden(hidden, reveal, motion);
      const useGroupHeaderAction = (ref: any, hidden: boolean) => useMotionHidden(ref, hidden, motion);
      return component(ChatFlow, { ...shared, ...props, renderSlot, renderFactorySlot, useGroupAction, useGroupHeaderAction });
    }
    if (name === "conversation.chat.node") {
      const node = props.node, context = options?.hookContext;
      const disclosure = context ? bindDisclosure(context.disclosureReset) : useDisclosure;
      const useTurnData = (key: string) => useTurnDataValue(context?.turnData, key);
      const kits = { ...shared, ...props, renderSlot, renderFactorySlot, useDisclosure: disclosure, useGroupAction: context?.useGroupAction, useTurnData };
      if (node.kind === "assistant-step") return component(AssistantNodeView, kits);
      if (node.kind === "user" || node.kind === "steering") return component(UserMessageNodeView, kits);
      if (node.kind === "turn-process") return component(TurnProcessNodeView, kits);
      if (node.kind === "tool-call") return component(ToolCallTree, { ...kits, t: ct, useHostInfo: (select: any) => select({}) });
      if (node.kind === "compaction") return component(CompactionNodeView, kits);
      if (node.kind === "model-retry") return component(RetryNodeView, kits);
      if (node.kind === "turn-error") return component(TurnErrorNodeView, kits);
      if (node.kind === "turn-max-tokens") return component(TurnMaxTokensNodeView, kits);
      // Internal contexts/system prompts never get a renderer; no raw JSON fallback.
      return null;
    }
    return null;
  };
  const root = useRef<HTMLDivElement>(null);
  const paging = useRef({ hasMore, loadingOlder }); paging.current = { hasMore, loadingOlder };
  React.useEffect(() => {
    const container = root.current;
    const viewport = container?.closest('[data-conversation-scroll]') ?? container?.querySelector('[data-chat-flow]')?.parentElement;
    if (!container || !(viewport instanceof HTMLElement)) return;
    let previous = viewport.scrollTop;
    const onScroll = () => {
      const upward = viewport.scrollTop < previous; previous = viewport.scrollTop;
      if (!paging.current.hasMore || paging.current.loadingOlder || !upward || viewport.scrollTop >= 100) return;
      // Invoke DSH's own navigation action to retain its semantic scroll anchor.
      const button = Array.from(container.querySelectorAll('button')).find(node => node.textContent === t('chat.loadOlder'));
      button?.click();
    };
    viewport.addEventListener('scroll', onScroll, { passive: true, capture: true });
    return () => viewport.removeEventListener('scroll', onScroll, true);
  }, [loading]);
  return <div ref={root} className="ds-harness-chat">
    {component(ChatView, { ...shared, renderSlot, renderFactorySlot, sessionId: base, loadOlder: onLoadOlder, loadThrough: onLoadOlder, openExternalLink: (url: string) => { if (/^https?:\/\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer"); }, chatScroll: { read: () => scrollPositions.get(base) ?? null, save: (value: unknown) => scrollPositions.set(base, value) } })}
    {review && <HarnessQuestion key={`review:${review.callId}`} value={review} base={base} onDismiss={() => setReview(undefined)}/>}
  </div>;
}
