/* Compact cross-source coverage panel.
 *
 * Responsibilities:
 * - Render the cheap course coverage summary (topic/subtopic/supported/
 *   unsupported counts), an unsupported-topic review filter, and per-topic rows
 *   with source/question/uncited counts.
 * - Show one selected topic's plain-language coverage summary.
 * - Lazily fetch and render the advanced detailed subtopic-by-source matrix via
 *   api.getCoverageTopic only while the "Detailed matrix" toggle is open
 *   (windowed source columns inside a contained horizontal scroll).
 * - Keep existing extension/gap-fill question generators collapsed so no huge
 *   gap count or eager matrix dominates the panel.
 *
 * Boundaries:
 * - Presentation only; summary/detail assembly and persistence live in the
 *   backend coverage read models and API client. */

import { Select } from "../Select";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle, Check, Minus, RefreshCw, Settings, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import type {
  CoveragePayload,
  CoverageSource,
  CoverageTopicDetail,
  CoverageTopicSummary,
} from "../../types";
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

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isActionableConfigError(message: string): boolean {
  return /(gateway|api[\s_-]?key|key\/model|no key|model|settings)/i.test(message);
}

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

function rowMeta(topic: CoverageTopicSummary): string {
  return [
    plural(topic.source_count, "source"),
    plural(topic.question_count, "practice question"),
    plural(topic.uncited_count, "uncited subtopic"),
  ].join(" · ");
}

function ActionableErrorCard({
  message,
  onOpenSettings,
}: {
  message: string;
  onOpenSettings?: () => void;
}) {
  return (
    <div
      role="alert"
      className="tint-amber flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-xs leading-relaxed"
    >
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

/**
 * Render the compact course coverage panel.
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
  const [showUnsupported, setShowUnsupported] = useState(false);
  const [showMatrix, setShowMatrix] = useState(false);
  const [sourceWindow, setSourceWindow] = useState(0);

  // Detailed matrix state is fetched only for the selected topic while open.
  const [detail, setDetail] = useState<CoverageTopicDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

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
    setShowUnsupported(false);
    setShowMatrix(false);
    setSourceWindow(0);
    setDetail(null);
    setDetailError(null);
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
      // Fall back to the first topic without forcing a state write, so an
      // immediate user selection is never overwritten by the initial effect.
      topic = payload.topics[0];
    }
    const topicChanged = focusTopicIdRef.current !== topic.id;
    focusTopicIdRef.current = topic.id;
    if (!topicChanged) return;
    const previousAutoTitle = autoFocusTitleRef.current;
    setFocus((prev) => {
      const trimmed = prev.trim();
      if (!trimmed || (previousAutoTitle !== "" && trimmed === previousAutoTitle)) {
        return topic.title;
      }
      return prev;
    });
    autoFocusTitleRef.current = topic.title;
  }, [courseId, payload, selectedTopicId]);

  const selectedTopic: CoverageTopicSummary | null =
    payload?.topics.find((topic) => topic.id === selectedTopicId) ?? payload?.topics[0] ?? null;
  const selectedTopicKey = selectedTopic?.id ?? "";

  // Fetch the detailed matrix only while it is requested for the active topic.
  useEffect(() => {
    if (!showMatrix || !selectedTopicKey) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    let cancelled = false;
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    api
      .getCoverageTopic(courseId, selectedTopicKey)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setDetailError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, selectedTopicKey, showMatrix]);

  const hasCoverage = payload !== null && payload.topics.length > 0;
  const visibleTopics = useMemo(() => {
    const topics = payload?.topics ?? [];
    return showUnsupported ? topics.filter((topic) => topic.uncited_count > 0) : topics;
  }, [payload, showUnsupported]);

  async function handleGapfill() {
    if (gapBusy) return;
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

  const detailForSelected =
    detail && selectedTopic && detail.topic.id === selectedTopic.id ? detail : null;
  const detailSources: CoverageSource[] = detailForSelected?.sources ?? [];
  const sourceStart = sourceWindow * MATRIX_SOURCE_WINDOW;
  const windowSources = detailSources.slice(sourceStart, sourceStart + MATRIX_SOURCE_WINDOW);
  const maxSourceWindow = Math.max(0, Math.ceil(detailSources.length / MATRIX_SOURCE_WINDOW) - 1);

  return (
    <section className="panel space-y-4 p-4 sm:p-5" aria-labelledby="coverage-panel-title">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="coverage-panel-title" className="text-ink text-base font-semibold">
          Course coverage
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
          title="No topics to map yet"
          hint="Add sources and build the course to see coverage."
        />
      ) : null}

      {payload && hasCoverage && selectedTopic ? (
        <>
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <p className="border-line bg-surface2/40 rounded-lg border px-3 py-2 text-ink2 font-medium">
              {plural(payload.topic_count, "topic")}
            </p>
            <p className="border-line bg-surface2/40 rounded-lg border px-3 py-2 text-ink2 font-medium">
              {plural(payload.subtopic_count, "subtopic")}
            </p>
            <p className="border-line bg-surface2/40 rounded-lg border px-3 py-2 text-ink2 font-medium">
              {`${payload.supported_subtopic_count} supported by source material`}
            </p>
            <p className="border-line bg-surface2/40 rounded-lg border px-3 py-2 text-ink2 font-medium">
              {`${payload.unsupported_subtopic_count} without supporting references`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-ghost !py-1.5 text-xs"
              aria-pressed={showUnsupported}
              onClick={() => setShowUnsupported((value) => !value)}
            >
              {showUnsupported ? "Show all topics" : "Review unsupported topics"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="coverage-topic" className="text-muted text-xs font-medium">
              Topic
            </label>
            <Select
              id="coverage-topic"
              className="input !w-auto max-w-full !py-1.5 text-sm"
              value={selectedTopic.id}
              onChange={(event) => {
                setSelectedTopicId(event.target.value);
                setSourceWindow(0);
              }}
            >
              {payload.topics.map((topic) => (
                <option key={topic.id} value={topic.id}>
                  {topic.title}
                </option>
              ))}
            </Select>
          </div>

          <ul className="border-line max-h-64 space-y-1 overflow-y-auto rounded-lg border p-1.5" aria-label="Coverage topics">
            {visibleTopics.length === 0 ? (
              <li className="text-muted px-2 py-3 text-xs">All topics have supporting references.</li>
            ) : (
              visibleTopics.map((topic) => {
                const active = topic.id === selectedTopic.id;
                return (
                  <li key={topic.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTopicId(topic.id);
                        setSourceWindow(0);
                      }}
                      aria-current={active ? "true" : undefined}
                      className={`flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition ${
                        active ? "bg-accentsoft" : "hover:bg-hover"
                      }`}
                    >
                      <span className={`text-xs font-semibold ${active ? "text-accentink" : "text-ink"}`}>
                        {topic.title}
                      </span>
                      <span className="text-muted text-[11px]">{rowMeta(topic)}</span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          <div className="border-line space-y-2 border-t pt-3">
            <h4 className="text-ink text-sm font-semibold">{selectedTopic.title}</h4>
            <p className="text-ink2 text-xs">
              {`Supported by ${plural(selectedTopic.source_count, "source")} · ${plural(
                selectedTopic.question_count,
                "practice question",
              )} · ${plural(selectedTopic.uncited_count, "subtopic")} without direct citations`}
            </p>
            <button
              type="button"
              className="btn-ghost !py-1.5 text-xs"
              aria-expanded={showMatrix}
              onClick={() => setShowMatrix((value) => !value)}
            >
              {showMatrix ? "Hide detailed matrix" : "Detailed matrix"}
            </button>

            {showMatrix ? (
              <div className="space-y-2">
                {detailLoading ? (
                  <p className="text-muted flex items-center gap-2 text-xs" role="status">
                    <Spinner className="h-3.5 w-3.5" /> Loading coverage details…
                  </p>
                ) : null}
                {detailError ? <ErrorBanner message={detailError} /> : null}
                {detailForSelected ? (
                  <>
                    <div className="border-line max-w-full overflow-x-auto rounded-lg border">
                      <table className="w-max min-w-full border-collapse text-left text-xs">
                        <caption className="sr-only">
                          Coverage matrix for {selectedTopic.title}
                        </caption>
                        <thead className="bg-surface2">
                          <tr>
                            <th
                              scope="col"
                              className="text-muted border-line sticky left-0 z-10 min-w-[14rem] border-b bg-surface px-3 py-2 font-semibold"
                            >
                              Subtopic
                            </th>
                            {windowSources.map((source) => (
                              <th
                                key={source.id}
                                scope="col"
                                className="text-muted border-line min-w-[7rem] max-w-[10rem] border-b px-2 py-2 text-center font-semibold"
                              >
                                <span className="block truncate" title={source.title}>
                                  {source.title}
                                </span>
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {detailForSelected.subtopics.map((subtopic, index) => (
                            <tr key={`${subtopic.text}-${index}`} className="border-line border-t">
                              <th
                                scope="row"
                                className="text-ink2 border-line sticky left-0 z-[1] bg-surface px-3 py-2 text-left font-normal"
                              >
                                {subtopic.text}
                              </th>
                              {windowSources.map((source) => {
                                const covered = subtopic.covered_by.includes(source.id);
                                return (
                                  <td
                                    key={source.id}
                                    className={`border-line border-l px-2 py-2 text-center ${
                                      covered ? "" : "bg-rosebg/50"
                                    }`}
                                  >
                                    {covered ? (
                                      <Check
                                        className="text-greenink mx-auto h-4 w-4"
                                        strokeWidth={2}
                                        aria-label="Covered"
                                      />
                                    ) : (
                                      <Minus
                                        className="text-faint mx-auto h-4 w-4"
                                        strokeWidth={1.75}
                                        aria-label="Missing"
                                      />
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
                        <button
                          type="button"
                          className="btn-quiet text-xs"
                          disabled={sourceWindow === 0}
                          onClick={() => setSourceWindow((value) => Math.max(0, value - 1))}
                        >
                          Previous sources
                        </button>
                        <span className="text-muted tabular-nums">
                          Sources {sourceStart + 1}–
                          {Math.min(sourceStart + MATRIX_SOURCE_WINDOW, detailSources.length)} of{" "}
                          {detailSources.length}
                        </span>
                        <button
                          type="button"
                          className="btn-quiet text-xs"
                          disabled={sourceWindow >= maxSourceWindow}
                          onClick={() =>
                            setSourceWindow((value) => Math.min(maxSourceWindow, value + 1))
                          }
                        >
                          Next sources
                        </button>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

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
                  <Select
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
                  </Select>
                  <button
                    type="button"
                    className="btn-primary !py-1.5 text-xs"
                    onClick={() => void handleGapfill()}
                    disabled={gapBusy}
                  >
                    {gapBusy ? (
                      <Spinner className="h-3.5 w-3.5" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {gapBusy ? "Adding…" : "Fill gaps"}
                  </button>
                </div>
              </div>
              <form
                className="border-line rounded-lg border p-3"
                onSubmit={(event) => void handleExtend(event)}
              >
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
                    <Select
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
                    </Select>
                    <button
                      type="submit"
                      className="btn-primary !py-1.5 text-xs"
                      disabled={extendBusy || !focus.trim()}
                    >
                      {extendBusy ? (
                        <Spinner className="h-3.5 w-3.5" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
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
