/* Course Generate-tab "Generation status & Backup" card: freshness counters
 * (topics/notes/questions/sources), live AI-generation progress with
 * BuildStepper and Cancel, failed-build recovery notice, failed source
 * processing list with targeted retry, empty/stale/up-to-date states, JSON
 * backup export link, and prompt-version/build-model footer. Purely
 * presentational; CoursePage owns detail polling and build actions. */

import { Link } from "react-router-dom";
import { Sparkles } from "lucide-react";

import { BuildStepper } from "../BuildStepper";
import type { CourseDetail } from "../../types";
import { Spinner } from "../ui";
import { listDeadSources } from "./errorDiagnosis";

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
  /** Re-queue only failed (dead) source jobs. */
  onRetryDead?: () => void | Promise<void>;
  /** Re-queue one failed (dead) source job. */
  onRetrySource?: (sourceId: string) => void | Promise<void>;
}

/**
 * Render the Generation status & Backup card.
 *
 * Args:
 *   detail: Course detail with generation counters and build progress.
 *   exportUrl: URL for the course JSON backup download.
 *   buildingBusy: Whether a build start/regenerate request is in flight.
 *   cancelling: Whether cancellation is in flight/requested.
 *   onCancelBuild: Request cancellation of the running build.
 *   onBuildClick: Start a build (or rebuild) with the selected model.
 *   onRetryDead: Optional handler to retry every failed source job.
 *   onRetrySource: Optional handler to retry one failed source job.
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
  onRetryDead,
  onRetrySource,
}: GenerationCardProps) {
  const generation = detail.generation;
  const buildProgress = detail.build_progress;
  const totalSources = detail.sources.length;
  const deadSources = listDeadSources(detail.sources);

  return (
    <section className="panel p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Generation status &amp; Backup</p>
          <h3 className="text-ink mt-1 text-base font-semibold">AI generation status</h3>
          <p className="text-muted mt-1 text-xs leading-relaxed">
            Source processing runs first in Materials; AI generation then writes notes and the
            quiz. Freshness and live build progress live here. Export a JSON backup anytime.
          </p>
        </div>
        <a href={exportUrl} download className="btn-ghost !px-3.5 !py-2 text-xs">
          Export course backup (.json)
        </a>
      </div>

      {deadSources.length > 0 ? (
        <div
          className="border-roseline bg-rosebg text-roseink mt-4 rounded-lg border px-4 py-3 text-sm"
          role="region"
          aria-label="Failed source processing"
        >
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold">
              Source processing: {deadSources.length} failed source
              {deadSources.length === 1 ? "" : "s"}
            </p>
            {onRetryDead ? (
              <button
                type="button"
                className="btn-ghost ml-auto !px-3 !py-1.5 text-xs"
                onClick={() => void onRetryDead()}
              >
                Retry {deadSources.length} failed source{deadSources.length === 1 ? "" : "s"}
              </button>
            ) : null}
          </div>
          <p className="mt-1 text-xs leading-relaxed">
            Failed sources are skipped by AI generation. Fix the cause (for example the ASR
            model, scanned PDF OCR, or a YouTube rate limit), then retry only the failed
            sources.
          </p>
          <ul className="mt-2 space-y-1.5" aria-label="Failed sources">
            {deadSources.map((source) => (
              <li
                key={source.id}
                className="border-roseline/60 bg-surface/60 flex flex-wrap items-start gap-2 rounded-md border px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-ink truncate font-medium" title={source.title}>
                    {source.title}
                  </p>
                  {source.error ? (
                    <p className="text-roseink mt-0.5 font-mono text-[11px] break-words whitespace-pre-wrap">
                      {source.error}
                    </p>
                  ) : (
                    <p className="text-muted mt-0.5 text-[11px]">
                      No error detail recorded.
                    </p>
                  )}
                </div>
                {onRetrySource ? (
                  <button
                    type="button"
                    className="btn-ghost shrink-0 !px-2.5 !py-1 text-[11px]"
                    onClick={() => void onRetrySource(source.id)}
                    title={`Retry failed source: ${source.title}`}
                  >
                    Retry
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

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
              <span className="chip tint-indigo shrink-0 !py-0.5 text-[10px]">
                <Sparkles className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                AI generation
              </span>
              <span className="min-w-0 flex-1 font-semibold">
                {buildProgress?.mode === "regenerate"
                  ? "Regenerating notes and quiz"
                  : "Building course notes and quiz"}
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
                <p className="text-xs opacity-80">Starting AI generation…</p>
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
                You can switch tabs while it runs; cancel stops at the next safe checkpoint.
              </span>
            </div>
          </div>
        ) : buildProgress?.status === "failed" ? (
          <div className="border-roseline bg-rosebg text-roseink rounded-lg border px-4 py-3 text-sm">
            <p className="font-semibold">Last AI generation failed.</p>
            <p className="mt-1 text-xs leading-relaxed">
              {buildProgress.message || "The build did not finish."}
            </p>
            {buildProgress.error && buildProgress.error !== buildProgress.message ? (
              <p className="mt-1 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap">
                {buildProgress.error}
              </p>
            ) : null}
            {buildProgress.model ? (
              <p className="mt-1 text-xs">Model: {buildProgress.model}</p>
            ) : null}
            <div className="mt-3">
              <BuildStepper progress={buildProgress} compact />
            </div>
            <p className="mt-1.5 text-xs leading-relaxed">
              Check the model above or in{" "}
              <Link to="/settings" className="font-medium underline underline-offset-2">
                Global Settings
              </Link>
              , then try again. Existing notes and quiz stay in place until a build succeeds.
            </p>
          </div>
        ) : detail.topic_count === 0 && totalSources === 0 ? (
          <div className="border-line bg-surface2/50 text-ink2 rounded-lg border px-4 py-3 text-sm">
            Nothing has been generated yet. Add material in the Materials tab and build the
            course.
          </div>
        ) : detail.topic_count === 0 && totalSources > 0 ? (
          <div className="border-amberline bg-amberbg text-amberink rounded-lg border px-4 py-3 text-sm">
            <p className="font-semibold">No curriculum has been built yet.</p>
            <p className="mt-1 text-xs leading-relaxed">
              {generation.sources_processed}/{generation.sources_total} sources processed. Start
              AI generation when your sources are ready.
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
          {generation.manual_notes > 0
            ? ` · ${generation.manual_notes} manually edited note${
                generation.manual_notes === 1 ? "" : "s"
              } (preserved by Build, overwritten by Regenerate)`
            : ""}
          {generation.sources_failed > 0
            ? ` · ${generation.sources_failed} failed source${generation.sources_failed === 1 ? "" : "s"}`
            : ""}
          {buildProgress?.model ? ` · Last build model: ${buildProgress.model}` : ""}
        </p>
      </div>
    </section>
  );
}
