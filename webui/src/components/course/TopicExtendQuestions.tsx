/* Compact "Generate more questions" disclosure for the Learn topic reader
 * (P4-04).
 *
 * Calls `api.extendQuiz` with a focus string (defaults to the current topic
 * title) and a count, reports the added count through the host toast sink,
 * refreshes course data through `onExtended`, and renders actionable
 * configuration errors with routes to Global and Course settings. The host
 * reader owns all surrounding layout and quiz state. */

import { useEffect, useId, useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle, ChevronDown, Settings, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import { Spinner } from "../ui";
import type { CourseNotify } from "./useCourseData";

/** Selectable extension question counts. */
const EXTEND_COUNTS = [3, 5, 10] as const;

/** Props for {@link TopicExtendQuestions}. */
export interface TopicExtendQuestionsProps {
  /** Optional anchor id so readers can open/scroll to this panel. */
  id?: string;
  /** Owning course id. */
  courseId: string;
  /** Active topic id; switching topics resets the focus field. */
  topicId: string;
  /** Default focus value and fallback when the input is cleared. */
  topicTitle: string;
  /** Refresh callback invoked after questions were added. */
  onExtended: () => void | Promise<void>;
  /** Switch from the reader to Course Settings. */
  onOpenSettings: () => void;
  /** Toast sink for success/neutral feedback. */
  onToast: CourseNotify;
}

/** Convert an unknown thrown value into a readable message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Recognize missing key/model/gateway failures actionable in Settings. */
function isActionableConfigError(message: string): boolean {
  return /(gateway|api[\s_-]?key|key\/model|no key|model|settings)/i.test(message);
}

/**
 * Render the collapsible question-extension form for one topic.
 *
 * Args:
 *   courseId: Course receiving the new questions.
 *   topicId: Active topic id used to reset local state.
 *   topicTitle: Current topic title used as default focus.
 *   onExtended: Refresh callback run after a successful extension.
 *   onOpenSettings: Handler that opens Course Settings.
 *   onToast: Toast callback for the added-count confirmation.
 *
 * Returns:
 *   A `<details>` panel with focus/count controls and inline errors.
 */
export function TopicExtendQuestions({
  id,
  courseId,
  topicId,
  topicTitle,
  onExtended,
  onOpenSettings,
  onToast,
}: TopicExtendQuestionsProps) {
  const focusId = useId();
  const countId = useId();
  const [focus, setFocus] = useState(topicTitle);
  const [count, setCount] = useState<number>(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Each topic starts with its own title as the default focus.
  useEffect(() => {
    setFocus(topicTitle);
    setCount(3);
    setError(null);
    setBusy(false);
  }, [topicId, topicTitle]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const trimmed = focus.trim();
    const effectiveFocus = trimmed || topicTitle.trim();
    if (!effectiveFocus) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.extendQuiz(courseId, effectiveFocus, count);
      await onExtended();
      onToast(
        `Added ${result.added} question${result.added === 1 ? "" : "s"}`,
        result.added > 0 ? "success" : "info",
      );
    } catch (err: unknown) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      id={id}
      className="group border-line bg-surface2/40 mt-6 scroll-mt-24 rounded-xl border px-4 py-3 sm:px-5"
    >
      <summary className="text-ink flex cursor-pointer items-center gap-2 text-sm font-medium">
        <Sparkles
          className="text-accentink h-4 w-4 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        Generate more questions
        <ChevronDown
          className="text-muted ml-auto h-4 w-4 shrink-0 transition-transform group-open:rotate-180"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </summary>
      <form onSubmit={(event) => void onSubmit(event)} className="mt-3 space-y-2.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label htmlFor={focusId} className="text-muted block text-xs font-medium">
              Topic or focus
            </label>
            <input
              id={focusId}
              className="input mt-1 text-sm"
              value={focus}
              placeholder={topicTitle}
              onChange={(event) => {
                setFocus(event.target.value);
                setError(null);
              }}
              disabled={busy}
            />
          </div>
          <div>
            <label htmlFor={countId} className="text-muted block text-xs font-medium">
              Count
            </label>
            <select
              id={countId}
              className="input mt-1 !w-auto !py-2 text-sm"
              value={count}
              onChange={(event) => setCount(Number(event.target.value))}
              disabled={busy}
            >
              {EXTEND_COUNTS.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className="btn-primary shrink-0 !py-2 text-xs"
            disabled={busy || !(focus.trim() || topicTitle.trim())}
            title={
              focus.trim()
                ? `Generate questions about “${focus.trim()}”`
                : `Generate questions about “${topicTitle}”`
            }
          >
            {busy ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            )}
            {busy ? "Generating…" : "Generate questions"}
          </button>
        </div>
        <p className="text-faint text-xs leading-relaxed">
          Adds questions to this course's quiz bank, focused on the topic or your own prompt.
        </p>
        {error ? (
          isActionableConfigError(error) ? (
            <div
              role="alert"
              className="tint-amber space-y-2 rounded-lg border px-3 py-2.5 text-xs leading-relaxed"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <p className="min-w-0 flex-1 break-words">{error}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link to="/settings" className="btn-ghost !px-2.5 !py-1.5 text-xs">
                  <Settings className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  Settings
                </Link>
                <button
                  type="button"
                  className="btn-quiet !px-2 !py-1.5 text-xs"
                  onClick={onOpenSettings}
                >
                  Generation settings
                </button>
              </div>
            </div>
          ) : (
            <p
              role="alert"
              className="tint-rose rounded-lg border px-3 py-2 text-xs leading-relaxed"
            >
              {error}
            </p>
          )
        ) : null}
      </form>
    </details>
  );
}
