/* Keyboard shortcut reference dialog.
 *
 * Renders a portal-backed AnimatedModal listing the global, reader,
 * flashcard, and quiz shortcuts, and owns focus management (initial focus,
 * Tab trap, focus restore) while open. Keyboard detection helpers are exported
 * as pure functions so App and tests share the exact same "?" rules.
 *
 * Boundaries: presentation and focus only; no routing, API calls, or
 * persistence. Escape/backdrop closing and scroll locking come from
 * AnimatedModal in ./motion.
 */

import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Keyboard, X } from "lucide-react";

import { AnimatedModal } from "./motion";

/** One shortcut row: key labels plus the action they perform. */
export interface ShortcutRow {
  /** Key labels rendered as individual `<kbd>` caps in order. */
  keys: string[];
  /** Human-readable action description. */
  description: string;
}

/** A titled group of related shortcut rows. */
export interface ShortcutGroup {
  /** Visible group heading (also used as the accessible section label). */
  heading: string;
  rows: ShortcutRow[];
}

/**
 * Canonical shortcut reference shown by ShortcutHelp.
 *
 * Kept as data so the dialog and tests share one source of truth; key labels
 * mirror the handlers in App, useCourseReader, FlashcardsPage, and SessionPage.
 */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    heading: "Global",
    rows: [
      { keys: ["Ctrl/⌘", "K"], description: "Open global search and commands" },
      { keys: ["?"], description: "Open this keyboard shortcut reference" },
      { keys: ["Esc"], description: "Close dialogs, menus, and overlays" },
    ],
  },
  {
    heading: "Reader",
    rows: [
      { keys: ["F"], description: "Toggle focus mode" },
      { keys: ["J", "]"], description: "Next topic" },
      { keys: ["K", "["], description: "Previous topic" },
    ],
  },
  {
    heading: "Flashcards",
    rows: [
      { keys: ["Space", "Enter"], description: "Reveal or flip the flashcard" },
      {
        keys: ["1", "2", "3", "4"],
        description: "Rate the revealed card: Again, Hard, Good, Easy",
      },
    ],
  },
  {
    heading: "Quiz",
    rows: [
      { keys: ["←", "→"], description: "Previous or next question" },
      { keys: ["1", "–", "9"], description: "Pick an answer option" },
      {
        keys: ["Enter"],
        description: "Next question, or open the submit summary on the last question",
      },
    ],
  },
];

/** Minimal keyboard-event shape needed to detect the shortcut-help trigger. */
export type ShortcutHelpKeyEvent = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
>;

/**
 * Decide whether a keydown event is the bare "?" shortcut-help trigger.
 *
 * Args:
 *   event: Keyboard event (or test double) carrying key and modifier flags.
 *
 * Returns:
 *   True when "?" is pressed without Ctrl, Cmd, or Alt. Shift is allowed
 *   because "?" requires it on most layouts; some layouts emit "?" directly
 *   while others keep key "/" with Shift held, so both forms are accepted.
 */
export function isShortcutHelpKey(event: ShortcutHelpKeyEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key === "?" || (event.key === "/" && event.shiftKey);
}

/**
 * Report whether a keydown target is a text-entry control that owns its keys.
 *
 * Args:
 *   target: Event target from a DOM keyboard event.
 *
 * Returns:
 *   True for input, textarea, select, and contentEditable elements; false
 *   for everything else (including null targets).
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  // Strict `=== true` keeps the helper boolean even in DOMs (jsdom) where
  // isContentEditable is undefined instead of false on ordinary elements.
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable === true;
}

/**
 * Report whether any keyboard-owning overlay (dialog, menu, or aria-modal
 * surface) is currently mounted in the document or supplied root.
 *
 * Page-level single-key shortcuts call this before acting so keys pressed while
 * ShortcutHelp, a confirmation modal, or an overflow menu is open never leak
 * through to the quiz or flashcard handlers underneath.
 *
 * Args:
 *   root: Optional DOM subtree to inspect (defaults to the whole document).
 *
 * Returns:
 *   True when at least one dialog, menu, or aria-modal element is present.
 */
export function hasOpenOverlay(root?: ParentNode | null): boolean {
  const scope = root ?? (typeof document === "undefined" ? null : document);
  if (!scope) return false;
  return scope.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"]') !== null;
}

/**
 * Decide whether a window keydown should toggle the shortcut reference.
 *
 * Args:
 *   event: DOM keyboard event; repeats and already-handled events are ignored.
 *   helpOpen: Whether ShortcutHelp is currently open; "?" may always close it
 *     even though its own dialog is present in the DOM.
 *   otherOverlayOpen: Whether a different dialog or menu is open. Those own
 *     keyboard input, so "?" must not stack the reference on top of them.
 *
 * Returns:
 *   True when the caller should preventDefault and flip the help dialog state.
 */
export function shouldToggleShortcutHelp(
  event: KeyboardEvent,
  helpOpen: boolean,
  otherOverlayOpen: boolean,
): boolean {
  if (event.defaultPrevented || event.repeat) return false;
  if (!isShortcutHelpKey(event)) return false;
  if (isTypingTarget(event.target)) return false;
  if (helpOpen) return true;
  return !otherOverlayOpen;
}

/** Props for the ShortcutHelp dialog. */
export interface ShortcutHelpProps {
  /** Whether the dialog is visible. */
  open: boolean;
  /** Called when the user dismisses via Escape, backdrop click, or close button. */
  onClose: () => void;
}

/** Render one shortcut group as a compact description list of keycaps. */
function ShortcutGroupBlock({ group }: { group: ShortcutGroup }) {
  return (
    <section aria-label={group.heading}>
      <h3 className="eyebrow">{group.heading}</h3>
      <dl className="divide-line border-line bg-surface2/60 mt-2 divide-y rounded-xl border px-3">
        {group.rows.map((row) => (
          <div
            key={`${row.description}-${row.keys.join("+")}`}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 py-2.5"
          >
            <dt className="text-ink2 min-w-0 flex-1 basis-48 text-sm leading-snug">
              {row.description}
            </dt>
            <dd className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
              {row.keys.map((key) => (
                <kbd key={key} className="kbd">
                  {key}
                </kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * Render the keyboard shortcut reference modal.
 *
 * Args:
 *   open: Whether the dialog is visible.
 *   onClose: Dismiss handler fired by Escape, backdrop, or the close button.
 *
 * Returns:
 *   An AnimatedModal (portal, z-[65], scroll lock) containing the grouped
 *   shortcut reference; nothing visible while closed.
 */
export function ShortcutHelp({ open, onClose }: ShortcutHelpProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  // Move focus into the dialog on open and restore it to the trigger on close
  // so keyboard users never lose their place in the page behind the modal.
  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => {
      const target = restoreFocusRef.current;
      if (target && target.isConnected) target.focus();
    };
  }, [open]);

  // Keep Tab cycling inside the dialog; Shift+Tab from the first control wraps
  // to the last and Tab from the last wraps back to the first.
  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusables = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !panel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !panel.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <AnimatedModal
      open={open}
      onClose={onClose}
      ariaLabel="Keyboard shortcuts"
      className="border-line max-w-lg overflow-hidden rounded-2xl border text-left"
    >
      <div
        ref={panelRef}
        onKeyDown={handleKeyDown}
        className="max-h-[85dvh] overflow-y-auto overscroll-contain p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:max-h-[min(38rem,calc(100dvh-4rem))] sm:p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <span
              className="bg-accentsoft text-accentink border-accentline inline-flex h-8 w-8 items-center justify-center rounded-lg border"
              aria-hidden="true"
            >
              <Keyboard className="h-4 w-4" strokeWidth={1.75} />
            </span>
            <h2 className="text-ink mt-3 text-lg font-semibold tracking-tight">
              Keyboard shortcuts
            </h2>
            <p className="text-muted mt-1 text-sm leading-relaxed">
              Move faster across search, the reader, flashcards, and quizzes.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            title="Close"
            className="text-muted hover:bg-hover hover:text-ink touch-target -mt-1 -mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors"
          >
            <X className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {SHORTCUT_GROUPS.map((group) => (
            <ShortcutGroupBlock key={group.heading} group={group} />
          ))}
        </div>

        {/* Quiz navigation lives on the session page's bottom bar; call out the
            numbered navigator buttons here so learners discover direct jumps too. */}
        <p className="text-muted border-line mt-4 border-t pt-3 text-xs leading-relaxed">
          <span className="text-ink2 font-medium">Quiz navigator:</span> on a quiz, use{" "}
          <span className="kbd">←</span> <span className="kbd">→</span> to move between
          questions, or select a numbered question button in the navigator to jump straight
          to it.
        </p>
      </div>
    </AnimatedModal>
  );
}

export default ShortcutHelp;
