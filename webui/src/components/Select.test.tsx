/* Behavior tests for the animated Select adapter: native select value/change
 * compatibility, animated custom listbox selection, outside click close,
 * keyboard navigation, and a static downward chevron. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Select } from "./Select";

function ControlledSelect({
  onChangeSpy,
  disabled = false,
}: {
  onChangeSpy?: (value: string) => void;
  disabled?: boolean;
}) {
  const [value, setValue] = useState("a");
  return (
    <Select
      aria-label="Letter"
      value={value}
      disabled={disabled}
      onChange={(event) => {
        setValue(event.target.value);
        onChangeSpy?.(event.target.value);
      }}
    >
      <option value="a">Alpha</option>
      <option value="b" disabled>
        Beta
      </option>
      <option value="c">Gamma</option>
    </Select>
  );
}

describe("Select", () => {
  it("keeps native value/change compatibility and a static downward chevron", () => {
    const spy = vi.fn();
    render(<ControlledSelect onChangeSpy={spy} />);
    const select = screen.getByLabelText("Letter") as HTMLSelectElement;
    expect(select).toHaveValue("a");
    expect(select.tagName).toBe("SELECT");

    fireEvent.change(select, { target: { value: "c" } });
    expect(select).toHaveValue("c");
    expect(spy).toHaveBeenLastCalledWith("c");

    const chevron = select.parentElement?.querySelector("svg");
    expect(chevron).not.toBeNull();
    expect(chevron?.getAttribute("class") ?? "").not.toMatch(/rotate/);
  });

  it("opens an animated listbox on press, selects an option, and closes outside", async () => {
    const spy = vi.fn();
    render(<ControlledSelect onChangeSpy={spy} />);
    const select = screen.getByLabelText("Letter");

    fireEvent.mouseDown(select);
    const listbox = await screen.findByRole("listbox", { name: "Letter options" });
    expect(listbox).toBeInTheDocument();
    expect(select).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(within(listbox).getByRole("option", { name: "Gamma" }));
    expect(spy).toHaveBeenCalledWith("c");
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(select).toHaveAttribute("aria-expanded", "false");

    fireEvent.mouseDown(select);
    await screen.findByRole("listbox");
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
  });

  it("supports keyboard open/navigation/selection and skips disabled options", async () => {
    const spy = vi.fn();
    render(<ControlledSelect onChangeSpy={spy} />);
    const select = screen.getByLabelText("Letter");

    fireEvent.keyDown(select, { key: "ArrowDown" });
    await screen.findByRole("listbox");
    // Starts on Alpha; next enabled option skips disabled Beta to Gamma.
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.keyDown(select, { key: "Enter" });
    expect(spy).toHaveBeenCalledWith("c");
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
  });

  it("measures before the first open so a cramped trigger animates upward", async () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 320 });
    try {
      render(<ControlledSelect />);
      const select = screen.getByLabelText("Letter");
      select.getBoundingClientRect = () =>
        ({
          top: 260,
          bottom: 290,
          left: 20,
          right: 120,
          width: 100,
          height: 30,
          x: 20,
          y: 260,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.mouseDown(select);
      const listbox = await screen.findByRole("listbox", { name: "Letter options" });
      expect(listbox.style.bottom).toBe("66px");
      expect(listbox.style.top).toBe("");
      expect(listbox.className).toContain("origin-bottom");
      expect(listbox.style.clipPath).toContain("inset(100%");
    } finally {
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: originalHeight,
      });
    }
  });

  it("does not open when disabled", () => {
    render(<ControlledSelect disabled />);
    const select = screen.getByLabelText("Letter");
    fireEvent.mouseDown(select);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
