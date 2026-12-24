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
      expect(label).toHaveClass("text-[11px]");
      expect(label.parentElement).toHaveClass("min-w-0", "px-1");
    }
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

  it("toggles the mobile navigator button state", () => {
    render(<QuestionNavigator {...makeProps({ currentIndex: 1 })} />);
    const toggle = screen.getByRole("button", { name: /Questions · 0\/10 answered/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveTextContent("Hide");
  });
});
