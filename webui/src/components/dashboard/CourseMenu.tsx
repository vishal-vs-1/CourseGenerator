/* Per-card overflow actions menu (`⋯`) for a dashboard course card.
 *
 * Responsibilities:
 * - Render an accessible dropdown with Flashcards, JSON backup export, and a
 *   two-step inline Delete confirmation.
 * - Close on outside click, focus leaving the menu, or Escape; support
 *   Enter/Space (native button) plus arrow/Home/End navigation.
 * - Animate scale/fade open and close with Framer Motion while honoring
 *   reduced-motion preferences.
 *
 * Boundaries:
 * - No data fetching or cache updates: deletion is delegated to `onDelete`.
 * - Never renders destructive or secondary actions inline on the card face.
 */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Download, Ellipsis, Layers, LoaderCircle, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import { recordLastVisited } from "../../courseTheme";
import { DURATION_MICRO, EASE_OUT_EXPO } from "../motion";

/** Props for {@link CourseMenu}. */
export interface CourseMenuProps {
  /** Course whose actions are listed. */
  courseId: string;
  /** Course title used for accessible labels and confirmation copy. */
  courseTitle: string;
  /** Delete handler awaited before the menu closes. */
  onDelete: (courseId: string) => Promise<void> | void;
}

/**
 * Render the overflow actions trigger and its animated dropdown menu.
 *
 * Args:
 *   courseId: Course id used for links and deletion.
 *   courseTitle: Course title used in accessible labels and confirmation copy.
 *   onDelete: Async delete handler supplied by the dashboard.
 *
 * Returns:
 *   A relatively positioned trigger + animated menu container.
 */
export function CourseMenu({ courseId, courseTitle, onDelete }: CourseMenuProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const reduce = useReducedMotion();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const initialFocusRef = useRef<"first" | "last">("first");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Close on outside pointer press or Escape while the menu is open.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (deleting) return;
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        setConfirming(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || deleting) return;
      setOpen(false);
      setConfirming(false);
      triggerRef.current?.focus();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, deleting]);

  // Move focus into the menu after it opens so keyboard users land on an item.
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      const items = menuItems();
      const target = initialFocusRef.current === "last" ? items[items.length - 1] : items[0];
      target?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  // Focus the safe choice first so a stray Enter cancels deletion.
  useEffect(() => {
    if (!confirming) return;
    const frame = window.requestAnimationFrame(() => cancelRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [confirming]);

  /** Collect visible menu items for roving keyboard focus. */
  function menuItems(): HTMLElement[] {
    return Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([aria-disabled="true"])',
      ) ?? [],
    );
  }

  /** Close the menu and reset inline confirmation state. */
  function closeMenu(restoreFocus = false) {
    if (deleting) return;
    setOpen(false);
    setConfirming(false);
    if (restoreFocus) triggerRef.current?.focus();
  }

  /** Handle trigger keys: arrows open/focus the menu; Escape closes it. */
  function onTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        initialFocusRef.current = event.key === "ArrowUp" ? "last" : "first";
        setOpen(true);
      } else {
        const items = menuItems();
        const target = event.key === "ArrowUp" ? items[items.length - 1] : items[0];
        target?.focus();
      }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      closeMenu(true);
    }
  }

  /** Roving focus across menu items; confirmation lets Tab move natively. */
  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" || confirming) return;
    const items = menuItems();
    if (items.length === 0) return;
    const activeIndex = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = activeIndex < 0 ? 0 : (activeIndex + 1) % items.length;
      items[next]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const previous =
        activeIndex < 0 ? items.length - 1 : (activeIndex - 1 + items.length) % items.length;
      items[previous]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  }

  /** Await deletion, then close if the card is still mounted. */
  async function onConfirmDelete() {
    setDeleting(true);
    try {
      await onDelete(courseId);
    } finally {
      if (mountedRef.current) {
        setDeleting(false);
        setOpen(false);
        setConfirming(false);
      }
    }
  }

  const menuLabel = `Course actions for ${courseTitle}`;
  const panelMotion = reduce
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: 0 },
      }
    : {
        initial: { opacity: 0, scale: 0.96, y: -4 },
        animate: { opacity: 1, scale: 1, y: 0 },
        exit: { opacity: 0, scale: 0.96, y: -4 },
        transition: { duration: DURATION_MICRO, ease: EASE_OUT_EXPO },
      };

  return (
    <div
      ref={rootRef}
      className="relative"
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        // Only close when focus actually leaves the menu container.
        if (next && !deleting && rootRef.current && !rootRef.current.contains(next)) {
          setOpen(false);
          setConfirming(false);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="btn-ghost !h-8 !w-8 !p-0"
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title="More actions"
        onClick={() => {
          if (deleting) return;
          initialFocusRef.current = "first";
          if (open) {
            setOpen(false);
            setConfirming(false);
          } else {
            setOpen(true);
          }
        }}
        onKeyDown={onTriggerKeyDown}
      >
        <Ellipsis className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            key="menu"
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={menuLabel}
            className="panel absolute right-0 bottom-full z-30 mb-1.5 w-56 origin-bottom-right p-1.5 shadow-[var(--shadow-pop)]"
            {...panelMotion}
            onKeyDown={onMenuKeyDown}
          >
            <Link
              role="menuitem"
              to={`/courses/${courseId}/flashcards`}
              className="text-ink2 hover:bg-hover hover:text-ink flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition"
              onClick={() => {
                recordLastVisited(courseId);
                setOpen(false);
              }}
            >
              <Layers
                className="text-muted h-3.5 w-3.5 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              Flashcards
            </Link>
            <a
              role="menuitem"
              href={api.exportJsonUrl(courseId)}
              download
              className="text-ink2 hover:bg-hover hover:text-ink flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition"
              title="Download a full course backup (.json)"
              onClick={() => setOpen(false)}
            >
              <Download
                className="text-muted h-3.5 w-3.5 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              Export backup (.json)
            </a>
            <div className="border-line my-1 border-t" role="separator" />

            {confirming ? (
              <div
                role="group"
                aria-label={`Confirm delete ${courseTitle}`}
                className="bg-rosebg/60 rounded-lg p-2"
              >
                <p className="text-ink px-0.5 text-xs font-semibold">Delete this course?</p>
                <p className="text-muted mt-0.5 px-0.5 text-[11px] leading-snug">
                  This removes its sources, notes, and quiz history.
                </p>
                <div className="mt-2 flex items-center gap-1.5">
                  <button
                    ref={cancelRef}
                    type="button"
                    className="btn-quiet flex-1 justify-center !py-1.5 text-xs"
                    disabled={deleting}
                    onClick={() => setConfirming(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-danger-ghost !border-roseline !bg-rosebg !text-roseink flex-1 justify-center !py-1.5"
                    disabled={deleting}
                    onClick={() => void onConfirmDelete()}
                  >
                    {deleting ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    )}
                    Confirm
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                role="menuitem"
                className="text-roseink hover:bg-rosebg flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition"
                onClick={() => setConfirming(true)}
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                Delete course
              </button>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
