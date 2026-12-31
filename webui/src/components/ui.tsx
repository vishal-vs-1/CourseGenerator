/* Shared presentational pieces: state badges, spinner, banners, source titles. */

import { ChevronDown, FileCode2, FileText, Globe, Headphones, Info, Play, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { SourceItem } from "../types";
import { Collapse } from "./motion";


/* Ordinary in-progress pipeline states stay neutral; green is reserved for
   completed work and rose for failures. */
const JOB_STYLES: Record<string, string> = {
  pending: "tint-neutral",
  media_pending: "tint-neutral",
  ingested: "tint-neutral",
  extracted: "tint-neutral",
  enriched: "tint-neutral",
  ocr_pending: "tint-neutral",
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
  extension: { label: "Extension", style: "tint-neutral" },
  gapfill: { label: "Gap-fill", style: "tint-neutral" },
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

/**
 * Render a dismissible success/info notice; auto-dismisses after 2 seconds by
 * default so transient notices never stay pinned on the page.
 */
export function NoticeBanner({
  message,
  onDismiss,
  autoDismissMs = 2000,
}: {
  message: string | null;
  onDismiss?: () => void;
  autoDismissMs?: number;
}) {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!message || !onDismissRef.current || autoDismissMs <= 0) return;
    const timer = window.setTimeout(() => onDismissRef.current?.(), autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [message, autoDismissMs]);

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
        className="bg-accent progress-fill h-full rounded-full"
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


/** Explicit metric kinds so progress bars never blur reading, coverage, accuracy, mastery. */
export type MetricKind = "reading" | "coverage" | "accuracy" | "mastery";

const METRIC_META: Record<MetricKind, { label: string; fill: string }> = {
  reading: { label: "Reading", fill: "bg-accent" },
  coverage: { label: "Coverage", fill: "bg-accent" },
  accuracy: { label: "Accuracy", fill: "bg-greenink" },
  mastery: { label: "Mastery", fill: "bg-greenink" },
};

/**
 * Labeled metric bar with an explicit metric kind (never a generic percentage).
 *
 * Args:
 *   kind: Which measurement this bar represents.
 *   value: Percentage (0-100), or null when the metric has no value yet.
 *   detail: Optional supporting text shown to the right (for example "3 of 5").
 *   label: Optional override of the default metric label.
 */
export function MetricProgress({
  kind,
  value,
  detail,
  label,
}: {
  kind: MetricKind;
  value: number | null;
  detail?: string;
  label?: string;
}) {
  const meta = METRIC_META[kind];
  const clamped = value === null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2 text-xs">
        <span className="text-muted min-w-0 truncate">{label ?? meta.label}</span>
        <span className="text-ink2 shrink-0 font-medium tabular-nums">
          {value === null ? "—" : `${Math.round(clamped)}%`}
          {detail ? <span className="text-muted font-normal"> · {detail}</span> : null}
        </span>
      </div>
      <div
        className="bg-track h-1.5 overflow-hidden rounded-full"
        role="progressbar"
        aria-label={label ?? meta.label}
        aria-valuenow={value === null ? undefined : Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={`${meta.fill} progress-fill h-full rounded-full`}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Accessible info popover for unfamiliar settings. Hover and keyboard focus
 * open it transiently; click or tap pins it open so the first click after a
 * hover/focus does not close it immediately. A second click, an outside press,
 * or Escape dismisses it. Essential errors/warnings should stay visible instead.
 *
 * Args:
 *   label: Accessible name for the info trigger button.
 *   children: Tooltip content.
 *
 * Returns:
 *   An inline info button with its popover when open.
 */
export function InfoHint({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  // Click/tap pins the hint so hover/focus transitions cannot immediately
  // unpin it; tracked in a ref so event handlers never read stale render state.
  const pinnedRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    function dismiss() {
      pinnedRef.current = false;
      setOpen(false);
    }
    function onOutsidePress(event: Event) {
      if (rootRef.current?.contains(event.target as Node)) return;
      dismiss();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") dismiss();
    }
    // Listen to mouse, pointer, touch, and click presses so every input type
    // dismisses the popover when interaction lands outside.
    document.addEventListener("mousedown", onOutsidePress);
    document.addEventListener("pointerdown", onOutsidePress);
    document.addEventListener("touchstart", onOutsidePress);
    document.addEventListener("click", onOutsidePress);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onOutsidePress);
      document.removeEventListener("pointerdown", onOutsidePress);
      document.removeEventListener("touchstart", onOutsidePress);
      document.removeEventListener("click", onOutsidePress);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function closeUnlessPinned() {
    if (!pinnedRef.current) setOpen(false);
  }

  return (
    <span ref={rootRef} className="relative inline-flex align-middle">
      <button
        type="button"
        className="text-muted hover:bg-hover hover:text-ink focus-ring inline-flex h-5 w-5 items-center justify-center rounded-full transition"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={closeUnlessPinned}
        onFocus={() => setOpen(true)}
        onBlur={closeUnlessPinned}
        onClick={() => {
          if (pinnedRef.current) {
            pinnedRef.current = false;
            setOpen(false);
          } else {
            pinnedRef.current = true;
            setOpen(true);
          }
        }}
      >
        <Info className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
      </button>
      {open ? (
        <span
          id={id}
          role="tooltip"
          className="border-line bg-surface text-ink2 z-50 w-56 max-w-[calc(100vw-1rem)] rounded-lg border p-2.5 text-xs leading-relaxed shadow-lg"
          style={{ position: "absolute", top: "100%", left: "50%", transform: "translateX(-50%)", marginTop: 4 }}
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}

/** One settings row: label + optional info hint on the left, control/value right. */
export function SettingRow({
  label,
  hint,
  info,
  children,
}: {
  label: string;
  hint?: string;
  info?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="border-line flex flex-wrap items-center gap-3 border-b py-3 last:border-b-0">
      <div className="min-w-0 flex-1 basis-48">
        <div className="text-ink flex items-center gap-1.5 text-sm font-medium">
          <span>{label}</span>
          {info ? <InfoHint label={`About ${label}`}>{info}</InfoHint> : null}
        </div>
        {hint ? <p className="text-muted mt-0.5 text-xs leading-relaxed">{hint}</p> : null}
      </div>
      {children ? (
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 sm:shrink-0 sm:flex-nowrap">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** Consistent checkbox row used by settings and quiz setup. */
export function CheckboxRow({
  checked,
  onChange,
  label,
  description,
  info,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  info?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={`flex items-start gap-2.5 py-1 text-sm ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <input
        type="checkbox"
        className={`accent-accent mt-0.5 h-4 w-4 shrink-0 rounded transition-transform ${
          checked ? "check-pop" : ""
        }`}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="min-w-0">
        <span className="text-ink flex items-center gap-1.5 font-medium">
          {label}
          {info ? <InfoHint label={`About ${label}`}>{info}</InfoHint> : null}
        </span>
        {description ? (
          <span className="text-muted mt-0.5 block text-xs leading-relaxed">{description}</span>
        ) : null}
      </span>
    </label>
  );
}

/**
 * Accessible collapsible section with a rotating chevron. Supports both
 * uncontrolled state and controlled `open`/`onToggle` wiring, plus a native
 * button trigger so lazy-loading can react to the toggle itself.
 *
 * Args:
 *   title: Visible section trigger label.
 *   summary: Optional compact status shown to the right of the title.
 *   open: Controlled open state; omit for uncontrolled behavior.
 *   defaultOpen: Initial open state when uncontrolled.
 *   onToggle: Called with the next open state whenever the trigger is pressed.
 *   children: Section body, mounted only while expanded.
 *   className: Extra classes for the wrapper.
 *
 * Returns:
 *   A collapsible region with an aria-expanded trigger.
 */
export function CollapsibleSection({
  title,
  summary,
  open,
  defaultOpen = false,
  onToggle,
  children,
  className = "",
}: {
  title: string;
  summary?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const controlled = open !== undefined;
  const isOpen = controlled ? open : internalOpen;
  const bodyId = useId();

  function toggle() {
    const next = !isOpen;
    if (!controlled) setInternalOpen(next);
    onToggle?.(next);
  }

  return (
    <div className={`group ${className}`}>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={bodyId}
        onClick={toggle}
        className="hover:bg-hover flex w-full cursor-pointer items-center gap-2 rounded-lg px-1 py-1.5 text-left"
      >
        <ChevronDown
          className="text-muted h-4 w-4 shrink-0"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span className="text-ink min-w-0 flex-1 text-sm font-medium">{title}</span>
        {summary ? <span className="text-muted shrink-0 text-xs">{summary}</span> : null}
      </button>
      <Collapse open={isOpen}>
        <div id={bodyId} className="section-expand pt-2">
          {children}
        </div>
      </Collapse>
    </div>
  );
}
