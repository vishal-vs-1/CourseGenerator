/* Personal notes editor shown under the generated note in the Learn reader.
 *
 * Responsibilities:
 * - Load the learner's private note for the active topic via
 *   `api.getPersonalNote` and persist edits with `api.savePersonalNote`.
 * - Autosave after a short debounce and offer an explicit Save button; a
 *   failed save shows the error with a Retry action and never retries in a
 *   loop until the learner edits or clicks Retry.
 * - Keep the personal note visually and structurally separate from generated
 *   note content so it can never overwrite AI notes.
 *
 * Boundaries:
 * - Renders one section; topic/note state and selection handling stay in
 *   TopicReader, and persistence goes through the existing API client. */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, NotebookPen, RefreshCw } from "lucide-react";

import { api } from "../../api";
import { ErrorBanner, Spinner } from "../ui";

/** Props for {@link PersonalNotesPanel}. */
export interface PersonalNotesPanelProps {
  /** Owning course id. */
  courseId: string;
  /** Active topic id; changing it reloads that topic's personal note. */
  topicId: string;
  /** Debounce window before autosave runs, in milliseconds. */
  autosaveDelayMs?: number;
}

/** Convert an unknown thrown value into readable text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Render the "My notes" editor for the active topic.
 *
 * Args:
 *   courseId: Owning course id.
 *   topicId: Topic whose personal note is edited.
 *   autosaveDelayMs: Debounce delay for autosave (defaults to 900 ms).
 *
 * Returns:
 *   A labelled section containing loading/error states, the textarea, and
 *   save status/actions.
 */
export function PersonalNotesPanel({
  courseId,
  topicId,
  autosaveDelayMs = 900,
}: PersonalNotesPanelProps) {
  const inputId = useId();
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  // Track the render-current course/topic synchronously so late responses for
  // a previous scope are discarded without waiting for an effect.
  const scopeKey = `${courseId}:${topicId}`;
  const activeScopeRef = useRef(scopeKey);
  activeScopeRef.current = scopeKey;
  const savingRef = useRef(false);
  // Monotonic token invalidates in-flight saves when the topic/scope changes,
  // so an old save's finally block cannot clear a new topic's saving flag.
  const saveTokenRef = useRef(0);
  // Last content value that was attempted; prevents an autosave retry loop
  // after a failed save while still allowing a new edit to trigger autosave.
  const lastAttemptRef = useRef<string | null>(null);

  // Load the personal note whenever the topic or retry counter changes.
  useEffect(() => {
    let cancelled = false;
    saveTokenRef.current += 1;
    savingRef.current = false;
    setSaving(false);
    setLoading(true);
    setLoadError(null);
    setSaveError(null);
    setSavedNotice(false);
    lastAttemptRef.current = null;
    api
      .getPersonalNote(courseId, topicId)
      .then((payload) => {
        if (cancelled || activeScopeRef.current !== `${courseId}:${topicId}`) return;
        const loaded = payload.content ?? "";
        setContent(loaded);
        setSavedContent(loaded);
        setSavedNotice(Boolean(payload.updated_at) && loaded.length > 0);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled || activeScopeRef.current !== `${courseId}:${topicId}`) return;
        setLoadError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, topicId, reloadTick]);

  const persist = useCallback(
    async (value: string, targetTopicId: string) => {
      if (savingRef.current) return;
      const targetScope = `${courseId}:${targetTopicId}`;
      const token = ++saveTokenRef.current;
      savingRef.current = true;
      setSaving(true);
      setSaveError(null);
      setSavedNotice(false);
      try {
        await api.savePersonalNote(courseId, targetTopicId, value);
        if (activeScopeRef.current !== targetScope || saveTokenRef.current !== token) {
          return;
        }
        setSavedContent(value);
        setSavedNotice(true);
      } catch (err: unknown) {
        if (activeScopeRef.current !== targetScope || saveTokenRef.current !== token) {
          return;
        }
        setSaveError(errorMessage(err));
      } finally {
        if (saveTokenRef.current === token) {
          savingRef.current = false;
          if (activeScopeRef.current === targetScope) setSaving(false);
        }
      }
    },
    [courseId],
  );

  // Debounced autosave: only when there are unsaved edits and the last failed
  // attempt is not for this exact text (manual Retry handles that case).
  useEffect(() => {
    if (loading || loadError || saving) return;
    if (content === savedContent) return;
    if (lastAttemptRef.current === content) return;
    const timer = window.setTimeout(() => {
      lastAttemptRef.current = content;
      void persist(content, topicId);
    }, autosaveDelayMs);
    return () => window.clearTimeout(timer);
  }, [
    content,
    savedContent,
    loading,
    loadError,
    saving,
    topicId,
    autosaveDelayMs,
    persist,
  ]);

  function saveNow() {
    if (loading || saving || content === savedContent) return;
    lastAttemptRef.current = content;
    void persist(content, topicId);
  }

  function retrySave() {
    if (loading || saving) return;
    lastAttemptRef.current = content;
    void persist(content, topicId);
  }

  const dirty = content !== savedContent;

  return (
    <section
      className="border-line bg-surface2/40 mt-10 rounded-xl border px-4 py-4 sm:px-5"
      aria-labelledby={`${inputId}-title`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="eyebrow">Personal</p>
          <h3
            id={`${inputId}-title`}
            className="text-ink mt-0.5 flex items-center gap-1.5 text-sm font-semibold"
          >
            <NotebookPen
              className="text-accentink h-4 w-4 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            My notes
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {saving ? (
            <span className="text-muted inline-flex items-center gap-1.5 text-[11px]" role="status">
              <Spinner className="h-3 w-3" /> Saving…
            </span>
          ) : saveError ? (
            <span className="text-roseink text-[11px] font-medium">Save failed</span>
          ) : savedNotice && !dirty ? (
            <span className="text-greenink inline-flex items-center gap-1 text-[11px] font-medium" role="status">
              <Check className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              Saved
            </span>
          ) : dirty && !loading && !loadError ? (
            <span className="text-muted text-[11px]">Unsaved changes</span>
          ) : null}
          <button
            type="button"
            className="btn-primary min-h-9 !px-3 !py-1.5 text-xs"
            onClick={saveNow}
            disabled={loading || saving || Boolean(loadError) || !dirty}
            title="Save your personal notes for this topic"
          >
            {saving ? <Spinner className="h-3.5 w-3.5" /> : null}
            Save
          </button>
        </div>
      </div>

      {loadError ? (
        <div className="mt-3 space-y-2">
          <ErrorBanner message={loadError} />
          <button
            type="button"
            className="btn-ghost min-h-9 !px-3 !py-1.5 text-xs"
            onClick={() => setReloadTick((tick) => tick + 1)}
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : loading ? (
        <p className="text-muted mt-3 flex items-center gap-2 text-xs" role="status">
          <Spinner className="h-3.5 w-3.5" /> Loading your notes…
        </p>
      ) : (
        <>
          <label htmlFor={inputId} className="sr-only">
            My notes for this topic
          </label>
          <textarea
            id={inputId}
            className="input mt-3 min-h-32 resize-y text-sm leading-relaxed"
            rows={5}
            placeholder="Write your own notes, questions, or reminders for this topic…"
            value={content}
            onChange={(event) => {
              setContent(event.target.value);
              setSaveError(null);
              setSavedNotice(false);
            }}
          />
          {saveError ? (
            <div
              role="alert"
              className="tint-rose mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
            >
              <span className="min-w-0 flex-1 break-words">
                Couldn't save your notes: {saveError}
              </span>
              <button
                type="button"
                className="btn-ghost min-h-9 shrink-0 !px-3 !py-1.5 text-xs"
                onClick={retrySave}
                disabled={saving}
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                Retry
              </button>
            </div>
          ) : null}
          <p className="text-faint mt-2 text-[11px] leading-relaxed">
            Saved automatically for this topic. Your notes stay separate from the generated lesson.
          </p>
        </>
      )}
    </section>
  );
}

export default PersonalNotesPanel;
