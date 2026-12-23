/* Shared clipboard feedback hook used by code blocks and Mermaid diagrams.
 * Copies text when the Clipboard API is available and exposes a short-lived
 * "idle" | "copied" | "failed" state. Missing or rejected clipboard access
 * degrades to "failed" instead of throwing or leaving an unhandled rejection. */

import { useCallback, useEffect, useRef, useState } from "react";

export type CopyState = "idle" | "copied" | "failed";

/**
 * Copy text to the clipboard and report a transient copy state.
 *
 * Args:
 *   resetMs: How long "copied"/"failed" stays visible before returning to "idle".
 *
 * Returns:
 *   A tuple of the current copy state and a copy callback.
 */
export function useCopyFeedback(resetMs = 1500): [CopyState, (text: string) => void] {
  const [state, setState] = useState<CopyState>("idle");
  const timerRef = useRef<number | null>(null);

  // Clear any pending reset timer when the component unmounts.
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const copy = useCallback(
    (text: string) => {
      const settle = (next: CopyState) => {
        setState(next);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setState("idle"), resetMs);
      };
      try {
        const clipboard = navigator.clipboard;
        if (!clipboard || typeof clipboard.writeText !== "function") {
          settle("failed");
          return;
        }
        // Both branches are attached here so a denied clipboard permission
        // shows "Copy failed" instead of an unhandled promise rejection.
        void clipboard.writeText(text).then(
          () => settle("copied"),
          () => settle("failed"),
        );
      } catch {
        // The Clipboard API can be unavailable or blocked (insecure origin, permissions).
        settle("failed");
      }
    },
    [resetMs],
  );

  return [state, copy];
}
