/* Lazily loaded, collapsible source references for one merged topic. Kept as
 * its own component so the CoursePage can stay focused on orchestration and
 * the right-rail "Sources" jump can target `#topic-sources`. When the host
 * supplies `onOpenReference`, clicking a reference opens the in-app source
 * player while an adjacent external link stays available when `ref.url` is
 * present. */

import { useEffect, useState } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";

import { api } from "../../api";
import { Spinner } from "../ui";
import type { TopicReference, TopicReferencesPayload } from "../../types";

export interface TopicReferencesProps {
  courseId: string;
  topicId: string;
  /** Open a reference in the host's dockable SourcePlayer. */
  onOpenReference?: (ref: TopicReference) => void;
}

export function TopicReferences({
  courseId,
  topicId,
  onOpenReference,
}: TopicReferencesProps) {
  const [data, setData] = useState<TopicReferencesPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Switching topics drops the previous topic's references and lazy state.
  useEffect(() => {
    setData(null);
    setError(null);
    setLoading(false);
  }, [topicId]);

  function onToggle(event: React.SyntheticEvent<HTMLDetailsElement>) {
    if (!event.currentTarget.open || data !== null || loading) return;
    setLoading(true);
    api
      .getTopicReferences(courseId, topicId)
      .then((payload) => {
        setData(payload);
        setError(null);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setLoading(false));
  }

  return (
    <details
      id="topic-sources"
      className="group border-line scroll-mt-24 border-t py-2"
      onToggle={onToggle}
    >
      <summary className="text-ink2 hover:text-ink flex cursor-pointer items-center gap-2 py-2 text-sm font-medium">
        <ChevronDown
          className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">Where this topic came from</span>
        <span className="text-muted shrink-0 text-xs font-normal">Sources &amp; references</span>
      </summary>
      <div className="space-y-3 pt-1 pb-3">
        {loading ? (
          <p className="text-muted flex items-center gap-2 text-xs">
            <Spinner className="h-3.5 w-3.5" /> Loading references…
          </p>
        ) : null}
        {error ? <p className="text-roseink text-xs">{error}</p> : null}
        {data && data.items.length === 0 ? (
          <p className="text-muted text-xs">
            No source references were stored for this topic.
          </p>
        ) : null}
        {data?.items.map((item, index) => (
          <div key={`${item.subtopic}-${index}`} className="text-sm">
            <p className="text-ink2 font-medium">{item.subtopic}</p>
            <ul className="mt-1 space-y-1 pl-4">
              {item.refs.map((ref, refIndex) => {
                const where = ref.ts
                  ? ref.ts
                  : ref.page != null
                    ? ref.kind === "pdf"
                      ? `p. ${ref.page}`
                      : `section ${ref.page}`
                    : "source";
                const label = `${ref.title} · ${where}`;
                return (
                  <li
                    key={`${ref.source_id}-${refIndex}`}
                    className="text-muted flex flex-wrap items-center gap-1.5 text-xs"
                  >
                    {onOpenReference ? (
                      <button
                        type="button"
                        onClick={() => onOpenReference(ref)}
                        className="text-accentink hover:underline"
                        title={`Open “${ref.title}” in the source player`}
                      >
                        {label}
                      </button>
                    ) : ref.url ? (
                      <a
                        href={ref.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-accentink hover:underline inline-flex items-center gap-1"
                      >
                        {label}
                        <ExternalLink className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                      </a>
                    ) : (
                      <span>{label}</span>
                    )}
                    {onOpenReference && ref.url ? (
                      <a
                        href={ref.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-accentink inline-flex items-center hover:underline"
                        title={`Open “${ref.title}” in a new tab`}
                        aria-label={`Open “${ref.title}” in a new tab`}
                      >
                        <ExternalLink className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                      </a>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}
