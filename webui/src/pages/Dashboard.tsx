/* Dashboard page: My Library with filters, Continue banner, and course views.
 *
 * Responsibilities:
 * - Load course summaries, best-effort recent builds, and gateway settings.
 * - Render the compact "My Library" header and "+ New course" action, a
 *   prominent Continue learning banner, a toolbar (filter tabs, folder chips,
 *   search, sort, Grid/List toggle), and either grid cards or compact list rows.
 * - Own library mutations: favorite/pin/archive/rename/folder/cover_color via
 *   `api.updateCourse` with local list updates, plus create/import/delete.
 * - Persist the Grid/List view under localStorage key `cg-library-view` and
 *   keep the last-visited pointer through `courseTheme`.
 *
 * Boundaries:
 * - Zero spaced-review/due/streak fetches and no cross-course quiz averages:
 *   practice is self-paced and every stat is course-scoped.
 * - Data access goes through `api`; card/menu/banner/toolbar pieces live under
 *   `components/dashboard/`, and course creation/import UI is delegated to
 *   `CreateCourseModal`.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal, Plus, RefreshCw, Upload } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import { api } from "../api";
import type { CourseUpdateInput } from "../api";
import { parseSnapshot, upsertSnapshot } from "../components/BuildDock";
import { CompactCourseRow } from "../components/dashboard/CompactCourseRow";
import { ContinueCard } from "../components/dashboard/ContinueCard";
import type { ContinueState } from "../components/dashboard/ContinueCard";
import { CourseCard } from "../components/dashboard/CourseCard";
import { CreateCourseModal } from "../components/dashboard/CreateCourseModal";
import { EmptyLibraryOnboarding } from "../components/dashboard/EmptyLibraryOnboarding";
import {
  LIBRARY_TABS,
  LibraryToolbar,
  libraryTabLabel,
} from "../components/dashboard/LibraryFilters";
import type {
  LibraryTab,
  LibraryView,
  SortKey,
} from "../components/dashboard/LibraryFilters";
import { deriveCourseSignals } from "../components/dashboard/librarySignals";
import type { CourseSignals } from "../components/dashboard/librarySignals";
import { useEventStream } from "../hooks/useEventStream";
import { DropdownPanel, StaggerGrid, StaggerItem } from "../components/motion";
import { EmptyState, ErrorBanner, NoticeBanner, Skeleton, Spinner } from "../components/ui";
import { clearLastVisited, latestLastVisited, recordLastVisited } from "../courseTheme";
import type { BuildProgress, CourseProgress, CourseSummary } from "../types";

/** localStorage key remembering the Grid/List preference. */
const LIBRARY_VIEW_KEY = "cg-library-view";

/** Read the persisted library view, defaulting to the grid on any failure. */
function readStoredView(): LibraryView {
  try {
    return window.localStorage.getItem(LIBRARY_VIEW_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

/**
 * Decide whether one course belongs in the given filter tab.
 *
 * Archived courses are only visible in the Archived tab and are excluded from
 * every other tab (including Processing, Failed, and Continue).
 */
function matchesTab(
  course: CourseSummary,
  tab: LibraryTab,
  signals: CourseSignals,
): boolean {
  if (tab === "archived") return course.archived;
  if (course.archived) return false;
  switch (tab) {
    case "all":
      return true;
    case "in_progress":
      return course.status === "started";
    case "completed":
      return course.status === "complete";
    case "processing":
      return signals.processing;
    case "failed":
      return signals.failedCount > 0;
  }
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
  const [visualEnabled, setVisualEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("recent");
  const [tab, setTab] = useState<LibraryTab>("all");
  const [view, setView] = useState<LibraryView>(readStoredView);
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const [settingsConfigured, setSettingsConfigured] = useState<boolean | null>(null);
  const [builds, setBuilds] = useState<BuildProgress[]>([]);
  const [continueState, setContinueState] = useState<ContinueState | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [libraryMenuOpen, setLibraryMenuOpen] = useState(false);
  const libraryMenuRef = useRef<HTMLDivElement | null>(null);
  const libraryMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  // Command palette quick action asks the dashboard to open the create modal.
  useEffect(() => {
    const onCreate = () => {
      setError(null);
      setCreateOpen(true);
    };
    window.addEventListener("cg:new-course", onCreate);
    return () => window.removeEventListener("cg:new-course", onCreate);
  }, []);

  // Close the Library actions menu on outside press or Escape.
  useEffect(() => {
    if (!libraryMenuOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (libraryMenuRef.current && !libraryMenuRef.current.contains(event.target as Node)) {
        setLibraryMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setLibraryMenuOpen(false);
      libraryMenuButtonRef.current?.focus();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [libraryMenuOpen]);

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

  /** Best-effort fetch of recent builds; failures simply hide build signals. */
  async function loadBuilds() {
    try {
      const data = await api.activeBuilds();
      setBuilds(Array.isArray(data.builds) ? data.builds : []);
    } catch {
      setBuilds([]);
    }
  }

  useEffect(() => {
    void load();
    void loadBuilds();
    api
      .getSettings()
      .then((settings) => setSettingsConfigured(settings.configured))
      .catch(() => setSettingsConfigured(null));
  }, []);

  // Dashboard shares the same SSE build snapshots as the global BuildDock so
  // its per-course processing/failed signals never go stale until refresh.
  const { status: buildStreamStatus } = useEventStream({
    "build.started": (data: unknown) => {
      const snapshot = parseSnapshot(data);
      if (snapshot) setBuilds((prev) => upsertSnapshot(prev, snapshot));
      void load();
    },
    "build.progress": (data: unknown) => {
      const snapshot = parseSnapshot(data);
      if (snapshot) setBuilds((prev) => upsertSnapshot(prev, snapshot));
    },
    "build.finished": (data: unknown) => {
      const snapshot = parseSnapshot(data);
      if (snapshot) setBuilds((prev) => upsertSnapshot(prev, snapshot));
      void load();
    },
    "build.failed": (data: unknown) => {
      const snapshot = parseSnapshot(data);
      if (snapshot) setBuilds((prev) => upsertSnapshot(prev, snapshot));
      void load();
    },
    "build.cancelled": (data: unknown) => {
      const snapshot = parseSnapshot(data);
      if (snapshot) setBuilds((prev) => upsertSnapshot(prev, snapshot));
      void load();
    },
  });

  // Poll active builds only while the shared SSE stream is disconnected.
  useEffect(() => {
    if (buildStreamStatus === "connected") return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadBuilds();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [buildStreamStatus]);

  // Stable signature of the fields that affect Continue resolution so toggling
  // favorite/pin/folder does not refetch progress, while archive/title/progress
  // changes (or switching to the Archived tab) re-resolve the section.
  const continueInputKey = useMemo(() => {
    if (!courses) return "loading";
    const rows = courses.map((course) =>
      [
        course.id,
        course.title,
        course.archived ? "1" : "0",
        course.has_draft_session ? "1" : "0",
        course.last_studied_topic_id ?? "",
        course.last_studied_topic_title ?? "",
        course.last_studied_at ?? "",
        course.completed_topics,
        course.topic_count,
        course.mastery_pct ?? "",
        course.cover_color ?? "",
      ].join("~"),
    );
    return `${tab}|${rows.join("|")}`;
  }, [courses, tab]);

  // Resolve "Continue learning" once the library is known. Only the
  // last-visited course and summaries already flagged `has_draft_session` are
  // queried for progress, so large libraries are never N+1 fetched. Archived
  // courses participate only while the Archived tab is selected.
  useEffect(() => {
    if (!courses) return;
    let cancelled = false;
    const list = courses.filter((course) =>
      tab === "archived" ? course.archived : !course.archived,
    );

    async function resolveContinue() {
      const lastVisited = latestLastVisited();
      const lastCourse = lastVisited
        ? (list.find((course) => course.id === lastVisited.courseId) ?? null)
        : null;
      const lastTopicId = lastVisited?.topicId ?? null;

      const candidates: CourseSummary[] = [];
      const consider = (course: CourseSummary | null) => {
        if (!course) return;
        if (candidates.some((entry) => entry.id === course.id)) return;
        candidates.push(course);
      };
      if (lastCourse && (lastTopicId || lastCourse.has_draft_session)) consider(lastCourse);
      for (const course of list) {
        if (course.has_draft_session) consider(course);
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

      let reading: ContinueState["reading"] = null;
      if (lastCourse && lastTopicId) {
        const progress = progressById.get(lastCourse.id) ?? null;
        if (progress) {
          const matched = progress.topics.find((topic) => topic.id === lastTopicId);
          // The stored pointer is only "real" while the topic still exists.
          if (matched) {
            reading = {
              courseId: lastCourse.id,
              courseTitle: lastCourse.title,
              topicId: matched.id,
              topicTitle: matched.title || lastVisited?.topicTitle || null,
              coverColor: lastCourse.cover_color,
              lastActiveAt: lastVisited?.at ?? 0,
            };
          }
        } else {
          // Progress lookup failed: trust the local pointer so Continue still works.
          reading = {
            courseId: lastCourse.id,
            courseTitle: lastCourse.title,
            topicId: lastTopicId,
            topicTitle: lastVisited?.topicTitle ?? null,
            coverColor: lastCourse.cover_color,
            lastActiveAt: lastVisited?.at ?? 0,
          };
        }
      }
      // Fall back to the summary's last-studied topic when no local pointer is
      // available, preferring the most recent activity across visible courses.
      if (!reading) {
        const withLastTopic = list
          .filter((course) => Boolean(course.last_studied_topic_id))
          .sort((a, b) => {
            const aAt = a.last_studied_at ? Date.parse(a.last_studied_at) || 0 : 0;
            const bAt = b.last_studied_at ? Date.parse(b.last_studied_at) || 0 : 0;
            return bAt - aAt;
          });
        const chosen = withLastTopic[0];
        if (chosen?.last_studied_topic_id) {
          reading = {
            courseId: chosen.id,
            courseTitle: chosen.title,
            topicId: chosen.last_studied_topic_id,
            topicTitle: chosen.last_studied_topic_title,
            coverColor: chosen.cover_color,
            lastActiveAt: chosen.last_studied_at ? Date.parse(chosen.last_studied_at) || 0 : 0,
          };
        }
      }

      const drafts: ContinueState["drafts"] = [];
      const seenSessions = new Set<string>();
      for (const entry of entries) {
        const progress = progressById.get(entry.course.id);
        if (!progress) continue;
        const unfinished = progress.sessions
          .filter((session) => !session.submitted && session.has_draft)
          .sort((a, b) => {
            const aAt = Date.parse(a.last_interacted_at ?? a.created_at) || 0;
            const bAt = Date.parse(b.last_interacted_at ?? b.created_at) || 0;
            return bAt - aAt;
          });
        for (const session of unfinished) {
          if (seenSessions.has(session.id)) continue;
          seenSessions.add(session.id);
          drafts.push({
            courseId: entry.course.id,
            courseTitle: entry.course.title,
            sessionId: session.id,
            answered: session.answered,
            total: session.total,
            coverColor: entry.course.cover_color,
            lastActiveAt:
              Date.parse(session.last_interacted_at ?? session.created_at) || 0,
          });
        }
      }

      if (!reading && drafts.length === 0) {
        if (!cancelled) setContinueState(null);
        return;
      }
      if (!cancelled) setContinueState({ reading, drafts });
    }

    void resolveContinue();
    return () => {
      cancelled = true;
    };
    // `continueInputKey` encodes every course/tab field that affects resolution.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [continueInputKey]);

  const loadedCourses = courses ?? [];
  const hasCourses = loadedCourses.length > 0;
  const isEmptyLibrary = courses !== null && loadedCourses.length === 0;

  /** Derived processing/failed signals keyed by course id. */
  const signalsByCourse = useMemo(() => {
    const map = new Map<string, CourseSignals>();
    for (const course of courses ?? []) {
      map.set(course.id, deriveCourseSignals(course, builds));
    }
    return map;
  }, [courses, builds]);

  /** Distinct non-empty folder names across the loaded library. */
  const folders = useMemo(() => {
    const names = new Set<string>();
    for (const course of courses ?? []) {
      const name = course.folder?.trim();
      if (name) names.add(name);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [courses]);

  // Clear a stale folder selection once that folder disappears from the library
  // so a later course added under the same name does not silently re-filter.
  useEffect(() => {
    if (folderFilter && !folders.includes(folderFilter)) setFolderFilter(null);
  }, [folderFilter, folders]);

  const activeFolder = folderFilter && folders.includes(folderFilter) ? folderFilter : null;

  /** Course counts per filter tab (ignores search/folder, matching tab badges). */
  const tabCounts = useMemo(() => {
    const counts: Record<LibraryTab, number> = {
      all: 0,
      in_progress: 0,
      completed: 0,
      processing: 0,
      failed: 0,
      archived: 0,
    };
    for (const course of courses ?? []) {
      const signals = signalsByCourse.get(course.id) ?? deriveCourseSignals(course, []);
      for (const option of LIBRARY_TABS) {
        if (matchesTab(course, option.key, signals)) counts[option.key] += 1;
      }
    }
    return counts;
  }, [courses, signalsByCourse]);

  /** Refresh courses and recent builds, keeping the button busy until both settle. */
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

  /** Surface transient modal messages through the dashboard notice/error banners. */
  function onModalToast(message: string, tone: "success" | "info" | "error" = "info") {
    if (tone === "error") setError(message);
    else setNotice(message);
  }

  /**
   * Handle a course created in CreateCourseModal: close the modal, remember the
   * visit, refresh the library, and open the new course workspace.
   */
  async function onCourseCreated(courseId: string) {
    setCreateOpen(false);
    setError(null);
    setNotice(null);
    recordLastVisited(courseId, { topicId: null, topicTitle: null });
    await load();
    navigate(`/courses/${courseId}`);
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
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
      // Re-throw so CreateCourseModal can surface its own inline error state.
      throw err;
    } finally {
      setImporting(false);
      if (importInput.current) importInput.current.value = "";
    }
  }

  /**
   * Apply one course PATCH (favorite, pinned, archived, title, folder,
   * cover_color) and merge the returned fields into the local list without a
   * full library reload. Errors surface in the dashboard error banner.
   */
  async function onUpdateCourse(courseId: string, patch: CourseUpdateInput): Promise<void> {
    setError(null);
    try {
      const result = await api.updateCourse(courseId, patch);
      const updated = result?.course;
      setCourses((prev) => {
        if (!prev) return prev;
        return prev.map((course) => {
          if (course.id !== courseId) return course;
          if (!updated) return { ...course, ...patch };
          return {
            ...course,
            ...patch,
            title: updated.title ?? course.title,
            favorite: updated.favorite ?? patch.favorite ?? course.favorite,
            pinned: updated.pinned ?? patch.pinned ?? course.pinned,
            archived: updated.archived ?? patch.archived ?? course.archived,
            folder:
              updated.folder !== undefined
                ? updated.folder
                : patch.folder !== undefined
                  ? patch.folder
                  : course.folder,
            cover_color:
              updated.cover_color !== undefined
                ? updated.cover_color
                : patch.cover_color !== undefined
                  ? patch.cover_color
                  : course.cover_color,
          };
        });
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      throw err instanceof Error ? err : new Error(message);
    }
  }

  /** Delete a course, clear its localStorage pointer, and reload the library. */
  async function onDelete(courseId: string) {
    setError(null);
    const deletedTitle = courses?.find((course) => course.id === courseId)?.title ?? "Course";
    try {
      await api.deleteCourse(courseId);
      clearLastVisited(courseId);
      setNotice(`Deleted “${deletedTitle}”.`);
      await Promise.all([load(), loadBuilds()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  /** Persist and apply the Grid/List view preference. */
  function changeView(next: LibraryView) {
    setView(next);
    try {
      window.localStorage.setItem(LIBRARY_VIEW_KEY, next);
    } catch {
      /* Private mode: the view still applies for the current page load. */
    }
  }

  const visible = useMemo(() => {
    const list = courses ?? [];
    const q = query.trim().toLowerCase();
    const filtered = list.filter((course) => {
      const signals = signalsByCourse.get(course.id) ?? deriveCourseSignals(course, []);
      if (!matchesTab(course, tab, signals)) return false;
      if (activeFolder && (course.folder?.trim() || null) !== activeFolder) return false;
      if (q && !course.title.toLowerCase().includes(q)) return false;
      return true;
    });
    const sorted = [...filtered];
    sorted.sort((a, b) => {
      // Pinned courses always lead, then the chosen sort applies inside groups.
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sort === "name") return a.title.localeCompare(b.title);
      if (sort === "mastery") {
        // Null mastery sorts last; higher mastered percentage leads the list.
        return (b.mastery_pct ?? -1) - (a.mastery_pct ?? -1);
      }
      if (sort === "sources") return b.source_count - a.source_count;
      if (sort === "topics") return b.topic_count - a.topic_count;
      return 0;
    });
    return sorted;
  }, [courses, query, sort, tab, activeFolder, signalsByCourse]);

  const trimmedQuery = query.trim();
  const singleCourse = visible.length === 1;
  const gridClass = singleCourse
    ? "grid max-w-md gap-4"
    : "grid gap-4 sm:grid-cols-2 xl:grid-cols-3";

  /** Build the contextual empty state for a filtered view with no matches. */
  function renderFilteredEmpty() {
    if (trimmedQuery) {
      return (
        <EmptyState
          title="No courses match"
          hint={`Nothing titled like “${trimmedQuery}”. Clear the search to see everything.`}
          action={
            <button type="button" className="btn-ghost" onClick={() => setQuery("")}>
              Clear search
            </button>
          }
        />
      );
    }
    if (tab !== "all" || activeFolder) {
      const hints: Partial<Record<LibraryTab, string>> = {
        in_progress: "Courses you have started but not completed show up here.",
        completed: "Complete every topic in a course to see it here.",
        processing: "No builds or sources are processing right now.",
        failed: "No failed jobs or builds right now.",
        archived: "Courses you archive will appear here.",
      };
      const folderNote = activeFolder ? ` in “${activeFolder}”` : "";
      const hint = activeFolder
        ? `No courses match this view${folderNote}.`
        : (hints[tab] ?? "Try another filter or switch back to All.");
      return (
        <EmptyState
          title={
            tab === "all"
              ? "No courses in this folder"
              : `No courses in ${libraryTabLabel(tab)}`
          }
          hint={hint}
          action={
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setTab("all");
                setFolderFilter(null);
              }}
            >
              Show all courses
            </button>
          }
        />
      );
    }
    return (
      <EmptyState
        title="No active courses"
        hint="Everything in your library is archived. Restore a course from Archived to see it here."
        action={
          <button type="button" className="btn-ghost" onClick={() => setTab("archived")}>
            View Archived
          </button>
        }
      />
    );
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-ink text-2xl font-semibold tracking-tight sm:text-3xl">Library</h1>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importInput}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="Import course backup"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void onImport(file).catch(() => undefined);
            }}
          />
          <div className="relative" ref={libraryMenuRef}>
            <button
              ref={libraryMenuButtonRef}
              type="button"
              className="btn-ghost !h-9 !w-9 !p-0"
              aria-label="Library actions"
              aria-haspopup="menu"
              aria-expanded={libraryMenuOpen}
              title="Library actions"
              onClick={() => setLibraryMenuOpen((open) => !open)}
            >
              <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
            <DropdownPanel
              open={libraryMenuOpen}
              role="menu"
              aria-label="Library actions"
              className="border-line bg-surface absolute right-0 z-30 mt-1 w-44 origin-top-right rounded-lg border p-1 shadow-xl"
            >
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs"
                  disabled={importing}
                  onClick={() => {
                    setLibraryMenuOpen(false);
                    importInput.current?.click();
                  }}
                >
                  {importing ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  )}
                  Import backup
                </button>
            </DropdownPanel>
          </div>
          <button
            type="button"
            className="btn-primary !h-9 !px-3.5 !py-0 text-xs sm:text-sm"
            onClick={openCreate}
          >
            <Plus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            New course
          </button>
        </div>
      </header>

      {settingsConfigured === false ? (
        <div className="border-amberline bg-amberbg text-amberink flex flex-wrap items-center gap-2 rounded-lg border px-4 py-3 text-sm">
          <strong className="font-semibold">Connect an AI model to build courses.</strong>
          <span>You need an API key and a model.</span>
          <Link to="/settings" className="font-semibold underline underline-offset-2">
            Open Settings →
          </Link>
        </div>
      ) : null}

      <ErrorBanner message={courses === null && error ? null : error} />
      <NoticeBanner message={notice} onDismiss={() => setNotice(null)} />

      {continueState ? (
        <ContinueCard reading={continueState.reading} drafts={continueState.drafts} />
      ) : null}

      {isEmptyLibrary ? (
        <div className="space-y-4">
          <EmptyState
            title="No courses yet"
            hint="Create a course above, add some material, and build your first curriculum."
          />
          <EmptyLibraryOnboarding />
        </div>
      ) : (
        <section className="space-y-4" aria-label="Course library">
          {hasCourses ? (
            <LibraryToolbar
              tab={tab}
              onTabChange={setTab}
              counts={tabCounts}
              folders={folders}
              folder={activeFolder}
              onFolderChange={setFolderFilter}
              query={query}
              onQueryChange={setQuery}
              sort={sort}
              onSortChange={setSort}
              view={view}
              onViewChange={changeView}
              refreshing={refreshing}
              onRefresh={() => void onRefresh()}
              refreshDisabled={courses === null}
            />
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
            renderFilteredEmpty()
          ) : view === "grid" ? (
            <StaggerGrid className={gridClass}>
              {visible.map((course, cardIndex) =>
                // Cap entrance stagger at six cards so big libraries feel instant.
                cardIndex < 6 ? (
                  <StaggerItem key={course.id} className="h-full">
                    <CourseCard
                      course={course}
                      onDelete={onDelete}
                      onUpdate={onUpdateCourse}
                      signals={signalsByCourse.get(course.id)}
                      knownFolders={folders}
                    />
                  </StaggerItem>
                ) : (
                  <div key={course.id} className="h-full">
                    <CourseCard
                      course={course}
                      onDelete={onDelete}
                      onUpdate={onUpdateCourse}
                      signals={signalsByCourse.get(course.id)}
                      knownFolders={folders}
                    />
                  </div>
                ),
              )}
            </StaggerGrid>
          ) : (
            <div className="space-y-2" data-view="list">
              {visible.map((course) => (
                <CompactCourseRow
                  key={course.id}
                  course={course}
                  onDelete={onDelete}
                  onUpdate={onUpdateCourse}
                  signals={signalsByCourse.get(course.id)}
                  knownFolders={folders}
                />
              ))}
            </div>
          )}
        </section>
      )}

      <CreateCourseModal
        open={createOpen}
        onClose={closeCreate}
        onCreated={(courseId) => {
          void onCourseCreated(courseId);
        }}
        onToast={onModalToast}
        defaultVisualEnabled={visualEnabled}
      />
    </div>
  );
}
