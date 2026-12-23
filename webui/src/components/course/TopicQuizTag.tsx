/* Subtle shared tag showing a topic's best single-topic quiz score.
 *
 * Purely presentational: renders nothing when the topic has no submitted
 * single-topic quiz (`score` is null/undefined), so callers can place it
 * unconditionally inside compact rows. Uses neutral surface tokens so it never
 * competes with mastery or learner-status colors, and carries a native title
 * tooltip so the scope ("single-topic quiz") is always explicit. */

export interface TopicQuizTagProps {
  /** Best score (0-100) across submitted single-topic quiz sessions, or null. */
  score: number | null | undefined;
  /** Optional extra classes for host-specific spacing or truncation. */
  className?: string;
}

/**
 * Render the compact "Quiz NN%" badge for a topic's best single-topic score.
 *
 * Args:
 *   score: Best single-topic quiz percentage, or null/undefined when untaken.
 *   className: Optional additional classes merged onto the tag.
 *
 * Returns:
 *   A titled pill span, or null when the topic has no single-topic quiz score.
 */
export function TopicQuizTag({ score, className = "" }: TopicQuizTagProps) {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  const rounded = Math.round(score);
  return (
    <span
      className={`border-line bg-surface2 text-ink2 inline-flex shrink-0 items-center rounded-full border px-1.5 py-px text-[10px] leading-snug font-medium tabular-nums ${className}`}
      title="Best single-topic quiz"
    >
      Quiz {rounded}%
    </span>
  );
}
