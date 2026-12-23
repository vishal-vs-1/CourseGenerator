/* Classifies failed pipeline jobs into actionable recovery groups so the
 * course status strip can explain common failures (missing ASR model, scanned
 * PDF, YouTube rate limit) and offer direct fixes instead of raw job errors.
 * Pure helpers with no React or network dependencies. */

import type { SourceItem } from "../../types";

/** Recovery categories the status strip knows how to render a fix card for. */
export type RecoveryKind = "asr" | "scanned_pdf" | "rate_limit" | "generic";

/** Dead sources sharing one recoverable failure cause. */
export interface DeadJobGroup {
  kind: RecoveryKind;
  sources: SourceItem[];
  sampleError: string | null;
}

/** One failed source with its raw job error for targeted error lists. */
export interface DeadSourceSummary {
  id: string;
  title: string;
  error: string | null;
  kind: RecoveryKind;
}

/* Messages come from pipeline/asr.py, pipeline/pdf_processing.py and
 * sources/ytdlp.py; patterns stay broad so wording tweaks still match. */
const ASR_PATTERN =
  /parakeet|asr model|speech[- ]to[- ]text|model is not downloaded|transcri.*(model|unavailable)/i;
const SCANNED_PDF_PATTERN = /no extractable text|scanned\??|image[- ]only|ocr required/i;
const RATE_LIMIT_PATTERN =
  /\b429\b|too many requests|bot[- ]?check|not a bot|sign in to confirm|confirm you.?re not a robot|rate limit/i;

/* Stable display order: config fixes first, then source/network retries. */
const GROUP_ORDER: RecoveryKind[] = ["asr", "scanned_pdf", "rate_limit", "generic"];

/**
 * Map raw dead-job error text to a recovery kind.
 *
 * Args:
 *   error: Raw job error message, possibly null.
 *
 * Returns:
 *   The recovery category used to render a targeted fix card.
 */
export function classifyJobError(error: string | null | undefined): RecoveryKind {
  const text = (error ?? "").trim();
  if (!text) return "generic";
  if (ASR_PATTERN.test(text)) return "asr";
  if (SCANNED_PDF_PATTERN.test(text)) return "scanned_pdf";
  if (RATE_LIMIT_PATTERN.test(text)) return "rate_limit";
  return "generic";
}

/**
 * Group failed sources by recovery kind while preserving pipeline order.
 *
 * Args:
 *   sources: All course sources; non-dead entries are ignored.
 *
 * Returns:
 *   Non-empty groups ordered ASR, scanned PDF, rate limit, generic.
 */
export function groupDeadSources(sources: SourceItem[]): DeadJobGroup[] {
  const buckets = new Map<RecoveryKind, DeadJobGroup>();
  for (const source of sources) {
    if (source.job?.state !== "dead") continue;
    const kind = classifyJobError(source.job.error);
    const existing = buckets.get(kind);
    if (existing) {
      existing.sources.push(source);
      if (!existing.sampleError && source.job.error) existing.sampleError = source.job.error;
    } else {
      buckets.set(kind, {
        kind,
        sources: [source],
        sampleError: source.job.error ?? null,
      });
    }
  }
  return GROUP_ORDER.flatMap((kind) => {
    const group = buckets.get(kind);
    return group ? [group] : [];
  });
}

/**
 * List failed sources with their titles and raw job errors.
 *
 * Used by the Generation status and recovery cards so learners can see which
 * specific source failed and why before retrying only the dead jobs.
 *
 * Args:
 *   sources: All course sources; non-dead entries are ignored.
 *
 * Returns:
 *   Dead sources in pipeline order with their classified recovery kind.
 */
export function listDeadSources(sources: SourceItem[]): DeadSourceSummary[] {
  return sources
    .filter((source) => source.job?.state === "dead")
    .map((source) => ({
      id: source.id,
      title: source.title,
      error: source.job?.error ?? null,
      kind: classifyJobError(source.job?.error),
    }));
}
