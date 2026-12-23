/* Searchable model picker used in Settings and Course Settings. Shows catalog
 * capability badges and supports keyboard navigation. Kept dependency-free so
 * callers can pass enriched catalog metadata or plain model ids. */

import { useEffect, useId, useMemo, useRef, useState } from "react";

export interface ModelOption {
  id: string;
  label?: string;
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

/** Format a context window size compactly (e.g. 1_000_000 -> "1M"). */
export function formatContextWindow(tokens: number | null | undefined): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(tokens);
}

/** Build a display label for a model entry from its catalog metadata. */
export function modelOptionLabel(option: ModelOption): string {
  if (option.label) return option.label;
  return option.id;
}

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
  const rootRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    if (!open) return;
    function onDocClick(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      // Focus search on the next frame after the menu renders.
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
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
        type="button"
        className="input flex w-full items-center justify-between gap-2 !py-2 text-left text-sm"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((next) => !next)}
      >
        <span className={`truncate ${selected || value ? "text-ink" : "text-muted"}`}>
          {selected ? modelOptionLabel(selected) : value || placeholder}
        </span>
        <span className="text-muted shrink-0 text-xs" aria-hidden="true">
          ▾
        </span>
      </button>
      {open ? (
        <div className="border-line bg-surface absolute z-50 mt-1.5 w-full min-w-[16rem] rounded-lg border p-2 shadow-xl">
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
            className="mt-1.5 max-h-64 overflow-y-auto"
          >
            {allowClear ? (
              <li role="option" aria-selected={!value}>
                <button
                  type="button"
                  className={`hover:bg-hover flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs ${
                    !value ? "text-accentink font-medium" : "text-muted"
                  }`}
                  onClick={() => choose("")}
                >
                  {placeholder}
                </button>
              </li>
            ) : null}
            {filtered.length === 0 ? (
              <li className="text-muted px-2.5 py-2 text-xs">No models match.</li>
            ) : null}
            {filtered.map((option, index) => {
              const context = formatContextWindow(option.context);
              return (
                <li
                  key={option.id}
                  role="option"
                  aria-selected={option.id === value}
                >
                  <button
                    type="button"
                    className={`flex w-full flex-wrap items-center gap-1.5 rounded-md px-2.5 py-2 text-left text-xs transition ${
                      index === activeIndex ? "bg-hover" : ""
                    } ${option.id === value ? "text-accentink font-semibold" : "text-ink"}`}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => choose(option.id)}
                  >
                    <span className="min-w-0 flex-1 truncate font-mono">{option.id}</span>
                    {option.reasoning ? (
                      <span className="chip tint-indigo !px-1.5 !py-0.5 !text-[10px]">
                        reasoning
                        {option.efforts && option.efforts.length > 0
                          ? `: ${option.efforts.join("/")}`
                          : ""}
                      </span>
                    ) : null}
                    {option.vision ? (
                      <span className="chip tint-green !px-1.5 !py-0.5 !text-[10px]">vision</span>
                    ) : null}
                    {context ? (
                      <span className="chip tint-neutral !px-1.5 !py-0.5 !text-[10px]">
                        {context}
                      </span>
                    ) : null}
                    {option.free ? (
                      <span className="chip tint-amber !px-1.5 !py-0.5 !text-[10px]">free</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
