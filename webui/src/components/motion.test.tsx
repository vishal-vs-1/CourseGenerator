/* Shared motion behavior tests: dialog focus handoff/trap/restore, Escape and
 * backdrop dismissal, reduced-motion transition collapse, and responsive
 * segmented controls. jsdom only; no network or real timers. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  AnimatedModal,
  DropdownPanel,
  DURATION_PANEL,
  EASE_OUT_EXPO,
  PageTransition,
  panelTransition,
  SlidingPill,
  SlidingUnderline,
} from "./motion";
import type { SegmentedOption } from "./motion";

describe("panelTransition", () => {
  it("uses the standard panel timing normally", () => {
    expect(panelTransition(false)).toEqual({ duration: DURATION_PANEL, ease: EASE_OUT_EXPO });
    expect(panelTransition(null)).toEqual({ duration: DURATION_PANEL, ease: EASE_OUT_EXPO });
  });

  it("collapses to zero duration when reduced motion is requested", () => {
    expect(panelTransition(true)).toEqual({ duration: 0 });
  });
});

describe("PageTransition", () => {
  it("renders route content immediately in a plain, non-animated wrapper", () => {
    const { container } = render(
      <PageTransition className="route-shell">
        <p>Route body</p>
      </PageTransition>,
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.tagName).toBe("DIV");
    expect(wrapper).toHaveClass("route-shell");
    expect(wrapper).toHaveTextContent("Route body");
    // No whole-page entrance opacity/transform should be left inline.
    expect(wrapper.style.opacity).toBe("");
    expect(wrapper.style.transform).toBe("");
    expect(wrapper).not.toHaveClass("animate-rise");
  });
});

describe("AnimatedModal", () => {
  it("moves focus into the dialog on open, traps Tab, and restores focus on close", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open dialog";
    document.body.appendChild(trigger);
    trigger.focus();

    try {
      const onClose = vi.fn();
      const { rerender } = render(
        <AnimatedModal open={false} onClose={onClose} ariaLabel="Test dialog">
          <button type="button">First action</button>
          <button type="button">Second action</button>
        </AnimatedModal>,
      );

      rerender(
        <AnimatedModal open onClose={onClose} ariaLabel="Test dialog">
          <button type="button">First action</button>
          <button type="button">Second action</button>
        </AnimatedModal>,
      );

      const first = screen.getByRole("button", { name: "First action" });
      const second = screen.getByRole("button", { name: "Second action" });
      await waitFor(() => expect(first).toHaveFocus());

      // Shift+Tab from the first control wraps to the last; Tab from the last
      // wraps back to the first.
      fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
      expect(second).toHaveFocus();
      fireEvent.keyDown(second, { key: "Tab" });
      expect(first).toHaveFocus();

      rerender(
        <AnimatedModal open={false} onClose={onClose} ariaLabel="Test dialog">
          <button type="button">First action</button>
          <button type="button">Second action</button>
        </AnimatedModal>,
      );
      expect(trigger).toHaveFocus();
    } finally {
      trigger.remove();
    }
  });

  it("keeps Escape and backdrop dismissal working", () => {
    const onClose = vi.fn();
    render(
      <AnimatedModal open onClose={onClose} ariaLabel="Dismissable dialog">
        <button type="button">Action</button>
      </AnimatedModal>,
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    const dialog = screen.getByRole("dialog", { name: "Dismissable dialog" });
    const backdrop = dialog.previousElementSibling;
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as Element);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("focuses the dialog container when it has no focusable controls", async () => {
    render(
      <AnimatedModal open onClose={() => undefined} ariaLabel="Read only dialog">
        <p>Nothing to activate</p>
      </AnimatedModal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Read only dialog" });
    await waitFor(() => expect(dialog).toHaveFocus());
  });

  it("supports alertdialog semantics for destructive confirmations", () => {
    render(
      <AnimatedModal
        open
        onClose={() => undefined}
        ariaLabel="Delete course?"
        ariaRole="alertdialog"
      >
        <button type="button">Cancel</button>
      </AnimatedModal>,
    );
    expect(screen.getByRole("alertdialog", { name: "Delete course?" })).toBeInTheDocument();
  });

  it("shrink-wraps the dialog shell to caller-sized content instead of w-full", () => {
    render(
      <AnimatedModal open onClose={() => undefined} ariaLabel="Narrow dialog">
        <div className="w-[min(94vw,28rem)] p-5">Narrow content</div>
      </AnimatedModal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Narrow dialog" });
    expect(dialog.className).toContain("w-fit");
    expect(dialog.className).not.toMatch(/\bw-full\b/);
  });
});

type Mode = "all" | "missed" | "unseen";
const OPTIONS: Array<SegmentedOption<Mode>> = [
  { value: "all", label: "All" },
  { value: "missed", label: "Missed" },
  { value: "unseen", label: "Unseen" },
];

describe("DropdownPanel", () => {
  it("re-seeds the entrance from the measured edge during the first pre-paint flip", () => {
    const { rerender } = render(
      <DropdownPanel open placement="bottom">
        <span>Menu item</span>
      </DropdownPanel>,
    );
    const downward = screen.getByText("Menu item").parentElement;
    expect(downward).not.toBeNull();
    expect(downward?.style.clipPath).toContain("inset(0");

    rerender(
      <DropdownPanel open placement="top">
        <span>Menu item</span>
      </DropdownPanel>,
    );
    const upward = screen.getByText("Menu item").parentElement;
    expect(upward).not.toBeNull();
    expect(upward).not.toBe(downward);
    expect(downward?.isConnected).toBe(false);
    expect(upward?.style.clipPath).toContain("inset(100%");
  });

  it("keeps children and focus mounted when placement flips after the open settles", async () => {
    const { rerender } = render(
      <DropdownPanel open placement="bottom">
        <input aria-label="Menu search" />
      </DropdownPanel>,
    );
    const input = screen.getByLabelText("Menu search");
    input.focus();
    await new Promise((resolve) => setTimeout(resolve, 20));

    rerender(
      <DropdownPanel open placement="top">
        <input aria-label="Menu search" />
      </DropdownPanel>,
    );
    expect(screen.getByLabelText("Menu search")).toBe(input);
    expect(input).toHaveFocus();
  });
});

describe("SlidingPill", () => {
  it("wraps within narrow viewports and preserves tab selection semantics", () => {
    const onChange = vi.fn();
    render(<SlidingPill ariaLabel="Question pool" options={OPTIONS} value="all" onChange={onChange} />);

    const tablist = screen.getByRole("tablist", { name: "Question pool" });
    expect(tablist).toHaveClass("max-w-full", "flex-wrap");
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[1]).toHaveClass("whitespace-nowrap");
    fireEvent.click(tabs[1]);
    expect(onChange).toHaveBeenCalledWith("missed");
  });
});

describe("SlidingUnderline", () => {
  it("wraps within narrow viewports and preserves tab selection semantics", () => {
    const onChange = vi.fn();
    render(
      <SlidingUnderline
        ariaLabel="Course sections"
        options={OPTIONS}
        value="missed"
        onChange={onChange}
      />,
    );

    const tablist = screen.getByRole("tablist", { name: "Course sections" });
    expect(tablist).toHaveClass("max-w-full", "flex-wrap");
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(tabs[2]).toHaveClass("whitespace-nowrap");
    fireEvent.click(tabs[2]);
    expect(onChange).toHaveBeenCalledWith("unseen");
  });
});
