/* Course workspace header: compact back link, small muted course identity,
 * title, and an overflow menu containing Edit course, Generation settings,
 * Edit content, Coverage, Build history, Export, Backup, Archive, and Refresh.
 * The permanent tabs are only Learn / Practice / Materials. Purely
 * presentational; CoursePage owns data, modals, and mutations. */

import { useEffect, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Link } from "react-router-dom";

import { monogram } from "../../courseTheme";
import type { CourseDetail } from "../../types";
import { coverSolidFor } from "../dashboard/coverPresets";
import { DropdownPanel, SlidingUnderline } from "../motion";
import type { SegmentedOption } from "../motion";
import type { View } from "./courseTabs";

/** Three everyday course tabs: Read. Practice. Add material. */
const COURSE_VIEW_TABS: Array<SegmentedOption<View>> = [
  { value: "learn", label: "Learn" },
  { value: "practice", label: "Practice" },
  { value: "materials", label: "Materials" },
];

export interface CourseHeaderProps {
  courseId: string;
  detail: CourseDetail;
  /** Kept for compatibility; identity colour comes from cover_color/title. */
  palette?: { from: string; to: string };
  deadCount: number;
  /** Kept for compatibility; running progress lives in the global BuildDock. */
  cancelling: boolean;
  refreshing: boolean;
  view: View;
  onRefresh: () => void | Promise<void>;
  onSetView: (view: View) => void;
  onOpenCuration: () => void;
  onOpenEdit: () => void;
  onOpenGenerate: () => void;
  onOpenCoverage: () => void;
  onOpenHistory: () => void;
  onOpenExport: () => void;
  onToggleArchive: () => void | Promise<void>;
}

/**
 * Render the course header and three-tab switcher.
 *
 * Args:
 *   props: Course detail, active tab, and menu/modal callbacks.
 */
export function CourseHeader({
  courseId,
  detail,
  deadCount,
  refreshing,
  view,
  onRefresh,
  onSetView,
  onOpenCuration,
  onOpenEdit,
  onOpenGenerate,
  onOpenCoverage,
  onOpenHistory,
  onOpenExport,
  onToggleArchive,
}: CourseHeaderProps) {
  const iconColor = coverSolidFor(detail.course.title, detail.cover_color);
  const readingPct = detail.reading_pct ?? 0;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Close the overflow menu on outside click/Escape; a closed menu must not
  // leave role="menu" in the DOM because global/reader shortcuts treat any
  // mounted menu as an active overlay and stand down.
  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  return (
    <header>
      <div className="flex flex-wrap items-center gap-3">
        <Link to="/" className="text-muted hover:text-ink text-sm transition">
          Library
        </Link>
        <span className="text-faint text-sm" aria-hidden="true">
          /
        </span>
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold text-white"
          style={{ backgroundColor: iconColor }}
          aria-hidden="true"
        >
          {monogram(detail.course.title)}
        </span>
        <h1 className="text-ink min-w-0 flex-1 truncate text-xl font-semibold tracking-tight sm:text-2xl">
          {detail.course.title}
        </h1>
        {deadCount > 0 ? (
          <Link
            to={`/courses/${courseId}?tab=materials`}
            className="chip tint-rose !py-0.5 text-xs"
          >
            {deadCount} failed
          </Link>
        ) : null}
        <div ref={menuRef} className="relative">
          <button
            type="button"
            className="btn-ghost !h-8 !w-8 !p-0"
            aria-label="Course actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="Course actions"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
          <DropdownPanel
            open={menuOpen}
            role="menu"
            aria-label="Course actions"
            className="border-line bg-surface absolute right-0 z-40 mt-1 w-52 origin-top-right rounded-lg border p-1 shadow-xl"
          >
              {[
                { label: "Edit course", action: onOpenEdit },
                { label: "Generation settings", action: onOpenGenerate },
                { label: "Edit content", action: onOpenCuration },
                { label: "Coverage", action: onOpenCoverage },
                { label: "Build history", action: onOpenHistory },
                { label: "Export", action: onOpenExport },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  onClick={() => {
                    setMenuOpen(false);
                    item.action();
                  }}
                >
                  {item.label}
                </button>
              ))}
              <a
                href={`/api/courses/${courseId}/export/json`}
                download
                role="menuitem"
                className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                onClick={() => setMenuOpen(false)}
              >
                Backup
              </a>
              <button
                type="button"
                role="menuitem"
                className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                onClick={() => {
                  setMenuOpen(false);
                  void onToggleArchive();
                }}
              >
                {detail.archived ? "Restore from archive" : "Archive"}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={refreshing}
                className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs disabled:opacity-50"
                onClick={() => {
                  setMenuOpen(false);
                  void onRefresh();
                }}
              >
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
          </DropdownPanel>
        </div>
      </div>

      <div className="border-line mt-4 flex flex-wrap items-center justify-between gap-3 border-b">
        <SlidingUnderline<View>
          options={COURSE_VIEW_TABS}
          value={view}
          onChange={onSetView}
          ariaLabel="Course views"
        />
        {detail.topic_count > 0 ? (
          <div className="flex items-center gap-2 pb-2" aria-label="Reading progress">
            <div
              className="bg-track h-1.5 w-24 overflow-hidden rounded-full"
              role="progressbar"
              aria-label="Reading progress"
              aria-valuenow={Math.round(Math.max(0, Math.min(100, readingPct)))}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="bg-accent h-full rounded-full"
                style={{ width: `${Math.max(0, Math.min(100, readingPct))}%` }}
              />
            </div>
            <span className="text-muted text-xs tabular-nums">
              {detail.read_topics} of {detail.topic_count}{" "}
              {detail.topic_count === 1 ? "topic" : "topics"} read
            </span>
          </div>
        ) : null}
      </div>
    </header>
  );
}
