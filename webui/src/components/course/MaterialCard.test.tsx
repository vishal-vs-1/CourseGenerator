/* Behavior tests for the Sources list: pagination, filters, failed retry/delete
 * actions, bulk selection, row menus, and compact row metadata. */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { SourceItem } from "../../types";
import { MaterialCard } from "./MaterialCard";
import type { MaterialCardProps } from "./MaterialCard";

const SOURCE: SourceItem = {
  id: "src1",
  course_id: "c1",
  kind: "youtube_video",
  title: "Intro video",
  location: "https://www.youtube.com/watch?v=abc",
  duration_s: 120,
  page_count: null,
  page_start: null,
  page_end: null,
  file_url: null,
  job: {
    id: "job1",
    state: "topics_done",
    retry_count: 0,
    error: null,
    claimed_at: null,
    next_attempt_at: null,
  },
};

/** Build complete props; tests override only what they exercise. */
function makeProps(overrides: Partial<MaterialCardProps> = {}): MaterialCardProps {
  return {
    courseId: "c1",
    sources: [SOURCE],
    visibleSources: [SOURCE],
    totalSources: 1,
    doneCount: 1,
    deadCount: 0,
    sourceQuery: "",
    onSourceQueryChange: vi.fn(),
    stateFilter: "all",
    onStateFilterChange: vi.fn(),
    onRetryDead: vi.fn(),
    onRetry: vi.fn(),
    onDeleteSource: vi.fn(),
    onToast: vi.fn(),
    ...overrides,
  };
}

function renderCard(props: MaterialCardProps) {
  return render(
    <MemoryRouter>
      <MaterialCard {...props} />
    </MemoryRouter>,
  );
}

describe("MaterialCard source list", () => {
  it("renders a ready source list with a quiet check icon instead of Done noise", () => {
    renderCard(makeProps());
    expect(screen.getByRole("heading", { name: "Sources" })).toBeInTheDocument();
    expect(screen.getByText("1 ready")).toBeInTheDocument();
    expect(screen.getByText("Intro video")).toBeInTheDocument();
    expect(screen.queryByText("done")).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Ready" })).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    const title = screen.getByText("Intro video");
    expect(title).toHaveAttribute("tabindex", "0");
    expect(title).toHaveAttribute("title", "Intro video");
  });

  it("keeps status labels for processing sources and failed warnings with Retry", () => {
    const processing = {
      ...SOURCE,
      id: "src2",
      title: "Processing video",
      job: { ...SOURCE.job!, state: "extracted", error: null },
    };
    const dead = {
      ...SOURCE,
      id: "src3",
      title: "Broken video",
      job: { ...SOURCE.job!, state: "dead", error: "HTTP 403" },
    };
    renderCard(
      makeProps({
        sources: [processing, dead],
        visibleSources: [processing, dead],
        totalSources: 3,
        doneCount: 1,
        deadCount: 1,
      }),
    );
    expect(screen.getByText("transcribed")).toBeInTheDocument();
    expect(screen.getByText("failed")).toBeInTheDocument();
    expect(screen.queryByText("done")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("shows failed counts, retry, and error inline", () => {
    const dead = {
      ...SOURCE,
      job: { ...SOURCE.job!, state: "dead", error: "HTTP 403" },
    };
    renderCard(
      makeProps({
        sources: [dead],
        visibleSources: [dead],
        doneCount: 0,
        deadCount: 1,
      }),
    );
    expect(screen.getByText("0 of 1 ready · 1 failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry 1 failed source" })).toBeInTheDocument();
    expect(screen.getAllByText("HTTP 403").length).toBeGreaterThan(0);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    // Retry stays scoped to the failed row only.
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("paginates long lists and supports row selection and row actions", () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      ...SOURCE,
      id: `src${index}`,
      title: `Video ${index}`,
    }));
    const onDeleteSource = vi.fn();
    renderCard(
      makeProps({
        sources: many,
        visibleSources: many,
        totalSources: 30,
        doneCount: 30,
        onDeleteSource,
      }),
    );
    expect(screen.getAllByText(/^Video \d+$/)).toHaveLength(25);
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    const checkbox = screen.getByLabelText("Select Video 26");
    fireEvent.click(checkbox);
    expect(screen.getByRole("button", { name: "Delete 1 selected" })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("More actions for Video 26"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(onDeleteSource).toHaveBeenCalledWith("src26");
  });

  it("opens one row menu at a time and closes it on Escape or outside click", () => {
    const second = { ...SOURCE, id: "src2", title: "Second video" };
    renderCard(
      makeProps({
        sources: [SOURCE, second],
        visibleSources: [SOURCE, second],
        totalSources: 2,
        doneCount: 2,
      }),
    );
    fireEvent.click(screen.getByLabelText("More actions for Intro video"));
    expect(screen.getByRole("menu", { name: "Actions for Intro video" })).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("More actions for Second video"));
    expect(screen.queryByRole("menu", { name: "Actions for Intro video" })).not.toBeInTheDocument();
    expect(screen.getByRole("menu", { name: "Actions for Second video" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("More actions for Intro video"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("clamps the page when sources shrink so Previous still moves back", () => {
    const many = Array.from({ length: 55 }, (_, index) => ({
      ...SOURCE,
      id: `src${index}`,
      title: `Video ${index}`,
    }));
    const props = makeProps({
      sources: many,
      visibleSources: many,
      totalSources: 55,
      doneCount: 55,
    });
    const view = renderCard(props);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Page 3 of 3")).toBeInTheDocument();

    const fewer = many.slice(0, 30);
    view.rerender(
      <MemoryRouter>
        <MaterialCard
          {...props}
          sources={fewer}
          visibleSources={fewer}
          totalSources={30}
          doneCount={30}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Video 0")).toBeInTheDocument();
  });

  it("shows a filter empty message distinct from a course with no materials", () => {
    renderCard(makeProps({ visibleSources: [], totalSources: 5, sourceQuery: "zzz" }));
    expect(screen.getByText("No materials match these filters.")).toBeInTheDocument();
    // Ensure the header count still reflects total ready sources.
    expect(within(screen.getByRole("region")).queryByText(/ready/)).toBeTruthy();
  });
});
