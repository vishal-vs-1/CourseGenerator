/* Shared theme-mode preference contract for the pre-paint bootstrap, App shell,
 * and Settings page.
 *
 * Responsibilities:
 * - Read/persist `cg-theme-mode` (System/Light/Dark/Dark Glass) with legacy
 *   `cg-theme` fallback/write-through.
 * - Resolve the concrete `data-theme` (`light`/`dark`) and `data-glass`
 *   (`true`/`false`) DOM switches used by reusable CSS appearance styles.
 *
 * Boundaries:
 * - Theme preference only; reader width/motion and all visual CSS stay in
 *   their existing modules.
 */

/** Persisted appearance choices; Dark Glass is dark tokens + glass switch. */
export type ThemeMode = "system" | "light" | "dark" | "dark-glass";

/** Concrete color-scheme token set applied to the document. */
export type AppliedTheme = "light" | "dark";

/** localStorage key for the explicit theme mode. */
export const THEME_MODE_KEY = "cg-theme-mode";
/** Legacy light/dark key kept synchronized for older clients/bootstrap. */
export const LEGACY_THEME_KEY = "cg-theme";
/** Window event fired after a theme mode is applied. */
export const THEME_CHANGE_EVENT = "cg-theme-change";

/** Read a localStorage value without throwing when storage is blocked. */
function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Read the persisted theme mode, falling back to the legacy explicit theme. */
export function readThemeMode(): ThemeMode {
  const stored = safeGetItem(THEME_MODE_KEY);
  if (
    stored === "system" ||
    stored === "light" ||
    stored === "dark" ||
    stored === "dark-glass"
  ) {
    return stored;
  }
  const legacy = safeGetItem(LEGACY_THEME_KEY);
  if (legacy === "light" || legacy === "dark") return legacy;
  return "system";
}

/** Whether the operating system currently prefers a dark color scheme. */
function systemPrefersDark(): boolean {
  try {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
    );
  } catch {
    // Non-browser or restricted environments default to light.
    return false;
  }
}

/**
 * Resolve a stored theme mode into the concrete light/dark DOM value.
 *
 * Args:
 *   mode: Stored theme mode; System follows the OS, Dark Glass uses dark.
 *
 * Returns:
 *   "light" or "dark" for the `data-theme` attribute.
 */
export function resolveTheme(mode: ThemeMode): AppliedTheme {
  if (mode === "dark-glass") return "dark";
  return mode === "system" ? (systemPrefersDark() ? "dark" : "light") : mode;
}

/**
 * Apply a theme mode to the document and optionally persist the choice.
 *
 * Args:
 *   mode: Stored preference (system follows the OS color scheme).
 *   persist: When true, write `cg-theme-mode` and the legacy `cg-theme` key.
 */
export function applyThemeMode(mode: ThemeMode, persist: boolean): void {
  const resolved = resolveTheme(mode);
  document.documentElement.dataset.theme = resolved;
  // Reusable CSS activates the transparent glass look from this single switch;
  // Light/Dark/System keep the original solid surfaces.
  document.documentElement.dataset.glass = mode === "dark-glass" ? "true" : "false";
  if (persist) {
    try {
      localStorage.setItem(THEME_MODE_KEY, mode);
      if (mode === "system") localStorage.removeItem(LEGACY_THEME_KEY);
      else localStorage.setItem(LEGACY_THEME_KEY, resolved);
    } catch {
      /* private mode: theme still applies for this session */
    }
  }
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}
