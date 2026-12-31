/* Shared motion primitives and micro-interaction wrappers.
 *
 * One cohesive motion language across the SPA: crisp exponential settle
 * (`EASE_OUT_EXPO`), 150ms micro / ~240ms panel timing, reduced-motion aware
 * transitions (Framer Motion `MotionConfig reducedMotion="user"` plus explicit
 * `useReducedMotion` guards), portal-rendered overlays that Escape transforms
 * on route wrappers, and `layoutId` sliding active indicators.
 *
 * Route changes intentionally do not animate the whole page; `PageTransition`
 * is a stable layout wrapper and motion stays local to individual controls.
 */

import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useIsPresent,
  useReducedMotion,
} from "framer-motion";
import type { HTMLMotionProps } from "framer-motion";
import { forwardRef, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";

/** Default easing: crisp settle with zero rubbery bounce. */
export const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
/** Softer ease-out for dropdowns so open/close travel stays visible. */
export const EASE_OUT_SOFT: [number, number, number, number] = [0.22, 0.61, 0.36, 1];
/** Accelerating exit ease paired with dropdown close travel. */
export const EASE_IN_FAST: [number, number, number, number] = [0.4, 0, 1, 1];
export const DURATION_MICRO = 0.15;
export const DURATION_PANEL = 0.24;

/**
 * Return the shared modal-panel transition, collapsing to zero duration when
 * the user prefers reduced motion.
 *
 * Args:
 *   reduce: Result of Framer Motion's `useReducedMotion` (true/false/null).
 *
 * Returns:
 *   A Framer Motion transition object; `{ duration: 0 }` under reduced motion.
 */
export function panelTransition(reduce: boolean | null): {
  duration: number;
  ease?: [number, number, number, number];
} {
  return reduce ? { duration: 0 } : { duration: DURATION_PANEL, ease: EASE_OUT_EXPO };
}

/** Elements that can receive keyboard focus inside a dialog, in DOM order. */
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  "[contenteditable='true']",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/**
 * Collect keyboard-focusable controls inside a dialog, skipping hidden/inert
 * nodes so the Tab trap never lands on invisible inputs.
 */
function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      !element.hasAttribute("disabled") &&
      !element.hasAttribute("hidden") &&
      element.getAttribute("aria-hidden") !== "true" &&
      element.tabIndex >= 0 &&
      !element.closest("[hidden], [inert], .hidden"),
  );
}

let bodyLockCount = 0;
let previousBodyOverflow = "";

/** Lock page scrolling while any portal overlay is open (reference counted). */
function lockBodyScroll(): void {
  if (typeof document === "undefined") return;
  if (bodyLockCount === 0) {
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  bodyLockCount += 1;
}

/** Release one overlay's scroll lock. */
function unlockBodyScroll(): void {
  if (typeof document === "undefined") return;
  bodyLockCount = Math.max(0, bodyLockCount - 1);
  if (bodyLockCount === 0) document.body.style.overflow = previousBodyOverflow;
}

/** Close an overlay on Escape unless the user is typing or a child consumed it. */
function useEscapeToClose(open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable
        ) {
          return;
        }
      }
      onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);
}

/** Mount an overlay in document.body so transformed route wrappers never clip it. */
function Portal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

/**
 * Stable route wrapper: renders children immediately without whole-page
 * entrance motion so navigation never shifts or fades the entire view.
 *
 * Args:
 *   children: Route content to render.
 *   className: Optional layout classes applied to the wrapper.
 *
 * Returns:
 *   A plain div containing the route content.
 */
export function PageTransition({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={className}>{children}</div>;
}

/** Container that staggers direct `StaggerItem` children (capped at 6). */
export function StaggerGrid({
  children,
  className = "",
  staggerDelay = 0.035,
}: {
  children: ReactNode;
  className?: string;
  staggerDelay?: number;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : "hidden"}
      animate="visible"
      variants={{
        hidden: {},
        visible: {
          transition: {
            staggerChildren: reduce ? 0 : staggerDelay,
            delayChildren: reduce ? 0 : 0.02,
          },
        },
      }}
    >
      {children}
    </motion.div>
  );
}

/** One staggered item (subtle 6px rise/opacity; instant under reduced motion). */
export function StaggerItem({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      variants={
        reduce
          ? { hidden: { opacity: 1 }, visible: { opacity: 1 } }
          : {
              hidden: { opacity: 0, y: 6 },
              visible: {
                opacity: 1,
                y: 0,
                transition: { duration: DURATION_PANEL, ease: EASE_OUT_EXPO },
              },
            }
      }
    >
      {children}
    </motion.div>
  );
}

/** Slide-in/out drawer with animated backdrop (portal + Esc + scroll lock). */
export function SlideOver({
  open,
  onClose,
  children,
  side = "right",
  ariaLabel,
  className = "",
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  side?: "right" | "bottom";
  ariaLabel?: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  useEscapeToClose(open, onClose);
  useEffect(() => {
    if (!open) return;
    lockBodyScroll();
    return () => unlockBodyScroll();
  }, [open]);

  const panelMotion =
    side === "right"
      ? { initial: { x: "104%" }, animate: { x: 0 }, exit: { x: "104%" } }
      : { initial: { y: "104%" }, animate: { y: 0 }, exit: { y: "104%" } };
  const transition = reduce
    ? { duration: 0 }
    : { duration: 0.2, ease: EASE_OUT_EXPO };

  return (
    <Portal>
      <AnimatePresence>
        {open ? (
          <div className="fixed inset-0 z-[60]" role="presentation">
            <motion.div
              className="absolute inset-0 bg-black/35 backdrop-blur-[2px]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduce ? 0 : DURATION_MICRO }}
              onClick={onClose}
              aria-hidden="true"
            />
            <motion.aside
              role="dialog"
              aria-modal="true"
              aria-label={ariaLabel}
              className={`bg-surface fixed shadow-[var(--shadow-pop)] ${className}`}
              initial={reduce ? false : panelMotion.initial}
              animate={panelMotion.animate}
              exit={reduce ? { opacity: 0 } : panelMotion.exit}
              transition={transition}
            >
              {children}
            </motion.aside>
          </div>
        ) : null}
      </AnimatePresence>
    </Portal>
  );
}

/** Crisp scale(0.96 -> 1)+opacity dialog with animated backdrop. */
export function AnimatedModal({
  open,
  onClose,
  children,
  ariaLabel,
  ariaRole = "dialog",
  className = "",
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  ariaLabel?: string;
  /** Dialog semantics; use "alertdialog" for destructive confirmations. */
  ariaRole?: "dialog" | "alertdialog";
  className?: string;
}) {
  const reduce = useReducedMotion();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  // Capture the element that held focus before the portal commits its
  // contents, so closing can return keyboard users to their trigger.
  if (open && !wasOpenRef.current && typeof document !== "undefined") {
    const active = document.activeElement;
    restoreFocusRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null;
  }
  wasOpenRef.current = open;

  useEscapeToClose(open, onClose);
  useEffect(() => {
    if (!open) return;
    lockBodyScroll();
    return () => unlockBodyScroll();
  }, [open]);

  // Move focus into the dialog when no child already chose an initial control,
  // and restore the previously focused element once the dialog closes. Defer
  // the initial focus one microtask so parent focus owners (ShortcutHelp) can
  // capture the real trigger before this fallback runs.
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || dialog.contains(document.activeElement)) return;
      const focusables = getFocusableElements(dialog);
      (focusables[0] ?? dialog).focus();
    });
    return () => {
      cancelled = true;
      const previous = restoreFocusRef.current;
      if (previous && previous.isConnected) previous.focus();
    };
  }, [open]);

  /** Keep Tab and Shift+Tab cycling inside the dialog's focusable controls. */
  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = getFocusableElements(dialog);
    if (focusables.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === dialog || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || active === dialog || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <Portal>
      <AnimatePresence>
        {open ? (
          <div className="fixed inset-0 z-[65] flex items-end justify-center sm:items-center sm:p-4">
            <motion.div
              className="absolute inset-0 bg-black/40 backdrop-blur-[2px]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduce ? 0 : DURATION_MICRO }}
              onClick={onClose}
              aria-hidden="true"
            />
            <motion.div
              ref={dialogRef}
              role={ariaRole}
              aria-modal="true"
              aria-label={ariaLabel}
              tabIndex={-1}
              onKeyDown={handleDialogKeyDown}
              // Shrink-wrap to the caller's width so narrow forms do not sit
              // inside a full-viewport blank surface; callers own max widths.
              // Below `sm` the dialog becomes a full-width bottom sheet capped
              // at 85dvh so it stays thumb-reachable and never exceeds the
              // visible viewport.
              className={`bg-surface relative z-10 w-fit shadow-[var(--shadow-pop)] max-sm:!max-h-[85dvh] max-sm:!w-[100%] max-sm:!max-w-[100vw] max-sm:!rounded-t-2xl max-sm:!rounded-b-none ${className}`}
              initial={reduce ? false : { opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
              transition={panelTransition(reduce)}
            >
              {children}
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </Portal>
  );
}

/** Props for {@link DropdownPanel}. */
export interface DropdownPanelProps extends Omit<
  HTMLMotionProps<"div">,
  "initial" | "animate" | "exit" | "transition" | "children"
> {
  /** Whether the panel is mounted and visible. */
  open: boolean;
  /** Direction the panel unfolds from its trigger. */
  placement?: "top" | "bottom";
  /** Panel content. */
  children: ReactNode;
}

/**
 * Shared animated popup/dropdown surface with symmetric enter/exit motion.
 * Keeping the component mounted while `open` is false lets AnimatePresence
 * play the closing transition before removing the DOM node; reduced motion
 * collapses both directions to zero duration.
 */
const DropdownPanelSurface = forwardRef<HTMLDivElement, Omit<DropdownPanelProps, "open">>(
  function DropdownPanelSurface(
    {
      children,
      className = "",
      role,
      placement = "bottom",
      "aria-hidden": ariaHidden,
      "aria-label": ariaLabel,
      "aria-labelledby": ariaLabelledby,
      ...rest
    },
    ref,
  ) {
    const reduce = useReducedMotion();
    const isPresent = useIsPresent();
    // Placement may be measured in a parent layout effect after the first
    // render; re-seed the entrance state only during that initial pre-paint
    // settle, then freeze it so later resize/scroll flips update geometry and
    // exit direction without replaying the entrance or remounting children.
    const [entrancePlacement, setEntrancePlacement] = useState(placement);
    const settledRef = useRef(false);
    useLayoutEffect(() => {
      if (!settledRef.current && entrancePlacement !== placement) {
        setEntrancePlacement(placement);
      }
    }, [entrancePlacement, placement]);
    useEffect(() => {
      const timer = window.setTimeout(() => {
        settledRef.current = true;
      }, 0);
      return () => window.clearTimeout(timer);
    }, []);
    // Unfold from the edge touching the trigger: a dropdown below unrolls
    // downward from its top edge; an upward menu mirrors that from its bottom.
    const hiddenClip = placement === "top" ? "inset(100% 0 0 0)" : "inset(0 0 100% 0)";
    const hiddenY = placement === "top" ? 10 : -12;
    const entranceClip =
      entrancePlacement === "top" ? "inset(100% 0 0 0)" : "inset(0 0 100% 0)";
    const entranceY = entrancePlacement === "top" ? 10 : -12;
    return (
      <motion.div
        key={entrancePlacement}
        ref={ref}
        initial={reduce ? false : { opacity: 0, y: entranceY, clipPath: entranceClip }}
        animate={{ opacity: 1, y: 0, clipPath: "inset(0 0 0% 0)" }}
        exit={
          reduce
            ? { opacity: 0, transition: { duration: 0 } }
            : {
                opacity: 0,
                y: hiddenY,
                clipPath: hiddenClip,
                transition: { duration: 0.22, ease: EASE_IN_FAST },
              }
        }
        transition={reduce ? { duration: 0 } : { duration: 0.3, ease: EASE_OUT_SOFT }}
        className={className}
        {...rest}
        // Remove the interactive role immediately when closing so global
        // shortcut handlers stop treating the exiting panel as an open overlay.
        role={isPresent ? role : undefined}
        aria-label={isPresent ? ariaLabel : undefined}
        aria-labelledby={isPresent ? ariaLabelledby : undefined}
        aria-hidden={isPresent ? ariaHidden : true}
      >
        {children}
      </motion.div>
    );
  },
);

export const DropdownPanel = forwardRef<HTMLDivElement, DropdownPanelProps>(
  function DropdownPanel({ open, children, className = "", placement = "bottom", ...rest }, ref) {
    return (
      <AnimatePresence>
        {open ? (
          <DropdownPanelSurface
            ref={ref}
            className={className}
            placement={placement}
            {...rest}
          >
            {children}
          </DropdownPanelSurface>
        ) : null}
      </AnimatePresence>
    );
  },
);

/** Props for {@link Collapse}. */
export interface CollapseProps {
  /** Whether the body is open. */
  open: boolean;
  /** Body content rendered while open (and during the exit transition). */
  children: ReactNode;
  /** Optional id for aria-controls references. */
  id?: string;
  /** Extra classes for the animated height wrapper. */
  className?: string;
}

/**
 * Animated height/opacity wrapper for collapsible sections. Both directions
 * use the shared expo settle and become instant under reduced motion.
 */
export function Collapse({ open, children, id, className = "" }: CollapseProps) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="collapse"
          id={id}
          className={`overflow-hidden ${className}`}
          initial={reduce ? false : { height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={
            reduce
              ? { opacity: 0, transition: { duration: 0 } }
              : {
                  height: 0,
                  opacity: 0,
                  transition: { duration: DURATION_MICRO, ease: EASE_OUT_EXPO },
                }
          }
          transition={
            reduce ? { duration: 0 } : { duration: DURATION_PANEL, ease: EASE_OUT_EXPO }
          }
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** Smooth animated number/percent counter (`requestAnimationFrame`). */
export function CountUp({
  value,
  durationMs = 600,
  decimals = 0,
  prefix = "",
  suffix = "",
  className = "",
}: {
  value: number;
  durationMs?: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const safe = Number.isFinite(value) ? value : 0;
  const [display, setDisplay] = useState(() => (reduce ? safe : 0));
  const displayRef = useRef(reduce ? safe : 0);

  useEffect(() => {
    if (reduce || durationMs <= 0) {
      displayRef.current = safe;
      setDisplay(safe);
      return;
    }
    const from = displayRef.current;
    const delta = safe - from;
    if (delta === 0) return;
    let frame = 0;
    const started = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 4);
      const next = from + delta * eased;
      displayRef.current = next;
      setDisplay(next);
      if (progress < 1) {
        frame = window.requestAnimationFrame(tick);
      } else {
        displayRef.current = safe;
        setDisplay(safe);
      }
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [safe, durationMs, reduce]);

  const formatValue = (raw: number) =>
    raw.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  const formatted = formatValue(display);
  const finalFormatted = formatValue(safe);
  // While counting, expose the final value as the accessible/test text and
  // keep the visual counter aria-hidden so screen readers never hear rolling numbers.
  const animating = formatted !== finalFormatted;
  return (
    <span className={className}>
      {animating ? (
        <>
          <span aria-hidden="true">
            {prefix}
            {formatted}
            {suffix}
          </span>
          <span className="sr-only">
            {prefix}
            {finalFormatted}
            {suffix}
          </span>
        </>
      ) : (
        <>
          {prefix}
          {formatted}
          {suffix}
        </>
      )}
    </span>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
  disabled?: boolean;
}

/** Shared layoutId sliding pill for compact segmented controls/tabs. */
export function SlidingPill<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
  optionClassName = "",
  disabled = false,
  size = "md",
}: {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
  optionClassName?: string;
  disabled?: boolean;
  size?: "sm" | "md";
}) {
  const id = useId();
  const reduce = useReducedMotion();
  const padding = size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-xs";
  return (
    <LayoutGroup id={`pill-${id}`}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={`bg-surface2 border-line inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border p-0.5 ${className}`}
      >
        {options.map((option) => {
          const active = option.value === value;
          const isDisabled = disabled || option.disabled;
          return (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={active}
              aria-pressed={active}
              title={option.title}
              disabled={isDisabled}
              onClick={() => onChange(option.value)}
              className={`relative rounded-md font-medium whitespace-nowrap transition-colors disabled:opacity-50 ${padding} ${
                active ? "text-ink" : "text-muted hover:text-ink"
              } ${optionClassName}`}
            >
              {active ? (
                <motion.span
                  layoutId={`pill-active-${id}`}
                  className="bg-surface absolute inset-0 rounded-md shadow-sm"
                  transition={
                    reduce
                      ? { duration: 0 }
                      : { duration: 0.18, ease: EASE_OUT_EXPO }
                  }
                />
              ) : null}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                {option.label}
              </span>
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}

/** Sliding underline indicator for route/workspace tab bars. */
export function SlidingUnderline<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
  optionClassName = "",
  disabled = false,
}: {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
  optionClassName?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const reduce = useReducedMotion();
  return (
    <LayoutGroup id={`underline-${id}`}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={`flex max-w-full flex-wrap items-center gap-x-4 gap-y-1 sm:gap-x-5 ${className}`}
      >
        {options.map((option) => {
          const active = option.value === value;
          const isDisabled = disabled || option.disabled;
          return (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={active}
              title={option.title}
              disabled={isDisabled}
              onClick={() => onChange(option.value)}
              className={`relative -mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent px-0.5 pb-2.5 text-sm font-medium whitespace-nowrap transition-colors disabled:opacity-50 ${
                active ? "text-ink" : "text-muted hover:text-ink"
              } ${optionClassName}`}
            >
              {option.label}
              {active ? (
                <motion.span
                  layoutId={`underline-active-${id}`}
                  className="bg-accent absolute inset-x-0 -bottom-0.5 h-0.5 rounded-full"
                  transition={
                    reduce
                      ? { duration: 0 }
                      : { duration: 0.18, ease: EASE_OUT_EXPO }
                  }
                />
              ) : null}
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}
