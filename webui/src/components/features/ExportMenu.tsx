/* Accessible multi-format export dropdown (P4-10 UI).
 *
 * Responsibilities:
 * - Render an "Export" menu with links built from `api.exportUrl`: full
 *   JSON backup (includes bookmarks), printable HTML/PDF, Word, Anki TSV/CSV,
 *   Obsidian ZIP, and Markdown notes/quiz.
 * - Close on outside click, Escape, or focus leaving the menu; support arrow,
 *   Home/End, and Enter navigation across menu items.
 * - Animate the dropdown scale/fade via AnimatePresence (instant under reduced
 *   motion) without changing its focus, outside-click, or Escape behavior.
 *
 * Boundaries:
 * - Pure link menu: no backend calls, no loading state, and no client-side
 *   file generation (the backend serves each export). */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  Archive,
  ChevronDown,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileType,
  Printer,
  SquarePen,
} from "lucide-react";

import { api } from "../../api";
import { DURATION_MICRO, DURATION_PANEL, EASE_OUT_EXPO } from "../motion";

/** Props for {@link ExportMenu}. */
export interface ExportMenuProps {
  /** Course whose export links should be generated. */
  courseId: string;
  /** Optional title shown in the menu header and trigger tooltip. */
  courseTitle?: string;
}

interface ExportItem {
  key: string;
  label: string;
  description: string;
  href: string;
  icon: typeof Download;
  /** Printable HTML opens in a new tab so the browser can print to PDF. */
  newTab?: boolean;
}

/**
 * Render the export dropdown for a course.
 *
 * Args:
 *   courseId: Active course id used to construct export URLs.
 *   courseTitle: Optional course title for labels.
 *
 * Returns:
 *   A relative container with the trigger button and an accessible menu.
 */
export function ExportMenu({ courseId, courseTitle }: ExportMenuProps) {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Array<HTMLAnchorElement | null>>([]);
  const initialFocusRef = useRef<"first" | "last">("first");

  const items = useMemo<ExportItem[]>(
    () => [
      {
        key: "json",
        label: "JSON backup",
        description: "Full backup: notes, quiz, highlights, cards, and progress",
        href: api.exportUrl(courseId, "json"),
        icon: FileJson,
      },
      {
        key: "html",
        label: "Printable PDF / HTML",
        description: "Opens a print-ready study guide in a new tab",
        href: api.exportUrl(courseId, "html"),
        icon: Printer,
        newTab: true,
      },
      {
        key: "docx",
        label: "Word document (.docx)",
        description: "Formatted study guide for Microsoft Word",
        href: api.exportUrl(courseId, "docx"),
        icon: FileType,
      },
      {
        key: "anki-tsv",
        label: "Anki TSV",
        description: "Tab-separated questions and cards for Anki",
        href: api.exportUrl(courseId, "anki", "tsv"),
        icon: FileSpreadsheet,
      },
      {
        key: "anki-csv",
        label: "Anki CSV",
        description: "Comma-separated Anki import file",
        href: api.exportUrl(courseId, "anki", "csv"),
        icon: FileSpreadsheet,
      },
      {
        key: "obsidian",
        label: "Obsidian vault (.zip)",
        description: "Interlinked Markdown notes with frontmatter",
        href: api.exportUrl(courseId, "obsidian"),
        icon: Archive,
      },
      {
        key: "notes",
        label: "Notes Markdown (.md)",
        description: "Clean study notes ready to read anywhere",
        href: api.exportUrl(courseId, "notes"),
        icon: FileText,
      },
      {
        key: "quiz",
        label: "Quiz Markdown (.md)",
        description: "Question bank with answers collapsed",
        href: api.exportUrl(courseId, "quiz"),
        icon: SquarePen,
      },
    ],
    [courseId],
  );

  // Close on outside pointer press or Escape while the menu is open.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Move focus into the menu after it opens so keyboard users land on an item.
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      const focusables = itemRefs.current.filter(
        (element): element is HTMLAnchorElement => element !== null,
      );
      const target =
        initialFocusRef.current === "last" ? focusables[focusables.length - 1] : focusables[0];
      target?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  function onTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        initialFocusRef.current = "first";
        setOpen(true);
      } else {
        itemRefs.current[0]?.focus();
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        initialFocusRef.current = "last";
        setOpen(true);
      } else {
        const focusables = itemRefs.current.filter(
          (element): element is HTMLAnchorElement => element !== null,
        );
        focusables[focusables.length - 1]?.focus();
      }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  }

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const focusables = itemRefs.current.filter(
      (element): element is HTMLAnchorElement => element !== null,
    );
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (focusables.length === 0) return;
    const activeIndex = focusables.indexOf(document.activeElement as HTMLAnchorElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % focusables.length;
      focusables[nextIndex]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const prevIndex =
        activeIndex < 0 ? focusables.length - 1 : (activeIndex - 1 + focusables.length) % focusables.length;
      focusables[prevIndex]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      focusables[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      focusables[focusables.length - 1]?.focus();
    }
  }

  const menuLabel = courseTitle ? `Export ${courseTitle}` : "Export course";

  return (
    <div
      ref={rootRef}
      className="relative inline-block"
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        // Only close when focus actually moved to another element; clicks
        // inside the menu are handled by outside-click/selection handlers.
        if (next && rootRef.current && !rootRef.current.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="btn-ghost !px-3 !py-2 text-xs"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={menuLabel}
        onClick={() => {
          initialFocusRef.current = "first";
          setOpen((prev) => !prev);
        }}
        onKeyDown={onTriggerKeyDown}
      >
        <Download className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
        Export
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            key="export-menu"
            id={menuId}
            role="menu"
            aria-label={menuLabel}
            className="panel absolute right-0 z-50 mt-1.5 w-72 max-w-[calc(100vw-2rem)] origin-top-right overflow-hidden p-1.5 shadow-[var(--shadow-pop)]"
            onKeyDown={onMenuKeyDown}
            initial={reduce ? false : { opacity: 0, scale: 0.96, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={
              reduce
                ? { opacity: 0, transition: { duration: 0 } }
                : {
                    opacity: 0,
                    scale: 0.96,
                    y: -4,
                    transition: { duration: DURATION_MICRO, ease: EASE_OUT_EXPO },
                  }
            }
            transition={
              reduce ? { duration: 0 } : { duration: DURATION_PANEL, ease: EASE_OUT_EXPO }
            }
          >
            <div className="border-line border-b px-2.5 pt-1.5 pb-2">
            <p className="eyebrow">Export course</p>
            {courseTitle ? (
              <p className="text-ink mt-0.5 truncate text-xs font-medium" title={courseTitle}>
                {courseTitle}
              </p>
            ) : null}
            <p className="text-faint mt-0.5 text-[11px] leading-relaxed">
              Downloads save to your computer. Use the printable HTML to save as PDF.
            </p>
          </div>
          <div className="mt-1 flex flex-col gap-0.5">
            {items.map((item, index) => {
              const Icon = item.icon;
              const content = (
                <>
                  <Icon
                    className="text-muted group-hover:text-accentink mt-0.5 h-4 w-4 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    <span className="text-ink block text-xs font-medium">{item.label}</span>
                    <span className="text-muted mt-0.5 block text-[11px] leading-snug">
                      {item.description}
                    </span>
                  </span>
                </>
              );
              return item.newTab ? (
                <a
                  key={item.key}
                  ref={(element) => {
                    itemRefs.current[index] = element;
                  }}
                  role="menuitem"
                  href={item.href}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:bg-hover group flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition"
                  onClick={() => setOpen(false)}
                >
                  {content}
                </a>
              ) : (
                <a
                  key={item.key}
                  ref={(element) => {
                    itemRefs.current[index] = element;
                  }}
                  role="menuitem"
                  href={item.href}
                  download
                  className="hover:bg-hover group flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition"
                  onClick={() => setOpen(false)}
                >
                  {content}
                </a>
              );
            })}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
