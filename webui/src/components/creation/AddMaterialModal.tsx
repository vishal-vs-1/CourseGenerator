/* Add-material modal for an existing course. Reuses the same MaterialComposer
 * picker as course creation (URL auto-detection, file drop type detection,
 * PDF page range, captions, audio/text/article support), validates duplicates
 * across the staged list, adds sequentially, and routes YouTube playlists to
 * the selection screen. */

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, Trash2, X } from "lucide-react";

import { AnimatedModal } from "../motion";
import { ErrorBanner, ProgressBar, Spinner } from "../ui";
import { MaterialComposer } from "../creation/MaterialComposer";
import {
  MATERIAL_TYPE_LABELS,
  addStagedMaterial,
  failureSummary,
  materialLabel,
  newMaterialId,
  validateMaterial,
} from "../creation/draft";
import type { StagedMaterial } from "../creation/draft";

export interface AddMaterialModalProps {
  courseId: string;
  open: boolean;
  onClose: () => void;
  onAdded: () => void | Promise<void>;
  onToast: (message: string, tone?: "success" | "info" | "error") => void;
}

/**
 * Render the add-material modal for one existing course.
 *
 * Args:
 *   courseId: Course receiving the materials.
 *   open: Whether the dialog is visible.
 *   onClose: Close callback.
 *   onAdded: Refresh callback after additions.
 *   onToast: Toast sink for completion/playlist notices.
 */
export function AddMaterialModal({
  courseId,
  open,
  onClose,
  onAdded,
  onToast,
}: AddMaterialModalProps) {
  // The dialog reports busy state so Escape/backdrop cannot dismiss it mid-add.
  const busyRef = useRef(false);
  const handleBusyChange = useCallback((value: boolean) => {
    busyRef.current = value;
  }, []);
  const handleRequestClose = useCallback(() => {
    if (!busyRef.current) onClose();
  }, [onClose]);
  useEffect(() => {
    busyRef.current = false;
  }, [open]);

  return (
    <AnimatedModal open={open} onClose={handleRequestClose} ariaLabel="Add material">
      <AddMaterialDialog
        courseId={courseId}
        onClose={handleRequestClose}
        onAdded={onAdded}
        onToast={onToast}
        onBusyChange={handleBusyChange}
      />
    </AnimatedModal>
  );
}

function AddMaterialDialog({
  courseId,
  onClose,
  onAdded,
  onToast,
  onBusyChange,
}: {
  courseId: string;
  onClose: () => void;
  onAdded: () => void | Promise<void>;
  onToast: (message: string, tone?: "success" | "info" | "error") => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const navigate = useNavigate();
  const [staged, setStaged] = useState<StagedMaterial[]>([]);
  const stagedRef = useRef<StagedMaterial[]>([]);
  const pendingRef = useRef<StagedMaterial | null>(null);
  const [activeType, setActiveType] = useState<StagedMaterial["type"]>("youtube");
  const [composerKey, setComposerKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Record<string, "pending" | "adding" | "done" | "error">>({});
  const [error, setError] = useState<string | null>(null);

  // Release the outer close guard if the dialog unmounts mid-flight.
  useEffect(() => {
    return () => onBusyChange(false);
  }, [onBusyChange]);

  const handlePendingChange = useCallback((item: StagedMaterial | null) => {
    pendingRef.current = item;
  }, []);

  function handleStage(item: StagedMaterial): { ok: true } | { ok: false; error: string } {
    const message = validateMaterial(item, stagedRef.current);
    if (message) return { ok: false, error: message };
    const next = [...stagedRef.current, { ...item, id: item.id || newMaterialId() }];
    stagedRef.current = next;
    setStaged(next);
    // The composer clears its fields after staging; drop the stale mirror so a
    // retry never re-stages the same pending input.
    pendingRef.current = null;
    setError(null);
    return { ok: true };
  }

  function removeStaged(id: string) {
    const next = stagedRef.current.filter((item) => item.id !== id);
    stagedRef.current = next;
    setStaged(next);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (pendingRef.current) {
      const result = handleStage(pendingRef.current);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // Drop the pending mirror and remount the composer empty so a retry
      // after partial failure never re-submits the just-staged material.
      pendingRef.current = null;
      setComposerKey((key) => key + 1);
    }
    const items = stagedRef.current;
    if (items.length === 0) {
      setError("Add a link or file first.");
      return;
    }
    setBusy(true);
    onBusyChange(true);
    setError(null);
    const failures: Array<{ label: string; message: string }> = [];
    const failedItems: StagedMaterial[] = [];
    let added = 0;
    setProgress(Object.fromEntries(items.map((item) => [item.id, "pending" as const])));
    for (const item of items) {
      setProgress((prev) => ({ ...prev, [item.id]: "adding" }));
      try {
        const result = await addStagedMaterial(courseId, item);
        if (result.kind === "playlist") {
          setProgress((prev) => ({ ...prev, [item.id]: "done" }));
          setBusy(false);
          onBusyChange(false);
          await onAdded();
          onClose();
          onToast("Choose videos from the playlist.", "info");
          navigate(`/courses/${courseId}/select`, {
            state: { items: result.items, url: result.url },
          });
          return;
        }
        added += 1;
        setProgress((prev) => ({ ...prev, [item.id]: "done" }));
      } catch (err) {
        failures.push({
          label: materialLabel(item),
          message: err instanceof Error ? err.message : String(err),
        });
        failedItems.push(item);
        setProgress((prev) => ({ ...prev, [item.id]: "error" }));
      }
    }
    setBusy(false);
    onBusyChange(false);
    if (failures.length > 0) {
      // Keep only the failed materials queued for retry; already-added items
      // must leave both the rendered list and its live ref together.
      stagedRef.current = failedItems;
      setStaged(failedItems);
      setError(failureSummary(failures));
      await onAdded();
      return;
    }
    onToast(`Added ${added} material${added === 1 ? "" : "s"}.`, "success");
    await onAdded();
    onClose();
  }

  return (
    <form onSubmit={onSubmit} className="panel flex max-h-[90vh] w-[min(94vw,42rem)] flex-col overflow-hidden">
      <header className="border-line flex items-center gap-3 border-b px-5 py-4">
        <h2 className="text-ink min-w-0 flex-1 text-lg font-semibold">Add material</h2>
        <button
          type="button"
          className="btn-quiet !p-1"
          aria-label="Close dialog"
          disabled={busy}
          onClick={onClose}
        >
          <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {error ? <ErrorBanner message={error} /> : null}
        <MaterialComposer
          key={composerKey}
          activeType={activeType}
          onTypeChange={setActiveType}
          onStage={handleStage}
          onPendingChange={handlePendingChange}
          disabled={busy}
        />
        {staged.length > 0 ? (
          <section aria-label="Materials to add" className="space-y-2">
            <div className="flex items-center gap-2">
              <h3 className="text-ink text-sm font-semibold">Materials ({staged.length})</h3>
              {!busy ? (
                <button
                  type="button"
                  className="btn-quiet ml-auto text-xs"
                  onClick={() => {
                    stagedRef.current = [];
                    setStaged([]);
                  }}
                >
                  Clear all
                </button>
              ) : null}
            </div>
            {busy ? (
              <ProgressBar
                pct={(staged.filter((item) => progress[item.id] === "done").length / staged.length) * 100}
              />
            ) : null}
            <ul className="space-y-1.5">
              {staged.map((item) => {
                const label = materialLabel(item);
                return (
                  <li
                    key={item.id}
                    className="border-line flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
                  >
                    <span className="chip tint-neutral shrink-0 !px-1.5 !py-0 text-xs">
                      {MATERIAL_TYPE_LABELS[item.type]}
                    </span>
                    <span
                      className="text-ink focus-visible:ring-accent min-w-0 flex-1 truncate rounded focus-visible:ring-2 focus-visible:outline-none"
                      tabIndex={0}
                      title={label}
                      aria-label={label}
                    >
                      {label}
                    </span>
                    {progress[item.id] === "adding" ? <Spinner className="h-3.5 w-3.5" /> : null}
                    {!busy ? (
                      <button
                        type="button"
                        className="btn-quiet !p-1"
                        aria-label={`Remove ${label}`}
                        onClick={() => removeStaged(item.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </div>
      <footer className="border-line flex items-center justify-end gap-2 border-t px-5 py-3">
        <button type="button" className="btn-ghost !py-2 text-sm" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn-primary !py-2 text-sm" disabled={busy}>
          {busy ? <Spinner className="h-4 w-4" /> : <Plus className="h-4 w-4" strokeWidth={2} />}
          Add
        </button>
      </footer>
    </form>
  );
}
