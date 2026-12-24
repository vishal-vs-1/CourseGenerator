/* Unified create-course modal: name a course, stage mixed materials, create.
 *
 * Responsibilities:
 * - Render an accessible animated dialog (`AnimatedModal`) titled "Create a
 *   course" with a required course-name field (auto-suggested from staged
 *   material until edited) and the material composer tiles/dropzone.
 * - Own the staged-materials queue (multiple source types, duplicate checks
 *   across the queue, per-item remove/clear, validation errors).
 * - Own the collapsed Advanced options (Visual OCR enabled/timing/height),
 *   prefilled from `cg-create-prefs`/`defaultVisualEnabled` and remembered for
 *   the next creation.
 * - On submit: create the course, persist prefs, apply OCR settings, add each
 *   staged material sequentially with per-item progress, toast success/error
 *   summaries, call `onCreated(courseId)` and, when a YouTube URL expands to a
 *   playlist, navigate to `/courses/:id/select` with the playlist items/url.
 * - Close on Cancel/Escape/backdrop unless a submission is in flight.
 *
 * Boundaries:
 * - No course list state or refresh logic: the host Dashboard supplies
 *   `onCreated`, `onImport`, `onToast`, and `defaultVisualEnabled`. Material
 *   rules/API calls live in `components/creation/draft.ts`; field rendering
 *   lives in `components/creation/MaterialComposer.tsx`.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  Check,
  ChevronDown,
  CircleAlert,
  Clock,
  Plus,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useNavigate } from "react-router-dom";

import { api } from "../../api";
import { AnimatedModal } from "../motion";
import { ErrorBanner, ProgressBar, Spinner } from "../ui";
import {
  MATERIAL_TYPE_ICONS,
  MaterialComposer,
} from "../creation/MaterialComposer";
import {
  MATERIAL_TYPE_LABELS,
  VISUAL_HEIGHTS,
  addStagedMaterial,
  errorMessageOf,
  failureSummary,
  loadCreatePrefs,
  materialDetails,
  materialLabel,
  resolveInitialPrefs,
  saveCreatePrefs,
  suggestCourseTitle,
  validateDraft,
  validateMaterial,
  type MaterialFailure,
  type MaterialType,
  type StageResult,
  type StagedMaterial,
  type VisualTiming,
} from "../creation/draft";
import type { PlaylistItem } from "../../types";

/** Props contract consumed by the Dashboard. */
export interface CreateCourseModalProps {
  /** Whether the dialog is visible. */
  open: boolean;
  /** Close request from Cancel/Escape/backdrop/X (ignored while submitting). */
  onClose: () => void;
  /** Called with the new course id once creation + material adds finish. */
  onCreated: (courseId: string) => void;
  /** Import a backup JSON file instead of creating from scratch. */
  onImport: (file: File) => Promise<void>;
  /** Optional toast sink for success/partial-failure summaries. */
  onToast?: (message: string, tone?: "success" | "info" | "error") => void;
  /** Server default for Visual OCR when no stored preference exists. */
  defaultVisualEnabled?: boolean;
}

/** Per-material progress while the queue is being added to the new course. */
interface ItemProgress {
  status: "pending" | "adding" | "done" | "error";
  message?: string;
}

/** Chip tint per material type (matches the dashboard/source palette). */
const TYPE_CHIP: Record<MaterialType, string> = {
  youtube: "tint-rose",
  pdf: "tint-amber",
  video: "tint-indigo",
  website: "tint-sky",
  audio: "tint-violet",
  text: "tint-neutral",
};

/** Text color per progress state. */
const STATUS_CLASSES: Record<ItemProgress["status"], string> = {
  pending: "text-muted",
  adding: "text-accentink",
  done: "text-greenink",
  error: "text-roseink",
};

interface CreateCourseDialogProps {
  onRequestClose: () => void;
  onCreated: (courseId: string) => void;
  onImport: (file: File) => Promise<void>;
  onToast?: (message: string, tone?: "success" | "info" | "error") => void;
  defaultVisualEnabled: boolean;
  onSubmittingChange: (submitting: boolean) => void;
}

/**
 * Inner dialog body. Mounted only while `AnimatedModal` is open so every open
 * starts from a fresh draft while still re-reading remembered preferences.
 *
 * Args:
 *   See {@link CreateCourseDialogProps}; `onRequestClose` already guards the
 *   submitting state from the outer modal.
 *
 * Returns:
 *   The dialog form (header, scrollable body, footer).
 */
function CreateCourseDialog({
  onRequestClose,
  onCreated,
  onImport,
  onToast,
  defaultVisualEnabled,
  onSubmittingChange,
}: CreateCourseDialogProps) {
  const navigate = useNavigate();
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const titleErrorId = `${baseId}-title-error`;
  const advancedId = `${baseId}-advanced`;
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // Read stored prefs once per open; stored choices override the server default.
  const [initialPrefs] = useState(() =>
    resolveInitialPrefs(loadCreatePrefs(), defaultVisualEnabled),
  );
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [staged, setStaged] = useState<StagedMaterial[]>([]);
  // Mirror of `staged` so multiple synchronous stage calls (batch drops) see
  // earlier additions before React re-renders.
  const stagedRef = useRef<StagedMaterial[]>([]);
  // Material typed into the composer but not queued; submit includes it.
  const pendingRef = useRef<StagedMaterial | null>(null);
  const [composerKey, setComposerKey] = useState(0);
  const [activeType, setActiveType] = useState<MaterialType>(initialPrefs.lastSourceType);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [visualEnabled, setVisualEnabled] = useState(initialPrefs.visualEnabled);
  const [visualTiming, setVisualTiming] = useState<VisualTiming>(initialPrefs.visualTiming);
  const [visualHeight, setVisualHeight] = useState<number>(initialPrefs.visualHeight);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<Record<string, ItemProgress>>({});
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [importing, setImporting] = useState(false);

  // Auto-suggest the title while the user has not typed their own.
  const suggestion = useMemo(() => suggestCourseTitle(staged), [staged]);
  useEffect(() => {
    if (!titleTouched) setTitle(suggestion);
  }, [suggestion, titleTouched]);

  // Escape closes even while focus sits in an input (AnimatedModal's shared
  // Escape handler deliberately ignores typing targets); submission blocks it.
  // Non-typing targets are left to AnimatedModal so onClose fires only once.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const typing =
        Boolean(target) &&
        (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
          Boolean(target?.isContentEditable));
      if (!typing) return;
      if (submittingRef.current) return;
      event.preventDefault();
      onRequestClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onRequestClose]);

  // If the dialog unmounts mid-flight (route change), release the outer guard.
  useEffect(() => {
    return () => {
      submittingRef.current = false;
      onSubmittingChange(false);
    };
  }, [onSubmittingChange]);

  /** Remember the composer's unqueued material for submit. */
  const handlePendingChange = useCallback((item: StagedMaterial | null) => {
    pendingRef.current = item;
  }, []);

  /** Validate a candidate against the queue and append it when valid. */
  function handleStage(item: StagedMaterial): StageResult {
    if (submittingRef.current) {
      return { ok: false, error: "The course is being created — wait for it to finish." };
    }
    const error = validateMaterial(item, stagedRef.current);
    if (error) return { ok: false, error };
    const next = [...stagedRef.current, item];
    stagedRef.current = next;
    setStaged(next);
    setItemErrors({});
    setSubmitError(null);
    return { ok: true };
  }

  /** Remove one staged material from the queue. */
  function removeStaged(id: string) {
    if (submittingRef.current) return;
    const next = stagedRef.current.filter((item) => item.id !== id);
    stagedRef.current = next;
    setStaged(next);
    setItemErrors((prev) => {
      if (!(id in prev)) return prev;
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
    setSubmitError(null);
  }

  /** Clear the staged queue (only available before submitting). */
  function clearStaged() {
    if (submittingRef.current) return;
    stagedRef.current = [];
    setStaged([]);
    setItemErrors({});
    setSubmitError(null);
  }

  /**
   * Import a backup picked from the footer link; host failures (e.g. invalid
   * JSON) surface inline in the modal because the host re-throws them.
   */
  async function handleImportFile(file: File) {
    if (importing || submittingRef.current) return;
    setImporting(true);
    setSubmitError(null);
    try {
      await onImport(file);
    } catch (error: unknown) {
      setSubmitError(errorMessageOf(error));
    } finally {
      setImporting(false);
    }
  }

  /** Create the course, apply settings, then add every staged material. */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return;
    if (pendingRef.current) {
      // A pasted link counts even when "Add to queue" was never pressed.
      const result = handleStage(pendingRef.current);
      if (!result.ok) {
        setSubmitError(result.error);
        return;
      }
      pendingRef.current = null;
      setComposerKey((key) => key + 1); // remount the composer with empty fields
    }
    const items = stagedRef.current;
    // The suggestion for a just-queued item reaches `title` only after a render.
    const courseTitle = title.trim() || (titleTouched ? "" : suggestCourseTitle(items));
    const validation = validateDraft(courseTitle, items);
    setTitleError(validation.titleError);
    setItemErrors(validation.itemErrors);
    if (!validation.ok) {
      // Validation messages render inline (title field / queue rows); the top
      // banner is reserved for API/import failures so errors are never doubled.
      setSubmitError(null);
      if (validation.titleError) titleInputRef.current?.focus();
      return;
    }
    const trimmedTitle = courseTitle;
    const nextPrefs = {
      visualEnabled,
      visualTiming,
      visualHeight,
      lastSourceType: activeType,
    };
    setSubmitError(null);
    submittingRef.current = true;
    setSubmitting(true);
    onSubmittingChange(true);

    let courseId: string;
    try {
      const created = await api.createCourse(trimmedTitle, visualEnabled);
      courseId = created.id;
    } catch (error: unknown) {
      // Course creation failed: stay open so the learner can retry or edit.
      setSubmitError(errorMessageOf(error));
      submittingRef.current = false;
      setSubmitting(false);
      onSubmittingChange(false);
      return;
    }

    // Remember choices once a course exists, even if some adds fail below.
    saveCreatePrefs(nextPrefs);

    // Apply OCR timing/height to the new course so staged ingestion honours
    // them immediately. Non-fatal: server defaults stay if this call fails.
    try {
      if (typeof api.setCourseVisual === "function") {
        await api.setCourseVisual(courseId, visualEnabled, visualTiming, visualHeight);
      }
    } catch {
      /* non-fatal: Course settings can still change OCR options later */
    }

    const failures: MaterialFailure[] = [];
    // Holder object keeps the handoff mutable across the sequential loop for TS.
    const handoffRef: { value: { items: PlaylistItem[]; url: string } | null } = {
      value: null,
    };

    if (items.length > 0) {
      setProgress(Object.fromEntries(items.map((item) => [item.id, { status: "pending" }])));
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        setActiveIndex(index);
        setProgress((prev) => ({ ...prev, [item.id]: { status: "adding" } }));
        try {
          const result = await addStagedMaterial(courseId, item);
          if (result.kind === "playlist") {
            if (handoffRef.value === null) {
              handoffRef.value = { items: result.items, url: result.url };
            } else {
              // Only one Select-page handoff fits one creation; flag the rest
              // so the learner can pick their videos from Course settings.
              const message = "Select videos for this playlist from Course settings.";
              failures.push({ label: materialLabel(item), message });
              setProgress((prev) => ({
                ...prev,
                [item.id]: { status: "error", message },
              }));
              continue;
            }
          }
          setProgress((prev) => ({ ...prev, [item.id]: { status: "done" } }));
        } catch (error: unknown) {
          const message = errorMessageOf(error);
          failures.push({ label: materialLabel(item), message });
          setProgress((prev) => ({
            ...prev,
            [item.id]: { status: "error", message },
          }));
        }
      }
      setActiveIndex(null);
    }

    if (failures.length > 0) {
      onToast?.(`Created “${trimmedTitle}”, but ${failureSummary(failures)}`, "error");
    } else if (items.length > 0) {
      onToast?.(
        `Created “${trimmedTitle}” and added ${items.length} material${items.length === 1 ? "" : "s"}.`,
        "success",
      );
    } else {
      onToast?.(`Created “${trimmedTitle}”.`, "success");
    }

    submittingRef.current = false;
    setSubmitting(false);
    onSubmittingChange(false);

    const handoff = handoffRef.value;
    if (handoff !== null) {
      // Playlist handoff: close the modal and route directly to Select. The
      // host's onCreated typically reloads the library before navigating to
      // the course workspace, which would otherwise override this navigation
      // and skip video selection; the library refetches when revisited.
      onRequestClose();
      navigate(`/courses/${courseId}/select?url=${encodeURIComponent(handoff.url)}`, {
        state: { items: handoff.items, url: handoff.url },
      });
      return;
    }
    // No playlist handoff: the host closes the modal, refreshes, and opens the
    // new course (or the library if it chooses to stay).
    onCreated(courseId);
  }

  const completedCount = Object.values(progress).filter(
    (entry) => entry.status === "done" || entry.status === "error",
  ).length;
  const activeStaged =
    activeIndex !== null && staged.length > 0
      ? staged[Math.min(activeIndex, staged.length - 1)]
      : null;
  const visualSummary = visualEnabled
    ? `Visual OCR on · ${visualTiming === "during" ? "during ingestion" : "after notes"} · ${visualHeight}p`
    : "Visual OCR off";

  return (
    <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <header className="border-line flex items-start gap-3 border-b px-5 py-4 sm:px-6">
        <div className="min-w-0 flex-1">
          <p className="eyebrow">New course</p>
          <h2 className="text-ink mt-0.5 text-xl font-semibold tracking-tight">
            Create a course
          </h2>
          <p className="text-muted mt-1 text-xs leading-relaxed">
            Name it, stage any mix of material, and start studying. Everything can be changed
            later in Course settings.
          </p>
        </div>
        <button
          type="button"
          className="btn-quiet shrink-0 !px-2 !py-1"
          aria-label="Close dialog"
          disabled={submitting}
          onClick={onRequestClose}
        >
          <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 sm:px-6">
        {submitError ? <ErrorBanner message={submitError} /> : null}

        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <label htmlFor={titleId} className="text-ink text-sm font-semibold">
              Course name
            </label>
            {!titleTouched && title ? (
              <span className="text-faint text-[11px]">Suggested from your material — edit anytime</span>
            ) : null}
          </div>
          <input
            id={titleId}
            ref={titleInputRef}
            type="text"
            className="input mt-1.5"
            placeholder="e.g. Operating Systems, Rust Ownership, Linear algebra…"
            value={title}
            required
            autoFocus
            autoComplete="off"
            disabled={submitting}
            aria-invalid={Boolean(titleError)}
            aria-describedby={titleError ? titleErrorId : undefined}
            onChange={(event) => {
              setTitle(event.target.value);
              setTitleTouched(true);
              setTitleError(null);
              setSubmitError(null);
            }}
          />
          {titleError ? (
            <p id={titleErrorId} role="alert" className="text-roseink mt-1.5 text-xs">
              {titleError}
            </p>
          ) : null}
        </div>

        <div>
          <h3 className="text-ink mb-2 text-sm font-semibold">Add material</h3>
          <MaterialComposer
            key={composerKey}
            activeType={activeType}
            onTypeChange={setActiveType}
            onStage={handleStage}
            onPendingChange={handlePendingChange}
            disabled={submitting}
          />
        </div>

        <section aria-label="Staged materials" className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-ink text-sm font-semibold">
              Materials to add{" "}
              <span className="text-muted font-normal">({staged.length})</span>
            </h3>
            {staged.length > 0 && !submitting ? (
              <button type="button" className="btn-quiet ml-auto text-xs" onClick={clearStaged}>
                Clear all
              </button>
            ) : null}
          </div>

          {staged.length === 0 ? (
            <p className="border-line bg-surface2/40 text-muted rounded-lg border border-dashed px-3 py-2.5 text-xs leading-relaxed">
              No materials staged yet. Add as many as you like above, or create the course now and
              add material later.
            </p>
          ) : (
            <>
              {submitting ? (
                <div
                  className="border-line bg-surface space-y-1.5 rounded-lg border px-3 py-2.5"
                  role="status"
                  aria-live="polite"
                >
                  <div className="text-ink2 flex items-center gap-2 text-xs">
                    <Spinner className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">
                      {activeStaged
                        ? `Adding “${materialLabel(activeStaged)}” (${Math.min((activeIndex ?? 0) + 1, staged.length)} of ${staged.length})…`
                        : "Finishing up…"}
                    </span>
                    <span className="text-muted shrink-0 tabular-nums">
                      {completedCount}/{staged.length}
                    </span>
                  </div>
                  <ProgressBar
                    pct={staged.length > 0 ? (completedCount / staged.length) * 100 : 0}
                  />
                </div>
              ) : null}

              <ul className="space-y-1.5">
                {staged.map((item) => {
                  const status = progress[item.id];
                  const validationError = itemErrors[item.id];
                  const failureMessage =
                    status?.status === "error" ? status.message : undefined;
                  const Icon = MATERIAL_TYPE_ICONS[item.type];
                  const label = materialLabel(item);
                  const details = materialDetails(item);
                  return (
                    <li
                      key={item.id}
                      className="border-line bg-surface rounded-lg border px-3 py-2"
                    >
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`chip ${TYPE_CHIP[item.type]} shrink-0 !px-2 !py-0.5 text-[10px]`}
                        >
                          <Icon className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                          {MATERIAL_TYPE_LABELS[item.type]}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span
                            className="text-ink block truncate text-xs font-medium"
                            title={label}
                          >
                            {label}
                          </span>
                          <span
                            className="text-muted block truncate text-[11px]"
                            title={details}
                          >
                            {details}
                          </span>
                        </span>
                        {status ? (
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 text-[11px] ${STATUS_CLASSES[status.status]}`}
                          >
                            {status.status === "adding" ? (
                              <Spinner className="h-3 w-3" />
                            ) : status.status === "done" ? (
                              <Check className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
                            ) : status.status === "error" ? (
                              <CircleAlert
                                className="h-3 w-3"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                            ) : (
                              <Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                            )}
                            {status.status === "pending"
                              ? "Queued"
                              : status.status === "adding"
                                ? "Adding…"
                                : status.status === "done"
                                  ? "Added"
                                  : "Failed"}
                          </span>
                        ) : null}
                        {!submitting ? (
                          <button
                            type="button"
                            className="btn-quiet shrink-0 !px-1.5 !py-1 text-[11px]"
                            aria-label={`Remove ${label}`}
                            onClick={() => removeStaged(item.id)}
                          >
                            <Trash2
                              className="h-3.5 w-3.5"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            Remove
                          </button>
                        ) : null}
                      </div>
                      {validationError ? (
                        <p role="alert" className="text-roseink mt-1.5 text-[11px] leading-relaxed">
                          {validationError}
                        </p>
                      ) : failureMessage ? (
                        <p role="alert" className="text-roseink mt-1.5 text-[11px] leading-relaxed">
                          Could not add: {failureMessage}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>

        <section aria-label="Advanced options">
          <button
            type="button"
            aria-expanded={advancedOpen}
            aria-controls={advancedId}
            disabled={submitting}
            onClick={() => setAdvancedOpen((prev) => !prev)}
            className="border-line bg-surface2/40 hover:border-linestrong flex w-full items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-60"
          >
            <SlidersHorizontal
              className="text-muted h-4 w-4 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="text-ink block text-sm font-medium">Advanced options</span>
              <span className="text-muted block text-[11px]">{visualSummary}</span>
            </span>
            <ChevronDown
              className={`text-muted h-4 w-4 shrink-0 transition-transform ${advancedOpen ? "rotate-180" : ""}`}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </button>

          {advancedOpen ? (
            <div
              id={advancedId}
              className="border-line bg-surface2/40 mt-2 space-y-3 rounded-lg border p-3.5"
            >
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  className="accent-accent mt-0.5 h-4 w-4 rounded"
                  checked={visualEnabled}
                  disabled={submitting}
                  onChange={(event) => setVisualEnabled(event.target.checked)}
                />
                <span>
                  <span className="text-ink block text-sm font-medium">Visual OCR</span>
                  <span className="text-muted block text-xs leading-relaxed">
                    Read slide text from video frames and scanned PDF pages. Slower, but useful
                    for slide-heavy courses.
                  </span>
                </span>
              </label>
              <div className="flex flex-wrap gap-3">
                <label className="text-muted text-xs">
                  OCR timing
                  <select
                    aria-label="OCR timing"
                    className="input mt-1 block !w-auto !py-1.5 text-xs"
                    value={visualTiming}
                    disabled={submitting || !visualEnabled}
                    onChange={(event) => setVisualTiming(event.target.value as VisualTiming)}
                  >
                    <option value="during">During ingestion</option>
                    <option value="after">After notes (on request)</option>
                  </select>
                </label>
                <label className="text-muted text-xs">
                  Video frame height
                  <select
                    aria-label="OCR video height"
                    className="input mt-1 block !w-auto !py-1.5 text-xs"
                    value={visualHeight}
                    disabled={submitting || !visualEnabled}
                    onChange={(event) => setVisualHeight(Number(event.target.value))}
                  >
                    {VISUAL_HEIGHTS.map((height) => (
                      <option key={height} value={height}>
                        {height}p
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="text-faint text-[11px] leading-relaxed">
                Remembered for your next course; change these anytime in Course settings.
              </p>
            </div>
          ) : null}
        </section>
      </div>

      <footer className="border-line bg-surface flex flex-wrap items-center gap-2 border-t px-5 py-3.5 sm:px-6">
        <input
          ref={importInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          disabled={submitting || importing}
          aria-label="Import backup file"
          onChange={(event) => {
            const file = event.target.files?.[0] ?? null;
            event.target.value = "";
            if (file) void handleImportFile(file);
          }}
        />
        <button
          type="button"
          className="btn-quiet text-xs"
          disabled={submitting || importing}
          title="Import a full course backup (.json) instead"
          onClick={() => importInputRef.current?.click()}
        >
          {importing ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <Upload className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          Import backup
        </button>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            className="btn-ghost !py-2 text-sm"
            disabled={submitting}
            onClick={onRequestClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn-primary !py-2 text-sm"
            disabled={submitting}
            aria-busy={submitting}
          >
            {submitting ? (
              <Spinner className="h-4 w-4" />
            ) : (
              <Plus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            )}
            Create course
          </button>
        </div>
      </footer>
    </form>
  );
}

/**
 * Render the unified create-course dialog.
 *
 * Args:
 *   open: Whether the dialog is open.
 *   onClose: Called on Cancel/X/Escape/backdrop while not submitting.
 *   onCreated: Called with the new course id after creation finishes.
 *   onImport: Import handler for a backup JSON picked from the footer link.
 *   onToast: Optional toast sink for completion/partial-failure feedback.
 *   defaultVisualEnabled: Server default Visual OCR flag.
 *
 * Returns:
 *   An `AnimatedModal` portal containing a fresh dialog while `open` is true.
 */
export function CreateCourseModal({
  open,
  onClose,
  onCreated,
  onImport,
  onToast,
  defaultVisualEnabled = false,
}: CreateCourseModalProps) {
  // The dialog reports submitting state so backdrop clicks cannot dismiss it
  // mid-flight; reset whenever `open` toggles so a stale guard never sticks.
  const busyRef = useRef(false);
  const handleSubmittingChange = useCallback((value: boolean) => {
    busyRef.current = value;
  }, []);
  const handleRequestClose = useCallback(() => {
    if (!busyRef.current) onClose();
  }, [onClose]);
  useEffect(() => {
    busyRef.current = false;
  }, [open]);

  return (
    <AnimatedModal
      open={open}
      onClose={handleRequestClose}
      ariaLabel="Create a course"
      className="panel flex max-h-[min(92vh,52rem)] max-w-2xl flex-col overflow-hidden"
    >
      <CreateCourseDialog
        onRequestClose={handleRequestClose}
        onCreated={onCreated}
        onImport={onImport}
        onToast={onToast}
        defaultVisualEnabled={defaultVisualEnabled}
        onSubmittingChange={handleSubmittingChange}
      />
    </AnimatedModal>
  );
}

export default CreateCourseModal;
