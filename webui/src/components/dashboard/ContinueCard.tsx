/* "Continue learning" section for the dashboard: a minimal one-at-a-time
 * slider over resumable reading/quiz targets, ordered with the most recently
 * opened item first. */

import { BookOpen, ChevronLeft, ChevronRight, ClipboardList } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { TouchEvent as ReactTouchEvent } from "react";
import { Link } from "react-router-dom";

import { monogram, recordLastVisited } from "../../courseTheme";
import { glassPointerHandlers } from "../../hooks/glassPointer";
import { coverGlassStyle, coverSolidFor } from "./coverPresets";

/** Last reading position the dashboard can offer to resume. */
export interface ContinueReadingInfo {
  courseId: string;
  courseTitle: string;
  topicId: string;
  topicTitle: string | null;
  coverColor?: string | null;
  /** Epoch ms of the latest known reading activity; newer items sort first. */
  lastActiveAt?: number;
}

/** In-progress draft quiz metadata resolved from the progress endpoint. */
export interface ContinueDraftInfo {
  courseId: string;
  courseTitle: string;
  sessionId: string;
  answered: number;
  total: number;
  coverColor?: string | null;
  /** Epoch ms of the latest draft interaction; newer items sort first. */
  lastActiveAt?: number;
}

/** Resolved continue targets shown in the dashboard section. */
export interface ContinueState {
  reading: ContinueReadingInfo | null;
  drafts: ContinueDraftInfo[];
}

/** Props for {@link ContinueCard}. */
export interface ContinueCardProps {
  /** Last reading target, or null when every course is untouched. */
  reading?: ContinueReadingInfo | null;
  /** Unfinished practice quiz drafts across candidate courses. */
  drafts?: ContinueDraftInfo[];
}

/** localStorage key for the LRU order of opened continue targets (MRU first). */
export const CONTINUE_LRU_KEY = "cg-continue-lru";
/** Keep the local LRU bounded without affecting server/draft history. */
const MAX_LRU_ENTRIES = 20;

/** Stable slide identity used for ordering and LRU tracking. */
function slideKey(slide: ContinueSlide): string {
  return slide.kind === "reading"
    ? `reading:${slide.data.courseId}:${slide.data.topicId}`
    : `draft:${slide.data.sessionId}`;
}

/** Read the persisted move-to-front LRU list of continue target keys. */
function readLru(): string[] {
  try {
    const raw = window.localStorage.getItem(CONTINUE_LRU_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * Mark a target as most recently used (move it to the front, never duplicate
 * or stack it) so the slider leads with the item the user just clicked.
 */
function recordOpened(key: string): void {
  try {
    const next = [key, ...readLru().filter((entry) => entry !== key)].slice(
      0,
      MAX_LRU_ENTRIES,
    );
    window.localStorage.setItem(CONTINUE_LRU_KEY, JSON.stringify(next));
  } catch {
    // Private mode: navigation still works; order falls back to server times.
  }
}

type ContinueSlide =
  | { kind: "reading"; data: ContinueReadingInfo }
  | { kind: "draft"; data: ContinueDraftInfo };

/**
 * Render the minimal "Continue learning" slider with one target per screen.
 *
 * Args:
 *   reading: Resolved last-visited topic row, if any.
 *   drafts: Unfinished draft quiz rows.
 *
 * Returns:
 *   A labeled section with prev/next slider controls, or null when there is
 *   nothing to resume.
 */
export function ContinueCard({ reading = null, drafts = [] }: ContinueCardProps) {
  const slides: ContinueSlide[] = [];
  if (reading) slides.push({ kind: "reading", data: reading });
  for (const draft of drafts) slides.push({ kind: "draft", data: draft });
  if (slides.length === 0) return null;

  // LRU order (most recently opened first, moved to front without stacking);
  // targets never opened locally fall back to newest server activity first.
  const lru = readLru();
  const ordered = slides
    .map((slide, index) => ({ slide, key: slideKey(slide), index }))
    .sort((a, b) => {
      const aRank = lru.indexOf(a.key);
      const bRank = lru.indexOf(b.key);
      if (aRank !== -1 || bRank !== -1) {
        if (aRank === -1) return 1;
        if (bRank === -1) return -1;
        return aRank - bRank;
      }
      return (
        (b.slide.data.lastActiveAt ?? 0) - (a.slide.data.lastActiveAt ?? 0) ||
        a.index - b.index
      );
    });

  const [active, setActive] = useState(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    setActive((current) => Math.min(current, Math.max(0, ordered.length - 1)));
  }, [ordered.length]);

  /** Record the start of a horizontal swipe over the active slide. */
  function onTouchStart(event: ReactTouchEvent<HTMLDivElement>) {
    const touch = event.touches[0];
    if (touch) touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  }

  /** Advance/retreat one slide when a clear horizontal swipe ends. */
  function onTouchEnd(event: ReactTouchEvent<HTMLDivElement>) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch || ordered.length < 2) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy)) return;
    setActive((current) =>
      dx < 0
        ? Math.min(ordered.length - 1, current + 1)
        : Math.max(0, current - 1),
    );
  }

  const activeIndex = Math.min(active, ordered.length - 1);
  const activeSlide = ordered[activeIndex]?.slide;
  const glassStyle = coverGlassStyle(
    activeSlide?.data.courseTitle ?? "",
    activeSlide?.data.coverColor ?? null,
  );

  return (
    <section
      className="panel liquid-glass overflow-hidden"
      aria-label="Continue learning"
      style={glassStyle}
      {...glassPointerHandlers}
    >
      <div className="border-line flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <h2 className="text-ink text-sm font-semibold">Continue learning</h2>
        {ordered.length > 1 ? (
          <div className="flex items-center gap-1.5">
            <span className="text-muted text-xs tabular-nums">
              {Math.min(active, ordered.length - 1) + 1} / {ordered.length}
            </span>
            <button
              type="button"
              className="border-line text-muted hover:bg-hover hover:text-ink touch-target inline-flex h-10 w-10 items-center justify-center rounded-md border disabled:opacity-40 sm:h-7 sm:w-7"
              aria-label="Previous continue item"
              disabled={active === 0}
              onClick={() => setActive((current) => Math.max(0, current - 1))}
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="border-line text-muted hover:bg-hover hover:text-ink touch-target inline-flex h-10 w-10 items-center justify-center rounded-md border disabled:opacity-40 sm:h-7 sm:w-7"
              aria-label="Next continue item"
              disabled={active >= ordered.length - 1}
              onClick={() => setActive((current) => Math.min(ordered.length - 1, current + 1))}
            >
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      <div
        className="touch-pan-y overflow-hidden"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <div
          className="flex transition-transform duration-300 ease-out"
          style={{ transform: `translateX(-${activeIndex * 100}%)` }}
        >
          {ordered.map(({ slide, key }, index) => {
            const isActive = index === active;
            const data = slide.data;
            const readingSlide = slide.kind === "reading";
            return (
              <div
                key={key}
                className="grid min-w-full shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
                aria-hidden={!isActive}
                inert={!isActive ? true : undefined}
              >
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold text-white"
                  style={{ backgroundColor: coverSolidFor(data.courseTitle, data.coverColor) }}
                  aria-hidden="true"
                >
                  {monogram(data.courseTitle)}
                </span>
                <div className="min-w-0">
                  <p className="text-ink truncate text-sm font-semibold">{data.courseTitle}</p>
                  <p className="text-muted flex items-center gap-1.5 truncate text-xs">
                    {readingSlide ? (
                      <>
                        <BookOpen
                          className="h-3.5 w-3.5 shrink-0"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {(data as ContinueReadingInfo).topicTitle ?? "Open course"}
                        </span>
                      </>
                    ) : (
                      <>
                        <ClipboardList
                          className="h-3.5 w-3.5 shrink-0"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          Practice quiz · {(data as ContinueDraftInfo).answered} of{" "}
                          {(data as ContinueDraftInfo).total} answered
                        </span>
                      </>
                    )}
                  </p>
                </div>
                {readingSlide ? (
                  <Link
                    to={`/courses/${data.courseId}?topic=${encodeURIComponent(
                      (data as ContinueReadingInfo).topicId,
                    )}`}
                    className="btn-primary col-span-2 inline-flex !h-8 w-full justify-center !px-3 !py-0 text-xs sm:col-span-1 sm:w-auto"
                    tabIndex={isActive ? undefined : -1}
                    onClick={() => {
                      recordOpened(key);
                      recordLastVisited(data.courseId, {
                        topicId: (data as ContinueReadingInfo).topicId,
                        topicTitle: (data as ContinueReadingInfo).topicTitle,
                      });
                    }}
                  >
                    Resume reading →
                  </Link>
                ) : (
                  <Link
                    to={`/sessions/${(data as ContinueDraftInfo).sessionId}`}
                    className="btn-ghost col-span-2 inline-flex !h-8 w-full justify-center !px-3 !py-0 text-xs sm:col-span-1 sm:w-auto"
                    tabIndex={isActive ? undefined : -1}
                    onClick={() => {
                      recordOpened(key);
                      recordLastVisited(data.courseId);
                    }}
                  >
                    Resume quiz →
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {ordered.length > 1 ? (
        <div className="flex items-center justify-center gap-0 pb-1.5 sm:gap-1.5 sm:pb-2.5">
          {ordered.map(({ key }, index) => {
            const isActive = index === active;
            return (
              <button
                key={key}
                type="button"
                className="inline-flex h-10 w-10 items-center justify-center rounded-full sm:h-6 sm:w-6"
                aria-label={`Show continue item ${index + 1}`}
                aria-current={isActive ? "true" : undefined}
                onClick={() => setActive(index)}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full transition-colors ${
                    isActive ? "bg-accent" : "bg-line hover:bg-muted"
                  }`}
                />
              </button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
