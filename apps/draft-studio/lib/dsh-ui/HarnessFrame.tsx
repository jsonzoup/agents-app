"use client";
import React, { useCallback, useRef } from "react";
import native from "./vendor/packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css";

/** Reuses the DSH embedded body and sticky composer seats. Studio supplies only
 * authenticated content slots; DSH ChatViewport discovers this shared scroller.
 * Observer matches ConversationContent's seat geometry (MIT upstream).
 */
export default function HarnessFrame({ children, composer }: { children: React.ReactNode; composer: React.ReactNode }) {
  const observer = useRef<ResizeObserver | null>(null);
  const seatRef = useCallback((seat: HTMLDivElement | null) => {
    observer.current?.disconnect(); observer.current = null;
    const scroller = seat?.parentElement;
    if (!seat || !scroller) return;
    const measure = () => {
      scroller.style.setProperty("--dsh-composer-height", `${seat.offsetHeight}px`);
      scroller.style.setProperty("--dsh-conversation-viewport-height", `${scroller.clientHeight}px`);
    };
    observer.current = new ResizeObserver(measure);
    observer.current.observe(seat); observer.current.observe(scroller); measure();
  }, []);
  return <div className={`${native.body} ${native.embeddedBody}`} data-conversation-content="" data-content-phase="active">
    <div className={native.scrollBody} data-conversation-scroll="">
      <div className={`${native.viewArea} ds-native-transcript`}>{children}</div>
      <div ref={seatRef} className={native.composerSeat} data-composer-seat="" data-conversation-region="composer">
        <div className={native.composerStack}>{composer}</div>
      </div>
    </div>
  </div>;
}
