/* Duplicate-topic review and safe merge dialog for the Materials view.
 *
 * Responsibilities:
 * - List duplicate groups by titles and reason (never a misleading confidence
 *   score), and lazily fetch a side-by-side merge preview when a group is
 *   selected.
 * - Let the learner choose lesson-content and personal-note merge modes before
 *   confirming, defaulting to preserving all user-authored content.
 * - Execute exactly one `api.mergeTopics` request per confirm, surface errors
 *   inline, and offer an undo action when the server returns a merge id.
 *
 * Boundaries:
 * - All API work goes through `api`; the parent reloads course detail and
 *   duplicate groups through `onChanged`. No confidence math or client-side
 *   merge logic lives here.
 */

import { Select } from "../Select";
import { useEffect, useId, useState } from "react";
import { LoaderCircle, Undo2, X } from "lucide-react";

import { api } from "../../api";
import type {
  DuplicateTopicGroup,
  MergePreview,
  MergeTopicOptions,
  MergeTopicSide,
} from "../../types";
import { AnimatedModal } from "../motion";
import { Spinner } from "../ui";
import type { CourseNotify } from "./useCourseData";

/** Props for {@link TopicMergeDialog}. */
export interface TopicMergeDialogProps {
  courseId: string;
  open: boolean;
  /** Duplicate groups loaded lazily by the Materials view. */
  groups: DuplicateTopicGroup[];
  onClose: () => void;
  /** Reload course content and duplicate groups after merge/undo. */
  onChanged: () => void | Promise<void>;
  /** Optional toast channel for success/undo notices. */
  onToast?: CourseNotify;
}

/** Lesson-content merge choices mapped onto the API's content_mode field. */
const CONTENT_OPTIONS: Array<{
  value: NonNullable<MergeTopicOptions["content_mode"]>;
  label: string;
}> = [
  { value: "combine", label: "Combine both" },
  { value: "keep_source", label: "Keep source" },
  { value: "keep_target", label: "Keep target" },
];

/** Personal-note merge choices mapped onto the API's personal_notes_mode field. */
const PERSONAL_NOTE_OPTIONS: Array<{
  value: NonNullable<MergeTopicOptions["personal_notes_mode"]>;
  label: string;
}> = [
  { value: "preserve_both", label: "Preserve both" },
  { value: "keep_source", label: "Keep source" },
  { value: "keep_target", label: "Keep target" },
];

type ContentMode = NonNullable<MergeTopicOptions["content_mode"]>;
type PersonalNotesMode = NonNullable<MergeTopicOptions["personal_notes_mode"]>;

/** Extract a readable message from an unknown thrown value. */
function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return "Something went wrong. Please try again.";
}

/** Render one topic's merge preview card (lesson, personal notes, counts). */
function TopicPreviewCard({
  label,
  side,
}: {
  label: string;
  side: MergeTopicSide;
}) {
  return (
    <section
      className="border-line bg-surface2/50 min-w-0 rounded-lg border p-3"
      aria-label={`${label}: ${side.title}`}
    >
      <p className="text-faint text-[10px] font-semibold tracking-wide uppercase">{label}</p>
      <h4 className="text-ink mt-0.5 text-sm font-semibold break-words">{side.title}</h4>
      <div className="mt-2 space-y-2.5 text-xs">
        <div>
          <p className="text-muted text-[11px] font-semibold">Lesson content</p>
          {side.note_summary ? (
            <p className="text-ink2 mt-0.5 line-clamp-4 whitespace-pre-line">
              {side.note_summary}
            </p>
          ) : (
            <p className="text-faint mt-0.5 italic">No lesson content</p>
          )}
          {side.note_section_count > 0 ? (
            <p className="text-faint mt-0.5 tabular-nums">
              {side.note_section_count} section{side.note_section_count === 1 ? "" : "s"}
            </p>
          ) : null}
        </div>
        <div>
          <p className="text-muted text-[11px] font-semibold">Personal notes</p>
          {side.personal_note ? (
            <p className="text-ink2 mt-0.5 line-clamp-4 whitespace-pre-line">
              {side.personal_note}
            </p>
          ) : (
            <p className="text-faint mt-0.5 italic">No personal notes</p>
          )}
        </div>
        <dl className="border-line grid grid-cols-3 gap-1 border-t pt-2 text-center">
          <div>
            <dt className="text-faint text-[10px]">Questions</dt>
            <dd className="text-ink font-semibold tabular-nums">{side.questions_count}</dd>
          </div>
          <div>
            <dt className="text-faint text-[10px]">Bookmarks</dt>
            <dd className="text-ink font-semibold tabular-nums">{side.bookmarks_count}</dd>
          </div>
          <div>
            <dt className="text-faint text-[10px]">Highlights</dt>
            <dd className="text-ink font-semibold tabular-nums">{side.highlights_count}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

/**
 * Render the duplicate-topic review modal.
 *
 * Args:
 *   props: Course id, open state, duplicate groups, and callbacks.
 *
 * Returns:
 *   An accessible modal listing duplicate groups with preview, merge options,
 *   single-request merge confirmation, and undo when available.
 */
export function TopicMergeDialog({
  courseId,
  open,
  groups,
  onClose,
  onChanged,
  onToast,
}: TopicMergeDialogProps) {
  const contentGroupName = useId();
  const notesGroupName = useId();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [sourceId, setSourceId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [contentMode, setContentMode] = useState<ContentMode>("combine");
  const [personalNotesMode, setPersonalNotesMode] =
    useState<PersonalNotesMode>("preserve_both");
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [merging, setMerging] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    mergeId: string | null;
    sourceTitle: string;
    targetTitle: string;
  } | null>(null);

  const safeIndex = groups.length > 0 ? Math.min(selectedIndex, groups.length - 1) : 0;
  const selectedGroup = groups[safeIndex] ?? null;
  const selectedGroupKey = selectedGroup ? selectedGroup.topic_ids.join("|") : "";
  const canUndo =
    Boolean(result?.mergeId) && typeof api.undoTopicMerge === "function";

  // Clear transient merge state once the dialog closes so reopening starts
  // from a clean default selection.
  useEffect(() => {
    if (open) return;
    setSelectedIndex(0);
    setSourceId("");
    setTargetId("");
    setContentMode("combine");
    setPersonalNotesMode("preserve_both");
    setPreview(null);
    setPreviewError(null);
    setMergeError(null);
    setResult(null);
    setMerging(false);
    setUndoing(false);
  }, [open]);

  // Keep the selection index valid when groups shrink after a merge.
  useEffect(() => {
    if (!open) return;
    setSelectedIndex((current) => (current < groups.length ? current : 0));
  }, [open, groups.length]);

  // Default to merging the second topic into the first, matching the group's
  // returned ordering, and reset modes whenever a different group is chosen.
  useEffect(() => {
    if (!open || !selectedGroup) {
      setSourceId("");
      setTargetId("");
      setPreview(null);
      return;
    }
    const [first, second] = selectedGroup.topic_ids;
    setTargetId(first ?? "");
    setSourceId(second ?? "");
    setContentMode("combine");
    setPersonalNotesMode("preserve_both");
    setMergeError(null);
    // The group key captures the topic ids; titles/reasons do not reset modes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedGroupKey]);

  // Lazily fetch the side-by-side preview whenever the selected pair changes.
  useEffect(() => {
    if (!open || !sourceId || !targetId || sourceId === targetId) {
      setPreview(null);
      setPreviewLoading(false);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    api
      .previewTopicMerge(courseId, sourceId, targetId)
      .then((payload) => {
        if (!cancelled) setPreview(payload);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(errorMessage(err));
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, courseId, sourceId, targetId, previewNonce]);

  /** Close unless a merge/undo request is still in flight. */
  function handleClose() {
    if (merging || undoing) return;
    onClose();
  }

  /** Resolve a topic title from the loaded preview or the group descriptors. */
  function titleFor(topicId: string): string {
    if (preview?.source.id === topicId) return preview.source.title;
    if (preview?.target.id === topicId) return preview.target.title;
    if (selectedGroup) {
      const index = selectedGroup.topic_ids.indexOf(topicId);
      if (index >= 0 && selectedGroup.titles[index]) return selectedGroup.titles[index];
    }
    return topicId;
  }

  /** Execute exactly one merge request with the chosen content options. */
  async function onConfirmMerge() {
    if (merging || !selectedGroup || !sourceId || !targetId || sourceId === targetId) return;
    setMerging(true);
    setMergeError(null);
    const sourceTitle = titleFor(sourceId);
    const targetTitle = titleFor(targetId);
    try {
      const response = await api.mergeTopics(courseId, sourceId, targetId, {
        content_mode: contentMode,
        personal_notes_mode: personalNotesMode,
      });
      setResult({
        mergeId: response?.merge_id ?? null,
        sourceTitle,
        targetTitle,
      });
      onToast?.("Topics merged.", "success");
      await Promise.resolve(onChanged()).catch(() => undefined);
    } catch (err: unknown) {
      setMergeError(errorMessage(err));
    } finally {
      setMerging(false);
    }
  }

  /** Undo the last merge when the server returned a merge id. */
  async function onUndo() {
    if (!result?.mergeId || undoing || typeof api.undoTopicMerge !== "function") return;
    setUndoing(true);
    setMergeError(null);
    try {
      await api.undoTopicMerge(courseId, result.mergeId);
      setResult(null);
      onToast?.("Merge undone.", "success");
      await Promise.resolve(onChanged()).catch(() => undefined);
    } catch (err: unknown) {
      setMergeError(errorMessage(err));
    } finally {
      setUndoing(false);
    }
  }

  const pairValid = Boolean(sourceId && targetId && sourceId !== targetId);

  return (
    <AnimatedModal
      open={open}
      onClose={handleClose}
      ariaLabel="Review duplicate topics"
      className="max-w-4xl rounded-xl"
    >
      <div className="max-h-[88vh] overflow-y-auto p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-ink text-lg font-semibold tracking-tight">Merge topics</h2>
            <p className="text-muted mt-0.5 text-xs leading-relaxed">
              Compare both topics and choose how to combine lesson content and personal notes.
            </p>
          </div>
          <button
            type="button"
            className="btn-quiet shrink-0 !p-1"
            aria-label="Close merge review"
            onClick={handleClose}
            disabled={merging || undoing}
          >
            <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        {result ? (
          <div
            role="status"
            className="tint-green mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
          >
            <span className="min-w-0 flex-1">
              Merged “{result.sourceTitle}” into “{result.targetTitle}”.
            </span>
            {canUndo ? (
              <button
                type="button"
                className="btn-ghost !h-7 !px-2.5 !py-0 text-xs"
                disabled={undoing}
                onClick={() => void onUndo()}
              >
                {undoing ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Undo2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                )}
                {undoing ? "Undoing…" : "Undo merge"}
              </button>
            ) : null}
          </div>
        ) : null}

        {mergeError ? (
          <p role="alert" className="tint-rose mt-4 rounded-lg border px-3 py-2 text-xs">
            {mergeError}
          </p>
        ) : null}

        {groups.length === 0 ? (
          <p className="text-muted mt-5 text-sm">No possible duplicate groups left.</p>
        ) : (
          <div className="mt-4 grid gap-4 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
            <div className="min-w-0">
              <h3 className="text-ink2 text-xs font-semibold">Possible duplicates</h3>
              <ul className="mt-2 space-y-1.5" aria-label="Duplicate groups">
                {groups.map((group, index) => {
                  const active = index === safeIndex;
                  return (
                    <li key={group.topic_ids.join("-")}>
                      <button
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setSelectedIndex(index);
                          setMergeError(null);
                        }}
                        className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                          active
                            ? "border-accent bg-accentsoft"
                            : "border-line hover:bg-hover"
                        }`}
                      >
                        <span className="text-ink block truncate text-xs font-medium">
                          {group.titles.join(" ↔ ")}
                        </span>
                        <span className="text-muted mt-0.5 block text-[11px] leading-snug">
                          {group.reason}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="min-w-0">
              {selectedGroup ? (
                <>
                  {selectedGroup.topic_ids.length > 2 ? (
                    <div className="mb-3 grid gap-2 sm:grid-cols-2">
                      <label className="text-muted text-xs">
                        Merge from
                        <Select
                          className="input mt-1 !py-1.5 text-xs"
                          aria-label="Source topic"
                          value={sourceId}
                          disabled={merging}
                          onChange={(event) => {
                            const next = event.target.value;
                            setSourceId(next);
                            if (next === targetId) {
                              const other = selectedGroup.topic_ids.find((id) => id !== next);
                              if (other) setTargetId(other);
                            }
                          }}
                        >
                          {selectedGroup.topic_ids.map((id, index) => (
                            <option key={id} value={id}>
                              {selectedGroup.titles[index] ?? id}
                            </option>
                          ))}
                        </Select>
                      </label>
                      <label className="text-muted text-xs">
                        Keep as target
                        <Select
                          className="input mt-1 !py-1.5 text-xs"
                          aria-label="Target topic"
                          value={targetId}
                          disabled={merging}
                          onChange={(event) => {
                            const next = event.target.value;
                            setTargetId(next);
                            if (next === sourceId) {
                              const other = selectedGroup.topic_ids.find((id) => id !== next);
                              if (other) setSourceId(other);
                            }
                          }}
                        >
                          {selectedGroup.topic_ids.map((id, index) => (
                            <option key={id} value={id}>
                              {selectedGroup.titles[index] ?? id}
                            </option>
                          ))}
                        </Select>
                      </label>
                    </div>
                  ) : (
                    <p className="text-muted mb-3 text-xs">
                      Reason: <span className="text-ink2">{selectedGroup.reason}</span>
                    </p>
                  )}

                  {previewLoading ? (
                    <div className="text-muted flex items-center gap-2 py-6 text-xs">
                      <Spinner className="h-4 w-4" /> Loading comparison…
                    </div>
                  ) : previewError ? (
                    <div
                      role="alert"
                      className="tint-rose flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                    >
                      <span className="min-w-0 flex-1">
                        Couldn’t load the merge preview: {previewError}
                      </span>
                      <button
                        type="button"
                        className="btn-ghost !h-7 !px-2.5 !py-0 text-xs"
                        onClick={() => setPreviewNonce((value) => value + 1)}
                      >
                        Retry
                      </button>
                    </div>
                  ) : preview ? (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <TopicPreviewCard label="Merge from" side={preview.source} />
                        <TopicPreviewCard label="Keep" side={preview.target} />
                      </div>
                      <p className="text-muted mt-2 text-[11px] tabular-nums">
                        Combined: {preview.source.questions_count + preview.target.questions_count}{" "}
                        questions ·{" "}
                        {preview.source.bookmarks_count + preview.target.bookmarks_count}{" "}
                        bookmarks ·{" "}
                        {preview.source.highlights_count + preview.target.highlights_count}{" "}
                        highlights
                      </p>
                    </>
                  ) : null}

                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    <fieldset
                      className="border-line rounded-lg border p-3"
                      disabled={merging}
                    >
                      <legend className="text-ink px-1 text-xs font-semibold">
                        Lesson content
                      </legend>
                      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                        {CONTENT_OPTIONS.map((option) => (
                          <label
                            key={option.value}
                            className="text-ink2 inline-flex items-center gap-1.5 text-xs"
                          >
                            <input
                              type="radio"
                              name={contentGroupName}
                              value={option.value}
                              checked={contentMode === option.value}
                              onChange={() => setContentMode(option.value)}
                            />
                            {option.label}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <fieldset
                      className="border-line rounded-lg border p-3"
                      disabled={merging}
                    >
                      <legend className="text-ink px-1 text-xs font-semibold">
                        Personal notes
                      </legend>
                      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                        {PERSONAL_NOTE_OPTIONS.map((option) => (
                          <label
                            key={option.value}
                            className="text-ink2 inline-flex items-center gap-1.5 text-xs"
                          >
                            <input
                              type="radio"
                              name={notesGroupName}
                              value={option.value}
                              checked={personalNotesMode === option.value}
                              onChange={() => setPersonalNotesMode(option.value)}
                            />
                            {option.label}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  </div>

                  <div className="border-line mt-4 flex flex-wrap items-center justify-end gap-2 border-t pt-3">
                    <button
                      type="button"
                      className="btn-quiet !px-3 !py-1.5 text-xs"
                      disabled={merging || undoing}
                      onClick={handleClose}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn-primary !h-8 !px-3.5 !py-0 text-xs"
                      disabled={merging || !pairValid}
                      onClick={() => void onConfirmMerge()}
                    >
                      {merging ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : null}
                      {merging ? "Merging…" : "Merge topics"}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </AnimatedModal>
  );
}
