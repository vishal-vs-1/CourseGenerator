/* Crisp 4-step empty-library onboarding card for the dashboard.
 *
 * Responsibilities:
 * - Explain the study workflow (add material, build notes, practice, complete)
 *   when the learner has no courses yet.
 *
 * Boundaries:
 * - Purely presentational and static; the inline create form lives above it in
 *   the dashboard, so this component owns no state or API calls.
 */

/** Ordered onboarding steps shown inside the empty-library guide. */
const WORKFLOW = [
  { step: "01", title: "Add material", hint: "YouTube videos, playlists, or a PDF page range" },
  {
    step: "02",
    title: "Build notes",
    hint: "Curriculum topics with deep explanations and examples",
  },
  { step: "03", title: "Practice", hint: "Short quiz sessions with missed and unseen modes" },
  {
    step: "04",
    title: "Complete",
    hint: "Master 100% of questions on every topic to finish the course",
  },
];

/**
 * Render the four-step "How it works" card for an empty library.
 *
 * Returns:
 *   A panel section containing the numbered workflow steps.
 */
export function EmptyLibraryOnboarding() {
  return (
    <section className="panel overflow-hidden" aria-label="How it works">
      <div className="border-line bg-surface2/50 border-b px-5 py-4 sm:px-6">
        <p className="eyebrow">How it works</p>
        <h2 className="text-ink mt-0.5 text-lg font-semibold tracking-tight">
          From raw videos to a study routine
        </h2>
        <p className="text-muted mt-1 text-xs leading-relaxed">
          Four calm steps — add your material, build notes, practice, and close the loop.
        </p>
      </div>
      <ol className="grid gap-3 p-5 sm:grid-cols-2 sm:p-6 lg:grid-cols-4">
        {WORKFLOW.map((item) => (
          <li key={item.step} className="border-line bg-surface2/40 rounded-xl border p-4">
            <span className="tint-indigo inline-flex h-6 min-w-6 items-center justify-center rounded-full border px-1.5 text-[10px] font-bold tabular-nums">
              {item.step}
            </span>
            <p className="text-ink mt-2.5 text-sm font-semibold">{item.title}</p>
            <p className="text-muted mt-1 text-xs leading-relaxed">{item.hint}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
