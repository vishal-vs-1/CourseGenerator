/* Pure course-workspace tab helpers shared by the data hook, header, and
 * tests. Keeps URL parsing and legacy `?tab=` normalization in one place so
 * switching tabs always produces canonical query params.
 *
 * Boundaries: no React, no network, no storage access. */

/** Top-level tabs available on the course workspace page. */
export type View = "learn" | "materials" | "generate" | "practice" | "more";

/** Ordered list of workspace views (also used to validate incoming `?tab=`). */
export const COURSE_VIEWS: readonly View[] = [
  "learn",
  "materials",
  "generate",
  "practice",
  "more",
];

/* Old Settings-era tab names map onto the tab that now hosts their panels. */
const LEGACY_TAB_TARGETS: Record<string, View> = {
  sources: "materials",
  settings: "generate",
};

/**
 * Resolve a raw `?tab=` query value into a valid workspace view.
 *
 * Args:
 *   tab: Raw search param value, possibly null/empty/unknown/legacy.
 *
 * Returns:
 *   The matching workspace view, the legacy alias target, or "learn" as the
 *   default for absent/unknown values.
 */
export function parseCourseView(tab: string | null | undefined): View {
  if (!tab) return "learn";
  if ((COURSE_VIEWS as readonly string[]).includes(tab)) return tab as View;
  return LEGACY_TAB_TARGETS[tab] ?? "learn";
}

/**
 * Return the canonical tab value for a legacy `?tab=` alias.
 *
 * Args:
 *   tab: Raw search param value.
 *
 * Returns:
 *   "materials" for `sources`, "generate" for `settings`, otherwise null.
 */
export function legacyTabTarget(tab: string | null | undefined): View | null {
  if (!tab) return null;
  return LEGACY_TAB_TARGETS[tab] ?? null;
}

/**
 * Compute the `?tab=` value to store when the learner switches to a view.
 *
 * Learn is the default tab so bare course links stay clean by omitting `tab`,
 * except an explicit `?tab=learn` link keeps its explicit param. Other views
 * always write their canonical name.
 *
 * Args:
 *   next: View the learner selected.
 *   currentTab: Current raw `?tab=` value, if any.
 *
 * Returns:
 *   The query value to set, or null to remove `tab` entirely.
 */
export function tabParamForView(next: View, currentTab: string | null | undefined): string | null {
  if (next !== "learn") return next;
  return currentTab === "learn" ? "learn" : null;
}
