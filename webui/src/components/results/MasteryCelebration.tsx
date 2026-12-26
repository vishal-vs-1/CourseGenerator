/* Inline mastery notification for genuinely new mastery transitions reported by
 * the backend (`newly_mastered_topic_ids`). Manual reading completion or
 * previously mastered topics never trigger it. No automatic confetti or
 * motivational filler; shown once per session. */

import { useEffect, useState } from "react";
import { Award } from "lucide-react";

interface MasteryCelebrationProps {
  sessionId: string;
  /** Topic ids that transitioned into full question mastery on this submit. */
  newlyMasteredTopicIds: string[];
  /** Topic id -> title lookup for readable labels. */
  topicTitles?: Record<string, string>;
}

/** Render one restrained inline badge per newly mastered topic (none otherwise). */
export function MasteryCelebration({
  sessionId,
  newlyMasteredTopicIds,
  topicTitles = {},
}: MasteryCelebrationProps) {
  const [shownKey, setShownKey] = useState<string | null>(null);
  const topicKey = newlyMasteredTopicIds.join("|");
  const displayKey = `${sessionId}:${topicKey}`;
  useEffect(() => {
    if (!sessionId || newlyMasteredTopicIds.length === 0) return;
    try {
      if (window.sessionStorage.getItem(`cg-celebrated:${sessionId}`) !== null) return;
      window.sessionStorage.setItem(`cg-celebrated:${sessionId}`, "1");
    } catch {
      /* storage unavailable: still show in memory */
    }
    setShownKey(displayKey);
  }, [displayKey, newlyMasteredTopicIds.length, sessionId]);

  if (!shownKey || shownKey !== displayKey || newlyMasteredTopicIds.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {newlyMasteredTopicIds.map((topicId) => {
        const label = `Topic mastered: ${topicTitles[topicId] ?? "Topic"}`;
        return (
          <span key={topicId} role="status" className="chip tint-green max-w-[20rem]" title={label}>
            <Award className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">{label}</span>
          </span>
        );
      })}
    </span>
  );
}
