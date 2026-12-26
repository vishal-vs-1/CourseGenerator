/* Dashboard library toolbar: filter tabs, folder chips, search, sort, view.
 *
 * Responsibilities:
 * - Render the All / In Progress / Completed / Favorites / Processing /
 *   Failed / Archived filter tabs with optional (screen-reader-hidden) counts.
 * - Render folder filter chips only when at least one course has a folder.
 * - Provide the search box, sort select, Grid/List view toggle, and refresh
 *   button, keeping the existing accessible labels used by the dashboard.
 *
 * Boundaries:
 * - Purely presentational: all state lives in the dashboard page; this module
 *   only exports the shared option types/labels and the toolbar component.
 */

import { Folder, LayoutGrid, List, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import { useState } from "react";

import { Spinner } from "../ui";

/** Filter tab keys used by the dashboard library. */
export type LibraryTab =
  | "all"
  | "in_progress"
  | "completed"
  | "favorites"
  | "processing"
  | "failed"
  | "archived";

/** Sort keys offered in the toolbar select. */
export type SortKey = "recent" | "name" | "mastery" | "topics" | "sources";

/** Grid vs. compact list presentation, persisted by the dashboard. */
export type LibraryView = "grid" | "list";

/** One tab descriptor (key + visible label). */
export interface LibraryTabOption {
  key: LibraryTab;
  label: string;
}

/** Primary tabs always shown; Processing/Failed appear only when non-empty. */
export const LIBRARY_TABS: readonly LibraryTabOption[] = [
  { key: "all", label: "All" },
  { key: "in_progress", label: "In progress" },
  { key: "favorites", label: "Favorites" },
  { key: "processing", label: "Processing" },
  { key: "failed", label: "Failed" },
  { key: "completed", label: "Completed" },
  { key: "archived", label: "Archived" },
];

/** Tabs visible by default in the simplified library toolbar. */
export const PRIMARY_LIBRARY_TABS: readonly LibraryTab[] = ["all", "in_progress", "favorites"];

/**
 * Look up the human label for a filter tab.
 *
 * Args:
 *   tab: Filter tab key.
 *
 * Returns:
 *   Visible tab label (e.g. `"In Progress"`).
 */
export function libraryTabLabel(tab: LibraryTab): string {
  return LIBRARY_TABS.find((option) => option.key === tab)?.label ?? "All";
}

/** Props for {@link LibraryToolbar}. */
export interface LibraryToolbarProps {
  /** Currently selected filter tab. */
  tab: LibraryTab;
  /** Change the active filter tab. */
  onTabChange: (tab: LibraryTab) => void;
  /** Per-tab course counts (rendered aria-hidden inside each tab). */
  counts?: Record<LibraryTab, number>;
  /** Distinct non-null folders present in the loaded library. */
  folders: string[];
  /** Active folder filter, or null for all folders. */
  folder: string | null;
  /** Change the active folder filter. */
  onFolderChange: (folder: string | null) => void;
  /** Current search query. */
  query: string;
  /** Update the search query. */
  onQueryChange: (query: string) => void;
  /** Current sort key. */
  sort: SortKey;
  /** Change the sort key. */
  onSortChange: (sort: SortKey) => void;
  /** Current grid/list view. */
  view: LibraryView;
  /** Change the grid/list view. */
  onViewChange: (view: LibraryView) => void;
  /** True while a manual refresh is in flight. */
  refreshing: boolean;
  /** Trigger a manual library/build refresh. */
  onRefresh: () => void;
  /** Disable refresh while the library has not loaded yet. */
  refreshDisabled?: boolean;
  /** Small libraries hide the search field until the user asks for it. */
  hideSearchUntilRequested?: boolean;
}

/**
 * Render the library filter tabs, folder chips, and search/sort/view toolbar.
 *
 * Args:
 *   props: Controlled filter, query, sort, view, and refresh state.
 *
 * Returns:
 *   A fragment with the tab row, conditional folder chips, and toolbar row.
 */
export function LibraryToolbar({
  tab,
  onTabChange,
  counts,
  folders,
  folder,
  onFolderChange,
  query,
  onQueryChange,
  sort,
  onSortChange,
  view,
  onViewChange,
  refreshing,
  onRefresh,
  refreshDisabled = false,
  hideSearchUntilRequested = false,
}: LibraryToolbarProps) {
  const [showSearch, setShowSearch] = useState(Boolean(query));
  const chipBase =
    "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition";
  const visibleTabs = LIBRARY_TABS.filter((option) => {
    if (PRIMARY_LIBRARY_TABS.includes(option.key)) return true;
    if (option.key === "processing" || option.key === "failed") {
      return (counts?.[option.key] ?? 0) > 0 || tab === option.key;
    }
    return false;
  });
  const searchVisible = !hideSearchUntilRequested || showSearch || Boolean(query);
  const filterValue = tab === "archived" || tab === "completed" ? tab : "all";
  return (
    <>
      <div
        className="flex flex-wrap items-center gap-1.5"
        role="tablist"
        aria-label="Library filters"
      >
        {visibleTabs.map((option) => {
          const active = option.key === tab;
          const count = counts?.[option.key];
          return (
            <button
              key={option.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onTabChange(option.key)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                active
                  ? "bg-accentsoft text-accentink"
                  : "text-muted hover:bg-hover hover:text-ink"
              }`}
            >
              {option.label}
              {typeof count === "number" && (option.key === "processing" || option.key === "failed") ? (
                <span aria-hidden="true" className="text-xs tabular-nums opacity-70">
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
        <label className="text-muted ml-1 inline-flex items-center gap-1 text-xs">
          <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          <span className="sr-only">Filter library</span>
          <select
            className="input !w-auto !py-1 text-xs"
            aria-label="Filter library"
            value={filterValue}
            onChange={(event) => {
              const value = event.target.value;
              onTabChange(value === "archived" ? "archived" : value === "completed" ? "completed" : "all");
            }}
          >
            <option value="all">Active</option>
            <option value="completed">Completed</option>
            <option value="archived">Archived</option>
          </select>
        </label>
      </div>

      {folders.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Filter by folder"
        >
          <span className="text-faint inline-flex items-center gap-1 text-xs font-medium">
            <Folder className="h-3 w-3" strokeWidth={1.9} aria-hidden="true" />
            Folders
          </span>
          <button
            type="button"
            aria-pressed={folder === null}
            onClick={() => onFolderChange(null)}
            className={`${chipBase} ${
              folder === null
                ? "tint-indigo"
                : "text-muted hover:border-linestrong hover:bg-hover hover:text-ink border-line bg-surface"
            }`}
          >
            All folders
          </button>
          {folders.map((name) => {
            const active = folder === name;
            return (
              <button
                key={name}
                type="button"
                aria-pressed={active}
                onClick={() => onFolderChange(active ? null : name)}
                className={`${chipBase} ${
                  active
                    ? "tint-indigo"
                    : "text-muted hover:border-linestrong hover:bg-hover hover:text-ink border-line bg-surface"
                }`}
              >
                {name}
              </button>
            );
          })}
        </div>
      ) : null}

      <div
        className="flex flex-wrap items-center gap-2"
        role="search"
        aria-label="Course library toolbar"
      >
        {searchVisible ? (
          <div className="relative min-w-0 flex-1 basis-48 sm:max-w-xs">
            <Search
              className="text-faint pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
              strokeWidth={1.7}
              aria-hidden="true"
            />
            <input
              className="input !h-9 !py-0 !pr-8 !pl-9 text-sm"
              placeholder="Search courses…"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              aria-label="Search courses"
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => onQueryChange("")}
                className="text-faint hover:bg-hover hover:text-ink absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 transition"
              >
                <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            className="btn-quiet !h-9 text-xs"
            onClick={() => setShowSearch(true)}
            aria-label="Search courses"
          >
            <Search className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Search
          </button>
        )}
        <select
          value={sort}
          onChange={(event) => onSortChange(event.target.value as SortKey)}
          className="input !w-auto !py-1.5 text-xs sm:text-sm"
          aria-label="Sort courses"
        >
          <option value="recent">Sort</option>
          <option value="name">Name</option>
          <option value="mastery">Mastery</option>
          <option value="topics">Most topics</option>
          <option value="sources">Sources</option>
        </select>
        <div
          className="bg-surface2 border-line ml-auto inline-flex items-center gap-0.5 rounded-lg border p-0.5"
          role="group"
          aria-label="Library view"
        >
          <button
            type="button"
            aria-label="Grid view"
            aria-pressed={view === "grid"}
            title="Grid view"
            onClick={() => onViewChange("grid")}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition ${
              view === "grid"
                ? "text-ink bg-surface shadow-sm"
                : "text-muted hover:text-ink"
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="List view"
            aria-pressed={view === "list"}
            title="List view"
            onClick={() => onViewChange("list")}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition ${
              view === "list"
                ? "text-ink bg-surface shadow-sm"
                : "text-muted hover:text-ink"
            }`}
          >
            <List className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          className="btn-ghost !h-9 !w-9 !p-0"
          disabled={refreshing || refreshDisabled}
          onClick={onRefresh}
          aria-label="Refresh courses"
          title="Refresh courses"
        >
          {refreshing ? (
            <Spinner className="h-4 w-4" />
          ) : (
            <RefreshCw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      </div>
    </>
  );
}
