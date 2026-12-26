/* Behavior tests for AnimatedDetails: native details open state remains
 * compatible, the body animates open/close, close clears the native `open`
 * attribute after the exit settles, a static downward chevron is rendered by
 * the shared wrapper, and lazy children mount only after first open. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AnimatedDetails } from "./AnimatedDetails";

describe("AnimatedDetails", () => {
  it("opens natively, closes after the exit animation, and renders a down chevron", async () => {
    const onToggle = vi.fn();
    render(
      <AnimatedDetails className="panel" summary="Advanced" onToggle={onToggle}>
        <p>Hidden body</p>
      </AnimatedDetails>,
    );

    const summary = screen.getByText("Advanced");
    const details = summary.closest("details") as HTMLDetailsElement;
    const chevron = details.querySelector<SVGElement>("[data-disclosure-chevron]");
    expect(details.open).toBe(false);
    expect(chevron).not.toBeNull();
    expect(chevron?.getAttribute("class") ?? "").not.toMatch(/rotate/);

    fireEvent.click(summary);
    expect(details.open).toBe(true);
    expect(screen.getByText("Hidden body")).toBeInTheDocument();
    expect(chevron?.getAttribute("class") ?? "").not.toMatch(/rotate/);

    fireEvent.click(summary);
    await waitFor(() => expect(details.open).toBe(false));
    expect(onToggle).toHaveBeenCalled();
  });

  it("mounts lazy children only after first open", () => {
    render(
      <AnimatedDetails summary="Lazy" lazy>
        <p>Lazy body</p>
      </AnimatedDetails>,
    );
    expect(screen.queryByText("Lazy body")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Lazy"));
    expect(screen.getByText("Lazy body")).toBeInTheDocument();
  });
});
