/* Compact cross-source coverage panel: summary counts, a topic picker showing
 * only that topic's subtopics/supporting sources, optional detailed matrix for
 * the selected topic (windowed source columns, contained horizontal scroll),
 * and collapsed question-generation tools. Never renders the whole matrix
 * eagerly, keeping large 55-topic / 80-source courses responsive. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle, Check, Minus, RefreshCw, Settings, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import type { CoveragePayload, CoverageTopic } from "../../types";
import { CollapsibleSection, EmptyState, ErrorBanner, Skeleton, Spinner } from "../ui";

type ToastTone = "success" | "info" | "error";

export interface CoveragePanelProps {
  courseId: string;
  onToast?: (message: string, tone?: ToastTone) => void;
  onOpenSettings?: () => void;
  onChanged?: () => void;
}

const GAPFILL_COUNTS = [2, 3, 5] as const;
const EXTEND_COUNTS = [3, 5, 10] as const;
const MATRIX_SOURCE_WINDOW = 8;
const SINGLE_SOURCE_LIMIT = 12;
/* Keep per-subtopic missing-source chips bounded while retaining full details
 * in the overflow chip's accessible label and tooltip. */
const MISSING_SOURCE_PREVIEW = 2;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isActionableConfigError(message: string): boolean {
  return /(gateway|api[\s_-]?key|key\/model|no key|model|settings)/i.test(message);
}

function ActionableErrorCard({
  message,
  onOpenSettings,
}: {
  message: string;
  onOpenSettings?: () => void;
}) {
  return (
    <div role="alert" className="tint-amber flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-xs leading-relaxed">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="break-words">{message}</p>
        {onOpenSettings ? (
          <button type="button" className="btn-ghost !px-2.5 !py-1.5 text-xs" onClick={onOpenSettings}>
            <Settings className="h-3.5 w-3.5" aria-hidden="true" /> Open Settings
          </button>
        ) : (
          <Link to="/settings" className="btn-ghost !px-2.5 !py-1.5 text-xs">
            <Settings className="h-3.5 w-3.5" aria-hidden="true" /> Open Settings
          </Link>
        )}
      </div>
    </div>
  );
}

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/**
 * Render the compact coverage panel.
 *
 * Args:
 *   courseId: Course whose sources/subtopics are compared.
 *   onToast: Optional toast callback.
 *   onOpenSettings: Handler for Settings shortcut in errors.
 *   onChanged: Callback after a quiz mutation.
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
  const [selectedTopicId, setSelectedTopicId] = useState("");
  const [showMatrix, setShowMatrix] = useState(false);
  const [sourceWindow, setSourceWindow] = useState(0);
  const [showAllSingle, setShowAllSingle] = useState(false);

  const [gapCount, setGapCount] = useState(2);
  const [gapBusy, setGapBusy] = useState(false);
  const [gapError, setGapError] = useState<string | null>(null);
  const [focus, setFocus] = useState("");
  const [extendCount, setExtendCount] = useState(3);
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

  // Track the last auto-filled generate focus so a topic/course change can
  // replace it without clobbering a custom learner-typed focus.
  const autoFocusTitleRef = useRef("");
  const focusTopicIdRef = useRef("");

  useEffect(() => {
    setSelectedTopicId("");
    setShowMatrix(false);
    setSourceWindow(0);
    setShowAllSingle(false);
    setFocus("");
    autoFocusTitleRef.current = "";
    focusTopicIdRef.current = "";
    setGapError(null);
    setExtendError(null);
  }, [courseId]);

  useEffect(() => {
    if (!payload || payload.topics.length === 0) return;
    // Ignore the previous course's payload during the transition render so its
    // topic cannot refill the generate focus before the new payload lands.
    if (payload.course_id && payload.course_id !== courseId) return;
    let topic = payload.topics.find((candidate) => candidate.id === selectedTopicId);
    if (!topic) {
      topic = payload.topics[0];
      setSelectedTopicId(topic.id);
      // Collapse the single-source list when the resolved topic changes.
      setShowAllSingle(false);
    }
    const topicChanged = focusTopicIdRef.current !== topic.id;
    focusTopicIdRef.current = topic.id;
    if (!topicChanged) return;
    const previousAutoTitle = autoFocusTitleRef.current;
    setFocus((prev) => {
      const trimmed = prev.trim();
      // Follow the selected topic when focus is empty or still the previous
      // topic's auto-filled title; preserve a custom focus value.
      if (!trimmed || (previousAutoTitle !== "" && trimmed === previousAutoTitle)) {
        return topic.title;
      }
      return prev;
    });
    autoFocusTitleRef.current = topic.title;
  }, [courseId, payload, selectedTopicId]);

  const totalGaps = useMemo(() => {
    if (!payload) return 0;
    return payload.sources.reduce(
      (sum, source) => sum + (payload.gaps_by_source[source.id]?.length ?? 0),
      0,
    );
  }, [payload]);

  const hasCoverage = payload !== null && payload.topics.length > 0 && payload.sources.length > 0;
  const selectedTopic: CoverageTopic | null =
    payload?.topics.find((topic) => topic.id === selectedTopicId) ?? payload?.topics[0] ?? null;
  const sourceTitles = useMemo(
    () => new Map((payload?.sources ?? []).map((source) => [source.id, source.title])),
    [payload],
  );
  const singleSource = useMemo(
    () =>
      (payload?.single_source_subtopics ?? []).filter(
        (item) => !selectedTopic || item.topic_id === selectedTopic.id,
      ),
    [payload, selectedTopic],
  );

  async function handleGapfill() {
    if (gapBusy || totalGaps === 0) return;
    setGapBusy(true);
    setGapError(null);
    try {
      const result = await api.gapfillQuiz(courseId, gapCount);
      onToast?.(`Added ${result.added} gap-fill questions`, result.added > 0 ? "success" : "info");
      onChanged?.();
    } catch (err) {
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
    } catch (err) {
      setExtendError(errorMessage(err));
    } finally {
      setExtendBusy(false);
    }
  }

  const sources = payload?.sources ?? [];
  const sourceStart = sourceWindow * MATRIX_SOURCE_WINDOW;
  const windowSources = sources.slice(sourceStart, sourceStart + MATRIX_SOURCE_WINDOW);
  const maxSourceWindow = Math.max(0, Math.ceil(sources.length / MATRIX_SOURCE_WINDOW) - 1);

  return (
    <section className="panel space-y-4 p-4 sm:p-5" aria-labelledby="coverage-panel-title">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="coverage-panel-title" className="text-ink text-base font-semibold">
          Coverage
        </h3>
        <button
          type="button"
          className="btn-quiet text-xs"
          onClick={() => setReloadTick((tick) => tick + 1)}
          disabled={loading}
          title="Refresh coverage"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} strokeWidth={1.75} aria-hidden="true" />
          Refresh
        </button>
      </header>

      {loading && !payload ? (
        <div className="flex gap-2" aria-hidden="true">
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-6 w-32" />
        </div>
      ) : null}
      {!payload && !loading && error ? (
        <div className="space-y-2">
          <ErrorBanner message={error} />
          <button type="button" className="btn-quiet text-xs" onClick={() => setReloadTick((tick) => tick + 1)}>
            Retry
          </button>
        </div>
      ) : null}
      {payload && error ? <ErrorBanner message={error} /> : null}

      {payload && !hasCoverage ? (
        <EmptyState
          title={payload.topics.length === 0 ? "No topics to map yet" : "No sources to compare"}
          hint="Add at least one source and build the course to compare coverage."
        />
      ) : null}

      {payload && hasCoverage && selectedTopic ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="chip tint-neutral">{plural(payload.topics.length, "topic")}</span>
            <span className="chip tint-neutral">{plural(payload.sources.length, "source")}</span>
            <span className={`chip ${totalGaps > 0 ? "tint-amber" : "tint-green"}`}>
              {totalGaps > 0 ? plural(totalGaps, "gap") : "No gaps"}
            </span>
            {payload.single_source_subtopics.length > 0 ? (
              <span className="chip tint-neutral">
                {plural(payload.single_source_subtopics.length, "single-source idea")}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="coverage-topic" className="text-muted text-xs font-medium">
              Topic
            </label>
            <select
              id="coverage-topic"
              className="input !w-auto max-w-full !py-1.5 text-sm"
              value={selectedTopic.id}
              onChange={(event) => {
                setSelectedTopicId(event.target.value);
                setSourceWindow(0);
                setShowAllSingle(false);
              }}
            >
              {payload.topics.map((topic) => (
                <option key={topic.id} value={topic.id}>
                  {topic.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-ghost !py-1.5 text-xs"
              aria-expanded={showMatrix}
              onClick={() => setShowMatrix((value) => !value)}
            >
              {showMatrix ? "Hide detailed matrix" : "Detailed matrix"}
            </button>
          </div>

          <div className="space-y-2">
            {selectedTopic.subtopics.length === 0 ? (
              <p className="text-muted text-xs">No subtopics recorded for this topic.</p>
            ) : (
              <ul className="space-y-1.5">
                {selectedTopic.subtopics.map((subtopic, index) => {
                  const missingTitles = subtopic.missing.map(
                    (sourceId) => sourceTitles.get(sourceId) ?? sourceId,
                  );
                  const previewMissing = missingTitles.slice(0, MISSING_SOURCE_PREVIEW);
                  const remainingMissing = missingTitles.length - previewMissing.length;
                  return (
                    <li
                      key={`${selectedTopic.id}-${index}`}
                      className="border-line bg-surface2/40 rounded-lg border px-3 py-2 text-xs"
                    >
                      <p className="text-ink2 font-medium break-words">{subtopic.text}</p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {subtopic.covered_by.map((sourceId) => (
                          <span key={sourceId} className="chip tint-neutral !px-1.5 !py-0 !text-xs">
                            {sourceTitles.get(sourceId) ?? sourceId}
                          </span>
                        ))}
                        {previewMissing.map((title, missingIndex) => (
                          <span
                            key={`${subtopic.missing[missingIndex]}-${missingIndex}`}
                            className="chip tint-neutral !px-1.5 !py-0 !text-xs"
                          >
                            missing: {title}
                          </span>
                        ))}
                        {remainingMissing > 0 ? (
                          <span
                            className="chip tint-neutral !px-1.5 !py-0 !text-xs"
                            title={`Missing from ${missingTitles.length} sources: ${missingTitles.join(", ")}`}
                            aria-label={`${missingTitles.length} missing sources: ${missingTitles.join(", ")}`}
                          >
                            +{remainingMissing} more · {missingTitles.length} missing
                          </span>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {showMatrix ? (
            <div className="space-y-2">
              <div className="border-line max-w-full overflow-x-auto rounded-lg border">
                <table className="w-max min-w-full border-collapse text-left text-xs">
                  <caption className="sr-only">
                    Coverage matrix for {selectedTopic.title}
                  </caption>
                  <thead className="bg-surface2">
                    <tr>
                      <th scope="col" className="text-muted border-line sticky left-0 z-10 min-w-[14rem] border-b bg-surface px-3 py-2 font-semibold">
                        Subtopic
                      </th>
                      {windowSources.map((source) => (
                        <th key={source.id} scope="col" className="text-muted border-line min-w-[7rem] max-w-[10rem] border-b px-2 py-2 text-center font-semibold">
                          <span className="block truncate" title={source.title}>
                            {source.title}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedTopic.subtopics.map((subtopic, index) => (
                      <tr key={index} className="border-line border-t">
                        <th scope="row" className="text-ink2 border-line sticky left-0 z-[1] bg-surface px-3 py-2 text-left font-normal">
                          {subtopic.text}
                        </th>
                        {windowSources.map((source) => {
                          const covered = subtopic.covered_by.includes(source.id);
                          return (
                            <td key={source.id} className={`border-line border-l px-2 py-2 text-center ${covered ? "" : "bg-rosebg/50"}`}>
                              {covered ? (
                                <Check className="text-greenink mx-auto h-4 w-4" strokeWidth={2} aria-label="Covered" />
                              ) : (
                                <Minus className="text-faint mx-auto h-4 w-4" strokeWidth={1.75} aria-label="Missing" />
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {maxSourceWindow > 0 ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <button type="button" className="btn-quiet text-xs" disabled={sourceWindow === 0} onClick={() => setSourceWindow((value) => Math.max(0, value - 1))}>
                    Previous sources
                  </button>
                  <span className="text-muted tabular-nums">
                    Sources {sourceStart + 1}–{Math.min(sourceStart + MATRIX_SOURCE_WINDOW, sources.length)} of {sources.length}
                  </span>
                  <button type="button" className="btn-quiet text-xs" disabled={sourceWindow >= maxSourceWindow} onClick={() => setSourceWindow((value) => Math.min(maxSourceWindow, value + 1))}>
                    Next sources
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {singleSource.length > 0 ? (
            <div>
              <h4 className="text-ink text-sm font-semibold">Covered by only one source</h4>
              <ul className="mt-1.5 space-y-1">
                {(showAllSingle ? singleSource : singleSource.slice(0, SINGLE_SOURCE_LIMIT)).map(
                  (item, index) => (
                    <li key={`${item.topic_id}-${item.source_id}-${index}`} className="text-ink2 flex flex-wrap gap-x-2 text-xs">
                      <span className="min-w-0 flex-1 break-words">{item.subtopic}</span>
                      <span className="text-muted shrink-0">{item.source_title}</span>
                    </li>
                  ),
                )}
              </ul>
              {singleSource.length > SINGLE_SOURCE_LIMIT ? (
                <button type="button" className="btn-quiet mt-1 text-xs" onClick={() => setShowAllSingle((value) => !value)}>
                  {showAllSingle ? "Show fewer" : `Show ${singleSource.length - SINGLE_SOURCE_LIMIT} more`}
                </button>
              ) : null}
            </div>
          ) : null}

          <CollapsibleSection title="Generate questions">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="border-line rounded-lg border p-3">
                <h4 className="text-ink text-sm font-semibold">Fill coverage gaps</h4>
                {gapError ? (
                  <div className="mt-2">
                    {isActionableConfigError(gapError) ? (
                      <ActionableErrorCard message={gapError} onOpenSettings={onOpenSettings} />
                    ) : (
                      <ErrorBanner message={gapError} />
                    )}
                  </div>
                ) : null}
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <select
                    aria-label="Questions per gap"
                    className="input !w-auto !py-1.5 text-xs"
                    value={gapCount}
                    onChange={(event) => setGapCount(Number(event.target.value))}
                    disabled={gapBusy}
                  >
                    {GAPFILL_COUNTS.map((count) => (
                      <option key={count} value={count}>
                        {count} per gap
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-primary !py-1.5 text-xs"
                    onClick={() => void handleGapfill()}
                    disabled={gapBusy || totalGaps === 0}
                  >
                    {gapBusy ? <Spinner className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
                    {gapBusy ? "Adding…" : "Fill gaps"}
                  </button>
                </div>
              </div>
              <form className="border-line rounded-lg border p-3" onSubmit={(event) => void handleExtend(event)}>
                <h4 className="text-ink text-sm font-semibold">Generate more questions</h4>
                {extendError ? (
                  <div className="mt-2">
                    {isActionableConfigError(extendError) ? (
                      <ActionableErrorCard message={extendError} onOpenSettings={onOpenSettings} />
                    ) : (
                      <ErrorBanner message={extendError} />
                    )}
                  </div>
                ) : null}
                <div className="mt-2 space-y-2">
                  <input
                    className="input !py-1.5 text-sm"
                    aria-label="Topic or focus"
                    value={focus}
                    onChange={(event) => setFocus(event.target.value)}
                    placeholder="Topic or focus"
                    disabled={extendBusy}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Question count"
                      className="input !w-auto !py-1.5 text-xs"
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
                    <button type="submit" className="btn-primary !py-1.5 text-xs" disabled={extendBusy || !focus.trim()}>
                      {extendBusy ? <Spinner className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
                      {extendBusy ? "Generating…" : "Generate"}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </CollapsibleSection>
        </>
      ) : null}
    </section>
  );
}

export default CoveragePanel;
