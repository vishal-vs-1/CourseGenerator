/* Persisted build history and token telemetry panel (P3-05 UI).
 *
 * Responsibilities:
 * - Fetch `api.buildHistory(courseId)` on mount, course change, `refreshKey`
 *   change, or manual Refresh — never on a polling loop.
 * - Render a compact collapsible "Build history" panel with loading, error,
 *   and empty states plus a scrollable list of recent build runs.
 * - Show each run's status badge, mode, model/thinking mode, message/error,
 *   local start/finish timestamps, topic/note/question counts, summed token
 *   usage, and compact step counters.
 *
 * Boundaries:
 * - Read-only presentation of persisted build telemetry; the host page owns
 *   starting/cancelling builds and passes `refreshKey` to trigger reloads. */

import { useEffect, useId, useState } from "react";
import { Check, ChevronDown, CircleAlert, History, RefreshCw } from "lucide-react";

import { api } from "../../api";
import { Collapse } from "../motion";
import { Spinner } from "../ui";
import type {
  BuildHistoryPayload,
  BuildRun,
  BuildStep,
  ReviewIssue,
  ReviewReport,
  ReviewTarget,
} from "../../types";

/** Props for {@link BuildHistoryPanel}. */
export interface BuildHistoryPanelProps {
  /** Course whose persisted build runs should be listed. */
  courseId: string;
  /** Optional key change that forces a history refresh. */
  refreshKey?: number;
}

const STATUS_META: Record<BuildRun["status"], { label: string; chip: string }> = {
  complete: { label: "Complete", chip: "tint-green" },
  failed: { label: "Failed", chip: "tint-rose" },
  cancelled: { label: "Cancelled", chip: "tint-neutral" },
  running: { label: "Running", chip: "tint-neutral" },
};

/** Normalize an unknown thrown value into a displayable message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Return the display metadata for a persisted run status. */
function statusMeta(status: BuildRun["status"]): { label: string; chip: string } {
  return STATUS_META[status] ?? { label: status, chip: "tint-neutral" };
}

/** Format a mode string ("build", "regenerate", "batch", ...) for display. */
function modeLabel(mode: string): string {
  switch (mode.toLowerCase()) {
    case "build":
      return "Build";
    case "regenerate":
      return "Regenerate";
    case "batch":
      return "Batch build";
    default:
      return mode ? mode.charAt(0).toUpperCase() + mode.slice(1) : "Build";
  }
}

/** Format an ISO timestamp in the learner's local timezone. */
function formatLocalDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Sum total tokens across every task in a run's usage map. */
function totalTokens(run: BuildRun): number {
  return Object.values(run.usage ?? {}).reduce((sum, entry) => {
    const value = Number(entry?.total_tokens ?? 0);
    return Number.isFinite(value) ? sum + value : sum;
  }, 0);
}

/** Format a token count with thousands separators. */
function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return Math.round(value).toLocaleString("en-US");
}

/** Expandable error paragraph inside one build-run row. */
function BuildRunError({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const isLong = text.length > 140 || text.includes("\n");
  return (
    <div className="tint-rose mt-2 rounded-lg border px-3 py-2" role="alert">
      <p
        className={`text-xs leading-relaxed break-words ${
          isLong && !expanded ? "line-clamp-2" : "whitespace-pre-wrap"
        }`}
      >
        {text}
      </p>
      {isLong ? (
        <button
          type="button"
          className="text-roseink mt-1 text-xs font-medium underline-offset-2 hover:underline"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? "Show less" : "Show full error"}
        </button>
      ) : null}
    </div>
  );
}

const SEVERITY_CHIPS: Record<ReviewIssue["severity"], string> = {
  critical: "tint-rose",
  major: "tint-amber",
  minor: "tint-neutral",
  suggestion: "tint-neutral",
};

/** Resolve the compact chip tint for a review issue severity. */
function severityChip(severity: string): string {
  return SEVERITY_CHIPS[severity as ReviewIssue["severity"]] ?? "tint-neutral";
}

/** Format one structured review target as a compact mono reference. */
function formatReviewTarget(target: ReviewTarget): string {
  const id = target.id ?? "";
  switch (target.type) {
    case "key_point":
      // Backend ids are usually bare key-point indices; keep already-prefixed ids stable.
      return id.startsWith("key_point") ? id : `key_point:${id}`;
    case "block":
      // Block ids are only stable within a section, so include the section when known.
      return target.section_id && id ? `${target.section_id}/${id}` : id;
    case "summary":
      return id || "summary";
    default:
      return id;
  }
}

/** One unresolved review issue inside the expandable history report. */
function ReviewIssueRow({ issue }: { issue: ReviewIssue }) {
  const targets = Array.isArray(issue.targets) && issue.targets.length > 0 ? issue.targets : [];
  const hasLegacyRefs = Boolean(issue.section_id || issue.block_id || issue.question_id);
  const hasMeta = Boolean(issue.issue_id || targets.length > 0 || hasLegacyRefs);
  return (
    <li className="border-line bg-surface rounded-md border px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`chip !px-2 !py-0.5 !text-[11px] ${severityChip(issue.severity)}`}>
          {issue.severity}
        </span>
        <span className="chip tint-neutral !px-2 !py-0.5 !text-[11px]">
          {issue.category.replace(/_/g, " ")}
        </span>
        {issue.topic_title ? (
          <span className="text-ink2 min-w-0 font-medium break-words">{issue.topic_title}</span>
        ) : null}
        {issue.confidence ? (
          <span className="text-faint ml-auto shrink-0 whitespace-nowrap">
            confidence {issue.confidence}
          </span>
        ) : null}
      </div>
      <p className="text-ink mt-1.5 leading-relaxed break-words">{issue.problem}</p>
      {issue.observed || issue.expected ? (
        <dl className="text-muted mt-1 space-y-0.5 leading-relaxed">
          {issue.observed ? (
            <div>
              <dt className="inline font-medium">Observed: </dt>
              <dd className="inline break-words">{issue.observed}</dd>
            </div>
          ) : null}
          {issue.expected ? (
            <div>
              <dt className="inline font-medium">Expected: </dt>
              <dd className="inline break-words">{issue.expected}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      {hasMeta ? (
        <p className="text-muted mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {issue.issue_id ? (
            <span>
              issue <code className="text-ink2 font-mono break-all">{issue.issue_id}</code>
            </span>
          ) : null}
          {targets.length > 0 ? (
            <span>
              Targets:{" "}
              {targets.map((target, index) => (
                <span key={`${target.type}-${target.section_id ?? ""}-${target.id}-${index}`}>
                  {index > 0 ? ", " : null}
                  <code className="text-ink2 font-mono break-all">
                    {formatReviewTarget(target)}
                  </code>
                </span>
              ))}
            </span>
          ) : (
            <>
              {issue.section_id ? (
                <span>
                  section{" "}
                  <code className="text-ink2 font-mono break-all">{issue.section_id}</code>
                </span>
              ) : null}
              {issue.block_id ? (
                <span>
                  block <code className="text-ink2 font-mono break-all">{issue.block_id}</code>
                </span>
              ) : null}
              {issue.question_id ? (
                <span>
                  question{" "}
                  <code className="text-ink2 font-mono break-all">{issue.question_id}</code>
                </span>
              ) : null}
            </>
          )}
        </p>
      ) : null}
      {issue.suggested_action ? (
        <p className="text-muted mt-1 leading-relaxed break-words">
          Suggested action: {issue.suggested_action}
        </p>
      ) : null}
      {issue.note ? (
        <p className="text-muted mt-1 leading-relaxed break-words">
          Review note: {issue.note}
        </p>
      ) : null}
    </li>
  );
}

/** Compact expandable content-review report attached to one build run. */
function BuildReviewReport({ report }: { report: ReviewReport }) {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const unresolved = Array.isArray(report.unresolved) ? report.unresolved : [];
  const attentionCount = Math.max(report.unresolved_count ?? 0, unresolved.length);
  const summary = [
    `${report.reviewed_topics} ${report.reviewed_topics === 1 ? "topic" : "topics"} reviewed`,
    `${report.issues_corrected} corrected`,
    attentionCount === 0
      ? "no remaining issues"
      : `${attentionCount} ${attentionCount === 1 ? "requires" : "require"} attention`,
  ];
  if (report.skipped_manual_topics > 0) {
    summary.push(`${report.skipped_manual_topics} manually edited skipped`);
  }
  const blockedTopics = Array.isArray(report.blocked_topics) ? report.blocked_topics : [];
  const toggleLabel = expanded
    ? "Hide review report"
    : attentionCount > 0
      ? "Review remaining issues"
      : "View review report";

  return (
    <div className="border-line bg-surface2/40 mt-2 rounded-lg border px-3 py-2">
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <p className="text-ink2 min-w-0 flex-1 text-xs leading-relaxed font-medium">
          Review complete · {summary.join(" · ")}
        </p>
        <button
          type="button"
          className="text-accentink shrink-0 text-xs font-medium underline-offset-2 hover:underline"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {toggleLabel}
        </button>
      </div>
      <p className="text-faint mt-0.5 text-[11px] leading-relaxed">
        Reviewer:{" "}
        <span className="text-ink2 font-mono break-all">{report.reviewer_model || "—"}</span> ·{" "}
        {report.mode}
      </p>
      {blockedTopics.length > 0 ? (
        <p className="tint-rose mt-1.5 rounded-md border px-2 py-1 text-xs leading-relaxed">
          Publication blocked for: {blockedTopics.join(", ")}
        </p>
      ) : null}
      {expanded ? (
        <div id={bodyId} className="border-line mt-2 space-y-2 border-t pt-2">
          {unresolved.length > 0 ? (
            <ul className="space-y-2" aria-label="Unresolved review issues">
              {unresolved.map((issue, index) => (
                <ReviewIssueRow
                  key={`${issue.topic_id}-${issue.category}-${index}`}
                  issue={issue}
                />
              ))}
            </ul>
          ) : (
            <p className="text-muted text-xs">No unresolved review issues.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Tiny status glyph used in the compact per-run step summary. */
function StepMarker({ step, failed }: { step: BuildStep; failed: boolean }) {
  if (failed) {
    return <CircleAlert className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />;
  }
  if (step.state === "complete") {
    return <Check className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden="true" />;
  }
  if (step.state === "running") {
    return <Spinner className="h-3 w-3 shrink-0" />;
  }
  return <span className="border-linestrong inline-block h-2 w-2 shrink-0 rounded-full border" aria-hidden="true" />;
}

/** One persisted build run row with counts, tokens, and step counters. */
function BuildRunRow({ run }: { run: BuildRun }) {
  const status = statusMeta(run.status);
  const tokens = totalTokens(run);
  const counts = [
    run.topics_count != null ? `Topics ${run.topics_count}` : null,
    run.notes_count != null ? `Notes ${run.notes_count}` : null,
    run.questions_count != null ? `Questions ${run.questions_count}` : null,
  ].filter((value): value is string => value !== null);

  const lastActiveIndex = run.steps.reduce(
    (last, step, index) => (step.state !== "pending" ? index : last),
    -1,
  );
  // Highlight the furthest-progressed step on failure; fall back to the first
  // step when the build failed before any progress was recorded.
  const failedStepIndex =
    run.status === "failed" ? (lastActiveIndex >= 0 ? lastActiveIndex : 0) : -1;

  return (
    <li className="px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`chip ${status.chip}`}>{status.label}</span>
        <span className="chip tint-neutral">{modeLabel(run.mode)}</span>
        <span
          className="text-muted ml-auto shrink-0 text-xs tabular-nums"
          title="Total tokens across tasks"
        >
          {formatTokens(tokens)} tokens
        </span>
      </div>

      <p className="text-muted mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
        <span>
          Model:{" "}
          <span className="text-ink2 font-mono font-medium break-all">{run.model ?? "—"}</span>
        </span>
        <span>
          Thinking:{" "}
          <span className="text-ink2 font-medium">{run.thinking_mode || "off"}</span>
        </span>
      </p>

      <p className="text-faint mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
        <span>
          Started{" "}
          <time dateTime={run.started_at} title={run.started_at}>
            {formatLocalDateTime(run.started_at)}
          </time>
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {run.finished_at ? (
            <>
              Finished{" "}
              <time dateTime={run.finished_at} title={run.finished_at}>
                {formatLocalDateTime(run.finished_at)}
              </time>
            </>
          ) : (
            "Not finished"
          )}
        </span>
      </p>

      {run.message ? (
        <p className="text-ink2 mt-1.5 text-xs leading-relaxed break-words">{run.message}</p>
      ) : null}

      {run.error ? <BuildRunError text={run.error} /> : null}

      {counts.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {counts.map((label) => (
            <span key={label} className="chip tint-neutral !px-2 !py-0.5 !text-xs">
              {label}
            </span>
          ))}
        </div>
      ) : null}

      {run.steps.length > 0 ? (
        <ol className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs" aria-label="Build steps">
          {run.steps.map((step, index) => {
            const failedStep = failedStepIndex === index;
            const tone = failedStep
              ? "text-roseink"
              : step.state === "complete"
                ? "text-greenink"
                : step.state === "running"
                  ? "text-accentink"
                  : "text-faint";
            const stateText = failedStep ? "failed" : step.state;
            return (
              <li
                key={`${step.key}-${index}`}
                className={`flex items-center gap-1 ${tone}`}
                title={`${step.label} — ${stateText}${step.message ? `: ${step.message}` : ""}`}
              >
                <StepMarker step={step} failed={failedStep} />
                <span>
                  {step.label}
                  {step.total > 0 || step.done > 0 ? (
                    <span className="ml-1 tabular-nums opacity-80">
                      {step.done}/{step.total}
                    </span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}

      {run.review && run.review.mode !== "off" ? (
        <BuildReviewReport report={run.review} />
      ) : null}
    </li>
  );
}

/**
 * Render the collapsible persisted build-history panel.
 *
 * Args:
 *   courseId: Course whose build runs are fetched.
 *   refreshKey: Optional value; changing it re-fetches history.
 *
 * Returns:
 *   A `panel` section with header Refresh, collapsible body, and run rows.
 */
export function BuildHistoryPanel({ courseId, refreshKey }: BuildHistoryPanelProps) {
  const [open, setOpen] = useState(true);
  // Store the course id beside the payload/error so switching courses never
  // flashes the previous course's history for a render before effects run.
  const [snapshot, setSnapshot] = useState<{
    courseId: string;
    payload: BuildHistoryPayload;
  } | null>(null);
  const [errorState, setErrorState] = useState<{
    courseId: string;
    message: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const bodyId = useId();

  // Fetch on mount/course/refreshKey change and on manual Refresh. The
  // cancelled flag ignores stale responses when props change mid-request.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErrorState(null);
    api
      .buildHistory(courseId)
      .then((payload) => {
        if (cancelled) return;
        setSnapshot({ courseId, payload });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setErrorState({ courseId, message: messageOf(err) });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, refreshKey, reloadNonce]);

  const data = snapshot && snapshot.courseId === courseId ? snapshot.payload : null;
  const error = errorState && errorState.courseId === courseId ? errorState.message : null;
  const runs = data?.runs ?? [];
  const total = data?.total ?? 0;

  return (
    <section className="panel overflow-hidden" aria-label="Build history">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-5">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={open}
          aria-controls={bodyId}
          title={open ? "Collapse build history" : "Expand build history"}
          onClick={() => setOpen((prev) => !prev)}
        >
          <History className="text-muted h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span className="text-ink text-sm font-semibold">Build history</span>
          {data ? (
            <span className="chip tint-neutral !py-0 text-xs tabular-nums">
              {total} run{total === 1 ? "" : "s"}
            </span>
          ) : null}
          {loading && data ? <Spinner className="text-muted h-3.5 w-3.5" /> : null}
          <ChevronDown
            className="text-muted ml-auto h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          className="btn-ghost shrink-0 !px-2.5 !py-1.5 text-xs"
          disabled={loading}
          title="Refresh build history"
          aria-label="Refresh build history"
          onClick={() => setReloadNonce((value) => value + 1)}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          Refresh
        </button>
      </div>

      <Collapse open={open}>
        <div id={bodyId} className="border-line border-t">
          {error ? (
            <div className="px-4 py-3 sm:px-5">
              <div
                role="alert"
                className="tint-rose flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
              >
                <span className="min-w-0 flex-1 break-words">{error}</span>
                <button
                  type="button"
                  className="btn-ghost shrink-0 !px-2 !py-1 text-xs"
                  disabled={loading}
                  onClick={() => setReloadNonce((value) => value + 1)}
                >
                  Try again
                </button>
              </div>
            </div>
          ) : null}

          {loading && !data ? (
            <p
              className="text-muted flex items-center gap-2 px-4 py-4 text-xs sm:px-5"
              role="status"
            >
              <Spinner className="h-4 w-4" /> Loading build history…
            </p>
          ) : null}

          {!loading && !error && data && runs.length === 0 ? (
            <div className="px-4 py-5 sm:px-5">
              <p className="text-ink text-sm font-medium">No builds recorded yet.</p>
              <p className="text-muted mt-1 text-xs leading-relaxed">
                Each build's status, steps, timestamps, and token usage will appear here after it
                runs.
              </p>
            </div>
          ) : null}

          {runs.length > 0 ? (
            <>
              <ul className="divide-line max-h-[24rem] divide-y overflow-y-auto">
                {runs.map((run) => (
                  <BuildRunRow key={run.id} run={run} />
                ))}
              </ul>
              {data && data.total > runs.length ? (
                <p className="text-faint border-line border-t px-4 py-2 text-xs sm:px-5">
                  Showing the latest {runs.length} of {data.total} runs.
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      </Collapse>
    </section>
  );
}
