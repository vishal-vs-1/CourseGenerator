/* Reactive CSS media-query subscription for responsive behavior that cannot be
 * expressed with class names alone (for example choosing a vertical bottom
 * sheet transition on small screens). */

import { useEffect, useState } from "react";

/** Read the current match synchronously, guarding SSR/jsdom environments. */
function matchesNow(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(query).matches;
}

/**
 * Subscribe to a media query and return whether it currently matches.
 *
 * Args:
 *   query: CSS media query such as `(max-width: 639px)`.
 *
 * Returns:
 *   True while the query matches; false when unsupported or on the server.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchesNow(query));

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return undefined;
    }
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    // Safari < 14 / older jsdom doubles only expose the legacy listener API.
    media.addListener?.(update);
    return () => media.removeListener?.(update);
  }, [query]);

  return matches;
}
