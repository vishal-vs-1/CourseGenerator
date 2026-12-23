/* Course Settings "Visual OCR (optional)" card: per-course slide/frame OCR
 * toggle, ingestion timing select, video frame height select, and the
 * "Add pictures (OCR)" action. Purely presentational; CoursePage owns the
 * persisted detail values and API mutations via useCourseMaterials. */

export interface VisualCardProps {
  enabled: boolean;
  /** "during" (during ingestion) or "after" (after notes, on request). */
  timing: string;
  /** Video frame height in pixels (240/360/480/720/1080). */
  height: number;
  onToggle: () => void | Promise<void>;
  onTimingChange: (timing: string) => void | Promise<void>;
  onHeightChange: (height: number) => void | Promise<void>;
  onAddPictures: () => void | Promise<void>;
}

/**
 * Render the Visual OCR settings card with id `visual-ocr-card`.
 *
 * Args:
 *   enabled: Whether per-course visual OCR is on.
 *   timing: Current timing mode value.
 *   height: Current video quality height value.
 *   onToggle: Flip the visual OCR switch.
 *   onTimingChange: Persist a new timing mode.
 *   onHeightChange: Persist a new video frame height.
 *   onAddPictures: Queue OCR for all course sources.
 *
 * Returns:
 *   The Visual OCR `<section>` panel.
 */
export function VisualCard({
  enabled,
  timing,
  height,
  onToggle,
  onTimingChange,
  onHeightChange,
  onAddPictures,
}: VisualCardProps) {
  return (
    <section id="visual-ocr-card" className="panel scroll-mt-24 p-5 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="eyebrow">Visual OCR (optional)</p>
          <h3 className="text-ink mt-1 text-sm font-semibold">Slide OCR</h3>
          <p className="text-muted mt-1 text-xs leading-relaxed">
            Reads on-screen slide text from video frames and scanned PDF pages. This is an
            optional, slower enrichment; it never blocks transcripts or notes.
          </p>
          <p className="text-faint mt-1 text-[11px] leading-relaxed">
            The per-course switch also OCRs scanned PDF pages with little or no extractable text
            (near-empty pages).
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          onClick={() => void onToggle()}
          title="Per-course visual analysis (OCR frames). Applies to jobs processed from now on."
          className={`chip !px-3 !py-1.5 transition ${
            enabled
              ? "tint-indigo"
              : "border-line bg-surface2 text-muted hover:text-ink"
          }`}
        >
          {enabled ? "On" : "Off"}
        </button>
      </div>
      {enabled ? (
        <div className="border-line mt-4 flex flex-wrap items-center gap-2 border-t pt-4">
          <label className="text-muted text-xs">
            When
            <select
              value={timing}
              onChange={(e) => void onTimingChange(e.target.value)}
              className="input ml-2 !inline-flex !w-auto !py-1.5 text-xs"
            >
              <option value="during">During ingestion</option>
              <option value="after">After notes (on request)</option>
            </select>
          </label>
          <label className="text-muted text-xs">
            Video quality
            <select
              value={height}
              onChange={(e) => void onHeightChange(Number(e.target.value))}
              className="input ml-2 !inline-flex !w-auto !py-1.5 text-xs"
            >
              {[240, 360, 480, 720, 1080].map((h) => (
                <option key={h} value={h}>
                  {h}p
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn-ghost !px-3 !py-1.5 text-xs"
            onClick={() => void onAddPictures()}
            title="Queue OCR for all video sources"
          >
            Add pictures (OCR)
          </button>
        </div>
      ) : null}
    </section>
  );
}
