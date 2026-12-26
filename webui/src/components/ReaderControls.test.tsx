/* Behavior tests for ReaderControls: the Aa menu toggles text size, typeface,
 * and Normal/Wide reading width; width persists under cg-reader-width and
 * mirrors html[data-reader-width] in sync with Settings. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  READER_WIDTH_EVENT,
  READER_WIDTH_KEY,
  ReaderControls,
  useReaderPrefs,
} from "./ReaderControls";
import type { ReaderPrefs } from "./ReaderControls";

function Harness({
  initial = { size: "md", font: "sans" },
}: {
  initial?: ReaderPrefs;
}) {
  const [prefs, setPrefs] = useReaderPrefs();
  return (
    <div>
      <button type="button" onClick={() => setPrefs(initial)}>
        reset
      </button>
      <ReaderControls prefs={prefs} onChange={setPrefs} />
    </div>
  );
}

afterEach(() => {
  delete document.documentElement.dataset.readerWidth;
  vi.restoreAllMocks();
});

describe("ReaderControls reading width", () => {
  it("shows Normal/Wide width options in the Aa menu and defaults to normal", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Reading display settings" }));
    expect(screen.getByRole("button", { name: "Normal reading width" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Wide reading width" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await waitFor(() =>
      expect(document.documentElement.dataset.readerWidth).toBe("normal"),
    );
  });

  it("persists wide width, applies it to the root dataset, and syncs via Settings event", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Reading display settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Wide reading width" }));

    expect(window.localStorage.getItem(READER_WIDTH_KEY)).toBe("wide");
    expect(document.documentElement.dataset.readerWidth).toBe("wide");
    expect(screen.getByRole("button", { name: "Wide reading width" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Settings persists directly then dispatches the shared change event.
    window.localStorage.setItem(READER_WIDTH_KEY, "normal");
    fireEvent(window, new Event(READER_WIDTH_EVENT));
    await waitFor(() =>
      expect(document.documentElement.dataset.readerWidth).toBe("normal"),
    );
    expect(screen.getByRole("button", { name: "Normal reading width" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("keeps text size and typeface controls working alongside width", () => {
    const onChange = vi.fn();
    render(<ReaderControls prefs={{ size: "md", font: "sans" }} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Reading display settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Large text" }));
    expect(onChange).toHaveBeenCalledWith({ size: "lg", font: "sans" });
    fireEvent.click(screen.getByRole("button", { name: "Serif typeface" }));
    expect(onChange).toHaveBeenCalledWith({ size: "md", font: "serif" });
  });
});
