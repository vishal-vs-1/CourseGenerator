/* Compact generation card used inside the Materials Generate dialog: Model,
 * Thinking, Generate primary action, live detailed BuildStepper while
 * building, and secondary Regenerate (with an overwrite/preserve confirmation
 * dialog) / Save default / Use default controls tucked into Advanced options. */

import { Select } from "../Select";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import type { BuildProgress } from "../../types";
import { ModelCombobox } from "../ModelCombobox";
import type { ModelOption } from "../ModelCombobox";
import { AnimatedModal } from "../motion";
import { InfoHint, Spinner } from "../ui";

export interface BuildCardProps {
  building: boolean;
  topicCount: number;
  manualNotes?: number;
  buildProgress: BuildProgress | null;
  buildModel: string;
  buildModels: string[];
  modelOptions: ModelOption[];
  buildModelValid: boolean;
  buildThinking: string;
  buildingBusy: boolean;
  cancelling: boolean;
  savingDefault: boolean;
  saveDefaultNotice: string | null;
  saveDefaultError: string | null;
  buildError: string | null;
  reviewMode: string;
  reviewerModel: string;
  reviewerThinking: string;
  onBuildModelChange: (next: string) => void;
  onThinkingChange: (next: string) => void;
  onReviewModeChange: (next: string) => void;
  onReviewerModelChange: (next: string) => void;
  onReviewerThinkingChange: (next: string) => void;
  onSaveAsDefault: () => void | Promise<void>;
  onBuildClick: (mode?: "build" | "regenerate") => void;
  onUseDefault: () => void;
  onCancelBuild: () => void | Promise<void>;
}

/**
 * Render the compact Generate course form.
 *
 * Args:
 *   props: Build form state and callbacks owned by useCourseBuild.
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
  reviewMode,
  reviewerModel,
  reviewerThinking,
  onBuildModelChange,
  onThinkingChange,
  onReviewModeChange,
  onReviewerModelChange,
  onReviewerThinkingChange,
  onSaveAsDefault,
  onBuildClick,
  onUseDefault,
  onCancelBuild,
}: BuildCardProps) {
  const [advanced, setAdvanced] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [lastEnabledReviewMode, setLastEnabledReviewMode] = useState<"standard" | "thorough">(
    reviewMode === "thorough" ? "thorough" : "standard",
  );
  const manualNoteCount = Math.max(0, manualNotes);
  const progressing = building || buildingBusy;
  const reviewEnabled = reviewMode !== "off";

  // Never leave a destructive confirmation open after a run starts elsewhere.
  useEffect(() => {
    if (progressing) setConfirmRegenerate(false);
  }, [progressing]);

  // Remember the last enabled mode so re-checking review restores it.
  useEffect(() => {
    if (reviewMode === "standard" || reviewMode === "thorough") {
      setLastEnabledReviewMode(reviewMode);
    }
  }, [reviewMode]);

  // Escape closes only this confirmation instead of also closing the parent
  // Generate dialog (both modals listen for window Escape).
  useEffect(() => {
    if (!confirmRegenerate) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setConfirmRegenerate(false);
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [confirmRegenerate]);

  function confirmRegenerateNow() {
    setConfirmRegenerate(false);
    onBuildClick("regenerate");
  }

  // Once a build starts, keep the Generate dialog minimal: just Working… and
  // Cancel. Detailed stage/progress UI lives in the global BuildDock.
  if (progressing) {
    return (
      <section
        className="flex flex-wrap items-center gap-2"
        aria-label="Generation in progress"
      >
        <button type="button" className="btn-primary !py-2" disabled>
          <Spinner className="h-4 w-4" />
          Working…
        </button>
        {building ? (
          <button
            type="button"
            className="btn-ghost !py-2"
            disabled={cancelling || Boolean(buildProgress?.cancel_requested)}
            onClick={() => void onCancelBuild()}
          >
            {cancelling || buildProgress?.cancel_requested ? "Cancelling…" : "Cancel"}
          </button>
        ) : null}
      </section>
    );
  }

  return (
    <>
    <section className="space-y-4">
      <h3 className="text-ink text-base font-semibold">Generate course</h3>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <div className="min-w-0">
          <span className="text-muted mb-1 block text-xs font-medium">Model</span>
          <ModelCombobox
            value={buildModel}
            options={modelOptions}
            onChange={onBuildModelChange}
            placeholder="No model selected"
            ariaLabel="Build model"
          />
        </div>
        <div>
          <label htmlFor="build-thinking" className="text-muted mb-1 block text-xs font-medium">
            Thinking
          </label>
          <Select
            id="build-thinking"
            value={buildThinking}
            onChange={(event) => onThinkingChange(event.target.value)}
            className="input !py-2 text-sm"
            aria-label="Build thinking level"
          >
            <option value="off">Off</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="xhigh">Max</option>
          </Select>
        </div>
      </div>

      <div className="border-line space-y-2.5 rounded-lg border p-3">
        <label className="flex cursor-pointer items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            className="accent-accent mt-0.5 h-4 w-4 shrink-0 rounded"
            checked={reviewEnabled}
            disabled={progressing}
            onChange={(event) =>
              onReviewModeChange(
                event.target.checked ? lastEnabledReviewMode : "off",
              )
            }
          />
          <span className="min-w-0">
            <span className="text-ink flex items-center gap-1.5 font-medium">
              Review generated content
              <InfoHint label="About content review">
                Reviews lessons and quiz questions, repairs specific issues, and reports
                unresolved problems.
              </InfoHint>
            </span>
          </span>
        </label>
        {reviewEnabled ? (
          <div className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)_9rem]">
            <div className="min-w-0">
              <label
                htmlFor="build-review-mode"
                className="text-muted mb-1 block text-xs font-medium"
              >
                Mode
              </label>
              <Select
                id="build-review-mode"
                value={reviewMode === "thorough" ? "thorough" : "standard"}
                onChange={(event) => onReviewModeChange(event.target.value)}
                className="input !py-2 text-sm"
                aria-label="Review mode"
                disabled={progressing}
              >
                <option value="standard">Standard</option>
                <option value="thorough">Thorough</option>
              </Select>
            </div>
            <div className="min-w-0">
              <span className="text-muted mb-1 block text-xs font-medium">Reviewer model</span>
              <ModelCombobox
                value={reviewerModel}
                options={modelOptions}
                onChange={onReviewerModelChange}
                placeholder="Same as build model"
                ariaLabel="Reviewer model"
                disabled={progressing}
              />
            </div>
            <div className="min-w-0">
              <label
                htmlFor="build-reviewer-thinking"
                className="text-muted mb-1 block text-xs font-medium"
              >
                Reviewer thinking
              </label>
              <Select
                id="build-reviewer-thinking"
                value={reviewerThinking}
                onChange={(event) => onReviewerThinkingChange(event.target.value)}
                className="input !py-2 text-sm"
                aria-label="Reviewer thinking"
                disabled={progressing}
              >
                <option value="off">Off</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="xhigh">Max</option>
              </Select>
            </div>
          </div>
        ) : null}
      </div>

      {!buildModelValid && buildModel ? (
        <p className="border-amberline bg-amberbg text-amberink rounded-lg border px-3 py-2 text-xs">
          This model is not in the current gateway catalog. Choose a listed model.
        </p>
      ) : null}
      {buildError ? (
        <p role="alert" className="border-roseline bg-rosebg text-roseink rounded-lg border px-3 py-2 text-xs">
          {buildError}
        </p>
      ) : null}
      {saveDefaultNotice ? (
        <p role="status" className="text-greenink text-xs">{saveDefaultNotice}</p>
      ) : null}
      {saveDefaultError ? (
        <p role="alert" className="text-roseink text-xs">{saveDefaultError}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-primary !py-2"
          onClick={() => onBuildClick("build")}
        >
          Generate
        </button>
        {!buildModel ? (
          <Link to="/settings" className="text-accentink text-xs underline">
            Set up a model
          </Link>
        ) : null}
        <button
          type="button"
          className="btn-quiet ml-auto text-xs"
          aria-expanded={advanced}
          onClick={() => setAdvanced((value) => !value)}
        >
          {advanced ? "Hide advanced" : "Advanced options"}
        </button>
      </div>

      {advanced ? (
        <div className="border-line space-y-3 rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-ghost !py-1.5 text-xs"
              disabled={!buildModelValid || savingDefault}
              onClick={() => void onSaveAsDefault()}
            >
              {savingDefault ? <Spinner className="h-3.5 w-3.5" /> : null}
              Save as default
            </button>
            <button
              type="button"
              className="btn-quiet text-xs"
              disabled={progressing}
              onClick={onUseDefault}
            >
              Use default
            </button>
            {topicCount > 0 ? (
              <button
                type="button"
                className="btn-quiet ml-auto text-xs"
                disabled={progressing}
                onClick={() => setConfirmRegenerate(true)}
                title="Rewrite generated notes and unanswered questions for existing topics"
              >
                Regenerate
              </button>
            ) : null}
          </div>
          {topicCount > 0 ? (
            <p className="text-muted text-xs leading-relaxed">
              Regenerate overwrites generated notes and unanswered questions for every topic. It
              preserves your edited notes
              {manualNoteCount > 0 ? ` (${manualNoteCount})` : ""} and answered, edited, or
              flagged questions.
            </p>
          ) : null}
          {buildModels.length > 0 && buildModel && !buildModels.includes(buildModel) ? (
            <p className="text-amberink text-xs">
              Model {buildModel} is not in the current gateway catalog.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>

    <AnimatedModal
      open={confirmRegenerate}
      onClose={() => setConfirmRegenerate(false)}
      ariaLabel="Confirm regenerate"
    >
      <div className="panel w-[min(94vw,28rem)] space-y-4 p-5">
        <h3 className="text-ink text-base font-semibold">Regenerate course?</h3>
        <p className="text-muted text-xs leading-relaxed">
          Regenerate overwrites generated notes and unanswered questions for every topic. It
          preserves your edited notes
          {manualNoteCount > 0 ? ` (${manualNoteCount})` : ""} and answered, edited, or flagged
          questions.
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            className="btn-ghost !py-2"
            autoFocus
            onClick={() => setConfirmRegenerate(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary !py-2"
            disabled={progressing}
            onClick={confirmRegenerateNow}
          >
            Regenerate
          </button>
        </div>
      </div>
    </AnimatedModal>
    </>
  );
}
