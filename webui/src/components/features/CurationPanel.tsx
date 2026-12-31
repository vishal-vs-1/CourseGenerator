/* Manual curation panel (P4-05): topic editing/reordering/merge/delete, note
 * editing/creation, question editing/deletion/flagging, and single-topic
 * regeneration with a Current vs Proposed preview before accepting.
 *
 * All API access lives in `api`; the panel fetches fresh course data whenever
 * it opens and refreshes local data after every successful mutation. Wide
 * slide-over rendered through a portal (with AnimatePresence slide/fade
 * motion) so fixed positioning escapes animated page wrappers.
 */

import { Select } from "../Select";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  FileText,
  Flag,
  GitMerge,
  HelpCircle,
  List,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import type { NoteUpdateInput, QuestionUpdateInput, RegeneratePreview } from "../../api";
import type {
  CourseDetail,
  Note,
  NoteExample,
  NoteSection,
  NotesPayload,
  Question,
  Topic,
} from "../../types";
import { DURATION_MICRO, DURATION_PANEL, EASE_OUT_EXPO } from "../motion";
import { blockPlainText } from "../noteBlocks";
import { ErrorBanner, Spinner } from "../ui";

type ToastTone = "success" | "info" | "error";
type CurationTab = "topics" | "note" | "questions" | "regenerate";

/** Props for {@link CurationPanel}. */
export interface CurationPanelProps {
  /** Owning course id. */
  courseId: string;
  /** Optional initial topic to select when the panel opens. */
  initialTopicId?: string | null;
  /** Whether the panel is visible. */
  open: boolean;
  /** Close the panel (backdrop click, X button, or Escape). */
  onClose: () => void;
  /** Called after any successful mutation so the host can refresh course data. */
  onChanged?: () => void;
  /** Optional toast sink for mutation feedback. */
  onToast?: (message: string, tone?: ToastTone) => void;
}

interface CurationData {
  topics: Topic[];
  notes: Record<string, Note>;
  questions: Question[];
}

const TABS: Array<{ key: CurationTab; label: string; icon: typeof List }> = [
  { key: "topics", label: "Topics", icon: List },
  { key: "note", label: "Note", icon: FileText },
  { key: "questions", label: "Questions", icon: HelpCircle },
  { key: "regenerate", label: "Regenerate", icon: Sparkles },
];

/** Convert a thrown value into readable text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Loose shape of `DELETE /api/questions/{id}` because contracts may extend it. */
interface DeleteQuestionResponse {
  ok?: boolean;
  affected_sessions?: number;
}

/**
 * Extract the preserved active-session count from a delete-question response.
 *
 * Args:
 *   response: Raw response body returned by `api.deleteQuestion`.
 *
 * Returns:
 *   Positive count of affected active sessions, or 0 when unavailable/invalid.
 */
function affectedSessionCount(response: unknown): number {
  if (!response || typeof response !== "object") return 0;
  const value = (response as DeleteQuestionResponse).affected_sessions;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

/**
 * Build the user-facing notice for active sessions preserved after deletion.
 *
 * Args:
 *   count: Number of active sessions preserved from snapshots.
 *
 * Returns:
 *   Notice with singular/plural wording.
 */
function preservedSessionsNotice(count: number): string {
  return `${count} active ${count === 1 ? "session" : "sessions"} preserved from snapshot.`;
}

/** Recognize backend configuration/key/model failures actionable in Settings. */
function isActionableConfigError(message: string): boolean {
  return /(gateway|api[\s_-]?key|key\/model|no key|model|settings)/i.test(message);
}

/** Human label for a question type value. */
function questionTypeLabel(type: string): string {
  switch (type) {
    case "mcq":
      return "Multiple choice";
    case "short":
      return "Short answer";
    case "truefalse":
      return "True / false";
    default:
      return type;
  }
}

/** Merge notes topics with the course summary ordering (authoritative order). */
function orderTopics(notesPayload: NotesPayload, courseDetail: CourseDetail): Topic[] {
  const order = new Map(courseDetail.topics.map((topic, index) => [topic.id, index]));
  return [...notesPayload.topics].sort((a, b) => {
    const aIndex = order.get(a.id);
    const bIndex = order.get(b.id);
    if (aIndex !== undefined && bIndex !== undefined) return aIndex - bIndex;
    if (aIndex !== undefined) return -1;
    if (bIndex !== undefined) return 1;
    return a.position - b.position;
  });
}

/** Narrow the regenerate response union when preview mode was requested. */
function isRegeneratePreview(
  value: RegeneratePreview | { note: Note; questions: Question[] },
): value is RegeneratePreview {
  return "proposed_note" in value && "proposed_questions" in value;
}

/** Inline actionable configuration error with a Settings link and retry. */
function ActionableErrorCard({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="tint-amber space-y-2 rounded-lg border px-3.5 py-3 text-xs leading-relaxed"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <p className="min-w-0 flex-1 break-words">{message}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/settings" className="btn-ghost !px-2.5 !py-1.5 text-xs">
          <Settings className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Open Settings
        </Link>
        {onRetry ? (
          <button type="button" className="btn-quiet !px-2 !py-1.5 text-xs" onClick={onRetry}>
            Retry
          </button>
        ) : null}
      </div>
    </div>
  );
}

interface TopicsTabProps {
  courseId: string;
  topics: Topic[];
  selectedTopic: Topic | null;
  selectedIndex: number;
  onSelectTopic: (topicId: string | null) => void;
  onMutated: (message: string) => void;
}

/** Topic metadata editing, outline reorder, merge, and delete. */
function TopicsTab({
  courseId,
  topics,
  selectedTopic,
  selectedIndex,
  onSelectTopic,
  onMutated,
}: TopicsTabProps) {
  const [title, setTitle] = useState(selectedTopic?.title ?? "");
  const [summary, setSummary] = useState(selectedTopic?.summary ?? "");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [moving, setMoving] = useState<-1 | 1 | null>(null);
  const [merging, setMerging] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState("");
  const [mergeConfirm, setMergeConfirm] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedId = selectedTopic?.id ?? null;
  const mergeCandidates = useMemo(
    () => topics.filter((topic) => topic.id !== selectedId),
    [topics, selectedId],
  );
  const mergeTarget = mergeCandidates.find((topic) => topic.id === mergeTargetId) ?? null;

  // Sync the inline editor whenever the selection or its server copy changes.
  useEffect(() => {
    setTitle(selectedTopic?.title ?? "");
    setSummary(selectedTopic?.summary ?? "");
    setDirty(false);
    setError(null);
    setMergeConfirm(false);
    setDeleteConfirm(false);
  }, [selectedTopic?.id, selectedTopic?.title, selectedTopic?.summary]);

  // Keep the merge target valid as topics are added, removed, or reordered.
  useEffect(() => {
    setMergeTargetId((prev) => {
      if (prev && mergeCandidates.some((topic) => topic.id === prev)) return prev;
      return mergeCandidates[0]?.id ?? "";
    });
  }, [mergeCandidates]);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedTopic || saving) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Topic title must not be empty.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.updateTopic(courseId, selectedTopic.id, {
        title: trimmedTitle,
        summary: summary.trim(),
      });
      setDirty(false);
      onMutated("Topic updated");
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function moveTopic(direction: -1 | 1) {
    if (!selectedTopic || moving !== null || deleting || merging) return;
    const targetIndex = selectedIndex + direction;
    if (selectedIndex < 0 || targetIndex < 0 || targetIndex >= topics.length) return;
    const ordered = [...topics];
    const [moved] = ordered.splice(selectedIndex, 1);
    if (!moved) return;
    ordered.splice(targetIndex, 0, moved);
    setMoving(direction);
    setError(null);
    try {
      await api.reorderTopics(
        courseId,
        ordered.map((topic) => topic.id),
      );
      onMutated(direction < 0 ? "Topic moved up" : "Topic moved down");
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setMoving(null);
    }
  }

  async function confirmMerge() {
    if (!selectedTopic || merging || !mergeTarget) return;
    setMerging(true);
    setError(null);
    try {
      const result = await api.mergeTopics(courseId, selectedTopic.id, mergeTarget.id);
      setMergeConfirm(false);
      onSelectTopic(result.topic_id);
      onMutated(`Merged into “${mergeTarget.title}”`);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setMerging(false);
    }
  }

  async function confirmDelete() {
    if (!selectedTopic || deleting) return;
    const fallback = topics[selectedIndex + 1] ?? topics[selectedIndex - 1] ?? null;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteTopic(courseId, selectedTopic.id);
      setDeleteConfirm(false);
      onSelectTopic(fallback ? fallback.id : null);
      onMutated("Topic deleted");
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  if (!selectedTopic) {
    return (
      <p className="text-muted border-line rounded-xl border border-dashed px-4 py-8 text-center text-sm">
        Select a topic to edit its title, summary, or order.
      </p>
    );
  }

  const busy = saving || moving !== null || merging || deleting;

  return (
    <div className="space-y-4">
      {error ? (
        <p
          role="alert"
          className="tint-rose rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed break-words"
        >
          {error}
        </p>
      ) : null}

      <form
        onSubmit={(event) => void handleSave(event)}
        className="border-line bg-surface space-y-3 rounded-xl border p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-ink text-sm font-semibold">Topic details</h4>
          {dirty ? <span className="chip tint-amber">Unsaved changes</span> : null}
        </div>
        <div>
          <label htmlFor="curation-topic-title" className="text-ink block text-xs font-medium">
            Title
          </label>
          <input
            id="curation-topic-title"
            className="input mt-1 text-sm"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              setDirty(true);
            }}
            placeholder="Topic title"
            disabled={saving}
          />
        </div>
        <div>
          <label htmlFor="curation-topic-summary" className="text-ink block text-xs font-medium">
            Summary
          </label>
          <textarea
            id="curation-topic-summary"
            className="input mt-1 min-h-20 text-sm"
            value={summary}
            onChange={(event) => {
              setSummary(event.target.value);
              setDirty(true);
            }}
            placeholder="Short description shown in the course outline"
            disabled={saving}
          />
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="submit"
            className="btn-primary !px-3 !py-2 text-xs"
            disabled={saving || !title.trim()}
          >
            {saving ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <Save className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            )}
            {saving ? "Saving…" : "Save topic"}
          </button>
        </div>
      </form>

      <div className="border-line bg-surface flex flex-wrap items-center gap-2 rounded-xl border p-4">
        <div className="mr-auto min-w-0">
          <h4 className="text-ink text-sm font-semibold">Outline order</h4>
          <p className="text-muted mt-0.5 text-xs leading-relaxed">
            Topic {selectedIndex + 1} of {topics.length}. Reordering updates the course
            outline and practice order.
          </p>
        </div>
        <button
          type="button"
          className="btn-ghost !px-2.5 !py-1.5 text-xs"
          onClick={() => void moveTopic(-1)}
          disabled={selectedIndex <= 0 || busy}
          title="Move topic up"
        >
          {moving === -1 ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          Move up
        </button>
        <button
          type="button"
          className="btn-ghost !px-2.5 !py-1.5 text-xs"
          onClick={() => void moveTopic(1)}
          disabled={selectedIndex < 0 || selectedIndex >= topics.length - 1 || busy}
          title="Move topic down"
        >
          {moving === 1 ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          Move down
        </button>
      </div>

      {mergeCandidates.length > 0 ? (
        <div className="border-line bg-surface space-y-3 rounded-xl border p-4">
          <div>
            <h4 className="text-ink text-sm font-semibold">Merge this topic</h4>
            <p className="text-muted mt-0.5 text-xs leading-relaxed">
              Fold “{selectedTopic.title}” into another topic. Its subtopics, questions, notes,
              highlights, and bookmarks move to the target, and this topic is removed.
            </p>
          </div>
          {mergeConfirm ? (
            <div className="tint-amber flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5 text-xs">
              <p className="min-w-0 flex-1 leading-relaxed">
                Merge “{selectedTopic.title}” into “{mergeTarget?.title ?? ""}”? This cannot be
                undone.
              </p>
              <button
                type="button"
                className="btn-ghost !px-2.5 !py-1.5 text-xs"
                onClick={() => void confirmMerge()}
                disabled={merging || !mergeTarget}
              >
                {merging ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <GitMerge className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                )}
                Confirm merge
              </button>
              <button
                type="button"
                className="btn-quiet !px-2 !py-1.5 text-xs"
                onClick={() => setMergeConfirm(false)}
                disabled={merging}
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="curation-merge-target" className="sr-only">
                Merge into topic
              </label>
              <Select
                id="curation-merge-target"
                className="input !w-auto !py-1.5 text-xs"
                value={mergeTargetId}
                onChange={(event) => setMergeTargetId(event.target.value)}
                disabled={busy}
              >
                {mergeCandidates.map((topic) => (
                  <option key={topic.id} value={topic.id}>
                    {topic.title}
                  </option>
                ))}
              </Select>
              <button
                type="button"
                className="btn-ghost !px-2.5 !py-1.5 text-xs"
                onClick={() => setMergeConfirm(true)}
                disabled={!mergeTargetId || busy}
              >
                <GitMerge className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                Merge…
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="border-line bg-surface rounded-xl border p-4">
          <h4 className="text-ink text-sm font-semibold">Merge this topic</h4>
          <p className="text-muted mt-0.5 text-xs leading-relaxed">
            Add another topic first — merging requires at least two topics.
          </p>
        </div>
      )}

      <div className="border-line bg-surface space-y-3 rounded-xl border p-4">
        <div>
          <h4 className="text-ink text-sm font-semibold">Delete topic</h4>
          <p className="text-muted mt-0.5 text-xs leading-relaxed">
            Removing a topic also deletes its generated note, highlights, and bookmarks for that
            topic. Its questions stay in the bank without a topic assigned.
          </p>
        </div>
        {deleteConfirm ? (
          <div
            role="alert"
            className="tint-rose flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5 text-xs"
          >
            <p className="min-w-0 flex-1 leading-relaxed">
              Delete “{selectedTopic.title}”? Notes, highlights, and bookmarks for this topic will
              be removed.
            </p>
            <button
              type="button"
              className="btn-danger-ghost"
              onClick={() => void confirmDelete()}
              disabled={deleting}
            >
              {deleting ? (
                <Spinner className="h-3.5 w-3.5" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              )}
              Confirm delete
            </button>
            <button
              type="button"
              className="btn-quiet !px-2 !py-1.5 text-xs"
              onClick={() => setDeleteConfirm(false)}
              disabled={deleting}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn-danger-ghost"
            onClick={() => setDeleteConfirm(true)}
            disabled={busy}
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Delete topic
          </button>
        )}
      </div>
    </div>
  );
}

interface NoteTabProps {
  courseId: string;
  topicId: string | null;
  note: Note | null;
  onMutated: (message: string) => void;
}

/** Manual note editor (and manual note creation when no note exists). */
function NoteTab({ courseId, topicId, note, onMutated }: NoteTabProps) {
  const [summary, setSummary] = useState(note?.summary ?? "");
  const [keyPointsText, setKeyPointsText] = useState((note?.key_points ?? []).join("\n"));
  const [sections, setSections] = useState<NoteSection[]>(() =>
    (note?.sections ?? []).map((section) => ({ ...section })),
  );
  const [examples, setExamples] = useState<NoteExample[]>(() =>
    (note?.examples ?? []).map((example) => ({ ...example })),
  );
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset the editor from server data when the topic or note changes (for
  // example after saving); local typing never triggers this because `note`
  // keeps the same object identity between fetches.
  useEffect(() => {
    setSummary(note?.summary ?? "");
    setKeyPointsText((note?.key_points ?? []).join("\n"));
    setSections((note?.sections ?? []).map((section) => ({ ...section })));
    setExamples((note?.examples ?? []).map((example) => ({ ...example })));
    setDirty(false);
    setError(null);
  }, [topicId, note]);

  function addSection() {
    setSections((prev) => [...prev, { heading: "", body: "" }]);
    setDirty(true);
  }

  function updateSection(index: number, patch: Partial<NoteSection>) {
    setSections((prev) =>
      prev.map((section, itemIndex) =>
        itemIndex === index ? { ...section, ...patch } : section,
      ),
    );
    setDirty(true);
  }

  function removeSection(index: number) {
    setSections((prev) => prev.filter((_, itemIndex) => itemIndex !== index));
    setDirty(true);
  }

  function addExample() {
    setExamples((prev) => [...prev, { title: "", body: "" }]);
    setDirty(true);
  }

  function updateExample(index: number, patch: Partial<NoteExample>) {
    setExamples((prev) =>
      prev.map((example, itemIndex) =>
        itemIndex === index ? { ...example, ...patch } : example,
      ),
    );
    setDirty(true);
  }

  function removeExample(index: number) {
    setExamples((prev) => prev.filter((_, itemIndex) => itemIndex !== index));
    setDirty(true);
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!topicId || saving) return;
    const trimmedSummary = summary.trim();
    if (!trimmedSummary) {
      setError("Note summary must not be empty.");
      return;
    }
    // Diagram, gaps, and timestamps are intentionally omitted so the backend
    // preserves them when only the editable note fields change.
    const body: NoteUpdateInput = {
      summary: trimmedSummary,
      key_points: keyPointsText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
      sections: sections
        .map((section) => ({
          ...(section.id ? { id: section.id } : {}),
          heading: section.heading.trim(),
          body: section.body,
          ...(section.subtopic ? { subtopic: section.subtopic } : {}),
          // Ordered blocks are managed by generation; pass them through
          // untouched when the legacy heading/body editor saves the section.
          ...(section.blocks?.length ? { blocks: section.blocks } : {}),
          ...(section.examples?.length ? { examples: section.examples } : {}),
          ...(section.diagram ? { diagram: section.diagram } : {}),
          ...(section.visual_html ? { visual_html: section.visual_html } : {}),
          ...(section.visual_caption ? { visual_caption: section.visual_caption } : {}),
        }))
        .filter((section) => section.heading.length > 0),
      examples: examples
        .map((example) => ({ title: example.title.trim(), body: example.body }))
        .filter((example) => example.title.length > 0),
    };
    setSaving(true);
    setError(null);
    try {
      await api.updateNote(courseId, topicId, body);
      setDirty(false);
      onMutated(note ? "Note saved" : "Manual note created");
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  if (!topicId) {
    return (
      <p className="text-muted border-line rounded-xl border border-dashed px-4 py-8 text-center text-sm">
        Choose a topic to edit its note.
      </p>
    );
  }

  return (
    <form onSubmit={(event) => void handleSave(event)} className="space-y-4">
      <div className="border-line bg-surface rounded-xl border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-ink text-sm font-semibold">
            {note ? "Edit note" : "Create a manual note"}
          </h4>
          {note?.edited ? (
            <span className="chip tint-amber">
              <Pencil className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              Manually edited
            </span>
          ) : null}
          {dirty ? <span className="chip tint-neutral">Unsaved changes</span> : null}
        </div>
        <p className="text-muted mt-1 text-xs leading-relaxed">
          {note
            ? "Manual edits are marked as edited and survive incremental rebuilds."
            : "No generated note exists for this topic yet. Fill in the fields below to create a manual note — summary is required; key points, sections, and examples are optional. Manual edits survive incremental rebuilds."}
        </p>
      </div>

      {error ? (
        <p
          role="alert"
          className="tint-rose rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed break-words"
        >
          {error}
        </p>
      ) : null}

      <div className="border-line bg-surface space-y-3 rounded-xl border p-4">
        <div>
          <label htmlFor="curation-note-summary" className="text-ink block text-xs font-medium">
            Summary <span className="text-roseink">*</span>
          </label>
          <textarea
            id="curation-note-summary"
            className="input mt-1 min-h-20 text-sm"
            value={summary}
            onChange={(event) => {
              setSummary(event.target.value);
              setDirty(true);
            }}
            placeholder="A concise overview of this topic"
            disabled={saving}
            required
          />
        </div>
        <div>
          <label
            htmlFor="curation-note-key-points"
            className="text-ink block text-xs font-medium"
          >
            Key points
          </label>
          <textarea
            id="curation-note-key-points"
            className="input mt-1 min-h-24 text-sm"
            value={keyPointsText}
            onChange={(event) => {
              setKeyPointsText(event.target.value);
              setDirty(true);
            }}
            placeholder="One key point per line"
            disabled={saving}
          />
          <p className="text-faint mt-1 text-xs">One key point per line.</p>
        </div>
      </div>

      <div className="border-line bg-surface space-y-2.5 rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="text-ink text-xs font-semibold">Sections</h5>
            <p className="text-muted mt-0.5 text-xs">
              Structured explanation blocks; Markdown is supported in bodies.
            </p>
          </div>
          <button
            type="button"
            className="btn-ghost !px-2.5 !py-1.5 text-xs"
            onClick={addSection}
            disabled={saving}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Add section
          </button>
        </div>
        {sections.length === 0 ? (
          <p className="text-faint text-xs italic">No sections yet.</p>
        ) : (
          <div className="space-y-2.5">
            {sections.map((section, index) => (
              <div
                key={index}
                className="border-line bg-surface2 space-y-2 rounded-lg border p-2.5"
              >
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <label htmlFor={`curation-section-heading-${index}`} className="sr-only">
                      Section {index + 1} heading
                    </label>
                    <input
                      id={`curation-section-heading-${index}`}
                      className="input !py-1.5 text-xs"
                      placeholder="Section heading"
                      value={section.heading}
                      onChange={(event) =>
                        updateSection(index, { heading: event.target.value })
                      }
                      disabled={saving}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn-danger-ghost shrink-0"
                    onClick={() => removeSection(index)}
                    disabled={saving}
                    aria-label={`Remove section ${index + 1}`}
                    title="Remove section"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
                <div>
                  <label htmlFor={`curation-section-body-${index}`} className="sr-only">
                    Section {index + 1} body
                  </label>
                  <textarea
                    id={`curation-section-body-${index}`}
                    className="input min-h-24 text-xs"
                    placeholder="Section body"
                    value={section.body}
                    onChange={(event) => updateSection(index, { body: event.target.value })}
                    disabled={saving}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border-line bg-surface space-y-2.5 rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="text-ink text-xs font-semibold">Worked examples</h5>
            <p className="text-muted mt-0.5 text-xs">
              Concrete examples that reinforce the note.
            </p>
          </div>
          <button
            type="button"
            className="btn-ghost !px-2.5 !py-1.5 text-xs"
            onClick={addExample}
            disabled={saving}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Add example
          </button>
        </div>
        {examples.length === 0 ? (
          <p className="text-faint text-xs italic">No examples yet.</p>
        ) : (
          <div className="space-y-2.5">
            {examples.map((example, index) => (
              <div
                key={index}
                className="border-line bg-surface2 space-y-2 rounded-lg border p-2.5"
              >
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <label htmlFor={`curation-example-title-${index}`} className="sr-only">
                      Example {index + 1} title
                    </label>
                    <input
                      id={`curation-example-title-${index}`}
                      className="input !py-1.5 text-xs"
                      placeholder="Example title"
                      value={example.title}
                      onChange={(event) =>
                        updateExample(index, { title: event.target.value })
                      }
                      disabled={saving}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn-danger-ghost shrink-0"
                    onClick={() => removeExample(index)}
                    disabled={saving}
                    aria-label={`Remove example ${index + 1}`}
                    title="Remove example"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
                <div>
                  <label htmlFor={`curation-example-body-${index}`} className="sr-only">
                    Example {index + 1} body
                  </label>
                  <textarea
                    id={`curation-example-body-${index}`}
                    className="input min-h-20 text-xs"
                    placeholder="Example body"
                    value={example.body}
                    onChange={(event) => updateExample(index, { body: event.target.value })}
                    disabled={saving}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="submit"
          className="btn-primary !py-2 text-xs"
          disabled={saving || !summary.trim()}
        >
          {saving ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <Save className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          {saving ? "Saving…" : note ? "Save note" : "Create note"}
        </button>
      </div>
    </form>
  );
}

interface QuestionCardProps {
  question: Question;
  index: number;
  onSave: (questionId: string, body: QuestionUpdateInput) => Promise<void>;
  onDelete: (questionId: string) => Promise<void>;
}

/** One editable question card with save/delete/flag controls. */
function QuestionCard({ question, index, onSave, onDelete }: QuestionCardProps) {
  const [prompt, setPrompt] = useState(question.prompt);
  const [optionsText, setOptionsText] = useState(question.options.join("\n"));
  const [answer, setAnswer] = useState(question.answer);
  const [explanation, setExplanation] = useState(question.explanation);
  const [flagged, setFlagged] = useState(Boolean(question.flagged));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Serialized primitive signature keeps unsaved edits intact when an
  // unrelated reload swaps the question object identity with identical data.
  const signature = JSON.stringify([
    question.id,
    question.type,
    question.prompt,
    question.options,
    question.answer,
    question.explanation,
    Boolean(question.flagged),
  ]);

  useEffect(() => {
    setPrompt(question.prompt);
    setOptionsText(question.options.join("\n"));
    setAnswer(question.answer);
    setExplanation(question.explanation);
    setFlagged(Boolean(question.flagged));
    setDirty(false);
    setError(null);
    setDeleteConfirm(false);
    // `signature` captures every server field this reset depends on.
  }, [signature]);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || deleting) return;
    const trimmedPrompt = prompt.trim();
    const trimmedAnswer = answer.trim();
    const options = optionsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!trimmedPrompt) {
      setError("Question prompt must not be empty.");
      return;
    }
    if (!trimmedAnswer) {
      setError("Answer must not be empty.");
      return;
    }
    if (question.type === "mcq") {
      if (options.length < 2) {
        setError("Multiple-choice questions need at least two options.");
        return;
      }
      if (!options.includes(trimmedAnswer)) {
        setError("MCQ answer must be one of the options.");
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(question.id, {
        prompt: trimmedPrompt,
        options,
        answer: trimmedAnswer,
        explanation,
        flagged,
      });
      setDirty(false);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (deleting || saving) return;
    setDeleting(true);
    setError(null);
    try {
      await onDelete(question.id);
      setDeleteConfirm(false);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  const busy = saving || deleting;

  return (
    <form
      onSubmit={(event) => void handleSave(event)}
      className="panel space-y-3 p-3.5"
      aria-label={`Question ${index + 1}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="eyebrow">Question {index + 1}</span>
        <span className="chip tint-neutral">{questionTypeLabel(question.type)}</span>
        {flagged ? (
          <span className="chip tint-rose">
            <Flag className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            Flagged
          </span>
        ) : null}
        {question.edited ? <span className="chip tint-neutral">Edited</span> : null}
        {dirty ? <span className="text-faint ml-auto text-xs">Unsaved changes</span> : null}
      </div>

      {error ? (
        <p
          role="alert"
          className="tint-rose rounded-md border px-2.5 py-2 text-xs leading-relaxed break-words"
        >
          {error}
        </p>
      ) : null}

      <div>
        <label htmlFor={`question-prompt-${question.id}`} className="text-ink block text-xs font-medium">
          Prompt
        </label>
        <textarea
          id={`question-prompt-${question.id}`}
          className="input mt-1 min-h-16 text-sm"
          value={prompt}
          onChange={(event) => {
            setPrompt(event.target.value);
            setDirty(true);
          }}
          disabled={busy}
        />
      </div>

      <div>
        <label
          htmlFor={`question-options-${question.id}`}
          className="text-ink block text-xs font-medium"
        >
          Options
        </label>
        <textarea
          id={`question-options-${question.id}`}
          className="input mt-1 min-h-20 text-xs"
          value={optionsText}
          onChange={(event) => {
            setOptionsText(event.target.value);
            setDirty(true);
          }}
          placeholder="One option per line"
          disabled={busy}
        />
        <p className="text-faint mt-1 text-xs leading-relaxed">
          {question.type === "mcq"
            ? "Enter at least two options, one per line. The answer must exactly match one of them."
            : "Leave blank for short-answer questions."}
        </p>
      </div>

      <div>
        <label
          htmlFor={`question-answer-${question.id}`}
          className="text-ink block text-xs font-medium"
        >
          Answer
        </label>
        <input
          id={`question-answer-${question.id}`}
          className="input mt-1 text-sm"
          value={answer}
          onChange={(event) => {
            setAnswer(event.target.value);
            setDirty(true);
          }}
          disabled={busy}
        />
        {question.type === "mcq" ? (
          <p className="text-faint mt-1 text-xs leading-relaxed">
            MCQ answer must match one of the options exactly.
          </p>
        ) : null}
      </div>

      <div>
        <label
          htmlFor={`question-explanation-${question.id}`}
          className="text-ink block text-xs font-medium"
        >
          Explanation
        </label>
        <textarea
          id={`question-explanation-${question.id}`}
          className="input mt-1 min-h-16 text-sm"
          value={explanation}
          onChange={(event) => {
            setExplanation(event.target.value);
            setDirty(true);
          }}
          disabled={busy}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={`chip mt-4 cursor-pointer ${flagged ? "tint-rose" : "tint-neutral"}`}
          aria-pressed={flagged}
          onClick={() => {
            setFlagged((value) => !value);
            setDirty(true);
          }}
          disabled={busy}
          title={flagged ? "Unflag question" : "Flag question for review"}
        >
          <Flag className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
          Flag
        </button>
        <button
          type="submit"
          className="btn-primary mt-4 !px-3 !py-1.5 text-xs"
          disabled={busy}
        >
          {saving ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <Save className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          {saving ? "Saving…" : "Save"}
        </button>
        {!deleteConfirm ? (
          <button
            type="button"
            className="btn-danger-ghost mt-4 ml-auto"
            onClick={() => setDeleteConfirm(true)}
            disabled={busy}
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Delete
          </button>
        ) : null}
      </div>

      {deleteConfirm ? (
        <div
          role="alert"
          className="tint-amber flex flex-wrap items-start gap-3 rounded-lg border px-3 py-2.5 text-xs leading-relaxed"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-ink font-medium">Delete this question?</p>
            <p className="text-ink2">
              Existing submitted history is kept. Any active quiz sessions currently
              referencing this question will remain reproducible from an immutable snapshot of
              the question — active drafts are preserved rather than deleted.
            </p>
            <p className="text-muted">
              The question will be removed from future quizzes and practice sessions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-danger-ghost"
              onClick={() => void handleDelete()}
              disabled={busy}
            >
              {deleting ? (
                <Spinner className="h-3.5 w-3.5" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              )}
              Confirm delete
            </button>
            <button
              type="button"
              className="btn-quiet !px-2 !py-1 text-xs"
              onClick={() => setDeleteConfirm(false)}
              disabled={deleting}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}

/** One side of the regenerate preview diff. */
function DiffColumn({
  title,
  proposed,
  note,
  questions,
}: {
  title: string;
  proposed: boolean;
  note: Note | null;
  questions: Question[];
}) {
  return (
    <section
      className={`rounded-xl border p-3.5 ${proposed ? "border-accentline" : "border-line"} bg-surface`}
      aria-label={`${title} topic content`}
    >
      <header className="flex flex-wrap items-center gap-2">
        <span className={`chip ${proposed ? "tint-indigo" : "tint-neutral"}`}>{title}</span>
        {proposed ? (
          <span className="text-faint text-xs">Preview — not saved yet</span>
        ) : null}
      </header>
      <div className="mt-3 space-y-3">
        {note ? (
          <>
            <div>
              <p className="eyebrow">Summary</p>
              <p className="text-ink2 mt-1 text-xs leading-relaxed break-words whitespace-pre-wrap">
                {note.summary}
              </p>
            </div>
            <div>
              <p className="eyebrow">Key points ({note.key_points.length})</p>
              {note.key_points.length > 0 ? (
                <ul className="text-ink2 mt-1 list-disc space-y-1 pl-4 text-xs leading-relaxed">
                  {note.key_points.map((point, index) => (
                    <li key={index} className="break-words">
                      {point}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-faint mt-1 text-xs">None</p>
              )}
            </div>
            <div>
              <p className="eyebrow">Sections ({note.sections.length})</p>
              {note.sections.length > 0 ? (
                <div className="mt-1.5 space-y-2">
                  {note.sections.map((section, index) => {
                    // Block-only sections have an empty legacy body; flatten
                    // their ordered blocks so previews and diffs stay readable.
                    const previewText = section.body?.trim()
                      ? section.body
                      : (section.blocks ?? [])
                          .map(blockPlainText)
                          .filter(Boolean)
                          .join("\n\n");
                    return (
                      <div
                        key={index}
                        className="border-line bg-surface2 rounded-lg border px-2.5 py-2"
                      >
                        <p className="text-ink text-xs font-semibold break-words">
                          {section.heading}
                        </p>
                        <p className="text-ink2 mt-1 max-h-40 overflow-y-auto text-xs leading-relaxed break-words whitespace-pre-wrap">
                          {previewText}
                        </p>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-faint mt-1 text-xs">None</p>
              )}
            </div>
          </>
        ) : (
          <p className="text-muted text-xs italic">
            No current note. Accepting the proposal will create one.
          </p>
        )}
        <div>
          <p className="eyebrow">Questions ({questions.length})</p>
          {questions.length > 0 ? (
            <ol className="mt-1.5 space-y-2">
              {questions.map((question, index) => (
                <li
                  key={`${question.id}-${index}`}
                  className="border-line bg-surface2 rounded-lg border px-2.5 py-2 text-xs"
                >
                  <p className="text-ink leading-relaxed break-words whitespace-pre-wrap">
                    {index + 1}. {question.prompt}
                  </p>
                  <p className="text-greenink mt-1 break-words">
                    <span className="text-muted font-medium">Answer:</span> {question.answer}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-faint mt-1 text-xs">No questions.</p>
          )}
        </div>
      </div>
    </section>
  );
}

interface RegenerateTabProps {
  courseId: string;
  topicId: string | null;
  onAccepted: () => void;
}

/** Preview-then-accept single-topic regeneration with a Current/Proposed diff. */
function RegenerateTab({ courseId, topicId, onAccepted }: RegenerateTabProps) {
  const [preview, setPreview] = useState<RegeneratePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const [previousAvailable, setPreviousAvailable] = useState(false);
  const [redoing, setRedoing] = useState(false);
  const [redoError, setRedoError] = useState<string | null>(null);
  const [redoNotice, setRedoNotice] = useState<string | null>(null);
  const promptId = useId();
  const requestSeq = useRef(0);

  // Discard stale proposals, check whether a previous version exists, and
  // invalidate in-flight requests on topic/course changes or unmount.
  useEffect(() => {
    requestSeq.current += 1;
    setPreview(null);
    setInstruction("");
    setError(null);
    setAcceptError(null);
    setPreviewing(false);
    setAccepting(false);
    setPreviousAvailable(false);
    setRedoError(null);
    setRedoNotice(null);
    setRedoing(false);
    let cancelled = false;
    if (topicId) {
      api
        .getPreviousTopicVersion(courseId, topicId)
        .then((info) => {
          if (!cancelled) setPreviousAvailable(Boolean(info.available));
        })
        .catch(() => {
          if (!cancelled) setPreviousAvailable(false);
        });
    }
    return () => {
      cancelled = true;
      requestSeq.current += 1;
    };
  }, [topicId, courseId]);

  async function handlePreview() {
    if (!topicId || !instruction.trim() || previewing || accepting || redoing) return;
    const seq = ++requestSeq.current;
    setPreviewing(true);
    setError(null);
    setAcceptError(null);
    setRedoError(null);
    setRedoNotice(null);
    try {
      const result = await api.regenerateTopic(courseId, topicId, true, instruction.trim());
      if (seq !== requestSeq.current) return;
      if (!isRegeneratePreview(result)) {
        setError("Unexpected response from the regeneration preview.");
        return;
      }
      setPreview(result);
    } catch (err: unknown) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(err));
    } finally {
      if (seq === requestSeq.current) setPreviewing(false);
    }
  }

  async function handleAccept() {
    if (!topicId || !preview || accepting || redoing) return;
    setAccepting(true);
    setAcceptError(null);
    try {
      const result = await api.acceptTopicRegeneration(courseId, topicId, {
        note: preview.proposed_note,
        questions: preview.proposed_questions,
      });
      setPreview(null);
      setPreviousAvailable(Boolean(result.previous_version?.available));
      setRedoNotice("Accepted new version. Redo restores the previous one.");
      onAccepted();
    } catch (err: unknown) {
      setAcceptError(errorMessage(err));
    } finally {
      setAccepting(false);
    }
  }

  async function handleRedo() {
    if (!topicId || previewing || accepting || redoing) return;
    setRedoing(true);
    setRedoError(null);
    setRedoNotice(null);
    try {
      const result = await api.redoPreviousTopicVersion(courseId, topicId);
      setPreview(null);
      setError(null);
      setAcceptError(null);
      setPreviousAvailable(Boolean(result.previous_version?.available));
      setRedoNotice("Previous version restored.");
      onAccepted();
    } catch (err: unknown) {
      setRedoError(errorMessage(err));
    } finally {
      setRedoing(false);
    }
  }

  function handleKeepOld() {
    setPreview(null);
    setError(null);
    setAcceptError(null);
  }

  if (!topicId) {
    return (
      <p className="text-muted border-line rounded-xl border border-dashed px-4 py-8 text-center text-sm">
        Choose a topic to preview a regeneration.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="border-line bg-surface rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h4 className="text-ink min-w-0 text-sm font-semibold">
            Regenerate this topic with AI
          </h4>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {previousAvailable ? (
              <button
                type="button"
                className="btn-ghost !py-2 text-xs"
                onClick={() => void handleRedo()}
                disabled={previewing || accepting || redoing}
                title="Swap the current topic note and questions with the previous version"
              >
                {redoing ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                )}
                {redoing ? "Restoring…" : "Redo previous version"}
              </button>
            ) : null}
            <button
              type="button"
              className="btn-primary shrink-0 !py-2 text-xs"
              onClick={() => void handlePreview()}
              disabled={!instruction.trim() || previewing || accepting || redoing}
            >
              {previewing ? (
                <Spinner className="h-4 w-4" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              )}
              {previewing
                ? "Generating preview…"
                : preview
                  ? "Preview again"
                  : "Preview regeneration"}
            </button>
          </div>
        </div>

        <div className="mt-3">
          <label htmlFor={promptId} className="text-muted block text-xs font-medium">
            How should the note read?
          </label>
          <textarea
            id={promptId}
            className="input mt-1 min-h-20 resize-y text-xs leading-relaxed"
            value={instruction}
            maxLength={2000}
            required
            aria-required="true"
            placeholder="e.g. Explain it more simply, make it shorter, and add more examples."
            onChange={(event) => setInstruction(event.target.value)}
            disabled={previewing || accepting || redoing}
          />
        </div>

        {redoError ? (
          <div className="mt-3">
            <ErrorBanner message={redoError} />
          </div>
        ) : null}
        {redoNotice ? (
          <p role="status" className="text-greenink mt-3 text-xs">
            {redoNotice}
          </p>
        ) : null}
        {previewing ? (
          <p className="text-muted mt-3 flex items-center gap-2 text-xs" role="status">
            <Spinner className="h-3.5 w-3.5" />
            Generating a proposed note and questions…
          </p>
        ) : null}
        {error ? (
          <div className="mt-3">
            {isActionableConfigError(error) ? (
              <ActionableErrorCard message={error} onRetry={() => void handlePreview()} />
            ) : (
              <div className="space-y-2">
                <ErrorBanner message={error} />
                <button
                  type="button"
                  className="btn-quiet text-xs"
                  onClick={() => void handlePreview()}
                  disabled={previewing}
                >
                  Retry preview
                </button>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {preview ? (
        <div className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <DiffColumn
              title="Current"
              proposed={false}
              note={preview.current_note}
              questions={preview.current_questions}
            />
            <DiffColumn
              title="Proposed"
              proposed
              note={preview.proposed_note}
              questions={preview.proposed_questions}
            />
          </div>

          {acceptError ? (
            <div>
              {isActionableConfigError(acceptError) ? (
                <ActionableErrorCard message={acceptError} />
              ) : (
                <ErrorBanner message={acceptError} />
              )}
            </div>
          ) : null}

          <div className="border-line bg-surface flex flex-wrap items-center justify-end gap-2 rounded-xl border px-4 py-3">
            <p className="text-muted mr-auto max-w-md text-xs leading-relaxed">
              Nothing has been saved yet. Accepting replaces the current note and this topic's
              questions; the previous version stays available for Redo.
            </p>
            <button
              type="button"
              className="btn-ghost !py-2 text-xs"
              onClick={handleKeepOld}
              disabled={accepting}
            >
              Keep old
            </button>
            <button
              type="button"
              className="btn-primary !py-2 text-xs"
              onClick={() => void handleAccept()}
              disabled={accepting}
            >
              {accepting ? <Spinner className="h-4 w-4" /> : null}
              {accepting ? "Accepting…" : "Accept new"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Wide curation slide-over covering topics, notes, questions, and regenerate.
 *
 * Args:
 *   courseId: Course being curated.
 *   initialTopicId: Optional topic selected when the panel opens.
 *   open: Controls visibility; opening always refetches fresh course data.
 *   onClose: Close handler (backdrop, X, or Escape).
 *   onChanged: Host callback fired after every successful mutation.
 *   onToast: Optional toast callback for mutation feedback.
 *
 * Returns:
 *   A portal-rendered dialog when open, otherwise null.
 */
export function CurationPanel({
  courseId,
  initialTopicId,
  open,
  onClose,
  onChanged,
  onToast,
}: CurationPanelProps) {
  const [tab, setTab] = useState<CurationTab>("topics");
  const [data, setData] = useState<CurationData | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [questionFilter, setQuestionFilter] = useState<"all" | "flagged">("all");
  const reduce = useReducedMotion();

  const panelRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const loadedCourseRef = useRef<string | null>(null);

  // Fetch fresh notes, quiz questions, and topic order whenever opened or
  // refreshed after a mutation. A sequence guard drops stale responses.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const courseChanged = loadedCourseRef.current !== courseId;
    setLoadError(null);
    if (courseChanged) {
      setData(null);
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    Promise.all([api.getNotes(courseId), api.getQuiz(courseId), api.getCourse(courseId)])
      .then(([notesPayload, quizPayload, courseDetail]) => {
        if (cancelled) return;
        const ordered = orderTopics(notesPayload, courseDetail);
        const validIds = new Set(ordered.map((topic) => topic.id));
        const isFreshOpen = !wasOpenRef.current;
        wasOpenRef.current = true;
        setData({
          topics: ordered,
          notes: notesPayload.notes,
          questions: quizPayload.questions,
        });
        loadedCourseRef.current = courseId;
        setSelectedTopicId((prev) => {
          if (isFreshOpen) {
            if (initialTopicId && validIds.has(initialTopicId)) return initialTopicId;
            if (!courseChanged && prev && validIds.has(prev)) return prev;
            return ordered[0]?.id ?? null;
          }
          if (prev && validIds.has(prev)) return prev;
          if (initialTopicId && validIds.has(initialTopicId)) return initialTopicId;
          return ordered[0]?.id ?? null;
        });
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setRefreshing(false);
        }
      });
    return () => {
      cancelled = true;
    };
    // `initialTopicId` is intentionally read only on a fresh open/reload,
    // not treated as a live selector that overrides manual topic changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, courseId, reloadTick]);

  // Mark the next fetch after a close as a fresh open so initialTopicId
  // applies again without clobbering the selection on ordinary refreshes.
  useEffect(() => {
    if (!open) wasOpenRef.current = false;
  }, [open]);

  // Escape closes the panel; focus moves into the dialog after mounting.
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    const focusTimer = window.setTimeout(() => panelRef.current?.focus(), 30);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.clearTimeout(focusTimer);
    };
  }, [open, onClose]);

  useEffect(() => {
    setQuestionFilter("all");
  }, [selectedTopicId]);

  const topics = useMemo(() => data?.topics ?? [], [data]);
  const selectedTopic = useMemo(
    () => (selectedTopicId ? (topics.find((topic) => topic.id === selectedTopicId) ?? null) : null),
    [topics, selectedTopicId],
  );
  const selectedIndex = selectedTopic
    ? topics.findIndex((topic) => topic.id === selectedTopic.id)
    : -1;
  const selectedNote = data && selectedTopicId ? (data.notes[selectedTopicId] ?? null) : null;
  const topicQuestions = useMemo(
    () =>
      data && selectedTopicId
        ? data.questions.filter((question) => question.topic_id === selectedTopicId)
        : [],
    [data, selectedTopicId],
  );
  const flaggedCount = useMemo(
    () => topicQuestions.filter((question) => Boolean(question.flagged)).length,
    [topicQuestions],
  );
  const visibleQuestions =
    questionFilter === "flagged"
      ? topicQuestions.filter((question) => Boolean(question.flagged))
      : topicQuestions;

  function refresh() {
    setReloadTick((tick) => tick + 1);
  }

  function handleMutated(message: string) {
    onToast?.(message, "success");
    onChanged?.();
    setReloadTick((tick) => tick + 1);
  }

  async function handleSaveQuestion(questionId: string, body: QuestionUpdateInput) {
    await api.updateQuestion(questionId, body);
    handleMutated("Question saved");
  }

  async function handleDeleteQuestion(questionId: string) {
    // Delete response is cast loosely because contracts may add
    // `affected_sessions`; older servers omit it and remain valid.
    const result = (await api.deleteQuestion(questionId)) as unknown;
    const affectedSessions = affectedSessionCount(result);
    handleMutated("Question deleted");
    if (affectedSessions > 0) {
      // Surface preservation as a secondary info toast so existing success
      // feedback remains unchanged while active-session impact is visible.
      onToast?.(preservedSessionsNotice(affectedSessions), "info");
    }
  }

  return createPortal(
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-[70] flex justify-end" role="presentation">
          <motion.div
            className="absolute inset-0 bg-black/45"
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={
              reduce
                ? { opacity: 0, transition: { duration: 0 } }
                : { opacity: 0, transition: { duration: DURATION_MICRO } }
            }
            transition={{ duration: reduce ? 0 : DURATION_MICRO }}
            onClick={onClose}
            aria-hidden="true"
          />
          <motion.aside
            ref={panelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="curation-panel-title"
            className="border-line bg-surface shadow-pop relative flex h-full w-[min(66rem,100vw)] flex-col border-l outline-none"
            onClick={(event) => event.stopPropagation()}
            initial={reduce ? false : { x: "100%" }}
            animate={{ x: 0 }}
            exit={
              reduce
                ? { opacity: 0, transition: { duration: 0 } }
                : {
                    x: "100%",
                    transition: { duration: DURATION_PANEL, ease: EASE_OUT_EXPO },
                  }
            }
            transition={
              reduce
                ? { duration: 0 }
                : { type: "spring", stiffness: 320, damping: 34, mass: 0.9 }
            }
          >
        <header className="border-line flex items-start gap-3 border-b px-4 py-4 sm:px-6">
          <div className="min-w-0 flex-1">
            <h2 id="curation-panel-title" className="text-ink mt-0.5 text-lg font-semibold">
              Edit course content
            </h2>
            <p className="text-muted mt-0.5 text-xs leading-relaxed">
              Rename and reorder topics, edit notes and questions, or preview a single-topic
              regeneration.
            </p>
          </div>
          {refreshing ? (
            <span className="text-muted mt-1 inline-flex items-center gap-1.5 text-xs" role="status">
              <Spinner className="h-3.5 w-3.5" />
              Refreshing
            </span>
          ) : null}
          <button
            type="button"
            className="btn-quiet shrink-0 !px-2 !py-1.5"
            onClick={onClose}
            aria-label="Close curation panel"
            title="Close"
          >
            <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </header>

        <div className="border-line bg-surface2 flex flex-wrap items-end gap-3 border-b px-4 py-3 sm:px-6">
          <div className="min-w-[12rem] flex-1 sm:max-w-xs">
            <label
              htmlFor="curation-topic-select"
              className="text-muted block text-xs font-medium"
            >
              Topic
            </label>
            <Select
              id="curation-topic-select"
              className="input mt-1 !py-2 text-sm"
              value={selectedTopicId ?? ""}
              onChange={(event) => setSelectedTopicId(event.target.value || null)}
              disabled={topics.length === 0}
            >
              {topics.length === 0 ? (
                <option value="">No topics yet</option>
              ) : (
                topics.map((topic) => (
                  <option key={topic.id} value={topic.id}>
                    {topic.title}
                  </option>
                ))
              )}
            </Select>
          </div>
          <div
            role="tablist"
            aria-label="Curation sections"
            className="flex flex-wrap items-center gap-1"
          >
            {TABS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                role="tab"
                id={`curation-tab-${key}`}
                aria-selected={tab === key}
                aria-controls="curation-tabpanel"
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  tab === key
                    ? "tint-indigo"
                    : "text-muted hover:bg-hover hover:text-ink border-transparent"
                }`}
                onClick={() => setTab(key)}
              >
                <Icon className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
        </div>

        <div
          id="curation-tabpanel"
          role="tabpanel"
          aria-labelledby={`curation-tab-${tab}`}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6"
        >
          {loadError && data ? (
            <div className="mb-3 space-y-2">
              <ErrorBanner message={loadError} />
              <button type="button" className="btn-quiet text-xs" onClick={refresh}>
                Retry refresh
              </button>
            </div>
          ) : null}

          {loading && !data ? (
            <div
              className="text-muted flex items-center justify-center gap-2 py-12 text-sm"
              role="status"
            >
              <Spinner className="h-4 w-4" />
              Loading course content…
            </div>
          ) : null}

          {!loading && !data && loadError ? (
            <div className="mx-auto max-w-lg space-y-3 py-8">
              {isActionableConfigError(loadError) ? (
                <ActionableErrorCard message={loadError} onRetry={refresh} />
              ) : (
                <ErrorBanner message={loadError} />
              )}
              <button type="button" className="btn-ghost !py-2 text-xs" onClick={refresh}>
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                Retry
              </button>
            </div>
          ) : null}

          {data && topics.length === 0 ? (
            <div className="border-line bg-surface rounded-xl border border-dashed px-4 py-10 text-center">
              <List className="text-faint mx-auto h-5 w-5" strokeWidth={1.5} aria-hidden="true" />
              <p className="text-muted mt-2 text-sm">No topics yet</p>
              <p className="text-faint mx-auto mt-1 max-w-md text-xs leading-relaxed">
                Build the course from at least one source before curating topics, notes,
                questions, or regenerations.
              </p>
            </div>
          ) : null}

          {data && topics.length > 0 && tab === "topics" ? (
            <TopicsTab
              courseId={courseId}
              topics={topics}
              selectedTopic={selectedTopic}
              selectedIndex={selectedIndex}
              onSelectTopic={setSelectedTopicId}
              onMutated={handleMutated}
            />
          ) : null}

          {data && topics.length > 0 && tab === "note" ? (
            <NoteTab
              courseId={courseId}
              topicId={selectedTopicId}
              note={selectedNote}
              onMutated={handleMutated}
            />
          ) : null}

          {data && topics.length > 0 && tab === "questions" ? (
            <div className="space-y-3">
              {!selectedTopicId || !selectedTopic ? (
                <p className="text-muted border-line rounded-xl border border-dashed px-4 py-8 text-center text-sm">
                  Choose a topic to manage its questions.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="text-ink text-sm font-semibold">
                        Questions for {selectedTopic.title}
                      </h4>
                      <p className="text-muted mt-0.5 text-xs">
                        {topicQuestions.length} question
                        {topicQuestions.length === 1 ? "" : "s"} in this topic
                        {flaggedCount > 0 ? ` · ${flaggedCount} flagged` : ""}.
                      </p>
                    </div>
                    <div
                      className="flex items-center gap-1"
                      role="group"
                      aria-label="Filter questions"
                    >
                      <button
                        type="button"
                        className={`chip cursor-pointer ${
                          questionFilter === "all" ? "tint-indigo" : "tint-neutral"
                        }`}
                        aria-pressed={questionFilter === "all"}
                        onClick={() => setQuestionFilter("all")}
                      >
                        All ({topicQuestions.length})
                      </button>
                      <button
                        type="button"
                        className={`chip cursor-pointer ${
                          questionFilter === "flagged" ? "tint-rose" : "tint-neutral"
                        }`}
                        aria-pressed={questionFilter === "flagged"}
                        onClick={() => setQuestionFilter("flagged")}
                      >
                        Flagged ({flaggedCount})
                      </button>
                    </div>
                  </div>

                  {visibleQuestions.length === 0 ? (
                    <div className="border-line bg-surface rounded-xl border border-dashed px-4 py-8 text-center">
                      <p className="text-muted text-sm">
                        {questionFilter === "flagged"
                          ? "No flagged questions in this topic."
                          : "No questions for this topic yet."}
                      </p>
                      <p className="text-faint mt-1 text-xs leading-relaxed">
                        {questionFilter === "flagged"
                          ? "Flag a question while reviewing it to collect it here."
                          : "Generate questions with the coverage panel or regenerate this topic."}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {visibleQuestions.map((question) => {
                        // Keep numbering stable when the flagged filter hides items.
                        const topicIndex = topicQuestions.findIndex(
                          (item) => item.id === question.id,
                        );
                        return (
                          <QuestionCard
                            key={question.id}
                            question={question}
                            index={Math.max(0, topicIndex)}
                            onSave={handleSaveQuestion}
                            onDelete={handleDeleteQuestion}
                          />
                        );
                      })}
                    </div>
                  )}

                  <p className="text-faint text-xs leading-relaxed">
                    Multiple-choice answers must exactly match one of the options. Deleting a
                    question keeps submitted history and preserves active quiz sessions from
                    immutable snapshots.
                  </p>
                </>
              )}
            </div>
          ) : null}

          {data && topics.length > 0 && tab === "regenerate" ? (
            <RegenerateTab
              courseId={courseId}
              topicId={selectedTopicId}
              onAccepted={() => handleMutated("Topic regenerated")}
            />
          ) : null}
        </div>
          </motion.aside>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

export default CurationPanel;
