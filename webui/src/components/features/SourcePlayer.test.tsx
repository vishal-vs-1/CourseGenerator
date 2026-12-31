/* Behavior tests for SourcePlayer dock modes: side-by-side default with a
 * "Dock" toggle to the bottom sheet, persisted preference, reference-specific
 * rendering (PDF page hash), and Escape-to-close. */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SourceItem } from "../../types";
import { SourcePlayer, SOURCE_DOCK_STORAGE_KEY } from "./SourcePlayer";

/** Build a source item with the fields SourcePlayer reads. */
function makeSource(overrides: Partial<SourceItem> = {}): SourceItem {
  return {
    id: "s1",
    course_id: "course-1",
    kind: "pdf",
    title: "Physics Book",
    location: "https://example.com/book.pdf",
    duration_s: null,
    page_count: 300,
    page_start: 1,
    page_end: 300,
    file_url: "/files/s1.pdf",
    job: null,
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("SourcePlayer dock modes", () => {
  it("defaults to the side panel, toggles to bottom dock, and persists the choice", () => {
    const { container } = render(
      <SourcePlayer
        courseId="course-1"
        sources={[makeSource()]}
        reference={{ source_id: "s1", page: 3 }}
        onClose={vi.fn()}
      />,
    );

    expect(container.querySelector('[data-dock="side"]')).not.toBeNull();
    const dockButton = screen.getByRole("button", { name: "Dock player to bottom" });
    expect(dockButton).toHaveTextContent("Dock");

    fireEvent.click(dockButton);
    expect(container.querySelector('[data-dock="bottom"]')).not.toBeNull();
    expect(window.localStorage.getItem(SOURCE_DOCK_STORAGE_KEY)).toBe("bottom");
    const sideButton = screen.getByRole("button", { name: "Show side by side" });
    expect(sideButton).toHaveTextContent("Side by side");

    fireEvent.click(sideButton);
    expect(container.querySelector('[data-dock="side"]')).not.toBeNull();
    expect(window.localStorage.getItem(SOURCE_DOCK_STORAGE_KEY)).toBe("side");
  });

  it("restores a persisted bottom dock preference", () => {
    window.localStorage.setItem(SOURCE_DOCK_STORAGE_KEY, "bottom");
    const { container } = render(
      <SourcePlayer
        courseId="course-1"
        sources={[makeSource()]}
        reference={{ source_id: "s1" }}
        onClose={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-dock="bottom"]')).not.toBeNull();
  });

  it("renders a PDF at the cited page and closes on Escape", () => {
    const onClose = vi.fn();
    render(
      <SourcePlayer
        courseId="course-1"
        sources={[makeSource()]}
        reference={{ source_id: "s1", page: 12 }}
        onClose={onClose}
      />,
    );

    const frame = screen.getByTitle("PDF preview: Physics Book");
    expect(frame).toHaveAttribute("src", "/files/s1.pdf#page=12");
    const openLink = screen.getByRole("link", { name: /Open in new tab/ });
    expect(openLink).toHaveAttribute("href", "/files/s1.pdf#page=12");
    expect(screen.getByRole("button", { name: "Close source player" })).toHaveAttribute(
      "title",
      "Close",
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps article/text fallbacks and missing-source notices working", () => {
    const { rerender } = render(
      <SourcePlayer
        courseId="course-1"
        sources={[
          makeSource({
            id: "a1",
            kind: "web_article",
            title: "Helpful article",
            location: "https://example.com/article",
            file_url: null,
          }),
        ]}
        reference={{ source_id: "a1" }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getAllByText("Web article").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("heading", { level: 3, name: "Helpful article" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open original page/ })).toHaveAttribute(
      "href",
      "https://example.com/article",
    );

    rerender(
      <SourcePlayer
        courseId="course-1"
        sources={[]}
        reference={{ source_id: "missing" }}
        onClose={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "Source unavailable" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/no longer part of the course/)).toBeInTheDocument();
  });
});
