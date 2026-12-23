/* Course More-tab "Course details" card: compact metadata/progress summary
 * (status, topics, questions, mastery, last studied, remaining reading time,
 * generation/manual-note counts, Visual OCR) plus a Global Settings shortcut
 * so model, speech-to-text, and data controls stay reachable.
 * Purely presentational; CoursePage supplies the loaded detail. */

import { Link } from "react-router-dom";
import { Settings } from "lucide-react";

import { STATUS_META } from "../../courseTheme";
import type { CourseDetail } from "../../types";

export interface CourseMetadataCardProps {
  /** Latest course detail payload. */
  detail: CourseDetail;
}

/** Format an ISO timestamp in the learner's local timezone. */
function formatLastStudied(value: string | null): string {
  if (!value) return "Not studied yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Render the course metadata summary card for the More tab.
 *
 * Args:
 *   detail: Course detail with learner stats, generation info, and settings.
 *
 * Returns:
 *   The course details `<section>` panel.
 */
export function CourseMetadataCard({ detail }: CourseMetadataCardProps) {
  const statusMeta = STATUS_META[detail.status];
  const masteryPct = detail.mastery_pct;
  const items: Array<[string, string]> = [
    ["Topics complete", `${detail.completed_topics ?? 0} / ${detail.topic_count ?? 0}`],
    ["Questions", String(detail.question_count ?? 0)],
    ["Mastery", masteryPct === null ? "—" : `${masteryPct}%`],
    ["Last studied", formatLastStudied(detail.last_studied_at ?? null)],
    [
      "Reading left",
      detail.remaining_read_minutes > 0 ? `~${detail.remaining_read_minutes} min` : "—",
    ],
    ["Manual edited notes", String(detail.generation.manual_notes ?? 0)],
    ["Visual OCR", detail.visual_enabled ? "On" : "Off"],
    ["Prompt version", detail.generation.prompt_version || "—"],
  ];

  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="course-details-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Course details</p>
          <h3 id="course-details-title" className="text-ink mt-1 text-base font-semibold">
            {detail.course.title}
          </h3>
          <p className="text-muted mt-1 text-xs leading-relaxed">
            Summary of this course&apos;s progress, reading time, and generation metadata.
          </p>
        </div>
        <span className={`chip ${statusMeta.chip}`}>{statusMeta.label}</span>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {items.map(([label, value]) => (
          <div key={label} className="border-line bg-surface2/50 rounded-lg border px-3.5 py-3">
            <dt className="text-muted text-[11px]">{label}</dt>
            <dd className="text-ink mt-0.5 text-sm font-semibold break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="border-line mt-4 flex flex-wrap items-center gap-3 border-t pt-3 text-xs">
        <Link to="/settings" className="btn-ghost !px-3 !py-1.5 text-xs">
          <Settings className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Global Settings
        </Link>
        <span className="text-muted text-[11px] leading-relaxed">
          Models, Speech-to-Text, data locations, and usage live in Global Settings.
        </span>
      </div>
    </section>
  );
}
