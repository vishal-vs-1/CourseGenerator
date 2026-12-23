/**
 * Visual token diff for a wrong typed short answer on the results page.
 *
 * Responsibilities:
 * - Detect short-answer questions defensively across legacy type spellings
 *   (`short`, `short_answer`, `shortAnswer`, `text`, ...).
 * - Tokenize the expected and learner answers while keeping original spelling
 *   and punctuation for display.
 * - Match tokens case-insensitively (ignoring punctuation hugging a token) as
 *   a multiset so repeated words line up one-to-one.
 * - Render matched tokens in green, missing expected tokens in amber, and
 *   extra learner tokens in rose, with a "Missing: ..." summary and the full
 *   expected answer exposed for review.
 *
 * Boundaries: pure presentation helpers; no network, storage, source
 * citations, or grading side effects.
 */

import type { Question } from "../../types";

/** One answer token annotated for the visual diff. */
export interface DiffToken {
  /** Original token text, including any surrounding punctuation. */
  text: string;
  /** Case-folded comparison key with edge punctuation removed. */
  key: string;
  /** Whether the token appears in the other answer (multiset-aware). */
  matched: boolean;
}

/** Complete token diff plus the unique missing-token summary. */
export interface ShortAnswerDiffResult {
  expected: DiffToken[];
  chosen: DiffToken[];
  /** Unique missing expected tokens in original case and order. */
  missing: string[];
}

/**
 * Return whether a question is a typed short-answer question.
 *
 * Args:
 *   question: Question metadata with `type` and `options`.
 *
 * Returns:
 *   True for canonical `short` and defensive legacy short/text variants.
 */
export function isShortAnswerQuestion(
  question: Pick<Question, "type" | "options">,
): boolean {
  const compact = String(question.type ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (
    compact.startsWith("short") ||
    compact.startsWith("text") ||
    compact === "freeform" ||
    compact === "open" ||
    compact === "openended"
  ) {
    return true;
  }
  // Defensive fallback: bank rows with no type and no choices behave as typed answers.
  return (
    compact === "" &&
    (!Array.isArray(question.options) || question.options.length === 0)
  );
}

/** Normalize one token the way the backend forgives short answers: case and edge punctuation. */
function normalizeToken(token: string): string {
  const stripped = token
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  return stripped || token.toLowerCase();
}

/** Split an answer into whitespace-delimited tokens with comparison keys. */
function tokenizeAnswer(value: string): { text: string; key: string }[] {
  return value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((text) => ({ text, key: normalizeToken(text) }));
}

/**
 * Build a token-by-token diff between the expected and learner short answers.
 *
 * Args:
 *   expected: Canonical answer text from the question bank.
 *   chosen: Raw text the learner typed (may be empty).
 *
 * Returns:
 *   Annotated expected/chosen tokens plus the unique missing-token list.
 */
export function computeShortAnswerDiff(
  expected: string,
  chosen: string,
): ShortAnswerDiffResult {
  const expectedRaw = tokenizeAnswer(expected);
  const chosenRaw = tokenizeAnswer(chosen);

  // Consume matches from a count map so duplicate words pair one-to-one.
  const remainingChosen = new Map<string, number>();
  for (const token of chosenRaw) {
    remainingChosen.set(token.key, (remainingChosen.get(token.key) ?? 0) + 1);
  }
  const expectedTokens: DiffToken[] = expectedRaw.map((token) => {
    const available = remainingChosen.get(token.key) ?? 0;
    if (available > 0) {
      remainingChosen.set(token.key, available - 1);
      return { ...token, matched: true };
    }
    return { ...token, matched: false };
  });

  const remainingExpected = new Map<string, number>();
  for (const token of expectedRaw) {
    remainingExpected.set(token.key, (remainingExpected.get(token.key) ?? 0) + 1);
  }
  const chosenTokens: DiffToken[] = chosenRaw.map((token) => {
    const available = remainingExpected.get(token.key) ?? 0;
    if (available > 0) {
      remainingExpected.set(token.key, available - 1);
      return { ...token, matched: true };
    }
    return { ...token, matched: false };
  });

  const missing: string[] = [];
  const seenMissing = new Set<string>();
  for (const token of expectedTokens) {
    if (!token.matched && !seenMissing.has(token.key)) {
      seenMissing.add(token.key);
      missing.push(token.text);
    }
  }

  return { expected: expectedTokens, chosen: chosenTokens, missing };
}

const TOKEN_BASE_CLASS =
  "inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-xs leading-snug";

/**
 * Compact visual diff for a wrong typed short answer.
 *
 * Args:
 *   expected: Correct answer text to compare against.
 *   chosen: Learner's typed answer.
 */
export function ShortAnswerDiff({
  expected,
  chosen,
}: {
  expected: string;
  chosen: string;
}) {
  const diff = computeShortAnswerDiff(expected, chosen);
  if (diff.expected.length === 0 && diff.chosen.length === 0) return null;

  return (
    <div
      className="border-line bg-surface rounded-lg border p-3"
      aria-label="Short answer comparison"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="eyebrow">Answer diff</span>
        <span className="text-faint text-[11px]">Case-insensitive word match</span>
      </div>

      <div className="mt-2.5 space-y-2 text-sm">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
          <span className="text-muted w-24 shrink-0 pt-0.5 text-xs">Expected</span>
          <span className="sr-only">Expected answer: {expected}</span>
          <div className="flex flex-wrap items-center gap-1" aria-hidden="true">
            {diff.expected.map((token, index) => (
              <span
                key={`expected-${index}-${token.text}`}
                className={`${TOKEN_BASE_CLASS} ${
                  token.matched
                    ? "border-greenline bg-greenbg text-greenink"
                    : "border-amberline bg-amberbg text-amberink"
                }`}
                title={token.matched ? "Matched" : "Missing from your answer"}
              >
                {token.text}
              </span>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
          <span className="text-muted w-24 shrink-0 pt-0.5 text-xs">Your answer</span>
          {diff.chosen.length > 0 ? (
            <>
              <span className="sr-only">Your answer: {chosen}</span>
              <div className="flex flex-wrap items-center gap-1" aria-hidden="true">
                {diff.chosen.map((token, index) => (
                  <span
                    key={`chosen-${index}-${token.text}`}
                    className={`${TOKEN_BASE_CLASS} ${
                      token.matched
                        ? "border-greenline bg-greenbg text-greenink"
                        : "border-roseline bg-rosebg text-roseink"
                    }`}
                    title={
                      token.matched
                        ? "Matched"
                        : "Not in the expected answer"
                    }
                  >
                    {token.text}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <span className="text-faint pt-0.5 text-xs italic">Nothing typed</span>
          )}
        </div>
      </div>

      {diff.missing.length > 0 ? (
        <p className="text-amberink mt-2.5 text-xs leading-relaxed">
          <span className="font-semibold">Missing:</span> {diff.missing.join(", ")}
        </p>
      ) : (
        <p className="text-muted mt-2.5 text-xs leading-relaxed">
          No missing words — remove or fix the words highlighted in rose.
        </p>
      )}

      <p className="text-faint mt-2 text-[11px] leading-relaxed">
        Full expected answer:{" "}
        <span className="text-ink0 font-medium">{expected}</span>
      </p>
    </div>
  );
}
