/* Searchable model picker used in Settings and Course Settings. Lists model
 * names only (thinking effort is chosen separately) and supports keyboard
 * navigation.
 *
 * The dropdown is portaled to document.body as a fixed popover sized to the
 * viewport (at least 30rem wide on desktop) so long model IDs stay readable
 * even when the trigger sits in a narrow column or an overflow-hidden card,
 * and never get clipped by ancestors. */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";

import { DropdownPanel } from "./motion";

export interface ModelOption {
  id: string;
  label?: string;
  // Catalog metadata kept on the option type for callers; the menu itself
  // intentionally renders only the model name.
  reasoning?: boolean;
  efforts?: string[];
  vision?: boolean;
  free?: boolean;
  context?: number | null;
}

interface ModelComboboxProps {
  value: string;
  options: ModelOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  allowClear?: boolean;
  disabled?: boolean;
  className?: string;
}

/** Desktop minimum width for the floating model menu (30rem). */
const MENU_MIN_WIDTH = 30 * 16;
/** Keep the menu clear of viewport edges. */
const VIEWPORT_MARGIN = 8;
/** Gap between the trigger and the floating menu. */
const MENU_GAP = 6;

/** Build a display label for a model entry from its catalog metadata. */
export function modelOptionLabel(option: ModelOption): string {
  if (option.label) return option.label;
  return option.id;
}

/**
 * Searchable model combobox with a floating fixed-position popover menu.
 *
 * Args:
 *   value: Selected model id (empty string when none).
 *   options: Catalog entries with optional capability metadata.
 *   onChange: Called with the chosen id (empty string clears selection).
 *   placeholder: Label shown when nothing is selected.
 *   ariaLabel: Accessible label for the trigger and listbox.
 *   allowClear: Whether to offer a clear/placeholder option.
 *   disabled: Disable the trigger.
 *   className: Extra classes for the trigger wrapper.
 *
 * Returns:
 *   A relative combobox trigger and a portaled popover menu when open.
 */
export function ModelCombobox({
  value,
  options,
  onChange,
  placeholder = "No model selected",
  ariaLabel = "Model",
  allowClear = true,
  disabled = false,
  className = "",
}: ModelComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const [menuPlacement, setMenuPlacement] = useState<"top" | "bottom">("bottom");
  const [listMaxHeight, setListMaxHeight] = useState(256);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const selected = options.find((option) => option.id === value) ?? null;
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) => {
      const haystack = `${option.id} ${option.label ?? ""}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [options, query]);

  /** Position the fixed popover below (or above) the trigger within the viewport. */
  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth || 1024;
    const viewportH = window.innerHeight || 768;
    const width = Math.min(
      Math.max(rect.width, MENU_MIN_WIDTH),
      Math.max(240, viewportW - VIEWPORT_MARGIN * 2),
    );
    const left = Math.min(
      Math.max(VIEWPORT_MARGIN, rect.left),
      Math.max(VIEWPORT_MARGIN, viewportW - VIEWPORT_MARGIN - width),
    );
    const spaceBelow = viewportH - rect.bottom - MENU_GAP - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - MENU_GAP - VIEWPORT_MARGIN;
    const placeAbove = spaceBelow < 230 && spaceAbove > spaceBelow;
    const available = Math.max(140, placeAbove ? spaceAbove : spaceBelow);
    const maxListHeight = Math.max(96, available - 64);
    const style: CSSProperties = {
      position: "fixed",
      left: Math.round(left),
      width: Math.round(width),
      maxHeight: Math.round(available),
      zIndex: 80,
    };
    if (placeAbove) {
      style.bottom = Math.round(viewportH - rect.top + MENU_GAP);
    } else {
      style.top = Math.round(rect.bottom + MENU_GAP);
    }
    setMenuStyle(style);
    setMenuPlacement(placeAbove ? "top" : "bottom");
    setListMaxHeight(Math.round(maxListHeight));
  }, []);

  // Reposition while open so scrolling or resizing keeps the popover attached.
  useLayoutEffect(() => {
    if (!open) return;
    updateMenuPosition();
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;
    function onDocClick(event: MouseEvent) {
      const target = event.target as Node;
      // The popover is portaled outside rootRef, so treat both trees as inside.
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  useEffect(() => {
    if (open) {
      setQuery("");
      // Start keyboard navigation on the selected model when one is set.
      const selectedIndex = options.findIndex((option) => option.id === value);
      setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
      // Focus search on the next frame after the portaled menu renders.
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
    // options/value are read only when opening; reopening handles updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function choose(next: string) {
    onChange(next);
    setOpen(false);
  }

  function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(filtered.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const option = filtered[activeIndex];
      if (option) choose(option.id);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    }
  }

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        className="input flex w-full items-center justify-between gap-2 !py-2 text-left text-sm"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (!open) {
            // Measure before opening so the first animation uses the measured
            // upward/downward placement instead of the fallback "bottom".
            updateMenuPosition();
          }
          setOpen((next) => !next);
        }}
      >
        <span className={`truncate ${selected || value ? "text-ink" : "text-muted"}`}>
          {selected ? modelOptionLabel(selected) : value || placeholder}
        </span>
        <span className="text-muted shrink-0 text-xs" aria-hidden="true">
          ▾
        </span>
      </button>
      {typeof document !== "undefined"
        ? createPortal(
            <DropdownPanel
              ref={popoverRef}
              open={open}
              placement={menuPlacement}
              className={`model-combobox-menu border-line bg-surface flex flex-col rounded-lg border p-2 shadow-xl ${
                menuPlacement === "top" ? "origin-bottom" : "origin-top"
              }`}
              style={menuStyle}
            >
              <input
                ref={inputRef}
                className="input !py-1.5 text-xs"
                placeholder="Search models…"
                value={query}
                aria-label="Search models"
                aria-controls={listId}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={onSearchKeyDown}
              />
              <ul
                id={listId}
                role="listbox"
                aria-label={ariaLabel}
                className="mt-1.5 min-h-0 overflow-y-auto"
                style={{ maxHeight: listMaxHeight }}
              >
                {/* Only offer the empty placeholder while nothing is selected;
                    a selected model must never read "No model selected". */}
                {allowClear && !value ? (
                  <li role="option" aria-selected={true}>
                    <button
                      type="button"
                      className="hover:bg-hover text-accentink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs font-medium"
                      onClick={() => choose("")}
                    >
                      {placeholder}
                    </button>
                  </li>
                ) : null}
                {filtered.length === 0 ? (
                  <li className="text-muted px-2.5 py-2 text-xs">No models match.</li>
                ) : null}
                {filtered.map((option, index) => (
                  <li key={option.id} role="option" aria-selected={option.id === value}>
                    <button
                      type="button"
                      className={`hover:bg-hover flex w-full items-center rounded-md px-2.5 py-2 text-left text-xs transition ${
                        index === activeIndex ? "bg-hover" : ""
                      } ${option.id === value ? "text-accentink font-semibold" : "text-ink"}`}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => choose(option.id)}
                    >
                      <span className="min-w-0 flex-1 truncate font-mono" title={option.id}>
                        {option.id}
                      </span>
                    </button>
                  </li>
                ))}
                {allowClear && value ? (
                  <li role="option" aria-selected={false} className="border-line mt-1 border-t pt-1">
                    <button
                      type="button"
                      className="hover:bg-hover text-muted flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                      onClick={() => choose("")}
                    >
                      Clear selection
                    </button>
                  </li>
                ) : null}
              </ul>
            </DropdownPanel>,
            document.body,
          )
        : null}
    </div>
  );
}
