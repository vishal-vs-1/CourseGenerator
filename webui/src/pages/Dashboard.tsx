/* Dashboard page: compact course library with honest course-wise stats.
 *
 * Responsibilities:
 * - Load course summaries, best-effort active builds, and gateway settings.
 * - Render the compact header bar, conditional active-build strip, conditional
 *   "Continue where you left off" row, toolbar, and staggered course grid.
 * - Handle course creation, import, and deletion, plus library search and
 *   sorting (including mastery), persisting the last-visited pointer through
 *   `courseTheme`.
 *
 * Boundaries:
 * - Zero spaced-review/due/streak fetches and no cross-course quiz averages:
 *   practice is self-paced and every stat is course-scoped.
 * - Data access goes through `api`; card/menu/strip pieces live under
 *   `components/dashboard/`.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Plus, RefreshCw, Search, Upload, X } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import { api } from "../api";
import { ActiveBuildsStrip } from "../components/dashboard/ActiveBuildsStrip";
import { ContinueCard } from "../components/dashboard/ContinueCard";
import type { ContinueDraftInfo, ContinueTarget } from "../components/dashboard/ContinueCard";
import { CourseCard } from "../components/dashboard/CourseCard";
import { EmptyLibraryOnboarding } from "../components/dashboard/EmptyLibraryOnboarding";
import { AnimatedModal, StaggerGrid, StaggerItem } from "../components/motion";
import { EmptyState, ErrorBanner, NoticeBanner, Skeleton, Spinner } from "../components/ui";
import { clearLastVisited, latestLastVisited, recordLastVisited } from "../courseTheme";
import type { BuildProgress, CourseProgress, CourseSummary } from "../types";

type SortKey = "recent" | "name" | "mastery" | "topics" | "sources";

/** Format a count with a simple English plural suffix. */
function pluralCount(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

interface CreateCourseFormProps {
  title: string;
  onTitleChange: (value: string) => void;
  visualEnabled: boolean;
  onVisualChange: (value: boolean) => void;
  busy: boolean;
  onSubmit: (event: FormEvent) => void;
  titleId: string;
  label?: string;
  className?: string;
  autoFocus?: boolean;
}

/** Shared create-course fields rendered inline for an empty library or in the modal. */
function CreateCourseForm({
  title,
  onTitleChange,
  visualEnabled,
  onVisualChange,
  busy,
  onSubmit,
  titleId,
  label = "Start a new course",
  className = "panel p-5 sm:p-6",
  autoFocus = false,
}: CreateCourseFormProps) {
  return (
    <form onSubmit={onSubmit} className={className}>
      <label htmlFor={titleId} className="text-ink text-sm font-semibold">
        {label}
      </label>
      <div className="mt-3 flex flex-col gap-2.5 md:flex-row md:items-center">
        <input
          id={titleId}
          className="input flex-1 !py-2.5"
          placeholder="e.g. Java Fundamentals, Rust ownership, Linear algebra…"
          value={title}
          onChange={(e) => onTitleChange(e.target.value)}
          required
          autoFocus={autoFocus}
          aria-label="New course title"
        />
        <label
          className="text-muted hover:border-linestrong border-line flex shrink-0 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs transition"
          title="Capture slide frames with OCR while ingesting (per-course, changeable later)"
        >
          <input
            type="checkbox"
            className="accent-accent h-4 w-4 rounded"
            checked={visualEnabled}
            onChange={(e) => onVisualChange(e.target.checked)}
          />
          <span>
            <span className="text-ink2 block font-medium">Visual OCR</span>
            <span className="block text-[11px]">read slide text from videos</span>
          </span>
        </label>
        <button type="submit" className="btn-primary shrink-0" disabled={busy || !title.trim()}>
          {busy ? (
            <Spinner className="h-4 w-4" />
          ) : (
            <Plus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          )}
          Create course
        </button>
      </div>
    </form>
  );
}

/** Skeleton with the same geometry as a loaded course card. */
function CourseCardSkeleton() {
  return (
    <div className="panel flex flex-col overflow-hidden" aria-hidden="true">
      <Skeleton className="h-24 w-full !rounded-none" />
      <div className="flex flex-1 flex-col p-4 pt-3.5">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="mt-2 h-3 w-40" />
        <div className="mt-4 mb-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-3 w-16" />
          </div>
          <Skeleton className="h-1.5 w-full !rounded-full" />
        </div>
        <Skeleton className="h-3 w-44" />
        <div className="border-line mt-4 flex items-center gap-2 border-t pt-3.5">
          <Skeleton className="h-8 flex-1" />
          <Skeleton className="h-8 w-16" />
          <Skeleton className="h-8 w-8" />
        </div>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const [courses, setCourses] = useState<CourseSummary[] | null>(null);
  const [title, setTitle] = useState("");
  const [visualEnabled, setVisualEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("recent");
  const [settingsConfigured, setSettingsConfigured] = useState<boolean | null>(null);
  const [activeBuilds, setActiveBuilds] = useState<BuildProgress[]>([]);
  const [continueTarget, setContinueTarget] = useState<ContinueTarget | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  // Command palette quick action asks the dashboard to open the create form.
  useEffect(() => {
    const onCreate = () => setCreateOpen(true);
    window.addEventListener("cg:new-course", onCreate);
    return () => window.removeEventListener("cg:new-course", onCreate);
  }, []);

  /** Load library summaries, refreshing the default Visual OCR setting. */
  async function load() {
    try {
      const data = await api.listCourses();
      setCourses(data.courses);
      setVisualEnabled(data.default_visual_enabled);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  /** Best-effort fetch of running builds; failures simply hide the strip. */
  async function loadBuilds() {
    try {
      const data = await api.activeBuilds();
      setActiveBuilds(data.builds.filter((build) => build.status === "running"));
    } catch {
      setActiveBuilds([]);
    }
  }

  useEffect(() => {
    void load();
    void loadBuilds();
    api
      .getSettings()
      .then((s) => setSettingsConfigured(s.configured))
      .catch(() => setSettingsConfigured(null));
  }, []);

  // Resolve "Continue where you left off" once the library is known. Only the
  // last-visited course and summaries already flagged `has_draft_session` are
  // queried for progress, so large libraries are never N+1 fetched.
  useEffect(() => {
    if (!courses) return;
    let cancelled = false;
    const list = courses;

    async function resolveContinue() {
      const lastVisited = latestLastVisited();
      const lastCourse = lastVisited
        ? (list.find((course) => course.id === lastVisited.courseId) ?? null)
        : null;
      const hasLastTopic = Boolean(lastCourse && lastVisited?.topicId);

      const candidates: CourseSummary[] = [];
      const consider = (course: CourseSummary | null) => {
        if (!course) return;
        if (candidates.some((entry) => entry.id === course.id)) return;
        candidates.push(course);
      };
      if (lastCourse && (hasLastTopic || lastCourse.has_draft_session)) consider(lastCourse);
      for (const course of list) {
        if (course.has_draft_session) consider(course);
      }
      if (candidates.length === 0) {
        setContinueTarget(null);
        return;
      }

      const entries = await Promise.all(
        candidates.map(async (course) => ({
          course,
          progress: await api.getProgress(course.id).catch(() => null),
        })),
      );
      if (cancelled) return;

      const progressById = new Map<string, CourseProgress | null>(
        entries.map((entry) => [entry.course.id, entry.progress]),
      );

      /** Find the first unsubmitted draft session for one course, if loaded. */
      function findDraft(course: CourseSummary): ContinueDraftInfo | null {
        const progress = progressById.get(course.id);
        if (!progress) return null;
        const session = progress.sessions.find((item) => !item.submitted && item.has_draft);
        if (!session) return null;
        return {
          courseId: course.id,
          courseTitle: course.title,
          sessionId: session.id,
          answered: session.answered,
          total: session.total,
        };
      }

      let primaryCourse: CourseSummary | null = null;
      let topicId: string | null = null;
      let topicTitle: string | null = null;
      let lastVisitedAt: number | null = null;

      if (lastCourse && lastVisited?.topicId) {
        const progress = progressById.get(lastCourse.id) ?? null;
        const matched = progress?.topics.find((topic) => topic.id === lastVisited.topicId);
        if (progress) {
          // The stored pointer is only "real" while the topic still exists.
          if (matched) {
            primaryCourse = lastCourse;
            topicId = matched.id;
            topicTitle = matched.title || lastVisited.topicTitle;
            lastVisitedAt = lastVisited.at;
          }
        } else {
          // Progress lookup failed: trust the local pointer so Continue still works.
          primaryCourse = lastCourse;
          topicId = lastVisited.topicId;
          topicTitle = lastVisited.topicTitle;
          lastVisitedAt = lastVisited.at;
        }
      }

      let draft: ContinueDraftInfo | null = null;
      if (lastCourse) draft = findDraft(lastCourse);
      if (!draft) {
        for (const entry of entries) {
          if (entry.course.id === lastCourse?.id) continue;
          const found = findDraft(entry.course);
          if (found) {
            draft = found;
            break;
          }
        }
      }

      if (!primaryCourse && draft) {
        primaryCourse = list.find((course) => course.id === draft?.courseId) ?? null;
      }
      if (!primaryCourse) {
        setContinueTarget(null);
        return;
      }
      setContinueTarget({
        courseId: primaryCourse.id,
        courseTitle: primaryCourse.title,
        lastVisitedAt,
        topicId,
        topicTitle,
        draft,
      });
    }

    void resolveContinue();
    return () => {
      cancelled = true;
    };
  }, [courses]);

  const loadedCourses = courses ?? [];
  const hasCourses = loadedCourses.length > 0;
  const isEmptyLibrary = courses !== null && loadedCourses.length === 0;
  const showCreateModal = createOpen && hasCourses;

  // Escape closes the create-course modal even when focus sits inside its input
  // (AnimatedModal otherwise ignores Escape while typing).
  useEffect(() => {
    if (!showCreateModal) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeCreate();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showCreateModal]);

  // Keep modal state clean if the library becomes empty (e.g. last course deleted).
  useEffect(() => {
    if (courses && courses.length === 0 && createOpen) setCreateOpen(false);
  }, [courses, createOpen]);

  /** Refresh courses and active builds, keeping the button busy until both settle. */
  async function onRefresh() {
    setRefreshing(true);
    try {
      await Promise.all([load(), loadBuilds()]);
    } finally {
      setRefreshing(false);
    }
  }

  /** Open the create modal after clearing stale errors. */
  function openCreate() {
    setError(null);
    setCreateOpen(true);
  }

  /** Close the create modal and clear any modal-local error. */
  function closeCreate() {
    setCreateOpen(false);
    setError(null);
  }

  /** Create a course with the current title + Visual OCR choice, then open it. */
  async function onCreate(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await api.createCourse(title.trim(), visualEnabled);
      recordLastVisited(created.id, { topicId: null, topicTitle: null });
      navigate(`/courses/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  /** Import a backup JSON file, record it as visited, and open the new course. */
  async function onImport(file: File) {
    setImporting(true);
    setError(null);
    setNotice(null);
    try {
      const created = await api.importCourse(file);
      recordLastVisited(created.id, { topicId: null, topicTitle: null });
      setNotice(`Imported “${created.title}”.`);
      navigate(`/courses/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setImporting(false);
    } finally {
      if (importInput.current) importInput.current.value = "";
    }
  }

  /** Delete a course, clear its localStorage pointer, and reload the library. */
  async function onDelete(courseId: string) {
    setError(null);
    const deletedTitle = courses?.find((course) => course.id === courseId)?.title ?? "Course";
    try {
      await api.deleteCourse(courseId);
      clearLastVisited(courseId);
      setContinueTarget((prev) => (prev?.courseId === courseId ? null : prev));
      setNotice(`Deleted “${deletedTitle}”.`);
      await Promise.all([load(), loadBuilds()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = (courses ?? []).filter((c) =>
      q ? c.title.toLowerCase().includes(q) : true,
    );
    const sorted = [...filtered];
    if (sort === "name") sorted.sort((a, b) => a.title.localeCompare(b.title));
    else if (sort === "mastery") {
      // Null mastery sorts last; higher mastered percentage leads the list.
      sorted.sort((a, b) => (b.mastery_pct ?? -1) - (a.mastery_pct ?? -1));
    } else if (sort === "sources") sorted.sort((a, b) => b.source_count - a.source_count);
    else if (sort === "topics") sorted.sort((a, b) => b.topic_count - a.topic_count);
    return sorted;
  }, [courses, query, sort]);

  const summary = useMemo(() => {
    const list = courses ?? [];
    return {
      courses: list.length,
      sources: list.reduce((sum, course) => sum + course.source_count, 0),
      topics: list.reduce((sum, course) => sum + course.topic_count, 0),
    };
  }, [courses]);

  const trimmedQuery = query.trim();
  const singleCourse = visible.length === 1;
  const gridClass = singleCourse
    ? "grid max-w-md gap-4"
    : "grid gap-4 sm:grid-cols-2 xl:grid-cols-3";
  const summaryLine = `${pluralCount(summary.courses, "course")} · ${pluralCount(summary.sources, "source")} · ${pluralCount(summary.topics, "topic")}`;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow">Library</p>
          <h1 className="text-ink mt-0.5 text-2xl font-semibold tracking-tight sm:text-3xl">
            Your courses
          </h1>
          <p className="text-muted mt-1 text-xs tabular-nums sm:text-sm">
            {courses === null ? (
              <Skeleton className="h-3.5 w-44" />
            ) : (
              summaryLine
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importInput}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="Import course backup"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void onImport(file);
            }}
          />
          <button
            type="button"
            className="btn-ghost !h-9 !px-3 !py-0 text-xs sm:text-sm"
            disabled={importing}
            onClick={() => importInput.current?.click()}
            title="Import a full course backup (.json)"
          >
            {importing ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <Upload className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            )}
            Import
          </button>
          {hasCourses ? (
            <button
              type="button"
              className="btn-primary !h-9 !px-3.5 !py-0 text-xs sm:text-sm"
              onClick={openCreate}
            >
              <Plus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              New course
            </button>
          ) : null}
        </div>
      </header>

      {settingsConfigured === false ? (
        <div className="border-amberline bg-amberbg text-amberink flex flex-wrap items-center gap-2 rounded-lg border px-4 py-3 text-sm">
          <strong className="font-semibold">No gateway model configured.</strong>
          <span>Builds, notes, and quizzes stay disabled until you set a key and model.</span>
          <Link
            to="/settings"
            className="font-semibold underline underline-offset-2"
          >
            Open Settings →
          </Link>
        </div>
      ) : null}

      <ErrorBanner message={showCreateModal || (courses === null && error) ? null : error} />
      <NoticeBanner message={notice} onDismiss={() => setNotice(null)} />

      <ActiveBuildsStrip builds={activeBuilds} />

      {continueTarget ? <ContinueCard target={continueTarget} /> : null}

      {isEmptyLibrary ? (
        <div className="space-y-4">
          <CreateCourseForm
            title={title}
            onTitleChange={setTitle}
            visualEnabled={visualEnabled}
            onVisualChange={setVisualEnabled}
            busy={busy}
            onSubmit={onCreate}
            titleId="new-course-title"
          />
          <EmptyLibraryOnboarding />
        </div>
      ) : (
        <section className="space-y-4" aria-label="Course library">
          {hasCourses ? (
            <div
              className="flex flex-wrap items-center gap-2"
              role="search"
              aria-label="Course library toolbar"
            >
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
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search courses"
                />
                {query ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setQuery("")}
                    className="text-faint hover:bg-hover hover:text-ink absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 transition"
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
                className="input !w-auto !py-1.5 text-xs sm:text-sm"
                aria-label="Sort courses"
              >
                <option value="recent">Recent</option>
                <option value="name">Name</option>
                <option value="mastery">Most mastered</option>
                <option value="topics">Most topics</option>
                <option value="sources">Most sources</option>
              </select>
              <button
                type="button"
                className="btn-ghost !h-9 !w-9 !p-0"
                disabled={refreshing || courses === null}
                onClick={() => void onRefresh()}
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
          ) : null}

          {courses === null ? (
            error ? (
              <div
                role="alert"
                className="panel flex flex-col items-center gap-2 px-6 py-10 text-center"
              >
                <p className="text-ink text-sm font-semibold">Couldn’t load your library</p>
                <p className="text-muted max-w-md text-xs leading-relaxed">{error}</p>
                <button
                  type="button"
                  className="btn-ghost mt-2 !py-2 text-xs"
                  disabled={refreshing}
                  onClick={() => void onRefresh()}
                >
                  {refreshing ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  )}
                  Try again
                </button>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {[0, 1, 2].map((index) => (
                  <CourseCardSkeleton key={index} />
                ))}
              </div>
            )
          ) : visible.length === 0 ? (
            <EmptyState
              title={trimmedQuery ? "No courses match" : "No courses yet"}
              hint={
                trimmedQuery
                  ? `Nothing titled like “${trimmedQuery}”. Clear the search to see everything.`
                  : "Create a course above, add some material, and build your first curriculum."
              }
              action={
                trimmedQuery ? (
                  <button type="button" className="btn-ghost" onClick={() => setQuery("")}>
                    Clear search
                  </button>
                ) : undefined
              }
            />
          ) : (
            <StaggerGrid className={gridClass}>
              {visible.map((course, cardIndex) =>
                // Cap entrance stagger at six cards so big libraries feel instant.
                cardIndex < 6 ? (
                  <StaggerItem key={course.id} className="h-full">
                    <CourseCard course={course} onDelete={onDelete} />
                  </StaggerItem>
                ) : (
                  <div key={course.id} className="h-full">
                    <CourseCard course={course} onDelete={onDelete} />
                  </div>
                ),
              )}
            </StaggerGrid>
          )}
        </section>
      )}

      <AnimatedModal
        open={showCreateModal}
        onClose={closeCreate}
        ariaLabel="Start a new course"
        className="panel max-w-lg p-5 sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="eyebrow">New course</p>
            <h2 className="text-ink mt-1 text-lg font-semibold tracking-tight">
              Start a new course
            </h2>
          </div>
          <button
            type="button"
            className="btn-quiet !px-2 !py-1"
            aria-label="Close new course dialog"
            onClick={closeCreate}
          >
            <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
        {error ? (
          <div className="mt-4">
            <ErrorBanner message={error} />
          </div>
        ) : null}
        <CreateCourseForm
          title={title}
          onTitleChange={setTitle}
          visualEnabled={visualEnabled}
          onVisualChange={setVisualEnabled}
          busy={busy}
          onSubmit={onCreate}
          titleId="new-course-title-dialog"
          label="Course title"
          className="mt-4"
          autoFocus
        />
      </AnimatedModal>
    </div>
  );
}
