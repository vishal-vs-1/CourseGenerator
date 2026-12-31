/* Animated replacement for native `<select>` controls.
 *
 * Responsibilities:
 * - Keep a real, labelled native `<select>` in the DOM for form semantics,
 *   accessibility labels, `value`/`onChange` compatibility, and keyboard focus.
 * - Suppress the browser's instant native popup and render a portaled,
 *   Framer Motion listbox that animates open and close, follows the trigger
 *   on scroll/resize, and supports keyboard navigation.
 * - Keep the trigger chevron pointed down in both open and closed states.
 *
 * Boundaries:
 * - Presentational adapter only; callers keep their existing value/onChange
 *   handlers and `<option>` children. Portaled menus stay outside overflow
 *   containers and cancel their listeners when unmounted.
 */

import { ChevronDown } from "lucide-react";
import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  CSSProperties,
  ChangeEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
  SelectHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";

import { DropdownPanel } from "./motion";

interface SelectOptionData {
  value: string;
  label: ReactNode;
  text: string;
  disabled: boolean;
}

export type SelectProps = Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  "multiple" | "size" | "children"
> & {
  /** `<option>` children, matching the native select API. */
  children?: ReactNode;
};

/** Convert option children into a flat list the custom menu can render. */
function parseOptions(children: ReactNode): SelectOptionData[] {
  const options: SelectOptionData[] = [];

  const walk = (node: ReactNode) => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return;
      if (child.type === Fragment) {
        walk((child.props as { children?: ReactNode }).children);
        return;
      }
      if (child.type !== "option") return;
      const props = child.props as {
        value?: string | number;
        disabled?: boolean;
        children?: ReactNode;
      };
      const label = props.children;
      const text =
        typeof label === "string" || typeof label === "number"
          ? String(label)
          : props.value !== undefined
            ? String(props.value)
            : "";
      options.push({
        value: props.value !== undefined ? String(props.value) : text,
        label,
        text,
        disabled: Boolean(props.disabled),
      });
    });
  };

  walk(children);
  return options;
}

/** Compute a fixed-position menu rectangle anchored to the select trigger. */
function computeMenuStyle(trigger: HTMLElement): {
  style: CSSProperties;
  placement: "top" | "bottom";
} {
  const rect = trigger.getBoundingClientRect();
  const viewportW = window.innerWidth || 1024;
  const viewportH = window.innerHeight || 768;
  const margin = 8;
  const gap = 6;
  const width = Math.min(
    Math.max(rect.width, 140),
    Math.max(160, viewportW - margin * 2),
  );
  const left = Math.min(
    Math.max(margin, rect.left),
    Math.max(margin, viewportW - margin - width),
  );
  const spaceBelow = viewportH - rect.bottom - gap - margin;
  const spaceAbove = rect.top - gap - margin;
  const placement: "top" | "bottom" =
    spaceBelow < 180 && spaceAbove > spaceBelow ? "top" : "bottom";
  const available = Math.max(120, placement === "top" ? spaceAbove : spaceBelow);
  const style: CSSProperties = {
    position: "fixed",
    left: Math.round(left),
    width: Math.round(width),
    maxHeight: Math.round(Math.min(320, available)),
    zIndex: 100,
  };
  if (placement === "top") {
    style.bottom = Math.round(viewportH - rect.top + gap);
  } else {
    style.top = Math.round(rect.bottom + gap);
  }
  return { style, placement };
}

/**
 * Animated select with a native select trigger and portaled listbox.
 *
 * Args:
 *   props: Native select props plus `<option>` children.
 *
 * Returns:
 *   A relative wrapper containing the native select, static arrow, and the
 *   portaled menu while open/closing.
 */
export function Select({
  children,
  className = "",
  value,
  onChange,
  disabled = false,
  onMouseDown,
  onKeyDown,
  ...rest
}: SelectProps) {
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const [placement, setPlacement] = useState<"top" | "bottom">("bottom");
  const options = useMemo(() => parseOptions(children), [children]);
  const selectedValue = value !== undefined && value !== null ? String(value) : "";
  const selectedIndex = options.findIndex((option) => option.value === selectedValue);
  const hasExplicitWidth = /!w-auto|!inline-flex|\bblock\b/.test(className);
  const wrapperClass = hasExplicitWidth
    ? /\bblock\b/.test(className)
      ? "relative block w-full max-w-full"
      : "relative inline-flex max-w-full align-middle"
    : "relative block w-full";

  /** Recompute the fixed menu coordinates from the current trigger rect. */
  const updatePosition = useCallback(() => {
    const trigger = selectRef.current;
    if (!trigger) return;
    const next = computeMenuStyle(trigger);
    setMenuStyle(next.style);
    setPlacement(next.placement);
  }, []);

  // Position immediately after open and keep attached while the page scrolls.
  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition]);

  // Close when a pointer lands outside both the trigger and the portaled menu.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: Event) {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
    };
  }, [open]);

  // Keep the highlighted option visible as keyboard navigation moves it.
  useEffect(() => {
    if (!open) return;
    const node = menuRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${activeIndex}"]`,
    );
    node?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);

  /** Close the menu and return focus to the native select trigger. */
  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) selectRef.current?.focus();
  }, []);

  /** Notify the caller with a native-compatible change event. */
  const commitValue = useCallback(
    (nextValue: string) => {
      if (disabled) return;
      const fakeEvent = {
        target: { value: nextValue, name: rest.name },
        currentTarget: { value: nextValue, name: rest.name },
      } as unknown as ChangeEvent<HTMLSelectElement>;
      onChange?.(fakeEvent);
      closeMenu(true);
    },
    [closeMenu, disabled, onChange, rest.name],
  );

  /** Toggle the custom menu while preventing the browser's native popup. */
  function handleSelectMouseDown(event: ReactMouseEvent<HTMLSelectElement>) {
    onMouseDown?.(event);
    if (event.defaultPrevented || disabled) return;
    event.preventDefault();
    selectRef.current?.focus();
    if (open) {
      setOpen(false);
      return;
    }
    // Measure before opening so the first render already has the real
    // placement (the entrance clip direction depends on it).
    updatePosition();
    const start = selectedIndex >= 0 ? selectedIndex : 0;
    setActiveIndex(start);
    setOpen(true);
  }

  /** Move the active option, skipping disabled rows. */
  function moveActive(direction: 1 | -1) {
    if (options.length === 0) return;
    let index = activeIndex;
    for (let step = 0; step < options.length; step += 1) {
      index = (index + direction + options.length) % options.length;
      if (!options[index]?.disabled) {
        setActiveIndex(index);
        return;
      }
    }
  }

  /** Keyboard support for opening, navigating, selecting, and dismissing. */
  function handleSelectKeyDown(event: ReactKeyboardEvent<HTMLSelectElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled) return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (!open) {
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Enter" ||
        event.key === " "
      ) {
        event.preventDefault();
        // Measure before opening so keyboard opens also animate the right way.
        updatePosition();
        const start = selectedIndex >= 0 ? selectedIndex : 0;
        setActiveIndex(start);
        setOpen(true);
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      const first = options.findIndex((option) => !option.disabled);
      if (first >= 0) setActiveIndex(first);
    } else if (event.key === "End") {
      event.preventDefault();
      for (let index = options.length - 1; index >= 0; index -= 1) {
        if (!options[index]?.disabled) {
          setActiveIndex(index);
          break;
        }
      }
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const option = options[activeIndex];
      if (option && !option.disabled) commitValue(option.value);
    } else if (event.key === "Tab") {
      closeMenu(false);
    }
  }

  return (
    <div ref={rootRef} className={wrapperClass}>
      <select
        {...rest}
        ref={selectRef}
        value={value}
        onChange={onChange}
        disabled={disabled}
        className={`${className} max-w-full cursor-pointer appearance-none pr-8`}
        onMouseDown={handleSelectMouseDown}
        onKeyDown={handleSelectKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open && activeIndex >= 0 ? `${listId}-option-${activeIndex}` : undefined
        }
      >
        {children}
      </select>
      <ChevronDown
        className="text-muted pointer-events-none absolute top-1/2 right-2.5 h-4 w-4 -translate-y-1/2"
        strokeWidth={1.75}
        aria-hidden="true"
      />
      {typeof document !== "undefined"
        ? createPortal(
            <DropdownPanel
              ref={menuRef}
              open={open}
              placement={placement}
              id={listId}
              role="listbox"
              aria-label={
                rest["aria-label"] ? `${String(rest["aria-label"])} options` : "Select options"
              }
              className={`border-line bg-surface fixed overflow-y-auto rounded-lg border p-1 shadow-xl ${
                placement === "top" ? "origin-bottom" : "origin-top"
              }`}
              style={menuStyle}
            >
              {options.map((option, index) => {
                const isSelected = option.value === selectedValue;
                const isActive = index === activeIndex;
                return (
                  <button
                    key={`${option.value}-${index}`}
                    id={`${listId}-option-${index}`}
                    data-option-index={index}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    tabIndex={-1}
                    disabled={option.disabled}
                    onMouseEnter={() => {
                      if (!option.disabled) setActiveIndex(index);
                    }}
                    onMouseDown={(event) => {
                      // Keep focus on the native select so its keyboard
                      // handler remains the single interaction owner.
                      event.preventDefault();
                    }}
                    onClick={() => commitValue(option.value)}
                    className={`flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs transition disabled:cursor-not-allowed disabled:opacity-50 ${
                      isSelected
                        ? "text-accentink bg-accentsoft font-semibold"
                        : isActive
                          ? "bg-hover text-ink"
                          : "text-ink hover:bg-hover"
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  </button>
                );
              })}
            </DropdownPanel>,
            document.body,
          )
        : null}
    </div>
  );
}
