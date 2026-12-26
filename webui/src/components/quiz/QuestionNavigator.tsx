/**
 * Numbered question navigator for a practice session.
 *
 * Responsibilities:
 * - Show every question as a numbered button for sessions of any length, with
 *   distinct answered / unanswered / current / flagged states and a legend of
 *   Answered / Remaining / Flagged counts.
 * - Provide "Next unanswered" and "Review & Submit" actions plus click-to-jump.
 * - Render as a sticky sidebar on desktop and a collapsible panel on mobile
 *   using one DOM tree so controls never duplicate for assistive tech.
 *
 * Boundaries: presentation and local mobile-open state only; draft persistence
 * and submission live in SessionPage.
 */

import { useState } from "react";
import { Flag } from "lucide-react";

import { isAnswered, nextUnansweredIndex } from "./quizLogic";

/** Props for the session question navigator. */
export interface QuestionNavigatorProps {
  /** Questions in frozen session order (ids drive answer lookup). */
  questions: readonly { id: string }[];
  /** Question-id keyed raw answers. */
  answers: Readonly<Record<string, string>>;
  /** Zero-based index of the question currently shown. */
  currentIndex: number;
  /** Question ids flagged for review in this session. */
  flags: ReadonlySet<string>;
  /** Jump to a zero-based question index. */
  onJump: (index: number) => void;
  /** Jump to the next unanswered question (disabled when none remain). */
  onNextUnanswered: () => void;
  /** Open the submission summary before submitting. */
  onReviewSubmit: () => void;
}

/**
 * Render the desktop sticky sidebar / mobile collapsible question navigator.
 *
 * Args:
 *   questions: Session items exposing question ids.
 *   answers: Current answer map.
 *   currentIndex: Active question index.
 *   flags: Set of flagged question ids.
 *   onJump: Jump callback.
 *   onNextUnanswered: Next-unanswered callback.
 *   onReviewSubmit: Review-and-submit callback.
 */
export function QuestionNavigator({
  questions,
  answers,
  currentIndex,
  flags,
  onJump,
  onNextUnanswered,
  onReviewSubmit,
}: QuestionNavigatorProps) {
  // Collapsed by default on mobile so the first question stays above the fold;
  // desktop always shows the sidebar regardless of this toggle.
  const [mobileOpen, setMobileOpen] = useState(false);
  const ids = questions.map((question) => question.id);
  const answeredCount = ids.reduce(
    (count, id) => count + (isAnswered(answers[id]) ? 1 : 0),
    0,
  );
  const remainingCount = questions.length - answeredCount;
  const flaggedCount = ids.reduce((count, id) => count + (flags.has(id) ? 1 : 0), 0);
  const nextUnanswered = nextUnansweredIndex(ids, answers, currentIndex);

  /** Jump from the navigator and collapse the mobile panel after a pick. */
  function jump(index: number): void {
    onJump(index);
    setMobileOpen(false);
  }

  return (
    <div className="lg:sticky lg:top-20">
      <button
        type="button"
        className="btn-ghost mb-2 w-full justify-between gap-2 !py-2 text-xs lg:hidden"
        aria-expanded={mobileOpen}
        aria-controls="session-question-navigator"
        onClick={() => setMobileOpen((open) => !open)}
      >
        <span className="whitespace-nowrap">
          Questions · {answeredCount}/{questions.length} answered
        </span>
        <span className="text-muted shrink-0 whitespace-nowrap">
          {mobileOpen ? "Hide" : "Show"}
        </span>
      </button>

      <aside
        id="session-question-navigator"
        aria-label="Question navigator"
        className={`panel p-4 ${mobileOpen ? "block" : "hidden"} lg:block`}
      >
        <p className="eyebrow">Question map</p>

        {/* The sidebar is a fixed 240px column, so these three cells get ~65px
            each; compact padding + 11px labels keep "Remaining" inside its box. */}
        <dl className="mt-3 grid grid-cols-3 gap-1 text-center">
          <div className="border-line bg-surface2/60 min-w-0 rounded-md border px-1 py-1.5">
            <dt className="text-faint text-[11px] leading-tight font-medium whitespace-nowrap">
              Answered
            </dt>
            <dd
              className="text-greenink text-sm font-semibold tabular-nums"
              data-testid="navigator-answered"
            >
              {answeredCount}
            </dd>
          </div>
          <div className="border-line bg-surface2/60 min-w-0 rounded-md border px-1 py-1.5">
            <dt className="text-faint text-[11px] leading-tight font-medium whitespace-nowrap">
              Remaining
            </dt>
            <dd
              className="text-ink text-sm font-semibold tabular-nums"
              data-testid="navigator-remaining"
            >
              {remainingCount}
            </dd>
          </div>
          <div className="border-line bg-surface2/60 min-w-0 rounded-md border px-1 py-1.5">
            <dt className="text-faint text-[11px] leading-tight font-medium whitespace-nowrap">
              Flagged
            </dt>
            <dd
              className="text-amberink text-sm font-semibold tabular-nums"
              data-testid="navigator-flagged"
            >
              {flaggedCount}
            </dd>
          </div>
        </dl>

        <div className="mt-2 grid max-h-[46vh] grid-cols-5 gap-1.5 overflow-y-auto p-1.5 sm:grid-cols-8 lg:grid-cols-5">
          {questions.map((question, i) => {
            const answered = isAnswered(answers[question.id]);
            const current = i === currentIndex;
            const flagged = flags.has(question.id);
            const stateLabel = [
              answered ? "answered" : "unanswered",
              flagged ? "flagged" : null,
              current ? "current" : null,
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <button
                key={question.id}
                type="button"
                aria-label={`Question ${i + 1}: ${stateLabel}`}
                aria-current={current ? "step" : undefined}
                data-answered={answered ? "true" : "false"}
                data-flagged={flagged ? "true" : "false"}
                data-current={current ? "true" : "false"}
                title={`Question ${i + 1} (${answered ? "answered" : "unanswered"}${
                  flagged ? ", flagged" : ""
                })`}
                onClick={() => jump(i)}
                className={`relative flex h-9 w-full items-center justify-center rounded-lg border text-xs font-semibold tabular-nums transition-colors ${
                  answered
                    ? "border-greenline bg-greenbg text-greenink"
                    : "border-line bg-surface text-ink2 hover:border-linestrong hover:bg-hover"
                } ${
                  current
                    ? "ring-accent ring-offset-surface ring-2 ring-offset-2"
                    : ""
                } ${flagged ? "!border-amberline" : ""}`}
              >
                {i + 1}
                {flagged ? (
                  <Flag
                    className="text-amberink absolute -top-1 -right-1 h-3 w-3"
                    strokeWidth={2.25}
                    aria-hidden="true"
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="mt-3 flex flex-col gap-1.5">
          <button
            type="button"
            className="btn-ghost w-full !py-2 text-xs whitespace-nowrap"
            disabled={nextUnanswered < 0}
            onClick={() => {
              onNextUnanswered();
              setMobileOpen(false);
            }}
          >
            Next unanswered
          </button>
          <button
            type="button"
            className="btn-primary w-full !py-2 text-xs whitespace-nowrap"
            onClick={() => {
              onReviewSubmit();
              setMobileOpen(false);
            }}
          >
            Review &amp; Submit
          </button>
        </div>
      </aside>
    </div>
  );
}
