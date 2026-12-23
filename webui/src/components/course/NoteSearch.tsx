/* In-note search control for the Learn reader.
 *
 * Renders a search input, live match count, and a dropdown match list built
 * from the pure `searchNote` helper. Choosing a match scrolls the note to the
 * matching region and closes the list; Escape or the clear button empties the
 * query. State resets whenever the active note's topic changes. */

import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";

import type { Note } from "../../types";
import { noteMatchTargetId, searchNote } from "./noteSearchLogic";
import type { NoteSearchMatch, NoteSearchMatchType } from "./noteSearchLogic";

/** Props for {@link NoteSearch}. */
export interface NoteSearchProps {
  /** Active note; null renders a disabled search box. */
  note: Note | null;
  /** Optional callback fired after a match is chosen (before/after scroll). */
  onJump?: (match: NoteSearchMatch) => void;
}

/** Short labels shown in the type chip of each result row. */
const MATCH_TYPE_LABELS: Record<NoteSearchMatchType, string> = {
  summary: "Summary",
  section: "Section",
  key_point: "Takeaway",
  example: "Example",
};

/**
 * Render the in-note search box, match count, and result dropdown.
 *
 * Args:
 *   note: Note to search.
 *   onJump: Optional callback when a match is selected.
 *
 * Returns:
 *   A search region with an input and conditional results panel.
 */
export function NoteSearch({ note, onJump }: NoteSearchProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const matches = useMemo(() => searchNote(note, query), [note, query]);
  const trimmed = query.trim();

  // A different topic's note starts with a clean search box.
  useEffect(() => {
    setQuery("");
    setOpen(false);
  }, [note?.topic_id]);

  // Escape clears the query/list whenever there is an active search.
  useEffect(() => {
    if (!trimmed) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Let open dialogs (expanded table, selection popover) own Escape first.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      setQuery("");
      setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [trimmed]);

  // Clicking outside the search region closes the result list but keeps text.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function clearSearch() {
    setQuery("");
    setOpen(false);
  }

  function jumpToMatch(match: NoteSearchMatch) {
    const targetId = noteMatchTargetId(match);
    // Summary matches target `note-summary`; fall back to the note root when a
    // note has no summary paragraph.
    const target =
      document.getElementById(targetId) ?? document.getElementById("note-body");
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
    setOpen(false);
    onJump?.(match);
  }

  function onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && matches.length > 0) {
      event.preventDefault();
      jumpToMatch(matches[0]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      clearSearch();
    }
  }

  const showResults = Boolean(trimmed) && open;

  return (
    <div ref={rootRef} className="relative mt-5" role="search">
      <div className="relative">
        <Search
          className="text-faint pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <input
          type="search"
          className="input !py-2 !pr-24 !pl-9 text-sm"
          placeholder="Search in this note…"
          aria-label="Search in this note"
          value={query}
          disabled={!note}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            if (trimmed) setOpen(true);
          }}
          onKeyDown={onInputKeyDown}
        />
        <span className="absolute top-1/2 right-2 flex -translate-y-1/2 items-center gap-1.5">
          {trimmed ? (
            <span
              className="text-muted text-[11px] font-medium tabular-nums"
              aria-live="polite"
            >
              {matches.length} {matches.length === 1 ? "match" : "matches"}
            </span>
          ) : null}
          {query ? (
            <button
              type="button"
              className="text-muted hover:bg-hover hover:text-ink flex h-7 w-7 items-center justify-center rounded-md transition"
              onClick={clearSearch}
              aria-label="Clear note search"
              title="Clear search (Esc)"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </span>
      </div>

      {showResults ? (
        <div className="border-line bg-surface absolute inset-x-0 top-full z-30 mt-1.5 max-h-80 overflow-y-auto rounded-xl border p-1.5 shadow-[var(--shadow-pop)]">
          {matches.length === 0 ? (
            <p className="text-muted px-2.5 py-3 text-sm">
              No matches for “{trimmed}”.
            </p>
          ) : (
            <ul aria-label="Note search results" className="space-y-0.5">
              {matches.map((match, index) => (
                <li key={`${match.type}-${match.sectionIndex}-${match.itemIndex}-${index}`}>
                  <button
                    type="button"
                    className="hover:bg-hover flex min-h-9 w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition"
                    onClick={() => jumpToMatch(match)}
                  >
                    <span className="chip tint-indigo shrink-0 !px-1.5 !py-0 text-[10px]">
                      {MATCH_TYPE_LABELS[match.type]}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="text-ink block truncate text-xs font-semibold">
                        {match.heading}
                      </span>
                      <span className="text-muted mt-0.5 block text-xs leading-relaxed break-words">
                        {match.snippet}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

export default NoteSearch;
