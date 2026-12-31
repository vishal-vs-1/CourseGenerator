/* Behavior tests for the dashboard Continue learning slider: one active slide
 * at a time, newest/LRU-first ordering, prev/next/dot controls, one-click
 * resume links, and an empty state when nothing is resumable. */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CONTINUE_LRU_KEY, ContinueCard } from "./ContinueCard";
import { getCoverPreset } from "./coverPresets";

function renderContinue(
  props: Partial<Parameters<typeof ContinueCard>[0]> = {},
) {
  return render(
    <MemoryRouter>
      <ContinueCard {...props} />
    </MemoryRouter>,
  );
}

const READING = {
  courseId: "c1",
  courseTitle: "Java Programming",
  topicId: "t1",
  topicTitle: "Classes and Objects",
  coverColor: "emerald",
};

const DRAFTS = [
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
];

afterEach(() => {
  window.localStorage.clear();
});

describe("ContinueCard", () => {
  it("shows one active slide at a time with prev/next and dot controls", () => {
    renderContinue({ reading: READING, drafts: DRAFTS });
    const section = screen.getByRole("region", { name: "Continue learning" });
    expect(within(section).getByRole("heading", { name: "Continue learning" })).toBeInTheDocument();
    expect(within(section).getByText("1 / 3")).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Previous continue item" })).toBeDisabled();

    // Reading is first on equal timestamps; inactive slides are hidden from
    // accessibility queries until navigated to.
    const readingLink = within(section).getByRole("link", { name: "Resume reading →" });
    expect(readingLink).toHaveAttribute("href", "/courses/c1?topic=t1");
    expect(readingLink.className).toMatch(/btn-primary/);
    expect(within(section).queryByRole("link", { name: "Resume quiz →" })).not.toBeInTheDocument();

    fireEvent.click(within(section).getByRole("button", { name: "Next continue item" }));
    expect(within(section).getByText("2 / 3")).toBeInTheDocument();
    const quizLink = within(section).getByRole("link", { name: "Resume quiz →" });
    expect(quizLink).toHaveAttribute("href", "/sessions/sess-2");
    expect(quizLink.className).toMatch(/btn-ghost/);
    expect(within(section).getByText("Practice quiz · 8 of 20 answered")).toBeInTheDocument();

    // Dots jump directly; previous walks back.
    fireEvent.click(within(section).getByRole("button", { name: "Show continue item 3" }));
    expect(within(section).getByText("3 / 3")).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "Resume quiz →" })).toHaveAttribute(
      "href",
      "/sessions/sess-3",
    );
    fireEvent.click(within(section).getByRole("button", { name: "Previous continue item" }));
    expect(within(section).getByText("2 / 3")).toBeInTheDocument();
  });

  it("swipes horizontally to move between continue slides on touch", () => {
    renderContinue({ reading: READING, drafts: DRAFTS });
    const section = screen.getByRole("region", { name: "Continue learning" });
    const slider = section.querySelector(".touch-pan-y");
    expect(slider).not.toBeNull();

    fireEvent.touchStart(slider as Element, {
      touches: [{ clientX: 220, clientY: 100 }],
    });
    fireEvent.touchEnd(slider as Element, {
      changedTouches: [{ clientX: 140, clientY: 104 }],
    });
    expect(within(section).getByText("2 / 3")).toBeInTheDocument();

    fireEvent.touchStart(slider as Element, {
      touches: [{ clientX: 120, clientY: 100 }],
    });
    fireEvent.touchEnd(slider as Element, {
      changedTouches: [{ clientX: 190, clientY: 102 }],
    });
    expect(within(section).getByText("1 / 3")).toBeInTheDocument();
  });

  it("ignores mainly vertical touch drags so page scrolling never flips slides", () => {
    renderContinue({ reading: READING, drafts: DRAFTS });
    const section = screen.getByRole("region", { name: "Continue learning" });
    const slider = section.querySelector(".touch-pan-y") as Element;

    fireEvent.touchStart(slider, {
      touches: [{ clientX: 180, clientY: 80 }],
    });
    fireEvent.touchEnd(slider, {
      changedTouches: [{ clientX: 100, clientY: 220 }],
    });
    expect(within(section).getByText("1 / 3")).toBeInTheDocument();
  });

  it("renders as liquid glass tinted by the active slide cover color", () => {
    renderContinue({ reading: READING, drafts: DRAFTS });
    const section = screen.getByRole("region", { name: "Continue learning" });
    expect(section).toHaveClass("liquid-glass");
    expect(section.style.getPropertyValue("--glass-tint")).toBe(getCoverPreset("emerald")!.mid);
    expect(section.style.getPropertyValue("--glass-tint-2")).toBe(getCoverPreset("emerald")!.to);

    vi.spyOn(section, "getBoundingClientRect").mockReturnValue({
      x: 20,
      y: 100,
      left: 20,
      top: 100,
      width: 600,
      height: 100,
      right: 620,
      bottom: 200,
      toJSON: () => ({}),
    });
    fireEvent.pointerMove(section, { clientX: 260, clientY: 130, pointerType: "mouse" });
    expect(section.style.getPropertyValue("--glass-x")).toBe("-2%");
    expect(section.style.getPropertyValue("--glass-y")).toBe("-4%");
    expect(section.style.getPropertyValue("--glass-glow")).toBe("1");
    fireEvent.pointerLeave(section);
    expect(section.style.getPropertyValue("--glass-glow")).toBe("0");

    fireEvent.click(within(section).getByRole("button", { name: "Next continue item" }));
    expect(section.style.getPropertyValue("--glass-tint")).toBe(getCoverPreset("indigo")!.mid);
  });

  it("orders slides by newest activity first", () => {
    renderContinue({
      reading: { ...READING, lastActiveAt: 1000 },
      drafts: [
        { ...DRAFTS[0], lastActiveAt: 5000 },
        { ...DRAFTS[1], lastActiveAt: 3000 },
      ],
    });
    const section = screen.getByRole("region", { name: "Continue learning" });
    // Python draft (5000) is the most recent and therefore the first slide.
    expect(within(section).getByRole("link", { name: "Resume quiz →" })).toHaveAttribute(
      "href",
      "/sessions/sess-2",
    );
    expect(within(section).getByText("1 / 3")).toBeInTheDocument();
  });

  it("uses move-to-front LRU order and moves a clicked item to the front", () => {
    window.localStorage.setItem(
      CONTINUE_LRU_KEY,
      JSON.stringify(["draft:sess-3", "draft:sess-2"]),
    );
    const { unmount } = renderContinue({ reading: READING, drafts: DRAFTS });
    let section = screen.getByRole("region", { name: "Continue learning" });
    expect(within(section).getByRole("link", { name: "Resume quiz →" })).toHaveAttribute(
      "href",
      "/sessions/sess-3",
    );

    // Navigate to reading and click it: it must move to the LRU front without
    // duplicating any existing entry.
    fireEvent.click(within(section).getByRole("button", { name: "Show continue item 3" }));
    expect(within(section).getByRole("link", { name: "Resume reading →" })).toBeInTheDocument();
    fireEvent.click(within(section).getByRole("link", { name: "Resume reading →" }));
    expect(JSON.parse(window.localStorage.getItem(CONTINUE_LRU_KEY) ?? "[]")).toEqual([
      "reading:c1:t1",
      "draft:sess-3",
      "draft:sess-2",
    ]);

    unmount();
    renderContinue({ reading: READING, drafts: DRAFTS });
    section = screen.getByRole("region", { name: "Continue learning" });
    expect(within(section).getByRole("link", { name: "Resume reading →" })).toBeInTheDocument();
    expect(within(section).getByText("1 / 3")).toBeInTheDocument();
  });

  it("renders a single slide without slider controls or dots", () => {
    renderContinue({ drafts: [DRAFTS[0]] });
    const section = screen.getByRole("region", { name: "Continue learning" });
    expect(within(section).getByRole("link", { name: "Resume quiz →" })).toHaveAttribute(
      "href",
      "/sessions/sess-2",
    );
    expect(within(section).queryByRole("button", { name: "Next continue item" })).not.toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "Show continue item 1" })).not.toBeInTheDocument();
  });

  it("renders nothing when there are no reading or quiz targets", () => {
    const { container } = renderContinue();
    expect(container).toBeEmptyDOMElement();
  });
});
