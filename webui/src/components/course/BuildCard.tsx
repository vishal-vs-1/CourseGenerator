/* Course Generate-tab "Build course" card: per-build model combobox with
 * "Save as default", thinking-level select, Build / Regenerate / Use default /
 * Cancel actions, stale-model warning, build error message, and an explicit
 * amber confirmation before Regenerate overwrites manually edited notes.
 * Controlled and presentational: CoursePage owns build state through
 * useCourseBuild. */

import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import type { BuildProgress } from "../../types";
import { ModelCombobox } from "../ModelCombobox";
import type { ModelOption } from "../ModelCombobox";
import { Spinner } from "../ui";

export interface BuildCardProps {
  /** True while the course has a running build. */
  building: boolean;
  /** Existing topic count; Regenerate only appears when > 0. */
  topicCount: number;
  /** Number of manually edited notes; Regenerate overwrites them. */
  manualNotes?: number;
  buildProgress: BuildProgress | null;
  buildModel: string;
  buildModels: string[];
  modelOptions: ModelOption[];
  buildModelValid: boolean;
  buildThinking: string;
  /** True while a start/regenerate request is in flight. */
  buildingBusy: boolean;
  /** True while a cancel request is in flight/requested. */
  cancelling: boolean;
  savingDefault: boolean;
  saveDefaultNotice: string | null;
  saveDefaultError: string | null;
  buildError: string | null;
  onBuildModelChange: (next: string) => void;
  onThinkingChange: (next: string) => void;
  onSaveAsDefault: () => void | Promise<void>;
  onBuildClick: (mode?: "build" | "regenerate") => void;
  onUseDefault: () => void;
  onCancelBuild: () => void | Promise<void>;
}

/**
 * Render the Build course settings card.
 *
 * Args:
 *   All props mirror the build form/model state and callbacks owned by
 *   CoursePage/useCourseBuild (see BuildCardProps).
 *
 * Returns:
 *   The Build `<section>` panel.
 */
export function BuildCard({
  building,
  topicCount,
  manualNotes = 0,
  buildProgress,
  buildModel,
  buildModels,
  modelOptions,
  buildModelValid,
  buildThinking,
  buildingBusy,
  cancelling,
  savingDefault,
  saveDefaultNotice,
  saveDefaultError,
  buildError,
  onBuildModelChange,
  onThinkingChange,
  onSaveAsDefault,
  onBuildClick,
  onUseDefault,
  onCancelBuild,
}: BuildCardProps) {
  // Regenerate overwrites manual note edits; require an explicit confirmation
  // when any exist, while a normal Build click always runs immediately.
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const manualNoteCount = Math.max(0, manualNotes);

  useEffect(() => {
    if (building || buildingBusy) setConfirmRegenerate(false);
  }, [building, buildingBusy]);

  useEffect(() => {
    if (manualNoteCount === 0 && confirmRegenerate) setConfirmRegenerate(false);
  }, [manualNoteCount, confirmRegenerate]);

  function handleBuildClick() {
    setConfirmRegenerate(false);
    onBuildClick("build");
  }

  function handleRegenerateClick() {
    if (manualNoteCount > 0) {
      setConfirmRegenerate(true);
      return;
    }
    onBuildClick("regenerate");
  }

  function confirmRegenerateNow() {
    setConfirmRegenerate(false);
    onBuildClick("regenerate");
  }

  return (
    <section className="panel p-5 sm:p-6">
      <p className="eyebrow">AI generation</p>
      <h3 className="text-ink mt-1 text-base font-semibold">Build course</h3>
      <p className="text-muted mt-1 text-xs leading-relaxed">
        Generate topics, merge across sources, and write deep notes plus a varied quiz bank
        with AI. Source processing runs first in Materials. Per-build model and thinking
        overrides apply to this build only.
      </p>
      <div className="border-line mt-4 border-t pt-4">
        <div className="flex flex-wrap items-end gap-2">
          <div
            className="w-full max-w-xs sm:w-72"
            title="Model for topic extraction, notes and quiz generation"
          >
            <span className="text-muted mb-1 block text-[11px] font-medium">Build model</span>
            <ModelCombobox
              value={buildModel}
              options={modelOptions}
              onChange={onBuildModelChange}
              placeholder="No model selected"
              ariaLabel="Build model"
            />
          </div>
          <button
            type="button"
            className="btn-quiet mb-0.5 text-xs"
            disabled={!buildModelValid || savingDefault}
            onClick={() => void onSaveAsDefault()}
            title={
              buildModelValid
                ? "Save this model and thinking level as the default for new builds"
                : "Select a listed model first"
            }
          >
            {savingDefault ? <Spinner className="h-3.5 w-3.5" /> : null}
            Save as default
          </button>
          <div>
            <label
              htmlFor="build-thinking"
              className="text-muted mb-1 block text-[11px] font-medium"
            >
              Thinking
            </label>
            <select
              id="build-thinking"
              value={buildThinking}
              onChange={(e) => onThinkingChange(e.target.value)}
              title="Reasoning/thinking level for this build"
              className="input !w-auto !py-2 text-sm"
              aria-label="Build thinking level"
            >
              <option value="off">Thinking off</option>
              <option value="low">Thinking low</option>
              <option value="medium">Thinking medium</option>
              <option value="high">Thinking high</option>
              <option value="xhigh">Thinking max</option>
            </select>
          </div>
        </div>
        <p className="text-faint mt-1.5 text-[11px]">
          Model and thinking apply to this build only. “Save as default” updates Global Settings
          for future builds. Estimated cost is not shown because the gateway model catalog does
          not report pricing yet.
        </p>
        {saveDefaultNotice ? (
          <p role="status" className="text-greenink mt-1.5 text-xs">
            {saveDefaultNotice}
          </p>
        ) : null}
        {saveDefaultError ? (
          <p role="alert" className="text-roseink mt-1.5 text-xs">
            {saveDefaultError}
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-primary !py-2"
            disabled={buildingBusy || building}
            onClick={handleBuildClick}
            title="Extract any new sources and fill missing or stale notes + quiz"
          >
            {building || buildingBusy ? (
              <Spinner className="h-4 w-4" />
            ) : (
              <svg
                viewBox="0 0 20 20"
                className="h-4 w-4"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M10 1.8 12.3 7l5.7.6-4.3 3.7 1.3 5.5L10 13.9 5 16.8l1.3-5.5L2 7.6 7.7 7 10 1.8Z" />
              </svg>
            )}
            {building || buildingBusy
              ? `${
                  buildProgress?.mode === "regenerate" ? "Regenerating" : "Building"
                }… ${buildProgress?.percent ?? 0}%`
              : "Build"}
          </button>
          {topicCount > 0 ? (
            <button
              type="button"
              className="btn-ghost !py-2"
              disabled={buildingBusy || building}
              onClick={handleRegenerateClick}
              title={
                manualNoteCount > 0
                  ? `Regenerate overwrites all notes and quiz, including ${manualNoteCount} manually edited note${manualNoteCount === 1 ? "" : "s"}`
                  : "Regenerate all notes and quiz for existing topics with the selected model without re-extracting sources"
              }
            >
              Regenerate
            </button>
          ) : null}
          <button
            type="button"
            className="btn-quiet text-xs"
            disabled={buildingBusy || building}
            onClick={onUseDefault}
            title="Reset model and thinking to the saved defaults"
          >
            Use default
          </button>
          {building ? (
            <button
              type="button"
              className="btn-ghost !py-2"
              disabled={cancelling || Boolean(buildProgress?.cancel_requested)}
              onClick={() => void onCancelBuild()}
            >
              {cancelling || buildProgress?.cancel_requested ? (
                <Spinner className="h-4 w-4" />
              ) : null}
              {cancelling || buildProgress?.cancel_requested
                ? "Cancelling…"
                : "Cancel build"}
            </button>
          ) : null}
          {!buildModel ? (
            <Link to="/settings" className="text-accentink text-xs underline">
              Set up a model
            </Link>
          ) : null}
        </div>
        {manualNoteCount > 0 && !confirmRegenerate ? (
          <p className="text-muted mt-2 text-[11px] leading-relaxed">
            {manualNoteCount} manually edited note{manualNoteCount === 1 ? "" : "s"}:
            Build preserves them, Regenerate overwrites them.
          </p>
        ) : null}
      </div>
      {confirmRegenerate && manualNoteCount > 0 ? (
        <div
          role="alert"
          className="border-amberline bg-amberbg text-amberink mt-3 rounded-lg border px-3.5 py-3 text-xs leading-relaxed"
        >
          <p className="font-semibold">
            Regenerate will overwrite {manualNoteCount} manually edited note
            {manualNoteCount === 1 ? "" : "s"}.
          </p>
          <p className="mt-1">
            Your manual edits to those notes will be replaced along with all generated notes and
            quiz questions. Continue only if you want to discard those edits.
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-primary !px-3 !py-1.5 text-xs"
              disabled={buildingBusy || building}
              onClick={confirmRegenerateNow}
            >
              Yes, regenerate and overwrite
            </button>
            <button
              type="button"
              className="btn-quiet text-xs"
              onClick={() => setConfirmRegenerate(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {buildModels.length > 0 && buildModel && !buildModels.includes(buildModel) ? (
        <p className="border-amberline bg-amberbg text-amberink mt-3 rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed">
          Model <span className="font-semibold">{buildModel}</span> is not in the current gateway
          catalog; choose a listed model to rebuild.
        </p>
      ) : null}
      {buildError ? (
        <p className="border-roseline bg-rosebg text-roseink mt-3 rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed">
          {buildError}
        </p>
      ) : null}
    </section>
  );
}
