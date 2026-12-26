/* Native <details> disclosure with animated open and close transitions.
 *
 * Responsibilities:
 * - Keep a real `<details>` element in the DOM so existing anchor targets,
 *   lazy `toggle` listeners, and programmatic `element.open = true` callers
 *   keep working.
 * - Keep the body mounted (native details already hides closed content) while
 *   animating its height/opacity in both directions. Closing via the summary
 *   delays clearing the native `open` attribute until the exit settles.
 *
 * Boundaries:
 * - Purely presentational disclosure wrapper; callers own the summary and
 *   body content, and optional `onToggle` hooks for lazy loading.
 */

import { motion, useReducedMotion } from "framer-motion";
import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, Ref, ReactNode, SyntheticEvent } from "react";

import { DURATION_MICRO, DURATION_PANEL, EASE_OUT_EXPO } from "./motion";

export interface AnimatedDetailsProps {
  /** Optional DOM id used by anchor links and programmatic openers. */
  id?: string;
  /** Classes applied to the native details element. */
  className?: string;
  /** Classes applied to the native summary element. */
  summaryClassName?: string;
  /** Summary contents; the component appends a static downward chevron. */
  summary: ReactNode;
  /** Body content. */
  children: ReactNode;
  /** Called after the native details element toggles. */
  onToggle?: (event: SyntheticEvent<HTMLDetailsElement>) => void;
  /** Optional external ref to the underlying details element. */
  detailsRef?: Ref<HTMLDetailsElement>;
  /** Delay mounting children until first open when true. */
  lazy?: boolean;
}

/**
 * Render a native disclosure whose body animates on both open and close.
 *
 * Args:
 *   props: Details classes, summary, body, and optional toggle/ref hooks.
 *
 * Returns:
 *   A `<details>` element with an animated body.
 */
export function AnimatedDetails({
  id,
  className = "",
  summaryClassName = "",
  summary,
  children,
  onToggle,
  detailsRef,
  lazy = false,
}: AnimatedDetailsProps) {
  const reduce = useReducedMotion();
  const localRef = useRef<HTMLDetailsElement | null>(null);
  const closingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const [renderOpen, setRenderOpen] = useState(false);
  const [mounted, setMounted] = useState(!lazy);

  /** Cancel a pending fallback close timer when reopening or unmounting. */
  function clearCloseTimer() {
    if (closeTimerRef.current === null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }

  useEffect(() => clearCloseTimer, []);

  /** Clear the native open state once the exit motion has settled. */
  function finishClose() {
    if (!closingRef.current) return;
    closingRef.current = false;
    clearCloseTimer();
    const node = localRef.current;
    if (node?.open) node.open = false;
  }

  /** Merge the internal and caller refs so both can address the details node. */
  function setRefs(node: HTMLDetailsElement | null) {
    localRef.current = node;
    if (typeof detailsRef === "function") detailsRef(node);
    else if (detailsRef) {
      (detailsRef as { current: HTMLDetailsElement | null }).current = node;
    }
  }

  // If a caller opened the element before the first toggle event arrives, show
  // the body immediately; native toggle still owns future state changes.
  useEffect(() => {
    const node = localRef.current;
    if (node?.open) {
      closingRef.current = false;
      setRenderOpen(true);
      setMounted(true);
    }
  }, []);

  /** Track native open/close (including programmatic open) and notify callers. */
  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    const isOpen = event.currentTarget.open;
    if (isOpen) {
      // A queued toggle from an earlier native open can arrive after a fast
      // user close; do not let that stale event cancel the exit animation.
      if (closingRef.current) return;
      clearCloseTimer();
      setRenderOpen(true);
      setMounted(true);
    } else if (!closingRef.current) {
      // External/programmatic close: drop the animated state immediately.
      setRenderOpen(false);
    }
    onToggle?.(event);
  }

  /** Open immediately on click, or delay native close until exit motion ends. */
  function handleSummaryClick(event: ReactMouseEvent<HTMLElement>) {
    const node = localRef.current;
    if (!node?.open) {
      closingRef.current = false;
      clearCloseTimer();
      setMounted(true);
      setRenderOpen(true);
      return;
    }
    event.preventDefault();
    if (reduce) {
      closingRef.current = false;
      clearCloseTimer();
      setRenderOpen(false);
      node.open = false;
      return;
    }
    closingRef.current = true;
    setRenderOpen(false);
    // Framer Motion calls onAnimationComplete in browsers, but jsdom/layout-less
    // environments may skip it; a matching fallback timer guarantees close.
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(finishClose, DURATION_MICRO * 1000 + 30);
  }

  /** Clear the native open state once the body's exit transition finishes. */
  function handleAnimationComplete() {
    if (renderOpen || !closingRef.current) return;
    finishClose();
  }

  return (
    <details
      ref={setRefs}
      id={id}
      className={className}
      onToggle={handleToggle}
      data-open={renderOpen ? "true" : "false"}
    >
      <summary className={summaryClassName} onClick={handleSummaryClick}>
        {summary}
        <ChevronDown
          className="text-muted h-4 w-4 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
          data-disclosure-chevron="true"
        />
      </summary>
      {mounted ? (
        <motion.div
          key="details-body"
          className="overflow-hidden"
          initial={false}
          animate={renderOpen ? { height: "auto", opacity: 1 } : { height: 0, opacity: 0 }}
          transition={
            reduce
              ? { duration: 0 }
              : renderOpen
                ? { duration: DURATION_PANEL, ease: EASE_OUT_EXPO }
                : { duration: DURATION_MICRO, ease: EASE_OUT_EXPO }
          }
          onAnimationComplete={handleAnimationComplete}
        >
          {children}
        </motion.div>
      ) : null}
    </details>
  );
}
