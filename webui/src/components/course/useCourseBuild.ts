/* Build controls hook for the course workspace page.
 *
 * Owns build model/thinking selections, saved-default loading and updates,
 * build/regenerate/cancel requests, the model-not-found fallback prompt, and
 * the auto-build flag armed by Quick Setup. All network traffic goes through
 * the shared api client; presentation lives in BuildCard and sibling
 * components. Side effects are limited to settings refreshes and build
 * lifecycle synchronization with the polled course detail. */

import { useEffect, useMemo, useRef, useState } from "react";

import { api } from "../../api";
import type { ModelOption } from "../ModelCombobox";
import type { CourseDetail, ModelCatalogItem, SettingsStatus } from "../../types";
import type { FallbackPrompt } from "./ModelFallbackModal";
import type { CourseNotify } from "./useCourseData";

/**
 * Model ids available for the Build card picker. Prefer the gateway's
 * `models` list, falling back to the enriched `model_catalog` when only the
 * catalog arrived (keeps the combobox usable without changing API contracts).
 */
function listedModelIds(status: SettingsStatus): string[] {
  const models = status.models ?? [];
  if (models.length > 0) return models;
  return (status.model_catalog ?? []).map((item) => item.id);
}

/**
 * Keep a saved global model only when the persisted catalog still offers it.
 *
 * Stale defaults (for example a removed `-free` model) must never be
 * pre-selected or offered in the fallback prompt: users would be asked to
 * rebuild with a model that cannot run, looking like an auto-chosen default.
 * When no model list has loaded yet, preserve the configured value.
 */
export function usableSavedModel(effective: string, options: readonly string[]): string {
  const trimmed = effective.trim();
  if (!trimmed) return "";
  return options.length === 0 || options.includes(trimmed) ? trimmed : "";
}

/** Resolve persisted review controls with backend defaults for unset fields. */
function reviewFromSettings(settings: SettingsStatus): {
  mode: string;
  model: string;
  thinking: string;
} {
  return {
    mode: settings.review_mode ?? "standard",
    model: settings.reviewer_model ?? "",
    thinking: settings.reviewer_thinking ?? "off",
  };
}

export interface UseCourseBuildArgs {
  courseId: string;
  /** Latest polled course detail; drives lifecycle effects. */
  detail: CourseDetail | null;
  /** Reload the course detail after a mutation. */
  load: () => Promise<void>;
  setError: (message: string | null) => void;
  /** Push transient success/info/error feedback into the toast queue. */
  notify: CourseNotify;
}

/**
 * Own build settings, build lifecycle actions, and fallback prompting.
 *
 * Args:
 *   courseId: Active course id.
 *   detail: Latest polled course detail.
 *   load: Course detail reloader from the data hook.
 *   setError: Page-level error banner setter.
 *   notify: Toast queue sink for transient feedback.
 *
 * Returns:
 *   Build form state, validation flags, fallback prompt state, and action
 *   callbacks consumed by BuildCard, GenerationCard, CourseStatusStrip, and
 *   QuickSetup.
 */
export function useCourseBuild({ courseId, detail, load, setError, notify }: UseCourseBuildArgs) {
  const [buildingBusy, setBuildingBusy] = useState(false);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [buildModels, setBuildModels] = useState<string[]>([]);
  const [buildCatalog, setBuildCatalog] = useState<ModelCatalogItem[]>([]);
  const [savedModel, setSavedModel] = useState("");
  const [savedThinking, setSavedThinking] = useState("off");
  const [buildModel, setBuildModel] = useState("");
  const [buildThinking, setBuildThinking] = useState("off");
  const [savedReviewMode, setSavedReviewMode] = useState("standard");
  const [savedReviewerModel, setSavedReviewerModel] = useState("");
  const [savedReviewerThinking, setSavedReviewerThinking] = useState("off");
  const [reviewMode, setReviewModeState] = useState("standard");
  const [reviewerModel, setReviewerModelState] = useState("");
  const [reviewerThinking, setReviewerThinkingState] = useState("off");
  const [savingDefault, setSavingDefault] = useState(false);
  const [saveDefaultNotice, setSaveDefaultNotice] = useState<string | null>(null);
  const [saveDefaultError, setSaveDefaultError] = useState<string | null>(null);
  const [defaultsLoaded, setDefaultsLoaded] = useState(false);
  const [autoBuild, setAutoBuild] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [fallbackPrompt, setFallbackPrompt] = useState<FallbackPrompt | null>(null);

  const buildDefaultsLoaded = useRef(false);
  const handledBuildFailure = useRef<string | null>(null);

  useEffect(() => {
    if (buildDefaultsLoaded.current) return;
    buildDefaultsLoaded.current = true;
    let alive = true;
    api
      .getSettings()
      .then((s) => {
        if (!alive) return;
        const effective = s.stored_model ?? s.env_model ?? "";
        const options = listedModelIds(s);
        const saved = usableSavedModel(effective, options);
        setBuildModels(options);
        setBuildCatalog(s.model_catalog ?? []);
        setSavedModel(saved);
        const thinking = s.thinking_mode ?? "off";
        setSavedThinking(thinking);
        // Never substitute a replacement model: if the saved default left the
        // catalog, the build model starts empty ("No model selected") and must
        // be chosen explicitly before building. Stale defaults are also never
        // offered by the fallback prompt because savedModel is already filtered.
        setBuildModel(saved);
        setBuildThinking(thinking);
        const review = reviewFromSettings(s);
        setSavedReviewMode(review.mode);
        setSavedReviewerModel(review.model);
        setSavedReviewerThinking(review.thinking);
        setReviewModeState(review.mode);
        setReviewerModelState(review.model);
        setReviewerThinkingState(review.thinking);
        setDefaultsLoaded(true);
      })
      .catch(() => {
        if (alive) setDefaultsLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function refreshBuildSettings() {
    try {
      // Reads locally persisted settings/catalog; network refresh is reserved
      // for app startup or the manual Refresh button in Settings.
      const s = await api.getSettings();
      const effective = s.stored_model ?? s.env_model ?? "";
      const options = listedModelIds(s);
      setBuildModels(options);
      setBuildCatalog(s.model_catalog ?? []);
      setSavedModel(usableSavedModel(effective, options));
      setSavedThinking(s.thinking_mode ?? "off");
      const review = reviewFromSettings(s);
      setSavedReviewMode(review.mode);
      setSavedReviewerModel(review.model);
      setSavedReviewerThinking(review.thinking);
      setReviewModeState(review.mode);
      setReviewerModelState(review.model);
      setReviewerThinkingState(review.thinking);
      // Keep a still-listed selection; clear one that expired instead of
      // substituting another model or falling back to the saved default.
      setBuildModel((prev) =>
        prev && (options.length === 0 || options.includes(prev)) ? prev : "",
      );
    } catch {
      /* model list refresh is best-effort */
    }
  }

  useEffect(() => {
    if (!detail?.building) setCancelling(false);
  }, [detail?.building]);

  // A model can expire mid-build; when a failed snapshot lands, re-read the
  // locally persisted settings (the backend already synced the catalog on a
  // configuration failure) so a stale option disappears and the selection
  // clears without this hook triggering a gateway catalog refresh.
  useEffect(() => {
    const progress = detail?.build_progress;
    if (!progress || progress.status !== "failed") return;
    const key = `${progress.started_at ?? ""}:${progress.finished_at ?? ""}`;
    if (handledBuildFailure.current === key) return;
    handledBuildFailure.current = key;
    void refreshBuildSettings();
  }, [
    detail?.build_progress?.status,
    detail?.build_progress?.started_at,
    detail?.build_progress?.finished_at,
  ]);

  useEffect(() => {
    if (detail?.building) setFallbackPrompt(null);
  }, [detail?.building]);

  useEffect(() => {
    if (!fallbackPrompt) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setFallbackPrompt(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fallbackPrompt]);

  const modelOptions = useMemo<ModelOption[]>(() => {
    if (buildCatalog.length > 0) return buildCatalog.map((item) => ({ ...item }));
    if (buildModels.length > 0) return buildModels.map((id) => ({ id }));
    return savedModel ? [{ id: savedModel }] : [];
  }, [buildCatalog, buildModels, savedModel]);
  const buildModelValid =
    Boolean(buildModel) && (buildModels.length === 0 || buildModels.includes(buildModel));

  /** Reset to the saved default only if the catalog still lists it. */
  function onUseDefault() {
    // Reset to the saved default only if the catalog still lists it; never
    // substitute another model silently.
    const savedListed =
      Boolean(savedModel) && (buildModels.length === 0 || buildModels.includes(savedModel));
    setBuildModel(savedListed ? savedModel : "");
    setBuildThinking(savedThinking || "off");
    setReviewModeState(savedReviewMode);
    setReviewerModelState(savedReviewerModel);
    setReviewerThinkingState(savedReviewerThinking);
    setBuildError(null);
    setFallbackPrompt(null);
  }

  async function onSaveAsDefault() {
    // Only a valid, listed selection can become the saved global default; an
    // empty or expired id is never persisted behind the user's back.
    if (!buildModel || !buildModelValid) return;
    setSavingDefault(true);
    setError(null);
    setSaveDefaultNotice(null);
    setSaveDefaultError(null);
    try {
      const updated = await api.saveSettings("", buildModel, buildThinking || undefined, {
        review_mode: reviewMode,
        reviewer_model: reviewerModel,
        reviewer_thinking: reviewerThinking,
      });
      const options = listedModelIds(updated);
      setBuildModels(options);
      setBuildCatalog(updated.model_catalog ?? []);
      setSavedModel(usableSavedModel(updated.stored_model ?? updated.env_model ?? buildModel, options));
      setSavedThinking(updated.thinking_mode ?? buildThinking);
      const savedReview = reviewFromSettings(updated);
      setSavedReviewMode(savedReview.mode);
      setSavedReviewerModel(savedReview.model);
      setSavedReviewerThinking(savedReview.thinking);
      const label = `Saved ${buildModel}${
        buildThinking && buildThinking !== "off" ? ` (thinking ${buildThinking})` : ""
      } as the default model.`;
      setSaveDefaultNotice(label);
      notify(label, "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSaveDefaultError(message);
      setError(message);
    } finally {
      setSavingDefault(false);
    }
  }

  async function onCancelBuild() {
    setCancelling(true);
    setError(null);
    try {
      const result = await api.cancelBuild(courseId);
      if (result.cancelling) {
        notify("Cancel requested — the build stops at the next safe checkpoint.", "info");
      } else {
        setCancelling(false);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCancelling(false);
    }
  }

  function isModelNotFoundError(message: string): boolean {
    return /is not available on the gateway|unknown model|model not found/i.test(message);
  }

  function offerDefaultFallback(failedModel: string | null, mode: "build" | "regenerate") {
    // Only offer a saved global default that is still in the listed catalog;
    // stale defaults are filtered out when settings load/refresh.
    const defaultModel = usableSavedModel(savedModel, buildModels);
    if (!defaultModel) {
      const message =
        "No usable model is selected. Pick a listed model above or save a default in Settings.";
      setError(message);
      setBuildError(message);
      return;
    }
    setFallbackPrompt({ failedModel, defaultModel, mode });
  }

  async function runBuild(
    model: string,
    thinking: string,
    options?: { fallback?: boolean; mode?: "build" | "regenerate" },
  ) {
    const mode = options?.mode ?? "build";
    setBuildingBusy(true);
    setCancelling(false);
    setError(null);
    setBuildError(null);
    try {
      // The chosen model is always sent explicitly; the server never silently
      // falls back to the saved global default. Regenerate rewrites notes and
      // quiz for existing topics without re-extracting sources. Review config
      // is sent on every attempt (including fallback retries).
      await api.startBuild(courseId, model, thinking || "off", undefined, mode, {
        review_mode: reviewMode,
        reviewer_model: reviewerModel,
        reviewer_thinking: reviewerThinking,
      });
      if (options?.fallback) {
        setBuildModel(model);
        void refreshBuildSettings();
      }
      await load();
      notify(
        options?.fallback
          ? `Default model ${model} accepted — ${mode === "build" ? "build" : "regenerate"} started in the background.`
          : mode === "regenerate"
            ? `Regenerate started — notes and quiz will be rewritten with ${model}.`
            : "Build started in the background — you can keep using the app.",
        "info",
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!options?.fallback && isModelNotFoundError(message)) {
        // The selected model expired or vanished: re-read locally persisted
        // settings (never the gateway), then ask whether to retry with the
        // saved global default when that default is still listed.
        await refreshBuildSettings();
        offerDefaultFallback(model, mode);
      } else {
        const display =
          options?.fallback && isModelNotFoundError(message)
            ? `Default model ${model} is not available either: ${message}`
            : message;
        setError(display);
        setBuildError(display);
        await refreshBuildSettings();
      }
    } finally {
      setBuildingBusy(false);
    }
  }

  function onBuildClick(mode: "build" | "regenerate" = "build") {
    setError(null);
    setBuildError(null);
    if (buildModelValid) {
      // No confirmation step: a listed selected model builds immediately.
      void runBuild(buildModel, buildThinking || "off", { mode });
      return;
    }
    // No usable selected model: offer the saved global default explicitly.
    offerDefaultFallback(buildModel || null, mode);
  }

  async function onTryDefaultModel() {
    const prompt = fallbackPrompt;
    if (!prompt) return;
    setFallbackPrompt(null);
    await runBuild(prompt.defaultModel, savedThinking || "off", {
      fallback: true,
      mode: prompt.mode,
    });
  }

  // Auto-build: when enabled (for example by Quick Setup's Build course button
  // or the status-strip toggle), wait for source processing to settle and then
  // start the build with the currently selected model. Manual builds or a
  // running build cancel the pending auto-build flag.
  useEffect(() => {
    if (!autoBuild || !detail || !defaultsLoaded) return;
    if (detail.building || buildingBusy) {
      setAutoBuild(false);
      return;
    }
    if (detail.sources.length === 0) return;
    const ready = detail.sources.filter((source) => source.job?.state === "topics_done").length;
    const pending = detail.sources.filter((source) => {
      const state = source.job?.state;
      return state !== "topics_done" && state !== "dead";
    }).length;
    if (pending > 0) return;
    // Processing settled: either sources are ready (build) or all failed (stop).
    setAutoBuild(false);
    if (ready > 0) {
      onBuildClick("build");
    } else {
      notify(
        "Some material could not be read. Fix the error shown above, then retry.",
        "error",
      );
    }
  }, [autoBuild, detail, defaultsLoaded, buildingBusy]);

  /** Update the selected model and clear any stale build error. */
  function onBuildModelChange(next: string) {
    setBuildModel(next);
    setBuildError(null);
  }

  /** Persist review controls in the background while keeping local values live. */
  function persistReview(next: {
    reviewMode: string;
    reviewerModel: string;
    reviewerThinking: string;
  }) {
    void api
      .saveReviewSettings({
        review_mode: next.reviewMode,
        reviewer_model: next.reviewerModel,
        reviewer_thinking: next.reviewerThinking,
      })
      .then((updated) => {
        const saved = reviewFromSettings(updated);
        setSavedReviewMode(saved.mode);
        setSavedReviewerModel(saved.model);
        setSavedReviewerThinking(saved.thinking);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        notify(`Could not save review settings: ${message}`, "error");
      });
  }

  /** Change the review mode, saving best-effort for future builds. */
  function setReviewMode(next: string) {
    if (next === reviewMode) return;
    setReviewModeState(next);
    persistReview({ reviewMode: next, reviewerModel, reviewerThinking });
  }

  /** Change the reviewer model override (empty means same as build model). */
  function setReviewerModel(next: string) {
    if (next === reviewerModel) return;
    setReviewerModelState(next);
    persistReview({ reviewMode, reviewerModel: next, reviewerThinking });
  }

  /** Change the reviewer reasoning effort, saving best-effort. */
  function setReviewerThinking(next: string) {
    if (next === reviewerThinking) return;
    setReviewerThinkingState(next);
    persistReview({ reviewMode, reviewerModel, reviewerThinking: next });
  }

  /** Dismiss the fallback modal without retrying. */
  function onDismissFallback() {
    setFallbackPrompt(null);
  }

  /** Toggle the pending auto-build flag from the status strip. */
  function onToggleAutoBuild() {
    setAutoBuild((value) => !value);
  }

  return {
    buildingBusy,
    buildError,
    buildModel,
    buildModels,
    buildThinking,
    buildModelValid,
    modelOptions,
    reviewMode,
    reviewerModel,
    reviewerThinking,
    savedReviewMode,
    savedReviewerModel,
    savedReviewerThinking,
    savingDefault,
    saveDefaultNotice,
    saveDefaultError,
    cancelling,
    autoBuild,
    fallbackPrompt,
    setAutoBuild,
    onToggleAutoBuild,
    onBuildModelChange,
    onThinkingChange: setBuildThinking,
    setReviewMode,
    setReviewerModel,
    setReviewerThinking,
    onSaveAsDefault,
    onUseDefault,
    onBuildClick,
    onCancelBuild,
    onTryDefaultModel,
    onDismissFallback,
  };
}

/** Inferred return shape of {@link useCourseBuild}. */
export type CourseBuild = ReturnType<typeof useCourseBuild>;
