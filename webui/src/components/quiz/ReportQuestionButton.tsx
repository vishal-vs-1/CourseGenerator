/**
 * Subtle "Report" action for an incorrectly generated or broken question.
 *
 * Responsibilities:
 * - Call `api.reportQuestion(questionId, "")` once and show an inline
 *   confirmation state ("Reported") while disabling duplicate reports.
 * - Remember reported question ids in localStorage (`cg-reported:<id>`) so the
 *   disabled state survives navigation and reloads when storage is available.
 * - Show a quiet retry affordance when the report request fails.
 *
 * Boundaries: one question action; no layout ownership and no global toasts.
 */

import { useState } from "react";
import { Flag } from "lucide-react";

import { api } from "../../api";
import { Spinner } from "../ui";

const REPORTED_PREFIX = "cg-reported:";

/** Check whether a question was already reported from this browser. */
function wasReported(questionId: string): boolean {
  try {
    return window.localStorage.getItem(`${REPORTED_PREFIX}${questionId}`) !== null;
  } catch {
    return false;
  }
}

/** Persist the reported marker without throwing when storage is blocked. */
function markReported(questionId: string): void {
  try {
    window.localStorage.setItem(`${REPORTED_PREFIX}${questionId}`, "1");
  } catch {
    // Storage unavailable: the in-memory state still disables the button.
  }
}

/** Props for the shared question report control. */
export interface ReportQuestionButtonProps {
  /** Question id sent to `POST /api/questions/{id}/report`. */
  questionId: string;
  /** Optional extra classes for placement inside dense action rows. */
  className?: string;
}

/**
 * Render the report button with reporting/reported/error states.
 *
 * Args:
 *   questionId: Question being reported.
 *   className: Optional utility classes for the button.
 */
export function ReportQuestionButton({
  questionId,
  className = "",
}: ReportQuestionButtonProps) {
  const [state, setState] = useState<"idle" | "reporting" | "reported" | "error">(
    () => (wasReported(questionId) ? "reported" : "idle"),
  );
  const [error, setError] = useState<string | null>(null);

  async function report(): Promise<void> {
    if (state === "reporting" || state === "reported") return;
    setState("reporting");
    setError(null);
    try {
      await api.reportQuestion(questionId, "");
      markReported(questionId);
      setState("reported");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("error");
    }
  }

  if (state === "reported") {
    return (
      <button
        type="button"
        className={`btn-quiet text-xs !text-greenink ${className}`}
        disabled
        aria-label="Reported"
        title="This question was reported"
      >
        <Flag className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
        Reported
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        className={`btn-quiet text-xs ${className}`}
        disabled={state === "reporting"}
        onClick={() => void report()}
        title={
          state === "error" && error
            ? `Report failed: ${error}. Click to retry.`
            : "Report incorrectly generated question"
        }
      >
        {state === "reporting" ? (
          <Spinner className="h-3.5 w-3.5" />
        ) : (
          <Flag className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
        )}
        {state === "error" ? "Report failed — retry" : "Report"}
      </button>
      {state === "error" && error ? (
        <span role="alert" className="text-roseink text-[11px]">
          {error}
        </span>
      ) : null}
    </span>
  );
}
