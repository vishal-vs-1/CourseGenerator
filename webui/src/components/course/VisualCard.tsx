/* Compact per-course "Extract slide text" control: one checkbox, optional
 * advanced timing/quality under a disclosure, and an on-demand extraction
 * action for deferred OCR. */

import { Select } from "../Select";
import { AnimatedDetails } from "../AnimatedDetails";
import { InfoHint } from "../ui";

export interface VisualCardProps {
  enabled: boolean;
  timing: string;
  height: number;
  onToggle: () => void | Promise<void>;
  onTimingChange: (timing: string) => void | Promise<void>;
  onHeightChange: (height: number) => void | Promise<void>;
  onAddPictures: () => void | Promise<void>;
}

/**
 * Render the slide-text extraction option inside the Generate dialog.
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
    <section id="visual-ocr-card" className="space-y-2">
      <label className="flex cursor-pointer items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          className="accent-accent mt-0.5 h-4 w-4 rounded"
          checked={enabled}
          onChange={() => void onToggle()}
          aria-label="Extract slide text"
        />
        <span className="min-w-0">
          <span className="text-ink flex items-center gap-1.5 font-medium">
            Extract slide text
            <InfoHint label="About extracting slide text">
              Reads on-screen slide text from video frames and scanned PDF pages. Optional and
              slower; transcripts and notes still work without it.
            </InfoHint>
          </span>
        </span>
      </label>
      {enabled ? (
        <div className="space-y-2 pl-6">
          <AnimatedDetails
            className="text-muted text-xs"
            summaryClassName="inline-flex cursor-pointer items-center gap-1.5"
            summary="Advanced"
          >
            <div className="mt-2 flex flex-wrap gap-3">
              <label className="text-muted text-xs">
                When
                <Select
                  value={timing}
                  onChange={(event) => void onTimingChange(event.target.value)}
                  className="input ml-2 !inline-flex !w-auto !py-1 text-xs"
                >
                  <option value="after">After notes (on request)</option>
                  <option value="during">During ingestion</option>
                </Select>
              </label>
              <label className="text-muted text-xs">
                Quality
                <Select
                  value={height}
                  onChange={(event) => void onHeightChange(Number(event.target.value))}
                  className="input ml-2 !inline-flex !w-auto !py-1 text-xs"
                >
                  {[240, 360, 480, 720, 1080].map((value) => (
                    <option key={value} value={value}>
                      {value}p
                    </option>
                  ))}
                </Select>
              </label>
            </div>
          </AnimatedDetails>
          <button
            type="button"
            className="btn-quiet text-xs"
            onClick={() => void onAddPictures()}
          >
            Extract slide text now
          </button>
        </div>
      ) : null}
    </section>
  );
}
