/* Non-shifting toast notifications with an optional action (e.g. Undo).
 * Provider wraps the app; useToast() queues transient feedback that does not
 * push page content or collide with the BuildDock corner. Toasts slide in from
 * the top-right, auto-dismiss quickly without a close button, show a subtle
 * countdown bar, and pause only when an actionable toast is hovered/focused;
 * reduced motion snaps without a bar. */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { FocusEvent as ReactFocusEvent, ReactNode } from "react";

import { DURATION_MICRO, DURATION_PANEL, EASE_OUT_EXPO } from "./motion";

type ToastTone = "success" | "info" | "error";

export interface ToastInput {
  message: string;
  tone?: ToastTone;
  action?: { label: string; onClick: () => void };
  durationMs?: number;
}

interface ToastItem extends ToastInput {
  id: number;
  tone: ToastTone;
  /** Resolved auto-dismiss duration in ms (0 or less means persistent). */
  duration: number;
}

interface ToastContextValue {
  pushToast: (input: ToastInput) => number;
  dismissToast: (id: number) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

/** Short auto-dismiss durations so transient feedback never lingers. */
const PLAIN_TOAST_MS = 1000;
const ACTION_TOAST_MS = 2000;
const ERROR_TOAST_MS = 2000;

export function useToast(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error("useToast must be used inside ToastProvider");
  return value;
}

/** True when focus moved to a node inside `container` (keeps pause stable). */
function focusStaysInside(container: HTMLElement, related: EventTarget | null): boolean {
  return related instanceof Node && container.contains(related);
}

/**
 * Render one animated auto-dismissing toast with a countdown timer and bar.
 * Plain toasts always fade on schedule (no close button or hover pause);
 * actionable toasts pause while hovered/focused so the action stays clickable.
 *
 * Args:
 *   toast: Snapshot pushed by `pushToast`, including its resolved duration.
 *   reduce: Whether the user prefers reduced motion.
 *   onDismiss: Remove this toast from the provider queue.
 *
 * Returns:
 *   A motion.div carrying the alert/status role and progress bar.
 */
function ToastCard({
  toast,
  reduce,
  onDismiss,
}: {
  toast: ToastItem;
  reduce: boolean | null;
  onDismiss: (id: number) => void;
}) {
  const duration = toast.duration;
  const [paused, setPaused] = useState(false);
  // Remaining time survives pause/resume cycles without a global timer map.
  const remainingRef = useRef(duration);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const dismissRef = useRef(onDismiss);

  // Keep the latest dismiss callback without restarting the countdown.
  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  // Countdown driven by a fixed deadline so pause/resume keeps exact time.
  useEffect(() => {
    if (duration <= 0 || paused) return;
    const finishAt = Date.now() + remainingRef.current;
    const timeout = window.setTimeout(
      () => dismissRef.current(toast.id),
      remainingRef.current,
    );
    let frame = 0;
    // Reduced motion skips the rAF paint loop: the timeout still auto-dismisses.
    if (!reduce) {
      const paint = () => {
        const left = Math.max(0, finishAt - Date.now());
        remainingRef.current = left;
        if (fillRef.current) {
          fillRef.current.style.transform = `scaleX(${left / duration})`;
        }
      };
      const loop = () => {
        paint();
        if (remainingRef.current > 0) frame = window.requestAnimationFrame(loop);
      };
      frame = window.requestAnimationFrame(loop);
    }
    return () => {
      window.clearTimeout(timeout);
      if (frame) window.cancelAnimationFrame(frame);
      remainingRef.current = Math.max(0, finishAt - Date.now());
      if (fillRef.current) {
        fillRef.current.style.transform = `scaleX(${remainingRef.current / duration})`;
      }
    };
  }, [paused, duration, reduce, toast.id]);

  function onFocus(event: ReactFocusEvent<HTMLDivElement>) {
    if (!focusStaysInside(event.currentTarget, event.relatedTarget)) setPaused(true);
  }

  function onBlur(event: ReactFocusEvent<HTMLDivElement>) {
    if (!focusStaysInside(event.currentTarget, event.relatedTarget)) setPaused(false);
  }

  const toneClasses =
    toast.tone === "success"
      ? "border-greenline bg-surface text-ink"
      : toast.tone === "error"
        ? "border-roseline bg-surface text-ink"
        : "border-line bg-surface text-ink";
  const dot =
    toast.tone === "success"
      ? "bg-greenink"
      : toast.tone === "error"
        ? "bg-roseink"
        : "bg-accentink";
  const fill =
    toast.tone === "success"
      ? "bg-greenink"
      : toast.tone === "error"
        ? "bg-roseink"
        : "bg-accentink";
  // The countdown bar is purely visual feedback and is omitted when reduced.
  const showProgress = duration > 0 && !reduce;
  const interactive = Boolean(toast.action);

  return (
    <motion.div
      layout={reduce ? false : "position"}
      initial={reduce ? false : { opacity: 0, x: 24, scale: 0.98 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={
        reduce
          ? { opacity: 0, transition: { duration: 0 } }
          : {
              opacity: 0,
              x: 24,
              scale: 0.98,
              transition: { duration: DURATION_MICRO, ease: EASE_OUT_EXPO },
            }
      }
      transition={reduce ? { duration: 0 } : { duration: DURATION_PANEL, ease: EASE_OUT_EXPO }}
      role={toast.tone === "error" ? "alert" : "status"}
      className={`panel pointer-events-auto relative flex items-start gap-2.5 overflow-hidden border px-3.5 py-3 text-sm shadow-lg ${toneClasses}`}
      onMouseEnter={interactive ? () => setPaused(true) : undefined}
      onMouseLeave={interactive ? () => setPaused(false) : undefined}
      onFocus={interactive ? onFocus : undefined}
      onBlur={interactive ? onBlur : undefined}
    >
      <span
        className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`}
        aria-hidden="true"
      />
      <p className="min-w-0 flex-1 text-xs leading-relaxed">{toast.message}</p>
      {toast.action ? (
        <button
          type="button"
          className="text-accentink shrink-0 text-xs font-medium hover:underline"
          onClick={() => {
            toast.action?.onClick();
            onDismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      {showProgress ? (
        <div className="absolute inset-x-0 bottom-0 h-0.5" aria-hidden="true">
          <div
            ref={fillRef}
            className={`h-full w-full origin-left ${fill}`}
            style={{ transform: "scaleX(1)" }}
          />
        </div>
      ) : null}
    </motion.div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const reduce = useReducedMotion();

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const pushToast = useCallback((input: ToastInput) => {
    const id = nextId.current;
    nextId.current += 1;
    const tone = input.tone ?? "info";
    // Keep transient feedback short; actionable/error toasts need a little
    // more reflex time than plain confirmations but still auto-dismiss.
    const duration =
      input.durationMs ??
      (tone === "error" ? ERROR_TOAST_MS : input.action ? ACTION_TOAST_MS : PLAIN_TOAST_MS);
    const item: ToastItem = { ...input, id, tone, duration };
    // Keep at most three toasts; dropping the oldest also unmounts its timer.
    setToasts((prev) => [...prev.slice(-2), item]);
    return id;
  }, []);

  const value = useMemo(() => ({ pushToast, dismissToast }), [pushToast, dismissToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        className="pointer-events-none fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-[70] flex flex-col gap-2 sm:inset-x-auto sm:top-4 sm:right-4 sm:w-[min(24rem,calc(100vw-2rem))]"
        aria-live="polite"
        aria-atomic="false"
      >
        <AnimatePresence initial={false}>
          {toasts.map((toast) => (
            <ToastCard key={toast.id} toast={toast} reduce={reduce} onDismiss={dismissToast} />
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}
