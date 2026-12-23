/* Per-card overflow actions menu (`⋯`) for a dashboard course card or row.
 *
 * Responsibilities:
 * - Render an accessible dropdown with Flashcards, JSON backup export,
 *   Favorite/Unfavorite, Pin/Unpin, inline Rename, Move to folder, Archive/
 *   Unarchive, cover-color preset swatches (including Auto), and a two-step
 *   inline Delete confirmation.
 * - Close on outside click, focus leaving the menu, or Escape; support
 *   Enter/Space (native button) plus arrow/Home/End navigation.
 * - Animate scale/fade open and close with Framer Motion while honoring
 *   reduced-motion preferences.
 *
 * Boundaries:
 * - No data fetching or cache updates: every mutation (including title,
 *   favorite, pinned, archived, folder, cover_color) is delegated to
 *   `onUpdate`, and deletion to `onDelete`.
 * - Never renders destructive or secondary actions inline on the card face.
 */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Archive,
  Check,
  Download,
  Ellipsis,
  Folder,
  Layers,
  LoaderCircle,
  Pencil,
  Pin,
  Star,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  FormEvent as ReactFormEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import type { CourseUpdateInput } from "../../api";
import { recordLastVisited } from "../../courseTheme";
import { DURATION_MICRO, EASE_OUT_EXPO } from "../motion";
import { COVER_PRESETS, getCoverPreset } from "./coverPresets";

/** Internal sub-view shown inside the dropdown panel. */
type MenuView = "main" | "rename" | "folder" | "confirm-delete";

/** Props for {@link CourseMenu}. */
export interface CourseMenuProps {
  /** Course whose actions are listed. */
  courseId: string;
  /** Course title used for accessible labels, rename prefill, and delete copy. */
  courseTitle: string;
  /** Whether the course is currently favorited. */
  favorite: boolean;
  /** Whether the course is currently pinned. */
  pinned: boolean;
  /** Whether the course is currently archived. */
  archived: boolean;
  /** Current folder name, or null when unfiled. */
  folder: string | null;
  /** Current `cover_color` preset key, or null for Auto. */
  coverColor: string | null;
  /** Existing folders offered as datalist suggestions when moving. */
  knownFolders?: string[];
  /** Apply one course PATCH through the dashboard; rejects on failure. */
  onUpdate: (courseId: string, patch: CourseUpdateInput) => Promise<void>;
  /** Delete handler awaited before the menu closes. */
  onDelete: (courseId: string) => Promise<void> | void;
  /**
   * Which edge the panel anchors to. Downward by default so the tall action
   * list overlays content below instead of clipping above the viewport.
   */
  placement?: "up" | "down";
}

/** Extract a human message from an unknown thrown value. */
function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return fallback;
}

/**
 * Render the overflow actions trigger and its animated dropdown menu.
 *
 * Args:
 *   props: Course identity/flags, folder suggestions, and async action handlers.
 *
 * Returns:
 *   A relatively positioned trigger + animated menu container.
 */
export function CourseMenu({
  courseId,
  courseTitle,
  favorite,
  pinned,
  archived,
  folder,
  coverColor,
  knownFolders = [],
  onUpdate,
  onDelete,
  placement = "down",
}: CourseMenuProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<MenuView>("main");
  const [busy, setBusy] = useState(false);
  const [renameValue, setRenameValue] = useState(courseTitle);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [folderValue, setFolderValue] = useState(folder ?? "");
  const [folderError, setFolderError] = useState<string | null>(null);
  const reduce = useReducedMotion();
  const menuId = useId();
  const renameInputId = useId();
  const folderInputId = useId();
  const folderListId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const initialFocusRef = useRef<"first" | "last">("first");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Close the panel, reset any sub-view, and clear transient errors. */
  function resetAndClose() {
    setOpen(false);
    setView("main");
    setBusy(false);
    setRenameError(null);
    setFolderError(null);
  }

  /** Return from a sub-view to the main action list without closing. */
  function resetViewToMain() {
    setView("main");
    setRenameError(null);
    setFolderError(null);
  }

  // Close on outside pointer press or Escape while the menu is open.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (busy) return;
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        resetAndClose();
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || busy) return;
      resetAndClose();
      triggerRef.current?.focus();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, busy]);

  // Move focus into the active view so keyboard users never lose their place.
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      if (view === "main") {
        const items = menuItems();
        const target =
          initialFocusRef.current === "last" ? items[items.length - 1] : items[0];
        target?.focus();
      } else if (view === "confirm-delete") {
        cancelRef.current?.focus();
      } else {
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, view]);

  /** Collect visible menu items for roving keyboard focus. */
  function menuItems(): HTMLElement[] {
    return Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([aria-disabled="true"])',
      ) ?? [],
    );
  }

  /** Handle trigger keys: arrows open/focus the menu; Escape closes it. */
  function onTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        initialFocusRef.current = event.key === "ArrowUp" ? "last" : "first";
        setOpen(true);
      } else {
        const items = menuItems();
        const target = event.key === "ArrowUp" ? items[items.length - 1] : items[0];
        target?.focus();
      }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      resetAndClose();
      triggerRef.current?.focus();
    }
  }

  /** Roving focus across main menu items; sub-views let Tab move natively. */
  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" || view !== "main" || busy) return;
    const items = menuItems();
    if (items.length === 0) return;
    const activeIndex = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = activeIndex < 0 ? 0 : (activeIndex + 1) % items.length;
      items[next]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const previous =
        activeIndex < 0 ? items.length - 1 : (activeIndex - 1 + items.length) % items.length;
      items[previous]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  }

  /** Escape inside a sub-view cancels the edit and closes the menu. */
  function onSubViewKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape" || busy) return;
    event.preventDefault();
    event.stopPropagation();
    resetAndClose();
    triggerRef.current?.focus();
  }

  /** Apply one PATCH optimistically via the parent, closing on success. */
  async function runUpdate(patch: CourseUpdateInput): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    try {
      await onUpdate(courseId, patch);
      if (mountedRef.current) resetAndClose();
      return true;
    } catch {
      // The dashboard surfaces the error banner; keep the menu open to retry.
      if (mountedRef.current) setBusy(false);
      return false;
    }
  }

  /** Await deletion, then close if the card is still mounted. */
  async function onConfirmDelete() {
    setBusy(true);
    try {
      await onDelete(courseId);
    } finally {
      if (mountedRef.current) resetAndClose();
    }
  }

  /** Validate and submit the inline rename form. */
  async function onRenameSubmit(event: ReactFormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError("Title can't be empty.");
      return;
    }
    if (trimmed === courseTitle.trim()) {
      resetAndClose();
      return;
    }
    setRenameError(null);
    setBusy(true);
    try {
      await onUpdate(courseId, { title: trimmed });
      if (mountedRef.current) resetAndClose();
    } catch (err) {
      if (mountedRef.current) {
        setBusy(false);
        setRenameError(errorMessage(err, "Couldn't rename course."));
      }
    }
  }

  /** Persist a folder choice (empty string becomes null to unfile). */
  async function saveFolder(next: string | null, skipIfUnchanged = false): Promise<void> {
    if (busy) return;
    if (skipIfUnchanged && (folder ?? null) === next) {
      resetViewToMain();
      return;
    }
    setFolderError(null);
    setBusy(true);
    try {
      await onUpdate(courseId, { folder: next });
      if (mountedRef.current) resetAndClose();
    } catch (err) {
      if (mountedRef.current) {
        setBusy(false);
        setFolderError(errorMessage(err, "Couldn't move course to folder."));
      }
    }
  }

  /** Validate and submit the move-to-folder form. */
  function onFolderSubmit(event: ReactFormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const trimmed = folderValue.trim();
    void saveFolder(trimmed ? trimmed : null, true);
  }

  const menuLabel = `Course actions for ${courseTitle}`;
  const panelMotion = reduce
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: 0 },
      }
    : {
        initial: { opacity: 0, scale: 0.96, y: -4 },
        animate: { opacity: 1, scale: 1, y: 0 },
        exit: { opacity: 0, scale: 0.96, y: -4 },
        transition: { duration: DURATION_MICRO, ease: EASE_OUT_EXPO },
      };
  const placementClass =
    placement === "down"
      ? "top-full mt-1.5 origin-top-right"
      : "bottom-full mb-1.5 origin-bottom-right";
  const itemClass =
    "text-ink2 hover:bg-hover hover:text-ink flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50";
  const activePreset = getCoverPreset(coverColor);

  return (
    <div
      ref={rootRef}
      className="relative"
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        // Only close when focus actually leaves the menu container.
        if (next && !busy && rootRef.current && !rootRef.current.contains(next)) {
          resetAndClose();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="btn-ghost !h-8 !w-8 !p-0"
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title="More actions"
        onClick={() => {
          if (busy) return;
          initialFocusRef.current = "first";
          if (open) {
            resetAndClose();
          } else {
            setView("main");
            setOpen(true);
          }
        }}
        onKeyDown={onTriggerKeyDown}
      >
        <Ellipsis className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            key="menu"
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={menuLabel}
            className={`panel absolute right-0 z-30 w-64 p-1.5 shadow-[var(--shadow-pop)] ${placementClass}`}
            style={{ maxHeight: "min(34rem, calc(100vh - 5rem))", overflowY: "auto" }}
            {...panelMotion}
            onKeyDown={onMenuKeyDown}
          >
            {view === "rename" ? (
              <form
                onSubmit={(event) => void onRenameSubmit(event)}
                role="group"
                aria-label={`Rename ${courseTitle}`}
                className="p-1.5"
                onKeyDown={onSubViewKeyDown}
              >
                <label
                  htmlFor={renameInputId}
                  className="text-muted block text-[11px] font-semibold"
                >
                  Rename course
                </label>
                <input
                  id={renameInputId}
                  ref={inputRef}
                  className="input mt-1.5 !py-1.5 text-xs"
                  value={renameValue}
                  onChange={(event) => {
                    setRenameValue(event.target.value);
                    if (renameError) setRenameError(null);
                  }}
                  aria-label="Course title"
                  maxLength={200}
                  disabled={busy}
                />
                {renameError ? (
                  <p role="alert" className="text-roseink mt-1 text-[11px]">
                    {renameError}
                  </p>
                ) : null}
                <div className="mt-2 flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    className="btn-quiet !px-2 !py-1 text-xs"
                    disabled={busy}
                    onClick={resetViewToMain}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn-primary !h-7 !px-2.5 !py-0 text-xs"
                    disabled={busy}
                  >
                    {busy ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Check className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                    )}
                    Save title
                  </button>
                </div>
              </form>
            ) : view === "folder" ? (
              <form
                onSubmit={onFolderSubmit}
                role="group"
                aria-label={`Move ${courseTitle} to folder`}
                className="p-1.5"
                onKeyDown={onSubViewKeyDown}
              >
                <label
                  htmlFor={folderInputId}
                  className="text-muted block text-[11px] font-semibold"
                >
                  Move to folder
                </label>
                <input
                  id={folderInputId}
                  ref={inputRef}
                  list={folderListId}
                  className="input mt-1.5 !py-1.5 text-xs"
                  value={folderValue}
                  onChange={(event) => {
                    setFolderValue(event.target.value);
                    if (folderError) setFolderError(null);
                  }}
                  placeholder="Folder name"
                  aria-label="Folder name"
                  maxLength={80}
                  disabled={busy}
                />
                <datalist id={folderListId}>
                  {knownFolders.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                <p className="text-muted mt-1 text-[11px] leading-snug">
                  Leave empty to remove the folder.
                </p>
                {folderError ? (
                  <p role="alert" className="text-roseink mt-1 text-[11px]">
                    {folderError}
                  </p>
                ) : null}
                <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
                  {folder ? (
                    <button
                      type="button"
                      className="btn-quiet !px-2 !py-1 text-xs"
                      disabled={busy}
                      onClick={() => void saveFolder(null)}
                    >
                      Remove from folder
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn-quiet !px-2 !py-1 text-xs"
                    disabled={busy}
                    onClick={resetViewToMain}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn-primary !h-7 !px-2.5 !py-0 text-xs"
                    disabled={busy}
                  >
                    {busy ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Check className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                    )}
                    Save folder
                  </button>
                </div>
              </form>
            ) : view === "confirm-delete" ? (
              <div
                role="group"
                aria-label={`Confirm delete ${courseTitle}`}
                className="bg-rosebg/60 rounded-lg p-2"
              >
                <p className="text-ink px-0.5 text-xs font-semibold">Delete this course?</p>
                <p className="text-muted mt-0.5 px-0.5 text-[11px] leading-snug">
                  This removes its sources, notes, and quiz history.
                </p>
                <div className="mt-2 flex items-center gap-1.5">
                  <button
                    ref={cancelRef}
                    type="button"
                    className="btn-quiet flex-1 justify-center !py-1.5 text-xs"
                    disabled={busy}
                    onClick={() => setView("main")}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-danger-ghost !border-roseline !bg-rosebg !text-roseink flex-1 justify-center !py-1.5"
                    disabled={busy}
                    onClick={() => void onConfirmDelete()}
                  >
                    {busy ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    )}
                    Confirm
                  </button>
                </div>
              </div>
            ) : (
              <>
                <Link
                  role="menuitem"
                  to={`/courses/${courseId}/flashcards`}
                  className={itemClass}
                  onClick={() => {
                    recordLastVisited(courseId);
                    setOpen(false);
                  }}
                >
                  <Layers
                    className="text-muted h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  Flashcards
                </Link>
                <a
                  role="menuitem"
                  href={api.exportJsonUrl(courseId)}
                  download
                  className={itemClass}
                  title="Download a full course backup (.json)"
                  onClick={() => setOpen(false)}
                >
                  <Download
                    className="text-muted h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  Export backup (.json)
                </a>
                <div className="border-line my-1 border-t" role="separator" />

                <button
                  type="button"
                  role="menuitem"
                  className={itemClass}
                  disabled={busy}
                  onClick={() => void runUpdate({ favorite: !favorite })}
                >
                  <Star
                    className={`h-3.5 w-3.5 shrink-0 ${
                      favorite ? "text-amberink fill-current" : "text-muted"
                    }`}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  {favorite ? "Unfavorite" : "Favorite"}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={itemClass}
                  disabled={busy}
                  onClick={() => void runUpdate({ pinned: !pinned })}
                >
                  <Pin
                    className="text-muted h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  {pinned ? "Unpin" : "Pin"}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={itemClass}
                  disabled={busy}
                  onClick={() => {
                    setRenameValue(courseTitle);
                    setRenameError(null);
                    setView("rename");
                  }}
                >
                  <Pencil
                    className="text-muted h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={itemClass}
                  disabled={busy}
                  onClick={() => {
                    setFolderValue(folder ?? "");
                    setFolderError(null);
                    setView("folder");
                  }}
                >
                  <Folder
                    className="text-muted h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  Move to folder
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={itemClass}
                  disabled={busy}
                  onClick={() => void runUpdate({ archived: !archived })}
                >
                  <Archive
                    className="text-muted h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  {archived ? "Unarchive" : "Archive"}
                </button>
                <div className="border-line my-1 border-t" role="separator" />

                {/* Cover color swatches stay compact and directly clickable. */}
                <div className="px-1.5 pt-1 pb-1.5">
                  <p className="text-muted px-1 text-[10px] font-semibold tracking-[0.08em] uppercase">
                    Cover color
                  </p>
                  <div
                    className="mt-1.5 flex flex-wrap items-center gap-1.5"
                    role="group"
                    aria-label="Cover color"
                  >
                    <button
                      type="button"
                      aria-label="Cover color: Auto"
                      aria-pressed={!activePreset}
                      title="Auto"
                      disabled={busy}
                      onClick={() => void runUpdate({ cover_color: null })}
                      className={`inline-flex h-5 items-center rounded-full border px-1.5 text-[10px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                        !activePreset
                          ? "border-accent bg-accentsoft text-accentink"
                          : "border-line text-muted hover:bg-hover hover:text-ink"
                      }`}
                    >
                      Auto
                    </button>
                    {COVER_PRESETS.map((preset) => {
                      const selected = activePreset?.key === preset.key;
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          aria-label={`Cover color: ${preset.label}`}
                          aria-pressed={selected}
                          title={preset.label}
                          disabled={busy}
                          onClick={() => void runUpdate({ cover_color: preset.key })}
                          className={`h-5 w-5 rounded-full border shadow-sm transition hover:scale-110 disabled:cursor-not-allowed disabled:opacity-50 ${
                            selected
                              ? "border-accent ring-accent ring-2 ring-offset-1"
                              : "border-white/50"
                          }`}
                          style={{
                            background: `linear-gradient(135deg, ${preset.from}, ${preset.to})`,
                          }}
                        />
                      );
                    })}
                  </div>
                </div>
                <div className="border-line my-1 border-t" role="separator" />

                <button
                  type="button"
                  role="menuitem"
                  className="text-roseink hover:bg-rosebg flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={busy}
                  onClick={() => setView("confirm-delete")}
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  Delete course
                </button>
              </>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
