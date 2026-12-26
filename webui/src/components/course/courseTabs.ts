/* Pure course-workspace tab helpers shared by the data hook, header, and
 * tests. Three everyday views remain (Learn / Practice / Materials); legacy
 * ?tab= links normalize into the closest surviving view.
 *
 * Boundaries: no React, no network, no storage access. */

/** Top-level tabs available on the course workspace page. */
export type View = "learn" | "practice" | "materials";

/** Ordered list of workspace views (also used to validate incoming `?tab=`). */
export const COURSE_VIEWS: readonly View[] = ["learn", "practice", "materials"];

/* Old views moved into Materials or the course overflow menu. */
const LEGACY_TAB_TARGETS: Record<string, View> = {
  sources: "materials",
  settings: "materials",
  generate: "materials",
  more: "materials",
};

/**
 * Resolve a raw `?tab=` query value into a valid workspace view.
 *
 * Args:
 *   tab: Raw search param value, possibly null/empty/unknown/legacy.
 *
 * Returns:
 *   The matching workspace view, the legacy alias target, or "learn".
 */
export function parseCourseView(tab: string | null | undefined): View {
  if (!tab) return "learn";
  if ((COURSE_VIEWS as readonly string[]).includes(tab)) return tab as View;
  return LEGACY_TAB_TARGETS[tab] ?? "learn";
}

/**
 * Return the canonical tab value for a legacy `?tab=` alias.
 */
export function legacyTabTarget(tab: string | null | undefined): View | null {
  if (!tab) return null;
  return LEGACY_TAB_TARGETS[tab] ?? null;
}

/**
 * Compute the `?tab=` value to store when the learner switches to a view.
 * Learn is the default tab so bare course links stay clean.
 */
export function tabParamForView(next: View, currentTab: string | null | undefined): string | null {
  if (next !== "learn") return next;
  return currentTab === "learn" ? "learn" : null;
}
