/* Cross-source coverage matrix and quiz-focused actions (P4-04).
 *
 * Shows which subtopics each source covers, lists ideas covered by only one
 * source, and exposes the existing quiz extension/gap-fill endpoints directly
 * from the SPA. All network calls stay in `api`; presentation state is local.
 */

import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle, Check, Minus, RefreshCw, Settings, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import type { CoveragePayload } from "../../types";
import { EmptyState, ErrorBanner, Skeleton, Spinner } from "../ui";

type ToastTone = "success" | "info" | "error";

/** Props for {@link CoveragePanel}. */
export interface CoveragePanelProps {
  /** Owning course id. */
  courseId: string;
  /** Optional transient feedback sink supplied by the host page. */
  onToast?: (message: string, tone?: ToastTone) => void;
  /** Optional host callback to open Settings; falls back to `/settings` link. */
  onOpenSettings?: () => void;
  /** Called after a successful quiz mutation so the host can refresh counts. */
  onChanged?: () => void;
}

const GAPFILL_COUNTS = [2, 3, 5] as const;
const EXTEND_COUNTS = [3, 5, 10] as const;

/** Normalize unknown thrown values into a readable message. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Heuristic for actionable configuration failures (missing key/model or a
 * gateway error). Matches backend ConfigError wording and model failures.
 */
function isActionableConfigError(message: string): boolean {
  return /(gateway|api[\s_-]?key|key\/model|no key|model|settings)/i.test(message);
}

/** Inline error card with a direct path to Settings. */
function ActionableErrorCard({
  message,
  onOpenSettings,
}: {
  message: string;
  onOpenSettings?: () => void;
}) {
  const content = (
    <>
      <Settings className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
      Open Settings
    </>
  );
  return (
    <div
      role="alert"
      className="tint-amber flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-xs leading-relaxed"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="break-words">{message}</p>
        {onOpenSettings ? (
          <button
            type="button"
            className="btn-ghost !px-2.5 !py-1.5 text-xs"
            onClick={onOpenSettings}
          >
            {content}
          </button>
        ) : (
          <Link to="/settings" className="btn-ghost !px-2.5 !py-1.5 text-xs">
            {content}
          </Link>
        )}
      </div>
    </div>
  );
}

/** Pluralize a simple count label without pulling in an i18n dependency. */
function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/**
 * Coverage matrix panel with gap-fill and question-extension actions.
 *
 * Args:
 *   courseId: Course whose sources/subtopics are compared.
 *   onToast: Optional toast callback for success feedback.
 *   onOpenSettings: Optional handler for the Settings shortcut in errors.
 *   onChanged: Optional callback fired after a successful quiz mutation.
 *
 * Returns:
 *   A self-contained coverage section with loading, error, and empty states.
 */
export function CoveragePanel({
  courseId,
  onToast,
  onOpenSettings,
  onChanged,
}: CoveragePanelProps) {
  const [payload, setPayload] = useState<CoveragePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [gapCount, setGapCount] = useState<number>(2);
  const [gapBusy, setGapBusy] = useState(false);
  const [gapError, setGapError] = useState<string | null>(null);

  const [focus, setFocus] = useState("");
  const [extendCount, setExtendCount] = useState<number>(3);
  const [extendBusy, setExtendBusy] = useState(false);
  const [extendError, setExtendError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getCoverage(courseId)
      .then((data) => {
        if (!cancelled) setPayload(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, reloadTick]);

  // Clearing the focus input on course switches avoids carrying text across
  // courses; the payload effect below seeds the first topic's title.
  useEffect(() => {
    setFocus("");
    setGapError(null);
    setExtendError(null);
  }, [courseId]);

  useEffect(() => {
    if (!payload) return;
    const firstTitle = payload.topics[0]?.title ?? "";
    if (!firstTitle) return;
    setFocus((prev) => (prev.trim() ? prev : firstTitle));
  }, [payload]);

  const hasMatrix =
    payload !== null && payload.topics.length > 0 && payload.sources.length > 0;

  const totalGaps = useMemo(() => {
    if (!payload) return 0;
    return payload.sources.reduce(
      (sum, source) => sum + (payload.gaps_by_source[source.id]?.length ?? 0),
      0,
    );
  }, [payload]);

  async function handleGapfill() {
    if (gapBusy || totalGaps === 0) return;
    setGapBusy(true);
    setGapError(null);
    try {
      const result = await api.gapfillQuiz(courseId, gapCount);
      onToast?.(`Added ${result.added} gap-fill questions`, result.added > 0 ? "success" : "info");
      onChanged?.();
    } catch (err: unknown) {
      setGapError(errorMessage(err));
    } finally {
      setGapBusy(false);
    }
  }

  async function handleExtend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = focus.trim();
    if (!trimmed || extendBusy) return;
    setExtendBusy(true);
    setExtendError(null);
    try {
      const result = await api.extendQuiz(courseId, trimmed, extendCount);
      onToast?.(`Added ${result.added} questions`, result.added > 0 ? "success" : "info");
      onChanged?.();
    } catch (err: unknown) {
      setExtendError(errorMessage(err));
    } finally {
      setExtendBusy(false);
    }
  }

  return (
    <section className="panel space-y-5 p-4 sm:p-5" aria-labelledby="coverage-panel-title">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow">Coverage</p>
          <h3 id="coverage-panel-title" className="text-ink mt-0.5 text-base font-semibold">
            Cross-source coverage
          </h3>
          <p className="text-muted mt-1 max-w-prose text-xs leading-relaxed">
            See which subtopics each source covers, spot ideas supported by only one source,
            and generate targeted questions to fill gaps.
          </p>
        </div>
        <button
          type="button"
          className="btn-quiet shrink-0 text-xs"
          onClick={() => setReloadTick((tick) => tick + 1)}
          disabled={loading}
          title="Refresh coverage"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          Refresh
        </button>
      </header>

      {loading && !payload ? (
        <div className="space-y-3" aria-hidden="true">
          <div className="flex gap-2">
            <Skeleton className="h-6 w-24" />
            <Skeleton className="h-6 w-20" />
            <Skeleton className="h-6 w-28" />
          </div>
          <Skeleton className="h-44 w-full" />
        </div>
      ) : null}

      {!payload && !loading && error ? (
        <div className="space-y-2">
          <ErrorBanner message={error} />
          <button
            type="button"
            className="btn-quiet text-xs"
            onClick={() => setReloadTick((tick) => tick + 1)}
          >
            Retry
          </button>
        </div>
      ) : null}

      {payload && error ? (
        <div className="space-y-2">
          <ErrorBanner message={error} />
          <button
            type="button"
            className="btn-quiet text-xs"
            onClick={() => setReloadTick((tick) => tick + 1)}
          >
            Retry refresh
          </button>
        </div>
      ) : null}

      {payload && !hasMatrix ? (
        <EmptyState
          title={payload.topics.length === 0 ? "No topics to map yet" : "No sources to compare"}
          hint={
            payload.topics.length === 0
              ? "Build the course from at least one source to see which subtopics each source covers."
              : "Add at least one source, then build the course to compare coverage across sources."
          }
        />
      ) : null}

      {payload && hasMatrix ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="chip tint-neutral">{plural(payload.topics.length, "topic")}</span>
            <span className="chip tint-neutral">{plural(payload.sources.length, "source")}</span>
            <span className={`chip ${totalGaps > 0 ? "tint-amber" : "tint-green"}`}>
              {totalGaps > 0 ? plural(totalGaps, "gap") : "No coverage gaps"}
            </span>
            {payload.single_source_subtopics.length > 0 ? (
              <span className="chip tint-violet">
                {plural(payload.single_source_subtopics.length, "single-source idea")}
              </span>
            ) : null}
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {payload.sources.map((source) => {
              const sourceGaps = payload.gaps_by_source[source.id] ?? [];
              return (
                <div
                  key={source.id}
                  className={`rounded-lg border px-3 py-2 ${sourceGaps.length > 0 ? "tint-amber" : "tint-green"}`}
                >
                  <p className="truncate text-xs font-medium" title={source.title}>
                    {source.title}
                  </p>
                  <p className="mt-0.5 text-[11px]">
                    {sourceGaps.length > 0 ? plural(sourceGaps.length, "gap") : "Fully covered"}
                  </p>
                </div>
              );
            })}
          </div>

          <div className="border-line overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[36rem] border-collapse text-left text-xs">
              <caption className="sr-only">
                Coverage matrix: subtopics (rows) by source (columns)
              </caption>
              <thead className="bg-surface2">
                <tr>
                  <th
                    scope="col"
                    className="text-muted border-line bg-surface2 sticky left-0 z-10 min-w-[12rem] border-b px-3 py-2 text-[11px] font-semibold tracking-wide uppercase"
                  >
                    Subtopic
                  </th>
                  {payload.sources.map((source) => (
                    <th
                      key={source.id}
                      scope="col"
                      className="text-muted border-line border-b px-3 py-2 text-center text-[11px] font-semibold"
                    >
                      <span
                        className="mx-auto block max-w-[9rem] truncate"
                        title={source.title}
                      >
                        {source.title}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              {payload.topics.map((topic) => (
                <tbody key={topic.id} className="border-line border-t first:border-t-0">
                  <tr>
                    <th
                      colSpan={payload.sources.length + 1}
                      scope="colgroup"
                      className="text-ink border-line bg-surface2 sticky left-0 border-b px-3 py-2 text-left text-xs font-semibold"
                    >
                      {topic.title}
                    </th>
                  </tr>
                  {topic.subtopics.map((subtopic, index) => {
                    const singleSource = subtopic.covered_by.length === 1;
                    return (
                      <tr key={`${topic.id}-${index}`}>
                        <th
                          scope="row"
                          className={`border-line sticky left-0 z-[1] max-w-[22rem] border-t px-3 py-2 text-left text-xs font-normal ${
                            singleSource ? "bg-amberbg text-ink" : "bg-surface text-ink2"
                          }`}
                        >
                          <span className="flex items-start gap-1.5">
                            {singleSource ? (
                              <span className="chip tint-amber shrink-0 !px-1.5 !py-0 text-[10px]">
                                1 source
                              </span>
                            ) : null}
                            <span className="min-w-0 break-words">{subtopic.text}</span>
                          </span>
                        </th>
                        {payload.sources.map((source) => {
                          const covered = subtopic.covered_by.includes(source.id);
                          return (
                            <td
                              key={source.id}
                              className={`border-line border-t px-3 py-2 text-center ${
                                covered ? "" : "bg-rosebg"
                              }`}
                            >
                              <span className="inline-flex items-center justify-center">
                                {covered ? (
                                  <Check
                                    className="text-greenink h-4 w-4"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Minus
                                    className="text-faint h-4 w-4"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                  />
                                )}
                                <span className="sr-only">
                                  {covered ? "Covered" : "Missing"}
                                </span>
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          </div>

          {payload.single_source_subtopics.length > 0 ? (
            <div>
              <h4 className="text-ink text-sm font-semibold">Covered by only one source</h4>
              <p className="text-muted mt-0.5 text-xs leading-relaxed">
                These ideas appear in a single source only. Verify them elsewhere or generate
                targeted questions to check your understanding.
              </p>
              <ul className="mt-2 space-y-1.5">
                {payload.single_source_subtopics.map((item, index) => (
                  <li
                    key={`${item.topic_id}-${item.source_id}-${index}`}
                    className="border-line bg-surface2 flex flex-wrap items-start gap-2 rounded-lg border px-3 py-2 text-xs"
                  >
                    <span className="chip tint-violet shrink-0">Only 1 source</span>
                    <span className="text-ink2 min-w-0 flex-1 break-words">{item.subtopic}</span>
                    <span className="text-muted shrink-0 text-[11px]">
                      {item.topic_title} · {item.source_title}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            <div className="border-line bg-surface2/40 rounded-xl border p-4">
              <h4 className="text-ink text-sm font-semibold">Fill coverage gaps</h4>
              <p className="text-muted mt-0.5 text-xs leading-relaxed">
                Generate practice questions for subtopics that are missing from at least one
                source.
              </p>
              {gapError ? (
                <div className="mt-3">
                  {isActionableConfigError(gapError) ? (
                    <ActionableErrorCard message={gapError} onOpenSettings={onOpenSettings} />
                  ) : (
                    <ErrorBanner message={gapError} />
                  )}
                </div>
              ) : null}
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <div>
                  <label
                    htmlFor="coverage-gapfill-count"
                    className="text-muted block text-[11px] font-medium"
                  >
                    Questions per gap
                  </label>
                  <select
                    id="coverage-gapfill-count"
                    className="input mt-1 !w-auto !py-1.5 text-xs"
                    value={gapCount}
                    onChange={(event) => setGapCount(Number(event.target.value))}
                    disabled={gapBusy}
                  >
                    {GAPFILL_COUNTS.map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  className="btn-primary !py-2 text-xs"
                  onClick={() => void handleGapfill()}
                  disabled={gapBusy || totalGaps === 0}
                  title={totalGaps === 0 ? "No coverage gaps to fill" : "Generate gap-fill questions"}
                >
                  {gapBusy ? (
                    <Spinner className="h-4 w-4" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  )}
                  {gapBusy ? "Adding…" : "Fill coverage gaps"}
                </button>
              </div>
              <p className="text-faint mt-2 text-xs leading-relaxed">
                {totalGaps === 0
                  ? "No coverage gaps found — every source covers all subtopics."
                  : "Runs the gap-fill generator against each source's uncovered subtopics."}
              </p>
            </div>

            <form
              className="border-line bg-surface2/40 rounded-xl border p-4"
              onSubmit={(event) => void handleExtend(event)}
            >
              <h4 className="text-ink text-sm font-semibold">Generate more questions</h4>
              <p className="text-muted mt-0.5 text-xs leading-relaxed">
                Add extension questions focused on a topic or your own study focus.
              </p>
              {extendError ? (
                <div className="mt-3">
                  {isActionableConfigError(extendError) ? (
                    <ActionableErrorCard message={extendError} onOpenSettings={onOpenSettings} />
                  ) : (
                    <ErrorBanner message={extendError} />
                  )}
                </div>
              ) : null}
              <div className="mt-3">
                <label
                  htmlFor="coverage-extend-focus"
                  className="text-muted block text-[11px] font-medium"
                >
                  Topic or focus
                </label>
                <input
                  id="coverage-extend-focus"
                  className="input mt-1 text-sm"
                  value={focus}
                  onChange={(event) => setFocus(event.target.value)}
                  placeholder="e.g. Binary search complexity"
                  disabled={extendBusy}
                />
              </div>
              <div className="mt-2 flex flex-wrap items-end gap-2">
                <div>
                  <label
                    htmlFor="coverage-extend-count"
                    className="text-muted block text-[11px] font-medium"
                  >
                    Count
                  </label>
                  <select
                    id="coverage-extend-count"
                    className="input mt-1 !w-auto !py-1.5 text-xs"
                    value={extendCount}
                    onChange={(event) => setExtendCount(Number(event.target.value))}
                    disabled={extendBusy}
                  >
                    {EXTEND_COUNTS.map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  className="btn-primary !py-2 text-xs"
                  disabled={extendBusy || !focus.trim()}
                >
                  {extendBusy ? (
                    <Spinner className="h-4 w-4" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  )}
                  {extendBusy ? "Generating…" : "Generate more questions"}
                </button>
              </div>
              {!focus.trim() ? (
                <p className="text-faint mt-2 text-xs">Enter a topic or focus to generate questions.</p>
              ) : null}
            </form>
          </div>
        </>
      ) : null}
    </section>
  );
}

export default CoveragePanel;
