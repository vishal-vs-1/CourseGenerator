/* Global command palette (Ctrl+K / Cmd+K or the header search trigger's
 * `cg:open-command` event): quick actions plus debounced cross-course search
 * grouped into Courses, Topics & Notes, Questions, and Transcripts.
 * Self-contained: owns the shortcut listeners, focus trap, body scroll lock,
 * theme fallback, and result navigation.
 *
 * Boundaries: no persistence or indexing logic; search is delegated to
 * api.search and snippets are rendered as safe React text (only <mark> tags
 * from SQLite FTS5 become highlighted spans, never raw HTML). */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  BookOpen,
  CornerDownLeft,
  FileText,
  GraduationCap,
  HelpCircle,
  MessageSquareText,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { api } from "../api";
import { DURATION_MICRO, DURATION_PANEL, EASE_OUT_EXPO } from "./motion";
import { Spinner } from "./ui";
import type { SearchHit, SearchResponse } from "../types";

const SEARCH_DEBOUNCE_MS = 200;

/** Window event dispatched by the header search trigger to open the palette. */
export const OPEN_COMMAND_EVENT = "cg:open-command";

type GroupKey = keyof SearchResponse["groups"];

/** Group headers and icons in the order they appear in the palette. */
const GROUP_META: { key: GroupKey; label: string; icon: LucideIcon }[] = [
  { key: "courses", label: "Courses", icon: BookOpen },
  { key: "topics", label: "Topics & Notes", icon: FileText },
  { key: "questions", label: "Questions", icon: HelpCircle },
  { key: "transcripts", label: "Transcripts", icon: MessageSquareText },
];

const GROUP_ICON: Record<GroupKey, LucideIcon> = {
  courses: BookOpen,
  topics: FileText,
  questions: HelpCircle,
  transcripts: MessageSquareText,
};

interface ActionEntry {
  kind: "action";
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: LucideIcon;
  run: () => void;
}

interface HitEntry {
  kind: "hit";
  id: string;
  hit: SearchHit;
  group: GroupKey;
}

type PaletteEntry = ActionEntry | HitEntry;

interface PaletteSection {
  key: string;
  label: string;
  entries: PaletteEntry[];
}

export interface CommandPaletteProps {
  /**
   * Optional theme toggle supplied by App so its header icon stays in sync.
   * When omitted the palette flips `[data-theme]` and localStorage itself.
   */
  onToggleTheme?: () => void;
}

/** Route for a search hit: courses land on the reader, questions on their topic. */
function hitTarget(hit: SearchHit): string {
  const base = `/courses/${encodeURIComponent(hit.course_id)}`;
  if (hit.entity_type === "course") return base;
  if (hit.entity_type === "segment") {
    return hit.topic_id ? `${base}?topic=${encodeURIComponent(hit.topic_id)}` : base;
  }
  // Topics, notes, and questions open the owning topic when available;
  // unscoped questions fall back to the course page.
  return hit.topic_id ? `${base}?topic=${encodeURIComponent(hit.topic_id)}` : base;
}

/** Strip FTS5 highlight markers for plain-text comparisons. */
function plainSnippet(snippet: string): string {
  return snippet
    .replace(/<\/?mark>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Display title for a hit, including title-less transcript segments. */
function hitTitle(entry: HitEntry): string {
  const title = entry.hit.title?.trim();
  if (title) return title;
  if (entry.group === "transcripts" || entry.hit.entity_type === "segment") {
    return "Transcript excerpt";
  }
  return "Untitled result";
}

/**
 * Render an FTS5 snippet as React nodes: only literal <mark> tags become
 * highlighted spans; every other character stays escaped text.
 */
function renderSnippet(snippet: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /<mark>([\s\S]*?)<\/mark>/gi;
  let lastIndex = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(snippet)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(snippet.slice(lastIndex, match.index));
    }
    nodes.push(
      <mark
        key={`mark-${key}`}
        className="bg-amberbg text-amberink rounded-[2px] px-0.5 font-semibold"
      >
        {match[1]}
      </mark>,
    );
    key += 1;
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < snippet.length) nodes.push(snippet.slice(lastIndex));
  return nodes;
}

/**
 * Render the global Ctrl+K command palette and cross-course search launcher.
 *
 * Args:
 *   onToggleTheme: Optional theme toggle callback from App; when absent the
 *     palette updates `document.documentElement.dataset.theme` and `cg-theme`.
 *
 * Returns:
 *   The palette overlay while open, otherwise null.
 */
export function CommandPalette({ onToggleTheme }: CommandPaletteProps) {
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLDivElement | null>>([]);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  // Guards against stale debounced/in-flight search responses.
  const searchSeqRef = useRef(0);

  const closePalette = useCallback(() => {
    setOpen(false);
  }, []);

  const openPalette = useCallback(() => {
    searchSeqRef.current += 1;
    setQuery("");
    setResults(null);
    setError(null);
    setLoading(false);
    setActiveIndex(0);
    setRetryNonce(0);
    setOpen(true);
  }, []);

  const go = useCallback(
    (to: string) => {
      setOpen(false);
      navigate(to);
    },
    [navigate],
  );

  const toggleTheme = useCallback(() => {
    if (onToggleTheme) {
      onToggleTheme();
      return;
    }
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    root.dataset.glass = "false";
    try {
      localStorage.setItem("cg-theme", next);
    } catch {
      /* Private mode: the theme still applies for this session. */
    }
  }, [onToggleTheme]);

  // Re-render on open/query changes reads the latest data-theme attribute.
  const darkTheme = document.documentElement.dataset.theme === "dark";

  const actions = useMemo<ActionEntry[]>(() => {
    const newCourse = () => {
      setOpen(false);
      navigate("/");
      // Let the dashboard mount before announcing the shortcut; listeners that
      // are not wired yet simply ignore the event.
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent("cg:new-course"));
      }, 0);
    };
    return [
      {
        kind: "action",
        id: "action:new-course",
        label: "New course",
        hint: "Go to the dashboard and start a new course",
        keywords: "create add start dashboard",
        icon: Plus,
        run: newCourse,
      },
      {
        kind: "action",
        id: "action:toggle-theme",
        label: "Toggle dark mode",
        hint: darkTheme ? "Switch to light theme" : "Switch to dark theme",
        keywords: "theme light dark appearance color",
        icon: darkTheme ? Sun : Moon,
        run: () => {
          toggleTheme();
          closePalette();
        },
      },
      {
        kind: "action",
        id: "action:settings",
        label: "Open Settings",
        hint: "Gateway, models, speech-to-text, and data",
        keywords: "preferences config gateway models asr",
        icon: Settings,
        run: () => go("/settings"),
      },
      {
        kind: "action",
        id: "action:practice",
        label: "Jump to Practice",
        hint: "Pick a course on the dashboard to start a quiz",
        keywords: "quiz study review test session",
        icon: GraduationCap,
        run: () => go("/"),
      },
    ];
  }, [closePalette, darkTheme, go, navigate, toggleTheme]);

  const normalizedQuery = query.trim().toLowerCase();

  const sections = useMemo<PaletteSection[]>(() => {
    const list: PaletteSection[] = [];
    const matchedActions = normalizedQuery
      ? actions.filter((action) =>
          `${action.label} ${action.hint} ${action.keywords}`
            .toLowerCase()
            .includes(normalizedQuery),
        )
      : actions;
    if (matchedActions.length > 0) {
      list.push({ key: "actions", label: "Quick actions", entries: matchedActions });
    }
    if (results) {
      for (const group of GROUP_META) {
        const hits = results.groups?.[group.key] ?? [];
        if (hits.length === 0) continue;
        list.push({
          key: group.key,
          label: group.label,
          entries: hits.map((hit) => ({
            kind: "hit",
            id: `${group.key}:${hit.entity_type}:${hit.entity_id}`,
            hit,
            group: group.key,
          })),
        });
      }
    }
    return list;
  }, [actions, normalizedQuery, results]);

  const flatEntries = useMemo(
    () => sections.flatMap((section) => section.entries),
    [sections],
  );

  // Global shortcuts: capture phase so closing the palette does not also
  // trigger page shortcuts (Escape handlers, single-key reader shortcuts).
  // The header search trigger announces `cg:open-command`; both listeners are
  // registered/cleaned together so StrictMode and open-state changes never
  // leave duplicates behind.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (open) {
          closePalette();
        } else {
          openPalette();
        }
        return;
      }
      if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePalette();
      }
    }
    function onOpenCommand() {
      if (open) {
        // Already visible: just return focus to the query field.
        inputRef.current?.focus();
        return;
      }
      openPalette();
    }
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener(OPEN_COMMAND_EVENT, onOpenCommand);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener(OPEN_COMMAND_EVENT, onOpenCommand);
    };
  }, [closePalette, open, openPalette]);

  // While open: lock body scroll, focus the input, and restore focus on close.
  useEffect(() => {
    if (!open) return;
    const previous =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previousFocusRef.current = previous;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    inputRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      // Restore only if the element survived (route changes may remove it).
      const target = previousFocusRef.current;
      if (target && target.isConnected) target.focus();
    };
  }, [open]);

  // Debounced search; empty queries show quick actions only.
  useEffect(() => {
    const seq = ++searchSeqRef.current;
    const term = query.trim();
    if (!open || !term) {
      setResults(null);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    setResults(null);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .search(term)
        .then((response) => {
          if (cancelled || searchSeqRef.current !== seq) return;
          setResults(response);
          setLoading(false);
          setActiveIndex(0);
        })
        .catch((err: unknown) => {
          if (cancelled || searchSeqRef.current !== seq) return;
          setResults(null);
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, retryNonce]);

  const safeIndex =
    flatEntries.length === 0
      ? -1
      : Math.min(Math.max(activeIndex, 0), flatEntries.length - 1);
  const activeEntry = safeIndex >= 0 ? flatEntries[safeIndex] : null;

  // Keep the keyboard-selected option visible inside the scrollable list.
  useEffect(() => {
    if (!open || safeIndex < 0) return;
    optionRefs.current[safeIndex]?.scrollIntoView?.({ block: "nearest" });
  }, [open, safeIndex, flatEntries.length]);

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flatEntries.length === 0) return;
      setActiveIndex((safeIndex + 1) % flatEntries.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flatEntries.length === 0) return;
      setActiveIndex((safeIndex - 1 + flatEntries.length) % flatEntries.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (activeEntry) executeEntry(activeEntry);
    }
  }

  // Keep Tab focus inside the modal dialog.
  function handlePanelKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusables = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) {
      event.preventDefault();
      inputRef.current?.focus();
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

  function executeEntry(entry: PaletteEntry) {
    if (entry.kind === "action") {
      entry.run();
      return;
    }
    go(hitTarget(entry.hit));
  }

  const term = query.trim();
  const hasEntries = flatEntries.length > 0;
  const hasNoMatches =
    !loading && !error && term.length > 0 && results !== null && !hasEntries;
  // The listbox only exists in the DOM when neither loading, error, nor empty
  // states replace it; ARIA references must follow that.
  const listRendered = hasEntries && !loading && !error && !hasNoMatches;
  // Running option index across sections so keyboard order matches visuals.
  let runningIndex = 0;

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="command-palette"
          className="fixed inset-0 z-[80] flex items-start justify-center bg-black/45 p-4 pt-[10vh] backdrop-blur-sm sm:pt-[12vh]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduce ? 0 : DURATION_MICRO }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closePalette();
          }}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            className="panel flex max-h-[min(34rem,calc(100vh-6rem))] w-full max-w-xl flex-col overflow-hidden"
            onKeyDown={handlePanelKeyDown}
            initial={reduce ? false : { opacity: 0, scale: 0.97, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -4 }}
            transition={{ duration: reduce ? 0 : DURATION_PANEL, ease: EASE_OUT_EXPO }}
          >
            <div className="border-line flex items-center gap-2.5 border-b px-3.5 py-3">
              <Search
                className="text-muted h-4 w-4 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={handleInputKeyDown}
                role="combobox"
                aria-expanded={listRendered}
                aria-controls={listRendered ? "cg-command-listbox" : undefined}
                aria-autocomplete="list"
                aria-activedescendant={
                  listRendered && activeEntry
                    ? `cg-command-option-${safeIndex}`
                    : undefined
                }
                aria-label="Search courses, notes, questions, transcripts, and commands"
                placeholder="Search notes, questions, transcripts, or run a command…"
                className="text-ink placeholder:text-faint min-w-0 flex-1 bg-transparent text-sm outline-none"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
              />
              {loading ? <Spinner className="text-muted h-4 w-4 shrink-0" /> : null}
              {query ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  className="text-faint hover:bg-hover hover:text-ink rounded p-1 transition"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setQuery("");
                    setActiveIndex(0);
                    inputRef.current?.focus();
                  }}
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </button>
              ) : null}
              <kbd className="kbd hidden shrink-0 sm:inline-flex">Esc</kbd>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
              {loading ? (
                <div
                  className="text-muted flex items-center gap-2.5 px-2.5 py-6 text-sm"
                  role="status"
                >
                  <Spinner className="h-4 w-4" />
                  Searching…
                </div>
              ) : error ? (
                <div
                  className="tint-rose mx-1 my-1 rounded-lg border px-3.5 py-3 text-sm"
                  role="alert"
                >
                  <p className="break-words">Search failed: {error}</p>
                  <button
                    type="button"
                    className="text-accentink mt-2 text-xs font-medium hover:underline"
                    onClick={() => {
                      setActiveIndex(0);
                      setRetryNonce((nonce) => nonce + 1);
                      // The error panel unmounts while retrying; keep focus in the
                      // palette instead of dropping it to <body>.
                      inputRef.current?.focus();
                    }}
                  >
                    Try again
                  </button>
                </div>
              ) : hasNoMatches ? (
                <div
                  className="text-muted px-2.5 py-6 text-center text-sm"
                  role="status"
                >
                  No matches for “{term}”.
                  <p className="text-faint mt-1 text-xs">
                    Try a different keyword, or clear the search for quick actions.
                  </p>
                </div>
              ) : hasEntries ? (
                <div
                  id="cg-command-listbox"
                  role="listbox"
                  aria-label="Commands and search results"
                  className="space-y-2"
                >
                  {sections.map((section) => (
                    <div
                      key={section.key}
                      role="group"
                      aria-labelledby={`cg-command-group-${section.key}`}
                    >
                      <div
                        id={`cg-command-group-${section.key}`}
                        className="eyebrow flex items-center justify-between px-2.5 pt-1 pb-1"
                      >
                        <span>{section.label}</span>
                        <span className="text-faint stat-figure font-medium">
                          {section.entries.length}
                        </span>
                      </div>
                      {section.entries.map((entry) => {
                        const index = runningIndex;
                        runningIndex += 1;
                        const selected = index === safeIndex;
                        const EntryIcon =
                          entry.kind === "action" ? entry.icon : GROUP_ICON[entry.group];
                        const title = entry.kind === "action" ? entry.label : hitTitle(entry);
                        let snippetHtml: string | null = null;
                        if (entry.kind === "hit") {
                          const plain = plainSnippet(entry.hit.snippet);
                          if (plain && plain !== title) snippetHtml = entry.hit.snippet;
                        }
                        return (
                          <div
                            key={entry.id}
                            id={`cg-command-option-${index}`}
                            ref={(element) => {
                              optionRefs.current[index] = element;
                            }}
                            role="option"
                            aria-selected={selected}
                            onMouseEnter={() => setActiveIndex(index)}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => executeEntry(entry)}
                            className={`flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left transition ${
                              selected
                                ? "bg-accentsoft text-accentink"
                                : "text-ink hover:bg-hover"
                            }`}
                          >
                            <span
                              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
                                selected
                                  ? "border-accentline bg-surface text-accentink"
                                  : "border-line bg-surface2 text-muted"
                              }`}
                              aria-hidden="true"
                            >
                              <EntryIcon className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">
                                {title}
                              </span>
                              {entry.kind === "action" ? (
                                <span className="text-muted mt-0.5 block truncate text-xs">
                                  {entry.hint}
                                </span>
                              ) : snippetHtml ? (
                                <span
                                  className={`mt-0.5 line-clamp-2 block text-xs leading-relaxed ${
                                    selected ? "text-ink0" : "text-muted"
                                  }`}
                                >
                                  {renderSnippet(snippetHtml)}
                                </span>
                              ) : null}
                            </span>
                            <CornerDownLeft
                              className={`h-3.5 w-3.5 shrink-0 ${
                                selected ? "opacity-100" : "opacity-0"
                              }`}
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-muted px-2.5 py-4 text-xs leading-relaxed">
                  Type to search across every course — notes, questions, and transcripts.
                </div>
              )}
            </div>

            <div className="border-line bg-surface2/60 text-muted flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t px-3.5 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5">
                <kbd className="kbd">↑↓</kbd>
                Navigate
              </span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="kbd">Enter</kbd>
                Open
              </span>
              <span className="inline-flex items-center gap-1.5">
                <kbd className="kbd">Esc</kbd>
                Close
              </span>
              <span className="ml-auto inline-flex items-center gap-1.5">
                <kbd className="kbd">Ctrl K</kbd>
                Toggle
              </span>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

export default CommandPalette;
