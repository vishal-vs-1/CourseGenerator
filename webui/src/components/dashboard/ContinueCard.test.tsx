/* Behavior tests for the dashboard Continue learning section: multiple rows,
 * explicit distinct labels/styles, one-click links, and mobile-friendly stack. */

import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { ContinueCard } from "./ContinueCard";

function renderContinue(
  props: Partial<Parameters<typeof ContinueCard>[0]> = {},
) {
  return render(
    <MemoryRouter>
      <ContinueCard {...props} />
    </MemoryRouter>,
  );
}

describe("ContinueCard", () => {
  it("renders a reading row and multiple unfinished quiz rows with distinct actions", () => {
    renderContinue({
      reading: {
        courseId: "c1",
        courseTitle: "Java Programming",
        topicId: "t1",
        topicTitle: "Classes and Objects",
        coverColor: "emerald",
      },
      drafts: [
        {
          courseId: "c2",
          courseTitle: "Python",
          sessionId: "sess-2",
          answered: 8,
          total: 20,
          coverColor: "indigo",
        },
        {
          courseId: "c3",
          courseTitle: "Databases",
          sessionId: "sess-3",
          answered: 2,
          total: 10,
        },
      ],
    });
    const section = screen.getByRole("region", { name: "Continue learning" });
    expect(
      within(section).getByRole("heading", { name: "Continue learning" }),
    ).toBeInTheDocument();
    expect(within(section).getByText("Classes and Objects")).toBeInTheDocument();
    expect(
      within(section).getByRole("link", { name: "Resume reading →" }),
    ).toHaveAttribute("href", "/courses/c1?topic=t1");

    const quizLinks = within(section).getAllByRole("link", { name: "Resume quiz →" });
    expect(quizLinks).toHaveLength(2);
    expect(quizLinks[0]).toHaveAttribute("href", "/sessions/sess-2");
    expect(quizLinks[1]).toHaveAttribute("href", "/sessions/sess-3");
    expect(within(section).getByText("Practice quiz · 8 of 20 answered")).toBeInTheDocument();
    expect(within(section).getByText("Practice quiz · 2 of 10 answered")).toBeInTheDocument();

    const readingLink = within(section).getByRole("link", { name: "Resume reading →" });
    expect(readingLink.className).toMatch(/btn-primary/);
    expect(quizLinks[0].className).toMatch(/btn-ghost/);
    expect(readingLink.className).not.toEqual(quizLinks[0].className);
    // Mobile: rows stack and actions span the row; desktop aligns actions right.
    expect(readingLink.className).toMatch(/\bw-full\b/);
    expect(readingLink.className).toMatch(/\bsm:w-auto\b/);
    expect(readingLink.parentElement?.className).toMatch(/grid-cols-\[auto_minmax\(0,1fr\)\]/);
  });

  it("renders nothing when there are no reading or quiz targets", () => {
    const { container } = renderContinue();
    expect(container).toBeEmptyDOMElement();
  });
});
