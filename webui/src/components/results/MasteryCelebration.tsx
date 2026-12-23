/**
 * Subtle one-time mastery celebration for the results page.
 *
 * Responsibilities:
 * - After results load, fetch course progress and decide whether this session
 *   crossed a mastery milestone: a topic represented in the session is
 *   `complete` (100% latest-attempt mastery), or the overall session score is
 *   >= 90% for a lightweight strong-score badge.
 * - Persist the celebration per session in `sessionStorage` under
 *   `cg-celebrated:<sessionId>` so it fires at most once per tab session.
 * - Render a non-blocking inline badge plus a decorative, pointer-events-none
 *   confetti burst portaled to <body>; both simplify under reduced motion.
 *
 * Boundaries: read-only API call and cosmetic state; failures are swallowed
 * because the celebration must never block results, explanations, or actions.
 */

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Award } from "lucide-react";

import { api } from "../../api";

const CELEBRATED_PREFIX = "cg-celebrated:";

const CONFETTI_COLORS = [
  "var(--accent)",
  "var(--green-ink)",
  "var(--amber-ink)",
  "var(--sky-ink)",
  "var(--violet-ink)",
];

// Deterministic particles keep the burst stable across renders and themes.
const CONFETTI_PARTICLES = Array.from({ length: 18 }, (_, index) => ({
  left: 6 + ((index * 37) % 88),
  delay: (index % 6) * 0.07,
  duration: 1.5 + (index % 5) * 0.2,
  drift: (index % 2 === 0 ? 1 : -1) * (16 + ((index * 13) % 44)),
  rotate: (index * 73) % 360,
  width: 5 + (index % 3) * 2,
  color: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
}));

const CONFETTI_CSS = `
.cg-confetti-layer {
  position: fixed;
  inset: 0;
  z-index: 60;
  overflow: hidden;
  pointer-events: none;
}
.cg-confetti-piece {
  position: absolute;
  top: -1rem;
  border-radius: 1px;
  opacity: 0;
  animation-name: cg-confetti-fall;
  animation-timing-function: cubic-bezier(0.2, 0.6, 0.35, 1);
  animation-fill-mode: forwards;
  will-change: transform, opacity;
}
@keyframes cg-confetti-fall {
  0% {
    opacity: 0;
    transform: translate3d(0, 0, 0) rotate(0deg);
  }
  12% {
    opacity: 0.9;
  }
  100% {
    opacity: 0;
    transform: translate3d(var(--cg-drift), 42vh, 0) rotate(var(--cg-rotate));
  }
}
@media (prefers-reduced-motion: reduce) {
  .cg-confetti-layer {
    display: none;
  }
}
`;

/** Read the once-per-session celebration flag without throwing on blocked storage. */
function hasCelebrated(sessionId: string): boolean {
  try {
    return window.sessionStorage.getItem(`${CELEBRATED_PREFIX}${sessionId}`) !== null;
  } catch {
    return false;
  }
}

/** Persist the once-per-session celebration flag without throwing on blocked storage. */
function markCelebrated(sessionId: string): void {
  try {
    window.sessionStorage.setItem(`${CELEBRATED_PREFIX}${sessionId}`, "1");
  } catch {
    // Storage unavailable: the in-memory ref still limits the badge to one mount.
  }
}

interface MasteryCelebrationProps {
  /** Current practice session id, used for the one-time storage key. */
  sessionId: string;
  /** Course that owns the session's questions and progress endpoint. */
  courseId: string;
  /** Overall session score percentage (0-100). */
  pct: number;
  /** Unique topic ids represented in this session's questions. */
  topicIds: string[];
}

/**
 * Render the mastery badge and transient confetti burst when earned.
 *
 * Args:
 *   sessionId: Practice session identifier.
 *   courseId: Course identifier for `api.getProgress`.
 *   pct: Overall score percentage.
 *   topicIds: Topic ids covered by this session.
 */
export function MasteryCelebration({
  sessionId,
  courseId,
  pct,
  topicIds,
}: MasteryCelebrationProps) {
  const [label, setLabel] = useState<string | null>(null);
  const [showConfetti, setShowConfetti] = useState(false);
  const committedRef = useRef(false);
  // Join to a stable string so a fresh array identity each parent render
  // does not re-run the progress check.
  const topicKey = topicIds.join("|");

  useEffect(() => {
    if (!sessionId || hasCelebrated(sessionId) || committedRef.current) return;
    let cancelled = false;
    const topicSet = new Set(topicKey ? topicKey.split("|") : []);
    const scoreMilestone = pct >= 90;

    function commit(text: string) {
      if (cancelled || committedRef.current || hasCelebrated(sessionId)) return;
      committedRef.current = true;
      markCelebrated(sessionId);
      setLabel(text);
      setShowConfetti(true);
    }

    if (!courseId) {
      if (scoreMilestone) commit(`Strong score: ${pct}%`);
      return () => {
        cancelled = true;
      };
    }

    api
      .getProgress(courseId)
      .then((progress) => {
        if (cancelled) return;
        // Backend marks a topic complete only at 100% latest-attempt mastery.
        const mastered = progress.topics.find(
          (topic) => topicSet.has(topic.id) && topic.status === "complete",
        );
        if (mastered) {
          commit(`Topic mastered: ${mastered.title}`);
        } else if (scoreMilestone) {
          commit(`Strong score: ${pct}%`);
        }
      })
      .catch(() => {
        // Progress is optional; a >=90% score still earns the lightweight badge.
        if (scoreMilestone) commit(`Strong score: ${pct}%`);
      });

    return () => {
      cancelled = true;
    };
  }, [sessionId, courseId, pct, topicKey]);

  // Clear the confetti layer after its animation finishes so the DOM stays clean.
  useEffect(() => {
    if (!showConfetti) return;
    const timer = window.setTimeout(() => setShowConfetti(false), 2600);
    return () => window.clearTimeout(timer);
  }, [showConfetti]);

  return (
    <>
      {label ? (
        <span
          role="status"
          className="chip tint-green animate-pop motion-reduce:animate-none max-w-[17rem]"
          title={label}
        >
          <Award className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate">{label}</span>
        </span>
      ) : null}
      {showConfetti
        ? createPortal(
            <div className="cg-confetti-layer" aria-hidden="true">
              <style>{CONFETTI_CSS}</style>
              {CONFETTI_PARTICLES.map((particle, index) => {
                const style = {
                  left: `${particle.left}%`,
                  width: `${particle.width}px`,
                  height: `${particle.width * 1.7}px`,
                  background: particle.color,
                  animationDelay: `${particle.delay}s`,
                  animationDuration: `${particle.duration}s`,
                  "--cg-drift": `${particle.drift}px`,
                  "--cg-rotate": `${particle.rotate}deg`,
                } as CSSProperties;
                return (
                  <span
                    key={index}
                    className="cg-confetti-piece"
                    style={style}
                  />
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
