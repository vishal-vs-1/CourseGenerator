/* Behavior tests for QuestionNavigator: legend counts, compact stat cells that
 * fit the 240px sidebar, question jump buttons, and the mobile collapse toggle. */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { QuestionNavigator } from "./QuestionNavigator";

const QUESTIONS = Array.from({ length: 10 }, (_, index) => ({ id: `q${index + 1}` }));

/** Build props with defaults; each test overrides only what it exercises. */
function makeProps(overrides: Partial<React.ComponentProps<typeof QuestionNavigator>> = {}) {
  return {
    questions: QUESTIONS,
    answers: {},
    currentIndex: 0,
    flags: new Set<string>(),
    onJump: vi.fn(),
    onNextUnanswered: vi.fn(),
    onReviewSubmit: vi.fn(),
    ...overrides,
  };
}

describe("QuestionNavigator", () => {
  it("renders the stat legend and keeps each label inside its compact cell", () => {
    render(<QuestionNavigator {...makeProps()} />);
    expect(screen.getByTestId("navigator-answered")).toHaveTextContent("0");
    expect(screen.getByTestId("navigator-remaining")).toHaveTextContent("10");
    expect(screen.getByTestId("navigator-flagged")).toHaveTextContent("0");

    const labels = screen.getAllByText(/^(Answered|Remaining|Flagged)$/);
    expect(labels).toHaveLength(3);
    for (const label of labels) {
      // Compact labels and min-w-0 cells prevent "Remaining" clipping at 240px.
      expect(label).toHaveClass("text-[11px]", "whitespace-nowrap");
      expect(label.parentElement).toHaveClass("min-w-0", "px-1");
    }
    // Navigator actions avoid wrapping their labels in narrow sidebars.
    expect(screen.getByRole("button", { name: "Next unanswered" })).toHaveClass(
      "whitespace-nowrap",
    );
    expect(screen.getByRole("button", { name: "Review & Submit" })).toHaveClass(
      "whitespace-nowrap",
    );
    // Inner padding keeps the current-question ring and flag badge inside the
    // scroll container instead of clipping them at its edge.
    const firstQuestion = screen.getByRole("button", { name: /Question 1:/ });
    expect(firstQuestion.parentElement).toHaveClass("p-1.5", "overflow-y-auto");
  });

  it("jumps to a question and invokes the next-unanswered action", () => {
    const onJump = vi.fn();
    const onNextUnanswered = vi.fn();
    render(
      <QuestionNavigator {...makeProps({ onJump, onNextUnanswered, answers: { q1: "A" } })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Question 3/ }));
    expect(onJump).toHaveBeenCalledWith(2);

    const navigator = screen.getByRole("complementary", { name: "Question navigator" });
    fireEvent.click(within(navigator).getByRole("button", { name: "Next unanswered" }));
    expect(onNextUnanswered).toHaveBeenCalled();
  });

  it("starts collapsed on mobile and toggles the panel open and closed", () => {
    render(<QuestionNavigator {...makeProps({ currentIndex: 1 })} />);
    const toggle = screen.getByRole("button", { name: /Questions/ });
    // Collapsed by default on mobile; desktop still forces visibility via lg:block.
    expect(toggle).toHaveClass("lg:hidden");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("Show");
    expect(toggle.querySelectorAll("span")).toHaveLength(2);
    for (const span of Array.from(toggle.querySelectorAll("span"))) {
      expect(span).toHaveClass("whitespace-nowrap");
    }
    const panel = screen.getByRole("complementary", { name: "Question navigator" });
    expect(panel).toHaveClass("hidden", "lg:block");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveTextContent("Hide");
    expect(panel).toHaveClass("block", "lg:block");
    expect(panel).not.toHaveClass("hidden");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("Show");
    expect(panel).toHaveClass("hidden");
  });
});
