/* Tracks which note section is currently in the reading band using
 * IntersectionObserver so the right-rail "On this page" TOC can highlight the
 * active heading without scroll-event thrashing. */

import { useEffect, useState } from "react";

/** Reading band: below the sticky app header, down to ~38% of the viewport. */
const ROOT_MARGIN = "-96px 0px -62% 0px";

export interface ScrollSpyState {
  activeSection: number;
  setActiveSection: (index: number) => void;
}

/**
 * Observe NoteBody section headings and return the active section index.
 *
 * Args:
 *   sectionCount: Number of `#note-section-{i}` elements currently rendered.
 *   topicId: Active topic id; changing it resets the active section to the top.
 *   enabled: False while the reader is hidden or no note is rendered.
 *
 * Returns:
 *   The active section index plus a setter for immediate anchor-click updates.
 */
export function useScrollSpy(
  sectionCount: number,
  topicId: string | null,
  enabled: boolean,
): ScrollSpyState {
  const [activeSection, setActiveSection] = useState(0);

  // A new topic starts at its first section; the observer refines from there.
  useEffect(() => {
    setActiveSection(0);
  }, [topicId]);

  useEffect(() => {
    if (!enabled || sectionCount === 0) return;
    // Older test/jsdom environments may lack IntersectionObserver; the TOC
    // still works as plain anchor links with section 0 highlighted.
    if (typeof IntersectionObserver === "undefined") return;

    const visible = new Set<number>();
    const elementIndexes = new Map<Element, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const index = elementIndexes.get(entry.target);
          if (index === undefined) continue;
          if (entry.isIntersecting) visible.add(index);
          else visible.delete(index);
        }
        if (visible.size > 0) setActiveSection(Math.min(...visible));
      },
      { rootMargin: ROOT_MARGIN, threshold: 0 },
    );

    for (let index = 0; index < sectionCount; index += 1) {
      const element = document.getElementById(`note-section-${index}`);
      if (!element) continue;
      elementIndexes.set(element, index);
      observer.observe(element);
    }

    return () => observer.disconnect();
  }, [sectionCount, topicId, enabled]);

  return { activeSection, setActiveSection };
}
