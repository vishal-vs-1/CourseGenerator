/* Shared UI behavior tests: collapsible sections support controlled and
 * uncontrolled toggling with onToggle callbacks, and InfoHint stays open on
 * the first click/tap after hover or focus, dismissing on second click,
 * outside press, or Escape. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  CheckboxRow,
  CollapsibleSection,
  InfoHint,
  MetricProgress,
  NoticeBanner,
  ProgressBar,
} from "./ui";

describe("CollapsibleSection", () => {
  it("toggles uncontrolled content and notifies onToggle", async () => {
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
    expect(trigger.querySelector("svg")?.getAttribute("class") ?? "").not.toMatch(/rotate/);
    expect(screen.getByText("Section body")).toBeInTheDocument();
    expect(screen.getByText("Section body").closest("div")).toHaveClass("section-expand");
    expect(onToggle).toHaveBeenLastCalledWith(true);

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger.querySelector("svg")?.getAttribute("class") ?? "").not.toMatch(/rotate/);
    await waitFor(() => expect(screen.queryByText("Section body")).not.toBeInTheDocument());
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

describe("ProgressBar", () => {
  it("renders an accessible bar with a smooth progress-fill child", () => {
    const { container } = render(<ProgressBar pct={140} />);
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "100");
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    const fill = container.querySelector(".progress-fill");
    expect(fill).not.toBeNull();
    expect(fill).toHaveStyle({ width: "100%" });
  });

  it("clamps negative values to zero width", () => {
    const { container } = render(<ProgressBar pct={-12} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    expect(container.querySelector(".progress-fill")).toHaveStyle({ width: "0%" });
  });
});

describe("MetricProgress", () => {
  it("shows the metric label, rounded value, detail, and smooth fill kind", () => {
    const { container } = render(
      <MetricProgress kind="accuracy" value={83.4} detail="10 of 12" />,
    );
    expect(screen.getByText("Accuracy")).toBeInTheDocument();
    expect(screen.getByText(/83%/)).toBeInTheDocument();
    expect(screen.getByText(/10 of 12/)).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", { name: "Accuracy" });
    expect(bar).toHaveAttribute("aria-valuenow", "83");
    const fill = container.querySelector(".progress-fill");
    expect(fill).not.toBeNull();
    expect(fill).toHaveClass("bg-greenink");
    expect(fill).toHaveStyle({ width: "83.4%" });
  });

  it("renders an empty state when the value is unavailable", () => {
    render(<MetricProgress kind="mastery" value={null} label="Mastery" />);
    expect(screen.getByRole("progressbar", { name: "Mastery" })).not.toHaveAttribute(
      "aria-valuenow",
    );
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});

describe("CheckboxRow", () => {
  it("reports changes and applies accent plus pop feedback when checked", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <CheckboxRow
        checked={false}
        onChange={onChange}
        label="Shuffle answers"
        description="Randomize question order."
      />,
    );
    const checkbox = screen.getByRole("checkbox", { name: /Shuffle answers/ });
    expect(checkbox).toHaveClass("accent-accent");
    expect(checkbox).not.toHaveClass("check-pop");

    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith(true);

    rerender(
      <CheckboxRow
        checked
        onChange={onChange}
        label="Shuffle answers"
        description="Randomize question order."
      />,
    );
    expect(screen.getByRole("checkbox", { name: /Shuffle answers/ })).toHaveClass(
      "check-pop",
    );
  });
});


describe("NoticeBanner", () => {
  it("auto-dismisses after 2 seconds and cancels when the message changes", () => {
    vi.useFakeTimers();
    try {
      const onDismiss = vi.fn();
      const { rerender } = render(
        <NoticeBanner message="Deleted Java." onDismiss={onDismiss} />,
      );
      expect(screen.getByText("Deleted Java.")).toBeInTheDocument();
      vi.advanceTimersByTime(1500);
      rerender(<NoticeBanner message="Imported Rust." onDismiss={onDismiss} />);
      vi.advanceTimersByTime(1999);
      expect(onDismiss).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onDismiss).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows an explicit dismiss and disables auto-dismiss when requested", () => {
    vi.useFakeTimers();
    try {
      const onDismiss = vi.fn();
      render(
        <NoticeBanner message="Saved." onDismiss={onDismiss} autoDismissMs={0} />,
      );
      vi.advanceTimersByTime(5000);
      expect(onDismiss).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(onDismiss).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
