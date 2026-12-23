/* Right-hand editorial rail for the Learn reader: scroll-spy "On this page"
 * table of contents built from the active note's sections, plus quick jumps to
 * key takeaways and the topic's sources/references panel. Rendered only on
 * xl+ by the CoursePage grid; it is purely presentational. */

import { BookOpen, Star } from "lucide-react";

import type { Note } from "../../types";

export interface ReaderRailProps {
  note: Note | null;
  activeSection: number;
  onSelectSection: (index: number) => void;
  onJumpToSources: () => void;
}

export function ReaderRail({
  note,
  activeSection,
  onSelectSection,
  onJumpToSources,
}: ReaderRailProps) {
  const sections = note?.sections ?? [];
  const hasKeyPoints = (note?.key_points?.length ?? 0) > 0;

  return (
    <nav aria-label="On this page" className="space-y-5">
      <div>
        <p className="eyebrow">On this page</p>
        {sections.length === 0 ? (
          <p className="text-muted mt-2 text-xs">No numbered sections in this note.</p>
        ) : (
          <ol className="border-line mt-2.5 space-y-0.5 border-l">
            {sections.map((section, index) => {
              const active = index === activeSection;
              return (
                <li key={`${section.heading}-${index}`}>
                  <a
                    href={`#note-section-${index}`}
                    // aria-current drives the active highlight styled in index.css.
                    aria-current={active ? "true" : undefined}
                    onClick={() => onSelectSection(index)}
                    className="toc-link"
                    title={section.heading}
                  >
                    <span className="text-faint mr-1.5 shrink-0 text-[10px] tabular-nums">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className="line-clamp-2">{section.heading}</span>
                  </a>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <div className="border-line space-y-1 border-t pt-4">
        {hasKeyPoints ? (
          <a href="#note-key-takeaways" className="toc-jump">
            <Star className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Key takeaways
          </a>
        ) : null}
        <button type="button" onClick={onJumpToSources} className="toc-jump w-full text-left">
          <BookOpen className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Sources &amp; references
        </button>
      </div>
    </nav>
  );
}
