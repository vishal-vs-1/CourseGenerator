/* Learn-tab empty state shown when a course has material (or a running build)
 * but no topics yet. Explains the three-step flow (Add material, Build notes,
 * Practice) and links to the relevant Materials/Generate tab. Purely
 * presentational; CoursePage supplies detail flags and the settings callback. */

export interface EmptyCourseStateProps {
  /** True while the course is building its first curriculum. */
  building: boolean;
  /** Number of sources already attached to the course. */
  sourceCount: number;
  /** Cover gradient colors for the book icon tile. */
  palette: { from: string; to: string };
  /** Switch to Materials or Generate depending on what the course needs. */
  onOpenSettings: () => void;
}

/**
 * Render the "Start this course" placeholder card for topic-less courses.
 *
 * Args:
 *   building: Whether a build is currently running.
 *   sourceCount: Number of attached sources.
 *   palette: Gradient colors for the icon tile.
 *   onOpenSettings: Open the Materials or Generate tab to add material/build.
 *
 * Returns:
 *   The empty-state `<section>` panel.
 */
export function EmptyCourseState({
  building,
  sourceCount,
  palette,
  onOpenSettings,
}: EmptyCourseStateProps) {
  return (
    <section className="panel px-6 py-10 text-center sm:px-10">
      <span
        className="text-accent-contrast mx-auto flex h-12 w-12 items-center justify-center rounded-xl"
        style={{
          backgroundImage: `linear-gradient(135deg, ${palette.from}, ${palette.to})`,
        }}
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 24 24"
          className="h-5 w-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path
            d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15H6.5A2.5 2.5 0 0 0 4 20.5v-15Z"
            strokeLinejoin="round"
          />
          <path
            d="M4 20.5A2.5 2.5 0 0 1 6.5 18H19v3H6.5A2.5 2.5 0 0 1 4 20.5Z"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <h2 className="text-ink mt-4 text-xl font-semibold">Start this course</h2>
      <p className="text-muted mx-auto mt-1.5 max-w-md text-sm leading-relaxed">
        {building
          ? "Your first curriculum is being generated from the sources…"
          : sourceCount > 0
            ? "Your sources are in. Start AI generation once the status strip above shows they are ready, or open the Generate tab."
            : "Add videos or a PDF in the Materials tab, then generate your notes and quiz in the Generate tab."}
      </p>
      <ol className="mx-auto mt-6 grid max-w-2xl gap-2 text-left text-sm sm:grid-cols-3">
        {[
          ["1", "Add material", "Videos, playlists, or a PDF page range"],
          ["2", "Build notes", "Topics, explanations, and worked examples"],
          ["3", "Practice", "Short quizzes and track weak topics"],
        ].map(([step, title, hint]) => (
          <li key={step} className="border-line bg-surface2/50 rounded-lg border p-3.5">
            <span className="text-accentink text-xs font-semibold">{step}</span>
            <p className="text-ink mt-1 font-medium">{title}</p>
            <p className="text-muted mt-0.5 text-xs leading-relaxed">{hint}</p>
          </li>
        ))}
      </ol>
      <div className="mt-6 flex justify-center gap-2">
        <button type="button" className="btn-primary !py-2 text-sm" onClick={onOpenSettings}>
          {sourceCount > 0 ? "Open Generate" : "Add material & build"}
        </button>
      </div>
    </section>
  );
}
