/* Modals used by the simplified course workspace: Edit course (title/folder)
 * and the contextual Generate dialog (model/thinking + slide-text extraction).
 * Coverage, build history, and export reuse their focused components inside
 * AnimatedModal from CoursePage. */

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { X } from "lucide-react";

import { api } from "../../api";
import type { CourseDetail } from "../../types";
import { AnimatedModal } from "../motion";
import { ErrorBanner, Spinner } from "../ui";
import { BuildCard } from "./BuildCard";
import type { BuildCardProps } from "./BuildCard";
import { VisualCard } from "./VisualCard";
import type { VisualCardProps } from "./VisualCard";

export interface EditCourseDialogProps {
  detail: CourseDetail;
  open: boolean;
  onClose: () => void;
  onUpdated: () => void | Promise<void>;
}

/** Small Edit course modal for title and folder. */
export function EditCourseDialog({
  detail,
  open,
  onClose,
  onUpdated,
}: EditCourseDialogProps) {
  const [title, setTitle] = useState(detail.course.title);
  const [folder, setFolder] = useState(detail.folder ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(detail.course.title);
    setFolder(detail.folder ?? "");
    setError(null);
  }, [open, detail.course.title, detail.folder]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (!title.trim()) {
      setError("Course name is required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.updateCourse(detail.course.id, {
        title: title.trim(),
        folder: folder.trim() || null,
      });
      await onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  }

  return (
    <AnimatedModal open={open} onClose={onClose} ariaLabel="Edit course">
      <form
        onSubmit={onSubmit}
        className="panel w-[min(94vw,28rem)] space-y-4 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] max-sm:!w-full max-sm:!max-h-[85dvh] max-sm:overflow-y-auto max-sm:!rounded-none max-sm:!border-0 max-sm:!shadow-none"
      >
        <div className="flex items-center gap-2">
          <h2 className="text-ink min-w-0 flex-1 text-lg font-semibold">Edit course</h2>
          <button
            type="button"
            className="btn-quiet !p-1"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
        <ErrorBanner message={error} />
        <div>
          <label htmlFor="edit-course-title" className="text-muted mb-1 block text-xs font-medium">
            Course name
          </label>
          <input
            id="edit-course-title"
            className="input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            disabled={saving}
          />
        </div>
        <div>
          <label htmlFor="edit-course-folder" className="text-muted mb-1 block text-xs font-medium">
            Folder
          </label>
          <input
            id="edit-course-folder"
            className="input"
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
            placeholder="Optional"
            disabled={saving}
          />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost !py-1.5 text-sm" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn-primary !py-1.5 text-sm" disabled={saving}>
            {saving ? <Spinner className="h-4 w-4" /> : null}
            Save
          </button>
        </div>
      </form>
    </AnimatedModal>
  );
}

export interface GenerateDialogProps {
  open: boolean;
  onClose: () => void;
  build: BuildCardProps;
  visual: VisualCardProps;
  notesSummary?: string;
}

/** Contextual Generate dialog opened from Materials or the overflow menu. */
export function GenerateDialog({
  open,
  onClose,
  build,
  visual,
  notesSummary,
}: GenerateDialogProps) {
  const working = build.building || build.buildingBusy;
  return (
    <AnimatedModal open={open} onClose={onClose} ariaLabel="Generation settings">
      <div className="panel max-h-[90vh] w-[min(94vw,36rem)] overflow-y-auto p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] max-sm:!w-full max-sm:!max-h-[85dvh] max-sm:!rounded-none max-sm:!border-0 max-sm:!shadow-none">
        <div className={working ? "flex items-center gap-2" : "mb-4 flex items-center gap-2"}>
          <h2 className="text-ink min-w-0 flex-1 text-lg font-semibold">Generate</h2>
          <button
            type="button"
            className="btn-quiet !p-1"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
        {working ? (
          <BuildCard {...build} />
        ) : (
          <div className="space-y-5">
            <VisualCard {...visual} />
            <div className="border-line border-t pt-4">
              <BuildCard {...build} />
            </div>
            {notesSummary ? <p className="text-muted text-xs">{notesSummary}</p> : null}
          </div>
        )}
      </div>
    </AnimatedModal>
  );
}
