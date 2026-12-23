/* Shared presentational pieces: state badges, spinner, banners, source titles. */

import { FileCode2, FileText, Globe, Headphones, Play, X } from "lucide-react";
import { useState } from "react";

import type { SourceItem } from "../types";

/* Pipeline states collapse onto five meanings instead of a rainbow:
   queued (amber), working (sky), analyzing (indigo), done (green), failed (rose). */
const JOB_STYLES: Record<string, string> = {
  pending: "tint-amber",
  media_pending: "tint-sky",
  ingested: "tint-sky",
  extracted: "tint-indigo",
  enriched: "tint-indigo",
  ocr_pending: "tint-violet",
  topics_done: "tint-green",
  dead: "tint-rose",
};

const JOB_LABELS: Record<string, string> = {
  pending: "queued",
  media_pending: "media",
  ingested: "downloaded",
  extracted: "transcribed",
  enriched: "analyzed",
  ocr_pending: "ocr queued",
  topics_done: "done",
  dead: "failed",
};

export function JobBadge({ state }: { state: string }) {
  const style = JOB_STYLES[state] ?? "tint-neutral";
  return <span className={`chip ${style}`}>{JOB_LABELS[state] ?? state.replace("_", " ")}</span>;
}

const ORIGIN_STYLES: Record<string, { label: string; style: string }> = {
  video: { label: "From course", style: "tint-neutral" },
  extension: { label: "Extension", style: "tint-violet" },
  gapfill: { label: "Gap-fill", style: "tint-amber" },
};

export function OriginBadge({ origin }: { origin: string }) {
  const known = ORIGIN_STYLES[origin];
  const style = known?.style ?? "tint-neutral";
  return <span className={`chip ${style}`}>{known?.label ?? origin}</span>;
}

export function Spinner({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      className={`${className} animate-spin text-current`}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" className="opacity-25" />
      <path
        d="M22 12a10 10 0 0 0-10-10v4a6 6 0 0 1 6 6h4z"
        fill="currentColor"
        className="opacity-90"
      />
    </svg>
  );
}

/**
 * Quiet neutral shimmer placeholder used while a page's real content loads.
 *
 * Args:
 *   className: Sizing/shape utilities; defaults to a plain rounded block.
 *
 * Returns:
 *   An aria-hidden div styled by the `.skeleton` token-driven shimmer.
 */
export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden="true" />;
}

/** Small icon that distinguishes each supported source kind. */
export function SourceKindIcon({ kind }: { kind: string }) {
  const Icon =
    kind === "pdf"
      ? FileText
      : kind === "local_video"
        ? Play
        : kind === "audio"
          ? Headphones
          : kind === "web_article"
            ? Globe
            : kind === "text_file"
              ? FileCode2
              : Play;
  return (
    <span
      className="bg-surface2 text-muted flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
      aria-hidden="true"
    >
      <Icon className="h-4 w-4" strokeWidth={1.75} />
    </span>
  );
}

export function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="tint-rose rounded-lg border px-4 py-3 text-sm">
      {message}
    </div>
  );
}

export function NoticeBanner({
  message,
  onDismiss,
}: {
  message: string | null;
  onDismiss?: () => void;
}) {
  if (!message) return null;
  return (
    <div className="tint-green flex items-start gap-3 rounded-lg border px-4 py-3 text-sm">
      <p className="min-w-0 flex-1">{message}</p>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          title="Dismiss"
          className="hover:bg-greenline/50 focus-ring flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-line bg-surface px-8 py-12 text-center">
      <p className="text-base font-semibold text-ink">{title}</p>
      <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-muted">{hint}</p>
      {action ? <div className="mt-5 flex justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export function ProgressBar({ pct }: { pct: number }) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div
      className="bg-track h-1.5 overflow-hidden rounded-full"
      role="progressbar"
      aria-valuenow={Math.round(clamped)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="bg-accent h-full rounded-full transition-[width] duration-500 ease-out"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

export function ConfirmButton({
  label,
  confirmLabel = "Click again to confirm",
  className = "btn-danger-ghost",
  title,
  onConfirm,
}: {
  label: string;
  confirmLabel?: string;
  className?: string;
  title?: string;
  onConfirm: () => void | Promise<void>;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!armed) {
    return (
      <button
        type="button"
        className={className}
        title={title}
        onClick={() => setArmed(true)}
      >
        {label}
      </button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        className={`${className} !border-roseline !bg-rosebg !text-roseink`}
        disabled={busy}
        title={title}
        onClick={() => {
          setBusy(true);
          void Promise.resolve()
            .then(onConfirm)
            .finally(() => {
              setBusy(false);
              setArmed(false);
            });
        }}
      >
        {busy ? <Spinner className="h-3.5 w-3.5" /> : null}
        {confirmLabel}
      </button>
      <button
        type="button"
        aria-label="Cancel"
        title="Cancel"
        className="hover:bg-hover text-faint hover:text-ink focus-ring flex h-6 w-6 items-center justify-center rounded-md transition"
        onClick={() => setArmed(false)}
      >
        <X className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
      </button>
    </span>
  );
}

/** Map a source id to its display title (falls back to a short id). */
export function sourceTitle(sources: SourceItem[], sourceId: string): string {
  const found = sources.find((s) => s.id === sourceId);
  if (found) return found.title;
  return sourceId.length > 14 ? `${sourceId.slice(0, 12)}…` : sourceId;
}

/**
 * Split a note timestamp ref ("<source_id> | <kind> | <ts>" or a bare source
 * id) into the source it names and the human remainder. The backend only
 * keeps refs that name a linked source, so prefix matching is reliable.
 */
export function splitTimestampRef(
  ref: string,
  sources: SourceItem[],
): { sourceId: string | null; rest: string } {
  for (const source of sources) {
    if (ref === source.id) return { sourceId: source.id, rest: "" };
    if (ref.startsWith(source.id)) {
      const rest = ref.slice(source.id.length).replace(/^[\s|:,\-]+/, "");
      return { sourceId: source.id, rest };
    }
  }
  return { sourceId: null, rest: ref };
}

export function formatDuration(totalSeconds: number | null): string {
  if (totalSeconds === null) return "";
  const minutes = Math.round(totalSeconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export function formatSourceMeta(source: SourceItem): string {
  if (source.kind === "pdf") {
    const range =
      source.page_start != null || source.page_end != null
        ? `pages ${source.page_start ?? 1}\u2013${source.page_end ?? "end"}`
        : source.page_count
          ? `${source.page_count} pages`
          : "";
    return range ? `${range} \xb7 PDF` : "PDF book";
  }
  const duration = formatDuration(source.duration_s);
  const kind =
    source.kind === "local_video"
      ? "upload"
      : source.kind === "audio"
        ? "audio"
        : source.kind === "web_article"
          ? "web article"
          : source.kind === "text_file"
            ? "text"
            : "video";
  return duration ? `${duration} \xb7 ${kind}` : kind;
}

export function citationText(ref: { ts: string | null; page: number | null } | null): string {
  if (!ref) return "";
  if (ref.ts) return ref.ts;
  if (ref.page !== null) return `p.${ref.page}`;
  return "";
}
