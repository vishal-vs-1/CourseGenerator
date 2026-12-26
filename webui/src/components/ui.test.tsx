/* Shared UI behavior tests: collapsible sections support controlled and
 * uncontrolled toggling with onToggle callbacks, and InfoHint stays open on
 * the first click/tap after hover or focus, dismissing on second click,
 * outside press, or Escape. */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CollapsibleSection, InfoHint } from "./ui";

describe("CollapsibleSection", () => {
  it("toggles uncontrolled content and notifies onToggle", () => {
    const onToggle = vi.fn();
    render(
      <CollapsibleSection title="Details" onToggle={onToggle}>
        <p>Section body</p>
      </CollapsibleSection>,
    );

    const trigger = screen.getByRole("button", { name: "Details" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Section body")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Section body")).toBeInTheDocument();
    expect(onToggle).toHaveBeenLastCalledWith(true);

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Section body")).not.toBeInTheDocument();
    expect(onToggle).toHaveBeenLastCalledWith(false);
  });

  it("respects controlled open state and reports requested toggles", () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <CollapsibleSection title="Usage" open={false} onToggle={onToggle}>
        <p>Usage body</p>
      </CollapsibleSection>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Usage" }));
    expect(onToggle).toHaveBeenCalledWith(true);
    expect(screen.queryByText("Usage body")).not.toBeInTheDocument();

    rerender(
      <CollapsibleSection title="Usage" open onToggle={onToggle}>
        <p>Usage body</p>
      </CollapsibleSection>,
    );
    expect(screen.getByText("Usage body")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Usage" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });
});

describe("InfoHint", () => {
  it("stays open on the first click after hover and closes on the second click", () => {
    render(
      <InfoHint label="About model">
        <span>Model details</span>
      </InfoHint>,
    );
    const trigger = screen.getByRole("button", { name: "About model" });

    fireEvent.mouseEnter(trigger);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Model details");

    fireEvent.click(trigger);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    // Pinned open, so leaving with the mouse does not dismiss it.
    fireEvent.mouseLeave(trigger);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("stays open on the first click after keyboard focus", () => {
    render(
      <InfoHint label="About thinking">
        <span>Thinking details</span>
      </InfoHint>,
    );
    const trigger = screen.getByRole("button", { name: "About thinking" });

    fireEvent.focus(trigger);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
  });

  it("opens on tap, closes on an outside press, and closes on Escape", () => {
    render(
      <InfoHint label="About storage">
        <span>Storage details</span>
      </InfoHint>,
    );
    const trigger = screen.getByRole("button", { name: "About storage" });

    fireEvent.click(trigger);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});
