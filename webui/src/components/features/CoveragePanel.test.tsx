/* CoveragePanel tests: the cheap course summary renders counts plus topic rows
 * with source/question/uncited counts, the unsupported-topic filter works, the
 * single-topic summary uses plain language, and the detailed matrix is fetched
 * only on demand via api.getCoverageTopic while toggled open. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { CoveragePayload, CoverageTopicDetail } from "../../types";
import { CoveragePanel } from "./CoveragePanel";

vi.mock("../../api", () => ({
  api: {
    getCoverage: vi.fn(),
    getCoverageTopic: vi.fn(),
    extendQuiz: vi.fn(),
    gapfillQuiz: vi.fn(),
  },
}));

const SOURCES = Array.from({ length: 12 }, (_, index) => ({
  id: `src${index}`,
  title: `Source ${index}`,
  kind: "youtube_video",
}));

const PAYLOAD: CoveragePayload = {
  course_id: "c1",
  topic_count: 3,
  subtopic_count: 8,
  supported_subtopic_count: 6,
  unsupported_subtopic_count: 2,
  topics: [
    {
      id: "t1",
      title: "Algebra",
      subtopic_count: 4,
      source_count: 3,
      question_count: 12,
      uncited_count: 2,
    },
    {
      id: "t2",
      title: "Geometry",
      subtopic_count: 2,
      source_count: 1,
      question_count: 4,
      uncited_count: 0,
    },
    {
      id: "t3",
      title: "Calculus",
      subtopic_count: 2,
      source_count: 2,
      question_count: 0,
      uncited_count: 0,
    },
  ],
};

const ALGEBRA_DETAIL: CoverageTopicDetail = {
  course_id: "c1",
  topic: { id: "t1", title: "Algebra" },
  sources: SOURCES,
  source_ids: SOURCES.map((source) => source.id),
  question_count: 12,
  subtopics: [
    { text: "Linear equations", covered_by: ["src0", "src1"], missing: SOURCES.slice(2).map((s) => s.id) },
    { text: "Quadratic equations", covered_by: ["src0"], missing: SOURCES.slice(1).map((s) => s.id) },
  ],
};

const GEOMETRY_DETAIL: CoverageTopicDetail = {
  course_id: "c1",
  topic: { id: "t2", title: "Geometry" },
  sources: [SOURCES[0]],
  source_ids: ["src0"],
  question_count: 4,
  subtopics: [{ text: "Triangles", covered_by: ["src0"], missing: [] }],
};

beforeEach(() => {
  vi.mocked(api.getCoverage).mockResolvedValue(PAYLOAD);
  vi.mocked(api.getCoverageTopic).mockImplementation(async (_courseId, topicId) => {
    if (topicId === "t2") return GEOMETRY_DETAIL;
    return ALGEBRA_DETAIL;
  });
});

describe("CoveragePanel", () => {
  it("shows the course coverage summary and topic rows without eager details", async () => {
    render(<CoveragePanel courseId="c1" />);

    expect(await screen.findByText("Course coverage")).toBeInTheDocument();
    expect(screen.getByText("3 topics")).toBeInTheDocument();
    expect(screen.getByText("8 subtopics")).toBeInTheDocument();
    expect(screen.getByText("6 supported by source material")).toBeInTheDocument();
    expect(screen.getByText("2 without supporting references")).toBeInTheDocument();

    const list = screen.getByRole("list", { name: "Coverage topics" });
    expect(within(list).getByText("Algebra")).toBeInTheDocument();
    expect(
      within(list).getByText("3 sources · 12 practice questions · 2 uncited subtopics"),
    ).toBeInTheDocument();
    expect(within(list).getByText("Geometry")).toBeInTheDocument();
    expect(
      within(list).getByText("1 source · 4 practice questions · 0 uncited subtopics"),
    ).toBeInTheDocument();
    expect(within(list).getByText("Calculus")).toBeInTheDocument();

    // No huge gap count and no eager detailed-matrix request/table.
    expect(screen.queryByText(/gap[s]?/i)).not.toBeInTheDocument();
    expect(containerTable()).toBeNull();
    expect(api.getCoverageTopic).not.toHaveBeenCalled();
  });

  it("shows the plain-language selected-topic summary", async () => {
    render(<CoveragePanel courseId="c1" />);
    await screen.findByText("Course coverage");

    expect(
      screen.getByText(
        "Supported by 3 sources · 12 practice questions · 2 subtopics without direct citations",
      ),
    ).toBeInTheDocument();

    const select = screen.getByLabelText("Topic");
    expect(select.tagName).toBe("SELECT");
    fireEvent.change(select, { target: { value: "t2" } });
    expect(select).toHaveValue("t2");
    await waitFor(() =>
      expect(
        screen.getByText(
          "Supported by 1 source · 4 practice questions · 0 subtopics without direct citations",
        ),
      ).toBeInTheDocument(),
    );
    expect(api.getCoverageTopic).not.toHaveBeenCalled();
  });

  it("filters the topic list to unsupported topics and back", async () => {
    render(<CoveragePanel courseId="c1" />);
    await screen.findByText("Course coverage");
    const list = screen.getByRole("list", { name: "Coverage topics" });

    fireEvent.click(screen.getByRole("button", { name: "Review unsupported topics" }));
    expect(within(list).getByText("Algebra")).toBeInTheDocument();
    expect(within(list).queryByText("Geometry")).not.toBeInTheDocument();
    expect(within(list).queryByText("Calculus")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show all topics" }));
    expect(within(list).getByText("Geometry")).toBeInTheDocument();
    expect(within(list).getByText("Calculus")).toBeInTheDocument();
  });

  it("lazily fetches the detailed matrix only when toggled and windows source columns", async () => {
    const { container } = render(<CoveragePanel courseId="c1" />);
    await screen.findByText("Course coverage");
    expect(api.getCoverageTopic).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Detailed matrix" }));
    expect(await screen.findByText("Linear equations")).toBeInTheDocument();
    expect(api.getCoverageTopic).toHaveBeenCalledWith("c1", "t1");
    expect(api.getCoverageTopic).toHaveBeenCalledTimes(1);

    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect(table?.parentElement?.className).toContain("overflow-x-auto");
    expect(screen.getAllByRole("columnheader")).toHaveLength(1 + 8);
    expect(screen.getByText(/Sources 1–8 of 12/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next sources" }));
    expect(await screen.findByText(/Sources 9–12 of 12/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hide detailed matrix" }));
    expect(container.querySelector("table")).toBeNull();
  });

  it("fetches the selected topic detail when switching topics with the matrix open", async () => {
    render(<CoveragePanel courseId="c1" />);
    await screen.findByText("Course coverage");
    fireEvent.click(screen.getByRole("button", { name: "Detailed matrix" }));
    await screen.findByText("Linear equations");

    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "t2" } });
    expect(await screen.findByText("Triangles")).toBeInTheDocument();
    expect(api.getCoverageTopic).toHaveBeenLastCalledWith("c1", "t2");
    expect(screen.queryByText("Linear equations")).not.toBeInTheDocument();
  });

  it("can select topics by clicking rows and updates generate focus on topic or course changes", async () => {
    const { rerender } = render(<CoveragePanel courseId="c1" />);
    await screen.findByText("Course coverage");
    const list = screen.getByRole("list", { name: "Coverage topics" });

    fireEvent.click(screen.getByRole("button", { name: "Generate questions" }));
    const focus = screen.getByLabelText("Topic or focus");
    expect(focus).toHaveValue("Algebra");

    fireEvent.click(within(list).getByRole("button", { name: /Geometry/ }));
    await waitFor(() => expect(focus).toHaveValue("Geometry"));
    expect(screen.getByLabelText("Topic")).toHaveValue("t2");

    const nextCoursePayload: CoveragePayload = {
      ...PAYLOAD,
      course_id: "c2",
      topic_count: 1,
      topics: [
        {
          id: "t9",
          title: "Calculus",
          subtopic_count: 1,
          source_count: 0,
          question_count: 0,
          uncited_count: 1,
        },
      ],
    };
    vi.mocked(api.getCoverage).mockResolvedValue(nextCoursePayload);
    rerender(<CoveragePanel courseId="c2" />);
    await waitFor(() =>
      expect(screen.getByLabelText("Topic or focus")).toHaveValue("Calculus"),
    );
  });
});

function containerTable(): HTMLTableElement | null {
  return document.querySelector("table");
}
