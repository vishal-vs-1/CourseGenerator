/* Material, source, and Visual OCR actions hook for the course workspace.
 *
 * Owns the Add material form state (tabs, URL, PDF/video/captions files and
 * PDF page range), source list search/state filters, upload/add/retry/delete
 * requests, Quick Setup staging helpers, and per-course Visual OCR updates.
 * Presentation lives in MaterialCard, VisualCard, and QuickSetup; CoursePage
 * wires the returned state and callbacks into those components. */

import { useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";

import { api } from "../../api";
import type { CourseDetail } from "../../types";
import type { QuickAddResult, QuickMaterialInput } from "./QuickSetup";
import type { CourseNotify } from "./useCourseData";

/** Add-material tab keys in Course Settings. */
export type AddTab = "youtube" | "pdf" | "video";

/** Source list state filter; "active" means not done and not dead. */
export type StateFilter = "all" | "active" | "done" | "dead";

const JOB_ORDER = [
  "pending",
  "media_pending",
  "ingested",
  "extracted",
  "enriched",
  "ocr_pending",
  "topics_done",
  "dead",
];

export interface UseCourseMaterialsArgs {
  courseId: string;
  /** Latest polled course detail; null before the first load resolves. */
  detail: CourseDetail | null;
  /** Reload the course detail after a mutation. */
  load: () => Promise<void>;
  setError: (message: string | null) => void;
  /** Push transient success/info/error feedback into the toast queue. */
  notify: CourseNotify;
  /** Arm the pending auto-build flag after Quick Setup adds material. */
  setAutoBuild: (value: boolean) => void;
}

/**
 * Own material form state, source list filtering, and source/visual actions.
 *
 * Args:
 *   courseId: Active course id.
 *   detail: Latest polled course detail.
 *   load: Course detail reloader from the data hook.
 *   setError: Page-level error banner setter.
 *   notify: Toast queue sink for transient feedback.
 *   setAutoBuild: Auto-build flag setter from the build hook.
 *
 * Returns:
 *   Form state and refs for MaterialCard, filtered source rows, and async
 *   action callbacks for adding/retrying/deleting sources and toggling OCR.
 */
export function useCourseMaterials({
  courseId,
  detail,
  load,
  setError,
  notify,
  setAutoBuild,
}: UseCourseMaterialsArgs) {
  const navigate = useNavigate();
  const [addTab, setAddTab] = useState<AddTab>("youtube");
  const [url, setUrl] = useState("");
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfPageStart, setPdfPageStart] = useState("");
  const [pdfPageEnd, setPdfPageEnd] = useState("");
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [captionsFile, setCaptionsFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [sourceQuery, setSourceQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");

  // Refs let successful uploads clear the native file inputs (state alone
  // cannot reset an <input type="file"> value).
  const pdfInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const captionsInput = useRef<HTMLInputElement>(null);

  const totalSources = detail?.sources.length ?? 0;
  const doneCount = detail?.sources.filter((s) => s.job?.state === "topics_done").length ?? 0;
  const deadCount = detail?.sources.filter((s) => s.job?.state === "dead").length ?? 0;

  const visibleSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    const rows = (detail?.sources ?? []).filter((s) => {
      if (q && !`${s.title} ${s.kind}`.toLowerCase().includes(q)) return false;
      const state = s.job?.state ?? "none";
      if (stateFilter === "done") return state === "topics_done";
      if (stateFilter === "dead") return state === "dead";
      if (stateFilter === "active") return state !== "topics_done" && state !== "dead";
      return true;
    });
    return [...rows].sort((a, b) => {
      const ai = JOB_ORDER.indexOf(a.job?.state ?? "pending");
      const bi = JOB_ORDER.indexOf(b.job?.state ?? "pending");
      const rank = (s: string) => (s === "dead" ? -1 : JOB_ORDER.indexOf(s));
      return (
        rank(a.job?.state ?? "pending") - rank(b.job?.state ?? "pending") ||
        ai - bi ||
        a.title.localeCompare(b.title)
      );
    });
  }, [detail, sourceQuery, stateFilter]);

  async function onYouTube(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.addYouTube(courseId, url.trim());
      if (result.type === "playlist") {
        navigate(`/courses/${courseId}/select`, {
          state: { items: result.items, url: url.trim() },
        });
        return;
      }
      notify(`Added “${result.source.title}”.`, "success");
      setUrl("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onPdf(event: FormEvent) {
    event.preventDefault();
    if (!pdfFile) return;
    setBusy(true);
    setError(null);
    try {
      const start = pdfPageStart.trim() === "" ? null : Number(pdfPageStart);
      const end = pdfPageEnd.trim() === "" ? null : Number(pdfPageEnd);
      if (start !== null && !Number.isInteger(start)) {
        throw new Error("Starting page must be a whole number.");
      }
      if (end !== null && !Number.isInteger(end)) {
        throw new Error("Ending page must be a whole number.");
      }
      const result = await api.uploadPdf(courseId, pdfFile, start, end);
      notify(`Uploaded “${result.source.title}” — processing queued.`, "success");
      setPdfFile(null);
      setPdfPageStart("");
      setPdfPageEnd("");
      if (pdfInput.current) pdfInput.current.value = "";
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onVideo(event: FormEvent) {
    event.preventDefault();
    if (!videoFile) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.uploadVideo(courseId, videoFile, captionsFile);
      notify(`Uploaded “${result.source.title}” — processing queued.`, "success");
      setVideoFile(null);
      setCaptionsFile(null);
      if (videoInput.current) videoInput.current.value = "";
      if (captionsInput.current) captionsInput.current.value = "";
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Add one staged Quick Setup item through the same APIs as Course Settings.
   *
   * Args:
   *   input: Either a YouTube/playlist URL or a PDF/video File.
   *
   * Returns:
   *   "added" when the source was registered, "playlist" when navigation to
   *   the selection page occurred, or "error" when the request failed.
   */
  async function addQuickMaterial(input: QuickMaterialInput): Promise<QuickAddResult> {
    setBusy(true);
    setError(null);
    try {
      if (input.url) {
        const result = await api.addYouTube(courseId, input.url);
        if (result.type === "playlist") {
          navigate(`/courses/${courseId}/select`, {
            state: { items: result.items, url: input.url },
          });
          return "playlist";
        }
        notify(`Added “${result.source.title}”.`, "success");
      } else if (input.file && input.kind === "pdf") {
        const result = await api.uploadPdf(courseId, input.file, null, null);
        notify(`Uploaded “${result.source.title}” — processing queued.`, "success");
      } else if (input.file && input.kind === "video") {
        const result = await api.uploadVideo(courseId, input.file);
        notify(`Uploaded “${result.source.title}” — processing queued.`, "success");
      } else {
        return "error";
      }
      await load();
      return "added";
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return "error";
    } finally {
      setBusy(false);
    }
  }

  /**
   * Quick Setup primary action: add the staged material, then arm auto-build
   * so the build starts as soon as the new source finishes processing instead
   * of racing the ingestion worker (which would extract zero segments).
   */
  async function onQuickBuild(input: QuickMaterialInput): Promise<void> {
    const result = await addQuickMaterial(input);
    if (result !== "added") return;
    setAutoBuild(true);
    notify(
      "Material added — build will start automatically once sources are ready.",
      "info",
    );
  }

  async function onToggleVisual() {
    if (!detail) return;
    setError(null);
    const next = !detail.visual_enabled;
    try {
      await api.setCourseVisual(courseId, next, detail.visual_timing);
      await load();
      notify(`Extract slide text ${next ? "enabled" : "disabled"}.`, "info");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onTimingChange(timing: string) {
    if (!detail) return;
    setError(null);
    try {
      await api.setCourseVisual(courseId, detail.visual_enabled, timing, detail.visual_height);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onHeightChange(height: number) {
    if (!detail) return;
    setError(null);
    try {
      await api.setCourseVisual(
        courseId,
        detail.visual_enabled,
        detail.visual_timing,
        height,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onAddPictures() {
    setError(null);
    try {
      const { queued } = await api.addPictures(courseId);
      await load();
      notify(
        queued > 0
          ? `Reading on-screen text from ${queued} video${queued === 1 ? "" : "s"}.`
          : "This course has no videos to read on-screen text from.",
        queued > 0 ? "success" : "error",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onRetry(sourceId: string) {
    setError(null);
    try {
      await api.retrySource(courseId, sourceId);
      await load();
      const title = detail?.sources.find((source) => source.id === sourceId)?.title;
      notify(title ? `Re-queued “${title}”.` : "Source re-queued.", "success");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onRetryDead() {
    setError(null);
    try {
      const result = await api.retryDead(courseId);
      if (result.retried > 0) {
        notify(
          `Re-queued ${result.retried} failed source${result.retried === 1 ? "" : "s"}.`,
          "success",
        );
      } else {
        notify("Nothing failed — nothing to retry.", "info");
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  /** Enable Visual OCR (if needed) and re-queue failed sources for scanned PDFs. */
  async function onEnableVisualAndRetry() {
    if (!detail) return;
    setError(null);
    try {
      if (!detail.visual_enabled) {
        await api.setCourseVisual(courseId, true, detail.visual_timing, detail.visual_height);
      }
      const result = await api.retryDead(courseId);
      notify(
        result.retried > 0
          ? `Extract slide text enabled — re-queued ${result.retried} failed source${
              result.retried === 1 ? "" : "s"
            }.`
          : "Extract slide text enabled — nothing failed to retry.",
        result.retried > 0 ? "success" : "info",
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onDeleteSource(sourceId: string) {
    setError(null);
    const title = detail?.sources.find((source) => source.id === sourceId)?.title;
    try {
      await api.deleteSource(courseId, sourceId);
      await load();
      notify(title ? `Deleted source “${title}”.` : "Source deleted.", "success");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    addTab,
    setAddTab,
    url,
    setUrl,
    pdfFile,
    setPdfFile,
    pdfPageStart,
    setPdfPageStart,
    pdfPageEnd,
    setPdfPageEnd,
    videoFile,
    setVideoFile,
    captionsFile,
    setCaptionsFile,
    busy,
    pdfInput,
    videoInput,
    captionsInput,
    sourceQuery,
    setSourceQuery,
    stateFilter,
    setStateFilter,
    totalSources,
    doneCount,
    deadCount,
    visibleSources,
    onYouTube,
    onPdf,
    onVideo,
    addQuickMaterial,
    onQuickBuild,
    onToggleVisual,
    onTimingChange,
    onHeightChange,
    onAddPictures,
    onRetry,
    onRetryDead,
    onEnableVisualAndRetry,
    onDeleteSource,
  };
}

/** Inferred return shape of {@link useCourseMaterials}. */
export type CourseMaterials = ReturnType<typeof useCourseMaterials>;
