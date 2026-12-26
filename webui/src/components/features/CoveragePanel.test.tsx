/* CoveragePanel tests: compact summary renders only the selected topic's
 * subtopics; the detailed matrix is optional and uses windowed source columns
 * inside a contained horizontal scroll. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { CoveragePayload } from "../../types";
import { CoveragePanel } from "./CoveragePanel";

vi.mock("../../api", () => ({ api: { getCoverage: vi.fn(), extendQuiz: vi.fn(), gapfillQuiz: vi.fn() } }));

const SOURCES = Array.from({ length: 12 }, (_, index) => ({
  id: `src${index}`,
  title: `Source ${index}`,
  kind: "youtube_video",
}));

const PAYLOAD: CoveragePayload = {
  course_id: "c1",
  sources: SOURCES,
  topics: [
    {
      id: "t1",
      title: "Algebra",
      subtopics: [
        { text: "Linear equations", covered_by: ["src0", "src1"], missing: ["src2"] },
        { text: "Quadratic equations", covered_by: ["src0"], missing: SOURCES.slice(1).map((s) => s.id) },
      ],
    },
    {
      id: "t2",
      title: "Geometry",
      subtopics: [{ text: "Triangles", covered_by: ["src0"], missing: [] }],
    },
  ],
  gaps_by_source: { src1: ["Quadratic equations"], src2: ["Linear equations"] },
  single_source_subtopics: [
    {
      topic_id: "t1",
      topic_title: "Algebra",
      subtopic: "Quadratic equations",
      source_id: "src0",
      source_title: "Source 0",
    },
    {
      topic_id: "t2",
      topic_title: "Geometry",
      subtopic: "Triangles",
      source_id: "src0",
      source_title: "Source 0",
    },
  ],
  source_ids: SOURCES.map((source) => source.id),
};

beforeEach(() => {
  vi.mocked(api.getCoverage).mockResolvedValue(PAYLOAD);
});

describe("CoveragePanel", () => {
  it("shows compact summary and only the selected topic without an eager matrix", async () => {
    const { container } = render(<CoveragePanel courseId="c1" />);
    expect(await screen.findByText("Linear equations")).toBeInTheDocument();
    expect(screen.getAllByText("Quadratic equations").length).toBeGreaterThan(0);
    expect(screen.queryByText("Triangles")).not.toBeInTheDocument();
    // No detailed table is rendered until requested.
    expect(container.querySelector("table")).toBeNull();
    // Single-source ideas are scoped to the selected topic.
    expect(screen.getAllByText("Quadratic equations").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Source 0").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/missing:/).length).toBeGreaterThan(0);
  });

  it("switches topics and renders an optional windowed detailed matrix", async () => {
    const { container } = render(<CoveragePanel courseId="c1" />);
    await screen.findByText("Linear equations");
    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "t2" } });
    expect((await screen.findAllByText("Triangles")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Linear equations")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Detailed matrix" }));
    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect(table?.parentElement?.className).toContain("overflow-x-auto");
    // Only one topic's rows and one window of source columns are in the DOM.
    expect(screen.getAllByRole("columnheader")).toHaveLength(1 + 8);
    expect(screen.getByText("Sources 1–8 of 12")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next sources" }));
    expect(await screen.findByText("Sources 9–12 of 12")).toBeInTheDocument();
  });

  it("bounds missing-source chips per subtopic while keeping full details accessible", async () => {
    render(<CoveragePanel courseId="c1" />);
    await screen.findByText("Linear equations");

    expect(screen.queryByText("missing: Source 11")).not.toBeInTheDocument();
    expect(screen.getAllByText(/^missing:/)).toHaveLength(3);
    const allMissing = SOURCES.slice(1)
      .map((source) => source.title)
      .join(", ");
    const overflow = screen.getByLabelText(`11 missing sources: ${allMissing}`);
    expect(overflow).toHaveTextContent("+9 more");
    expect(overflow).toHaveTextContent("11 missing");
    expect(overflow).toHaveAttribute(
      "title",
      `Missing from 11 sources: ${allMissing}`,
    );
  });

  it("resets the expanded single-source list when the topic changes", async () => {
    const manyPayload: CoveragePayload = {
      ...PAYLOAD,
      single_source_subtopics: [
        ...Array.from({ length: 14 }, (_, index) => ({
          topic_id: "t1",
          topic_title: "Algebra",
          subtopic: `Algebra idea ${index}`,
          source_id: "src0",
          source_title: "Source 0",
        })),
        ...Array.from({ length: 14 }, (_, index) => ({
          topic_id: "t2",
          topic_title: "Geometry",
          subtopic: `Geometry idea ${index}`,
          source_id: "src0",
          source_title: "Source 0",
        })),
      ],
    };
    vi.mocked(api.getCoverage).mockResolvedValue(manyPayload);
    render(<CoveragePanel courseId="c1" />);
    await screen.findByText("Algebra idea 0");
    await waitFor(() =>
      expect(screen.getByLabelText("Topic")).toHaveValue("t1"),
    );
    expect(screen.queryByText("Algebra idea 13")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
    expect(screen.getByText("Algebra idea 13")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "t2" } });
    expect(await screen.findByText("Geometry idea 0")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show 2 more" })).toBeInTheDocument();
    expect(screen.queryByText("Geometry idea 13")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "t1" } });
    expect(await screen.findByText("Algebra idea 0")).toBeInTheDocument();
    expect(screen.queryByText("Algebra idea 13")).not.toBeInTheDocument();
  });

  it("updates generate focus when the selected topic or course changes", async () => {
    const { rerender } = render(<CoveragePanel courseId="c1" />);
    await screen.findByText("Linear equations");
    fireEvent.click(screen.getByRole("button", { name: "Generate questions" }));
    const focus = screen.getByLabelText("Topic or focus");
    expect(focus).toHaveValue("Algebra");

    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "t2" } });
    await waitFor(() => expect(focus).toHaveValue("Geometry"));

    const nextCoursePayload: CoveragePayload = {
      ...PAYLOAD,
      course_id: "c2",
      topics: [
        {
          id: "t9",
          title: "Calculus",
          subtopics: [{ text: "Limits", covered_by: ["src0"], missing: [] }],
        },
      ],
      single_source_subtopics: [],
    };
    vi.mocked(api.getCoverage).mockResolvedValue(nextCoursePayload);
    rerender(<CoveragePanel courseId="c2" />);
    expect(await screen.findByText("Limits")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText("Topic or focus")).toHaveValue("Calculus"),
    );
  });
});
