/* Course Settings "Generation status & Backup" card: freshness counters
 * (topics/notes/questions/sources), live build progress with BuildStepper and
 * Cancel, failed-build recovery notice, empty/stale/up-to-date states, JSON
 * backup export link, and prompt-version/build-model footer. Purely
 * presentational; CoursePage owns detail polling and build actions. */

import { BuildStepper } from "../BuildStepper";
import type { CourseDetail } from "../../types";
import { Spinner } from "../ui";

export interface GenerationCardProps {
  detail: CourseDetail;
  /** Export endpoint URL for the course JSON backup. */
  exportUrl: string;
  /** True while a build start/regenerate request is in flight. */
  buildingBusy: boolean;
  /** True while a cancel request is in flight/requested. */
  cancelling: boolean;
  onCancelBuild: () => void | Promise<void>;
  onBuildClick: (mode?: "build" | "regenerate") => void;
}

/**
 * Render the Generation status & Backup settings card.
 *
 * Args:
 *   detail: Course detail with generation counters and build progress.
 *   exportUrl: URL for the course JSON backup download.
 *   buildingBusy: Whether a build start/regenerate request is in flight.
 *   cancelling: Whether cancellation is in flight/requested.
 *   onCancelBuild: Request cancellation of the running build.
 *   onBuildClick: Start a build (or rebuild) with the selected model.
 *
 * Returns:
 *   The Generation status `<section>` panel.
 */
export function GenerationCard({
  detail,
  exportUrl,
  buildingBusy,
  cancelling,
  onCancelBuild,
  onBuildClick,
}: GenerationCardProps) {
  const generation = detail.generation;
  const buildProgress = detail.build_progress;
  const totalSources = detail.sources.length;

  return (
    <section className="panel p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Generation status &amp; Backup</p>
          <h3 className="text-ink mt-1 text-base font-semibold">Content status</h3>
          <p className="text-muted mt-1 text-xs leading-relaxed">
            Build and prompt-version freshness lives here; learners only see Started or Complete.
            Export a JSON backup anytime.
          </p>
        </div>
        <a href={exportUrl} download className="btn-ghost !px-3.5 !py-2 text-xs">
          Export course backup (.json)
        </a>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {[
          ["Topics", String(detail.topic_count)],
          [
            "Notes current",
            `${generation.notes_current}/${Math.max(detail.topic_count, generation.notes_total)}`,
          ],
          [
            "Questions current",
            `${generation.questions_current}/${generation.questions_total}`,
          ],
          [
            "Sources processed",
            `${generation.sources_processed}/${generation.sources_total}`,
          ],
        ].map(([label, value]) => (
          <div key={label} className="border-line bg-surface2/50 rounded-lg border px-3.5 py-3">
            <p className="text-ink text-xl font-semibold tabular-nums">{value}</p>
            <p className="text-muted mt-0.5 text-[11px]">{label}</p>
          </div>
        ))}
      </div>
      <div className="mt-4">
        {detail.building ? (
          <div className="tint-indigo rounded-lg border px-4 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Spinner className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 font-semibold">
                {buildProgress?.mode === "regenerate"
                  ? "Regenerating notes and quiz"
                  : "Building course"}
              </span>
              {buildProgress?.model ? (
                <span className="text-muted text-[11px]">
                  Model: <span className="text-ink font-medium">{buildProgress.model}</span>
                </span>
              ) : null}
            </div>
            <div className="mt-3">
              {buildProgress ? (
                <BuildStepper progress={buildProgress} />
              ) : (
                <p className="text-xs opacity-80">Starting build…</p>
              )}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-ghost !px-3 !py-1.5 text-xs"
                disabled={cancelling || Boolean(buildProgress?.cancel_requested)}
                onClick={() => void onCancelBuild()}
              >
                {cancelling || buildProgress?.cancel_requested ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : null}
                {cancelling || buildProgress?.cancel_requested
                  ? "Cancelling…"
                  : "Cancel build"}
              </button>
              <span className="text-muted text-[11px]">
                You can switch pages while it runs; cancel stops at the next safe checkpoint.
              </span>
            </div>
          </div>
        ) : buildProgress?.status === "failed" ? (
          <div className="border-roseline bg-rosebg text-roseink rounded-lg border px-4 py-3 text-sm">
            <p className="font-semibold">Last build failed.</p>
            <p className="mt-1 text-xs leading-relaxed">
              {buildProgress.message || "The build did not finish."}
            </p>
            {buildProgress.model ? (
              <p className="mt-1 text-xs">Model: {buildProgress.model}</p>
            ) : null}
            <div className="mt-3">
              <BuildStepper progress={buildProgress} compact />
            </div>
            <p className="mt-1.5 text-xs">
              Check the model above or in Global Settings, then try again.
            </p>
          </div>
        ) : detail.topic_count === 0 && totalSources === 0 ? (
          <div className="border-line bg-surface2/50 text-ink2 rounded-lg border px-4 py-3 text-sm">
            Nothing has been generated yet. Add material above and build the course.
          </div>
        ) : detail.topic_count === 0 && totalSources > 0 ? (
          <div className="border-amberline bg-amberbg text-amberink rounded-lg border px-4 py-3 text-sm">
            <p className="font-semibold">No curriculum has been built yet.</p>
            <p className="mt-1 text-xs leading-relaxed">
              {generation.sources_processed}/{generation.sources_total} sources processed. Build
              when your sources are ready.
            </p>
            <button
              type="button"
              className="btn-ghost mt-3 !px-3 !py-1.5 text-xs"
              disabled={buildingBusy || detail.building}
              onClick={() => onBuildClick("build")}
            >
              {buildingBusy ? <Spinner className="h-3.5 w-3.5" /> : null}
              Build
            </button>
          </div>
        ) : generation.needs_rebuild ? (
          <div className="border-amberline bg-amberbg text-amberink rounded-lg border px-4 py-3 text-sm">
            <p className="font-semibold">Some generated content is stale or missing.</p>
            <p className="mt-1 text-xs leading-relaxed">
              {[
                generation.notes_outdated > 0
                  ? `${generation.notes_outdated} note${generation.notes_outdated === 1 ? "" : "s"} from an older prompt`
                  : "",
                generation.questions_outdated > 0
                  ? `${generation.questions_outdated} question${generation.questions_outdated === 1 ? "" : "s"} from an older prompt`
                  : "",
                generation.notes_total < detail.topic_count
                  ? `${detail.topic_count - generation.notes_total} topic${detail.topic_count - generation.notes_total === 1 ? "" : "s"} without notes`
                  : "",
                generation.sources_outdated > 0
                  ? `${generation.sources_outdated} source${generation.sources_outdated === 1 ? "" : "s"} extracted with an older prompt`
                  : "",
                detail.topic_count > 0 && generation.questions_total === 0
                  ? "quiz not generated yet"
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <button
              type="button"
              className="btn-ghost mt-3 !px-3 !py-1.5 text-xs"
              disabled={buildingBusy || detail.building}
              onClick={() => onBuildClick("build")}
            >
              {buildingBusy ? <Spinner className="h-3.5 w-3.5" /> : null}
              Rebuild now
            </button>
          </div>
        ) : (
          <div className="border-greenline bg-greenbg text-greenink rounded-lg border px-4 py-3 text-sm">
            Generated content is up to date with prompt{" "}
            <span className="font-semibold">{generation.prompt_version}</span>.
          </div>
        )}
        <p className="text-faint mt-2.5 text-[11px]">
          Prompt version: {generation.prompt_version}
          {generation.sources_failed > 0
            ? ` · ${generation.sources_failed} failed source${generation.sources_failed === 1 ? "" : "s"}`
            : ""}
          {buildProgress?.model ? ` · Last build model: ${buildProgress.model}` : ""}
        </p>
      </div>
    </section>
  );
}
