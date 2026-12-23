/* Shared motion primitives and micro-interaction wrappers.
 *
 * One cohesive motion language across the SPA: crisp exponential settle
 * (`EASE_OUT_EXPO`), 150ms micro / ~240ms panel timing, reduced-motion aware
 * transitions (Framer Motion `MotionConfig reducedMotion="user"` plus explicit
 * `useReducedMotion` guards), portal-rendered overlays that Escape transforms
 * on route wrappers, and `layoutId` sliding active indicators.
 */

import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useReducedMotion,
} from "framer-motion";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/** Default easing: crisp settle with zero rubbery bounce. */
export const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
export const DURATION_MICRO = 0.15;
export const DURATION_PANEL = 0.24;
export const DURATION_RING = 0.65;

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

/** Subtle opacity + 6px rise on route changes (never shifts fixed portals). */
export function PageTransition({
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
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: DURATION_PANEL, ease: EASE_OUT_EXPO }}
    >
      {children}
    </motion.div>
  );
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
          transition: { staggerChildren: reduce ? 0 : staggerDelay, delayChildren: 0.02 },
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

/** Spring slide-in/out drawer with animated backdrop (portal + Esc + scroll lock). */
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
    : { type: "spring" as const, stiffness: 320, damping: 34, mass: 0.9 };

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
  className = "",
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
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

  return (
    <Portal>
      <AnimatePresence>
        {open ? (
          <div className="fixed inset-0 z-[65] flex items-center justify-center p-4">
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
              role="dialog"
              aria-modal="true"
              aria-label={ariaLabel}
              className={`bg-surface relative z-10 w-full shadow-[var(--shadow-pop)] ${className}`}
              initial={reduce ? false : { opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
              transition={{ duration: DURATION_PANEL, ease: EASE_OUT_EXPO }}
            >
              {children}
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </Portal>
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

/** Animated SVG progress/mastery ring with gradient stroke and accessible label. */
export function MasteryRing({
  value,
  size = 120,
  strokeWidth = 10,
  label,
  sublabel,
  ariaLabel,
  className = "",
}: {
  value: number | null;
  size?: number;
  strokeWidth?: number;
  label?: ReactNode;
  sublabel?: ReactNode;
  ariaLabel?: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const gradientId = useId().replace(/:/g, "");
  const pct = value === null ? 0 : Math.min(100, Math.max(0, value));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - pct / 100);
  return (
    <div
      className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
      style={{ width: size, height: size }}
      role="img"
      aria-label={ariaLabel ?? `${Math.round(pct)}% mastery`}
    >
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <defs>
          <linearGradient id={`ring-${gradientId}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="var(--accent)" />
            <stop offset="100%" stopColor="var(--accent2)" />
          </linearGradient>
        </defs>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--line)"
          strokeWidth={strokeWidth}
        />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={`url(#ring-${gradientId})`}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          initial={reduce ? false : { strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: offset }}
          transition={{ duration: reduce ? 0 : DURATION_RING, ease: EASE_OUT_EXPO }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-ink font-semibold tabular-nums" style={{ fontSize: size * 0.22 }}>
          {label ?? (value === null ? "—" : `${Math.round(pct)}%`)}
        </span>
        {sublabel ? (
          <span className="text-muted mt-0.5 text-[10px] leading-tight">{sublabel}</span>
        ) : null}
      </div>
    </div>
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
  const padding = size === "sm" ? "px-2.5 py-1 text-[11px]" : "px-3 py-1.5 text-xs";
  return (
    <LayoutGroup id={`pill-${id}`}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={`bg-surface2 border-line inline-flex items-center gap-0.5 rounded-lg border p-0.5 ${className}`}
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
              className={`relative rounded-md font-medium transition-colors disabled:opacity-50 ${padding} ${
                active ? "text-ink" : "text-muted hover:text-ink"
              } ${optionClassName}`}
            >
              {active ? (
                <motion.span
                  layoutId={`pill-active-${id}`}
                  className="bg-surface absolute inset-0 rounded-md shadow-sm"
                  transition={{ type: "spring", stiffness: 420, damping: 34 }}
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
  return (
    <LayoutGroup id={`underline-${id}`}>
      <div role="tablist" aria-label={ariaLabel} className={`flex items-center gap-5 ${className}`}>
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
              className={`relative -mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent px-0.5 pb-2.5 text-sm font-medium transition-colors disabled:opacity-50 ${
                active ? "text-ink" : "text-muted hover:text-ink"
              } ${optionClassName}`}
            >
              {option.label}
              {active ? (
                <motion.span
                  layoutId={`underline-active-${id}`}
                  className="bg-accent absolute inset-x-0 -bottom-0.5 h-0.5 rounded-full"
                  transition={{ type: "spring", stiffness: 420, damping: 34 }}
                />
              ) : null}
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}
