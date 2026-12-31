/* Behavior tests for ModelCombobox: the menu must portal outside narrow/clipped
 * ancestors, size itself to at least 30rem on desktop (capped to viewport),
 * show only model names (no capability badges), filter by query, and choose
 * options via click or keyboard. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ModelCombobox } from "./ModelCombobox";
import type { ModelOption } from "./ModelCombobox";

const OPTIONS: ModelOption[] = [
  {
    id: "deepseek-v4.1-flash",
    reasoning: true,
    efforts: ["low", "high", "max"],
    context: 1_000_000,
  },
  { id: "iceman-contributor-free", reasoning: true, context: 262_144, free: true },
  { id: "vision-model", vision: true, context: 128_000 },
];

describe("ModelCombobox floating menu", () => {
  it("portals the menu outside the trigger with a 30rem minimum fixed width", () => {
    const { container } = render(
      <ModelCombobox value="" options={OPTIONS} onChange={vi.fn()} ariaLabel="Default model" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Default model" }));
    const menu = document.querySelector(".model-combobox-menu") as HTMLElement | null;
    expect(menu).not.toBeNull();
    // Rendered in document.body, not inside the trigger's narrow container.
    expect(container.contains(menu)).toBe(false);
    expect(menu?.parentElement).toBe(document.body);
    expect(menu?.style.position).toBe("fixed");
    expect(menu?.style.width).toBe("480px");
    expect(screen.getByText("deepseek-v4.1-flash")).toBeInTheDocument();
    // Only the model name is rendered; capability badges are intentionally absent.
    expect(screen.queryByText("reasoning: low/high/max")).not.toBeInTheDocument();
    expect(screen.queryByText("262k")).not.toBeInTheDocument();
    expect(screen.queryByText("free")).not.toBeInTheDocument();
    expect(screen.queryByText("vision")).not.toBeInTheDocument();
    expect(menu?.querySelectorAll(".chip")).toHaveLength(0);
  });

  it("measures before the first open so a cramped trigger animates upward", () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 320 });
    try {
      render(
        <ModelCombobox value="" options={OPTIONS} onChange={vi.fn()} ariaLabel="Default model" />,
      );
      const trigger = screen.getByRole("button", { name: "Default model" });
      trigger.getBoundingClientRect = () =>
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

      fireEvent.click(trigger);
      const menu = document.querySelector(".model-combobox-menu") as HTMLElement | null;
      expect(menu).not.toBeNull();
      expect(menu?.style.bottom).toBe("66px");
      expect(menu?.style.top).toBe("");
      expect(menu?.className).toContain("origin-bottom");
      expect(menu?.style.clipPath).toContain("inset(100%");
    } finally {
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: originalHeight,
      });
    }
  });

  it("filters search and selects with click, and closes on outside mousedown", async () => {
    const onChange = vi.fn();
    render(
      <ModelCombobox value="" options={OPTIONS} onChange={onChange} ariaLabel="Build model" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Build model" }));
    const search = screen.getByLabelText("Search models");
    fireEvent.change(search, { target: { value: "vision" } });
    expect(screen.queryByText("deepseek-v4.1-flash")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("vision-model"));
    expect(onChange).toHaveBeenCalledWith("vision-model");
    await waitFor(() => expect(document.querySelector(".model-combobox-menu")).toBeNull());

    // Reopen and close via an outside mousedown (the portal still closes).
    fireEvent.click(screen.getByRole("button", { name: "Build model" }));
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(document.querySelector(".model-combobox-menu")).toBeNull());
  });

  it("shows the selected model highlighted instead of the empty placeholder", () => {
    const onChange = vi.fn();
    render(
      <ModelCombobox
        value="deepseek-v4.1-flash"
        options={OPTIONS}
        onChange={onChange}
        ariaLabel="Build model"
      />,
    );
    const trigger = screen.getByRole("button", { name: "Build model" });
    expect(trigger).toHaveTextContent("deepseek-v4.1-flash");
    fireEvent.click(trigger);
    expect(screen.queryByText("No model selected")).not.toBeInTheDocument();
    const selected = screen.getByRole("option", { selected: true });
    expect(selected).toHaveTextContent("deepseek-v4.1-flash");
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("selects filtered options with ArrowDown/Enter from the search field", () => {
    const onChange = vi.fn();
    render(
      <ModelCombobox value="" options={OPTIONS} onChange={onChange} ariaLabel="Model" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Model" }));
    const search = screen.getByLabelText("Search models");
    // Filter to a single match, then confirm Enter selects the active option.
    fireEvent.change(search, { target: { value: "free" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("iceman-contributor-free");
  });
});
