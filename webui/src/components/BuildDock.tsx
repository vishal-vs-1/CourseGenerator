/* Global AI-generation build dock: builds keep running on the server while the
 * learner moves between pages; this floating card shows live AI-generation
 * stages, indeterminate state, elapsed/ETA timing, failed/skipped counts,
 * completion, cancellation, or failure from anywhere in the app. Live
 * snapshots arrive over /api/events via
 * useEventStream; a 3s active-builds poll runs only while the stream is not
 * connected and pauses while the tab is hidden. Running builds can collapse to
 * a pill (Working… when indeterminate) and expand back to the full compact
 * stepper card. Source processing
 * runs separately before AI generation and is surfaced on the course page. */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { api } from "../api";
import { useEventStream } from "../hooks/useEventStream";
import { BuildStepper } from "./BuildStepper";
import { DURATION_MICRO, DURATION_PANEL, EASE_OUT_EXPO } from "./motion";
import {
  buildEtaSeconds,
  formatBuildItemCounts,
  formatBuildPercent,
  formatShortEstimate,
} from "./course/buildProgressFormat";
import { Spinner } from "./ui";
import type { BuildProgress } from "../types";

// Fallback cadence while SSE is unavailable (healthy tabs never poll on idle).
const FALLBACK_POLL_MS = 3_000;
// The server keeps finished snapshots for the dock for 25s; refresh shortly
// after a terminal event for immediate removals, then once past that TTL so
// SSE-only tabs drop expired results without continuous polling.
const RESULT_REFRESH_DELAY_MS = 1_500;
const RESULT_EXPIRY_REFRESH_DELAY_MS = 26_000;

/** Drawn completion check for finished cards; animation is opt-out reduced motion. */
function CompletionCheck({ animate }: { animate: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" aria-hidden="true">
      <path
        className={animate ? "tick-draw" : undefined}
        d="M20 6 9 17l-5-5"
        pathLength={1}
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Dismissal key for a finished build run. */
function dismissedKey(build: Pick<BuildProgress, "course_id" | "finished_at">): string {
  return `${build.course_id}:${build.finished_at ?? ""}`;
}

/** Collapse-state key for one running build run (new runs start expanded). */
function runKey(build: Pick<BuildProgress, "course_id" | "started_at">): string {
  return `${build.course_id}:${build.started_at}`;
}

/** Validate and normalize a build snapshot received over SSE. */
export function parseSnapshot(raw: unknown): BuildProgress | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<BuildProgress>;
  if (
    typeof value.course_id !== "string" ||
    typeof value.started_at !== "string" ||
    typeof value.status !== "string" ||
    !Array.isArray(value.steps)
  ) {
    return null;
  }
  const statuses: BuildProgress["status"][] = [
    "running",
    "complete",
    "failed",
    "cancelled",
  ];
  const status = statuses.includes(value.status as BuildProgress["status"])
    ? (value.status as BuildProgress["status"])
    : "running";
  return {
    course_id: value.course_id,
    course_title:
      typeof value.course_title === "string" ? value.course_title : value.course_id,
    model: typeof value.model === "string" ? value.model : null,
    mode: value.mode === "regenerate" ? "regenerate" : "build",
    status,
    percent: typeof value.percent === "number" ? value.percent : 0,
    message: typeof value.message === "string" ? value.message : "",
    error: typeof value.error === "string" ? value.error : null,
    steps: value.steps,
    started_at: value.started_at,
    updated_at:
      typeof value.updated_at === "string" ? value.updated_at : value.started_at,
    finished_at: typeof value.finished_at === "string" ? value.finished_at : null,
    cancel_requested: Boolean(value.cancel_requested),
    // Preserve optional timing/stage fields from newer backend snapshots.
    ...(typeof value.elapsed_seconds === "number" && Number.isFinite(value.elapsed_seconds)
      ? { elapsed_seconds: value.elapsed_seconds }
      : {}),
    ...(typeof value.eta_seconds === "number" && Number.isFinite(value.eta_seconds)
      ? { eta_seconds: value.eta_seconds }
      : value.eta_seconds === null
        ? { eta_seconds: null }
        : {}),
    ...(typeof value.current_stage === "string" || value.current_stage === null
      ? { current_stage: value.current_stage }
      : {}),
    ...(typeof value.indeterminate === "boolean" ? { indeterminate: value.indeterminate } : {}),
    ...(typeof value.work_done === "number" ? { work_done: value.work_done } : {}),
    ...(typeof value.work_total === "number" ? { work_total: value.work_total } : {}),
    ...(typeof value.failed_items === "number" ? { failed_items: value.failed_items } : {}),
    ...(typeof value.skipped_items === "number" ? { skipped_items: value.skipped_items } : {}),
  };
}

/** Insert or replace one course's snapshot, ignoring stale out-of-order frames. */
export function upsertSnapshot(
  list: BuildProgress[],
  snapshot: BuildProgress,
): BuildProgress[] {
  const index = list.findIndex((build) => build.course_id === snapshot.course_id);
  if (index === -1) return [...list, snapshot];
  const existing = list[index];
  // Ignore an older run, or an older update of the same run.
  if (existing.started_at > snapshot.started_at) return list;
  if (
    existing.started_at === snapshot.started_at &&
    existing.updated_at > snapshot.updated_at
  ) {
    return list;
  }
  const next = list.slice();
  next[index] = snapshot;
  return next;
}

/**
 * Merge an `/api/builds/active` response with locally received SSE snapshots.
 *
 * A response generated before an SSE frame arrived must not roll progress back
 * or drop a build that started while the request was in flight, so per-course
 * event sequence numbers guard the merge.
 */
function reconcileWithServer(
  prev: BuildProgress[],
  serverBuilds: BuildProgress[],
  startSeq: number,
  courseEventSeq: Map<string, number>,
): BuildProgress[] {
  const prevByCourse = new Map(prev.map((build) => [build.course_id, build]));
  const seen = new Set<string>();
  const next: BuildProgress[] = [];
  for (const serverBuild of serverBuilds) {
    seen.add(serverBuild.course_id);
    const local = prevByCourse.get(serverBuild.course_id);
    if (local) {
      const touchedDuringFetch =
        (courseEventSeq.get(serverBuild.course_id) ?? 0) > startSeq;
      if (local.started_at > serverBuild.started_at) {
        next.push(local);
        continue;
      }
      if (
        touchedDuringFetch &&
        local.started_at === serverBuild.started_at &&
        local.updated_at > serverBuild.updated_at
      ) {
        next.push(local);
        continue;
      }
    }
    next.push(serverBuild);
  }
  for (const local of prev) {
    if (seen.has(local.course_id)) continue;
    if ((courseEventSeq.get(local.course_id) ?? 0) > startSeq) next.push(local);
  }
  return next;
}

export function BuildDock() {
  const [builds, setBuilds] = useState<BuildProgress[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [cancelling, setCancelling] = useState<Set<string>>(new Set());
  // Only runs the learner explicitly collapsed are tracked; default is expanded.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const reduce = useReducedMotion();

  // Ref mirror of builds so event handlers can compare runs synchronously
  // even when several SSE frames arrive in one batch.
  const buildsRef = useRef<BuildProgress[]>([]);
  const timersRef = useRef<Set<number>>(new Set());
  // Monotonic sequence per course so a slow activeBuilds response cannot
  // overwrite a newer SSE snapshot received while it was in flight.
  const eventSeqRef = useRef(0);
  const courseSeqRef = useRef<Map<string, number>>(new Map());

  const updateBuilds = useCallback(
    (mutator: (prev: BuildProgress[]) => BuildProgress[]) => {
      const next = mutator(buildsRef.current);
      if (next === buildsRef.current) return;
      buildsRef.current = next;
      setBuilds(next);
    },
    [],
  );

  const refreshActive = useCallback(async () => {
    const startSeq = eventSeqRef.current;
    try {
      const data = await api.activeBuilds();
      const rawList: unknown = data?.builds;
      if (!Array.isArray(rawList)) return;
      const serverBuilds = rawList
        .map(parseSnapshot)
        .filter((item): item is BuildProgress => item !== null);
      updateBuilds((prev) =>
        reconcileWithServer(prev, serverBuilds, startSeq, courseSeqRef.current),
      );
    } catch {
      /* dock refresh is best-effort; SSE or the next fallback poll retries */
    }
  }, [updateBuilds]);

  const scheduleRefresh = useCallback(
    (delayMs: number) => {
      const timer = window.setTimeout(() => {
        timersRef.current.delete(timer);
        void refreshActive();
      }, delayMs);
      timersRef.current.add(timer);
    },
    [refreshActive],
  );

  // Clear scheduled refreshes if the dock unmounts.
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const clearDismissedForCourse = useCallback((courseId: string) => {
    setDismissed((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const key of prev) {
        if (key.startsWith(`${courseId}:`)) {
          next.delete(key);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const applySnapshot = useCallback(
    (raw: unknown, kind: "started" | "progress" | "terminal") => {
      const snapshot = parseSnapshot(raw);
      if (!snapshot) return;

      // Claim a sequence number first so any activeBuilds request already in
      // flight will defer to this snapshot when it resolves.
      eventSeqRef.current += 1;
      courseSeqRef.current.set(snapshot.course_id, eventSeqRef.current);

      const previous = buildsRef.current.find(
        (build) => build.course_id === snapshot.course_id,
      );
      const newRun =
        kind === "started" ||
        (snapshot.status === "running" &&
          (!previous ||
            previous.started_at !== snapshot.started_at ||
            previous.status !== "running"));
      // A fresh run for a course must resurface even if an earlier result for
      // the same course was dismissed.
      if (newRun) clearDismissedForCourse(snapshot.course_id);

      updateBuilds((prev) => upsertSnapshot(prev, snapshot));

      if (kind === "terminal") {
        scheduleRefresh(RESULT_REFRESH_DELAY_MS);
        scheduleRefresh(RESULT_EXPIRY_REFRESH_DELAY_MS);
      }
    },
    [clearDismissedForCourse, scheduleRefresh, updateBuilds],
  );

  const { status } = useEventStream({
    "build.started": (data: unknown) => applySnapshot(data, "started"),
    "build.progress": (data: unknown) => applySnapshot(data, "progress"),
    "build.finished": (data: unknown) => applySnapshot(data, "terminal"),
    "build.failed": (data: unknown) => applySnapshot(data, "terminal"),
    "build.cancelled": (data: unknown) => applySnapshot(data, "terminal"),
  });

  // Initial catch-up plus fallback polling while SSE is not connected. When
  // the stream flips to "connected" this re-runs once to fetch anything missed
  // during the handshake, then stops polling for as long as SSE stays healthy.
  useEffect(() => {
    void refreshActive();
    if (status === "connected") return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled || document.hidden) return;
      void refreshActive();
    }, FALLBACK_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [status, refreshActive]);

  // Refresh when a hidden tab becomes visible again (paused polls skipped it).
  useEffect(() => {
    function onVisibilityChange() {
      if (!document.hidden) void refreshActive();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [refreshActive]);

  async function onCancel(build: BuildProgress) {
    const key = `${build.course_id}:${build.started_at}`;
    setCancelling((prev) => new Set(prev).add(key));
    try {
      await api.cancelBuild(build.course_id);
    } catch {
      setCancelling((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }

  function dismiss(build: BuildProgress) {
    const key = dismissedKey(build);
    setDismissed((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  }

  function dismissFinished() {
    const keys = buildsRef.current
      .filter((build) => build.status !== "running")
      .map(dismissedKey);
    if (keys.length === 0) return;
    setDismissed((prev) => {
      const next = new Set(prev);
      for (const key of keys) next.add(key);
      return next;
    });
  }

  // Forget collapsed runs once they finish so stale keys never accumulate and
  // a fresh run for the same course always opens expanded.
  useEffect(() => {
    setCollapsed((prev) => {
      if (prev.size === 0) return prev;
      const activeKeys = new Set(
        builds
          .filter((build) => build.status === "running")
          .map((build) => runKey(build)),
      );
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) {
        if (activeKeys.has(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [builds]);

  function toggleCollapsed(build: BuildProgress) {
    const key = runKey(build);
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const visible = builds.filter((build) => {
    if (build.status === "running") return true;
    return !dismissed.has(dismissedKey(build));
  });
  const finishedVisible = visible.filter((build) => build.status !== "running").length;

  return (
    <div
      className="fixed right-4 bottom-20 z-50 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 sm:bottom-4"
      role="region"
      aria-label="Build activity"
      aria-live="polite"
      aria-relevant="additions text"
      aria-hidden={visible.length === 0 ? true : undefined}
    >
      {finishedVisible > 1 ? (
        <div className="flex justify-end">
          <button
            type="button"
            className="text-faint hover:bg-hover hover:text-ink rounded-md px-2 py-0.5 text-xs font-medium transition"
            onClick={dismissFinished}
          >
            Dismiss all finished
          </button>
        </div>
      ) : null}
      <AnimatePresence initial={false} mode="popLayout">
        {visible.map((build) => {
          const running = build.status === "running";
          const failed = build.status === "failed";
          const cancelled = build.status === "cancelled";
          const cancelRequested =
            build.cancel_requested || cancelling.has(`${build.course_id}:${build.started_at}`);
          const tone = failed
            ? "border-roseline bg-surface"
            : build.status === "complete"
              ? "border-greenline bg-surface"
              : cancelled
                ? "border-amberline bg-surface"
                : "border-accentline bg-surface";
          const verb = build.mode === "regenerate" ? "Regenerate" : "Build";
          const title = running
            ? cancelRequested
              ? `Cancelling ${build.course_title}…`
              : build.mode === "regenerate"
                ? `Regenerating ${build.course_title}`
                : `Building ${build.course_title}`
            : build.status === "complete"
              ? `${verb} complete: ${build.course_title}`
              : cancelled
                ? `${verb} cancelled: ${build.course_title}`
                : `${verb} failed: ${build.course_title}`;
          const stateKey = `${build.course_id}:${build.status}:${build.started_at}`;
          const collapsedNow = running && collapsed.has(runKey(build));
          // The extra ":pill" suffix lets AnimatePresence crossfade pill/card.
          const itemKey = `${stateKey}${collapsedNow ? ":pill" : ""}`;
          const itemCounts = formatBuildItemCounts(build);
          const etaLabel = running ? formatShortEstimate(buildEtaSeconds(build)) : null;

          if (collapsedNow) {
            const activeVerb = build.mode === "regenerate" ? "Regenerating" : "Building";
            const pillLabel = cancelRequested
              ? "Cancelling…"
              : build.indeterminate
                ? "Working…"
                : `${activeVerb} ${formatBuildPercent(build)}`;
            return (
              <motion.button
                key={itemKey}
                type="button"
                layout={reduce ? false : "position"}
                initial={reduce ? false : { opacity: 0, scale: 0.92, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={
                  reduce
                    ? { opacity: 0, transition: { duration: 0 } }
                    : {
                        opacity: 0,
                        scale: 0.92,
                        y: 8,
                        transition: { duration: DURATION_MICRO, ease: EASE_OUT_EXPO },
                      }
                }
                transition={
                  reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }
                }
                onClick={() => toggleCollapsed(build)}
                aria-expanded={false}
                aria-label={`Show build progress: ${pillLabel} for ${build.course_title}`}
                title={`${activeVerb} · ${pillLabel} · ${build.course_title}`}
                className="border-accentline bg-surface text-ink hover:bg-hover inline-flex max-w-full cursor-pointer items-center gap-2 self-end rounded-full border px-3.5 py-2 text-xs font-medium shadow-lg transition-colors"
              >
                <Spinner className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate tabular-nums">{pillLabel}</span>
                <ChevronUp
                  className="text-muted h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </motion.button>
            );
          }

          return (
            <motion.div
              key={itemKey}
              layout={reduce ? false : "position"}
              initial={reduce ? false : { opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                reduce
                  ? { opacity: 0, transition: { duration: 0 } }
                  : {
                      opacity: 0,
                      y: 8,
                      scale: 0.98,
                      transition: { duration: DURATION_MICRO, ease: EASE_OUT_EXPO },
                    }
              }
              transition={
                reduce ? { duration: 0 } : { duration: DURATION_PANEL, ease: EASE_OUT_EXPO }
              }
              className={`panel w-full p-4 shadow-lg ${tone}`}
            >
              <div className="flex items-start gap-3">
                <span
                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
                    failed
                      ? "bg-rosebg text-roseink"
                      : build.status === "complete"
                        ? `bg-greenbg text-greenink ${reduce ? "" : "animate-pop"}`
                        : cancelled
                          ? "bg-amberbg text-amberink"
                          : "bg-accentsoft text-accentink"
                  }`}
                  aria-hidden="true"
                >
                  {running ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : failed ? (
                    "!"
                  ) : cancelled ? (
                    "–"
                  ) : (
                    <CompletionCheck animate={!reduce} />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <Link
                      to={`/courses/${build.course_id}?tab=materials`}
                      className="text-ink hover:text-accentink min-w-0 flex-1 truncate text-sm font-semibold transition"
                    >
                      {title}
                    </Link>
                    <div className="flex shrink-0 items-center gap-1">
                      <span
                        className={`text-xs font-semibold tabular-nums ${
                          failed ? "text-roseink" : "text-muted"
                        }`}
                      >
                        {running
                          ? cancelRequested
                            ? ""
                            : formatBuildPercent(build)
                          : build.status === "complete"
                            ? "100%"
                            : ""}
                      </span>
                      {running ? (
                        <button
                          type="button"
                          className="text-muted hover:bg-hover hover:text-ink -my-1 flex h-6 w-6 items-center justify-center rounded-md transition"
                          aria-expanded={true}
                          aria-label="Hide build progress"
                          title="Hide build progress"
                          onClick={() => toggleCollapsed(build)}
                        >
                          <ChevronDown
                            className="h-3.5 w-3.5"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    {build.current_stage ? (
                      <span className="text-muted text-xs">
                        {build.steps.find((step) => step.key === build.current_stage)?.message ||
                          build.steps.find((step) => step.key === build.current_stage)?.label}
                      </span>
                    ) : null}
                    {etaLabel ? (
                      <span
                        className="text-faint text-xs tabular-nums"
                        title="Estimated time remaining in the current stage (not the whole build)"
                      >
                        Current stage · {etaLabel} remaining
                      </span>
                    ) : null}
                    {build.model ? (
                      <span className="text-faint text-xs">
                        Model: <span className="text-muted font-medium">{build.model}</span>
                      </span>
                    ) : null}
                  </div>

                  {running ? (
                    <div className="mt-1.5">
                      <BuildStepper progress={build} compact showEta={false} />
                      <div className="mt-2 flex items-center justify-end gap-2">
                        {cancelRequested ? (
                          <span className="text-muted mr-auto text-xs">
                            Cancelling at the next checkpoint…
                          </span>
                        ) : null}
                        <button
                          type="button"
                          className="text-roseink shrink-0 text-xs font-medium hover:underline disabled:opacity-50"
                          disabled={cancelRequested}
                          onClick={() => void onCancel(build)}
                        >
                          {cancelRequested ? "Cancelling…" : "Cancel build"}
                        </button>
                      </div>
                      <Link
                        to={`/courses/${build.course_id}?tab=materials`}
                        className="text-accentink mt-1 inline-block text-xs font-medium hover:underline"
                      >
                        View details
                      </Link>
                    </div>
                  ) : (
                    <>
                      <p
                        className={`mt-1 text-xs leading-relaxed break-words ${
                          failed ? "text-roseink" : "text-muted"
                        }`}
                      >
                        {build.message}
                      </p>
                      {failed && build.error && build.error !== build.message ? (
                        <p className="text-roseink mt-1 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
                          {build.error}
                        </p>
                      ) : null}
                      {itemCounts ? (
                        <p
                          className={`mt-1 text-xs tabular-nums ${
                            failed ? "text-roseink" : "text-muted"
                          }`}
                        >
                          {itemCounts}
                        </p>
                      ) : null}
                    </>
                  )}

                  {!running ? (
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                      <Link
                        to={`/courses/${build.course_id}?tab=materials`}
                        className="text-accentink font-medium hover:underline"
                      >
                        View details
                      </Link>
                      {failed ? (
                        <Link to="/settings" className="text-muted hover:text-ink hover:underline">
                          Settings
                        </Link>
                      ) : null}
                      <button
                        type="button"
                        className="text-faint hover:text-ink ml-auto"
                        onClick={() => dismiss(build)}
                        aria-label="Dismiss build notification"
                      >
                        ✕
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
