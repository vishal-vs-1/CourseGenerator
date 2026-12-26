/* Behavior tests for CurationPanel question deletion: the confirmation warns
 * that submitted history and active drafts remain reproducible from immutable
 * snapshots, and a delete response with affected_sessions reports how many
 * active sessions were preserved. `api` is mocked; no network is used. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { CourseDetail, NotesPayload, QuizPayload } from "../../types";
import { CurationPanel } from "./CurationPanel";

vi.mock("../../api", () => ({
  api: {
    getNotes: vi.fn(),
    getQuiz: vi.fn(),
    getCourse: vi.fn(),
    deleteQuestion: vi.fn(),
  },
}));

const TOPIC = {
  id: "t1",
  course_id: "c1",
  title: "Algebra",
  summary: "Basic algebra",
  position: 0,
  subtopics: [],
};

const NOTES: NotesPayload = {
  course: { id: "c1", title: "Algebra Course" },
  topics: [TOPIC],
  notes: {},
  sources: [],
};

const QUIZ: QuizPayload = {
  course: { id: "c1", title: "Algebra Course" },
  topics: [{ id: "t1", title: "Algebra" }],
  topic_counts: { t1: { questions: 1, unseen: 1, missed: 0 } },
  counts: { all: 1, unseen: 1, missed: 0 },
  questions: [
    {
      id: "q1",
      course_id: "c1",
      topic_id: "t1",
      origin: "generated",
      type: "mcq",
      prompt: "What is 2 + 2?",
      options: ["3", "4"],
      answer: "4",
      explanation: "Basic addition.",
      difficulty: 2,
      flagged: false,
      edited: false,
    },
  ],
  sources: [],
};

const COURSE = {
  topics: [{ id: "t1", title: "Algebra", position: 0 }],
} as unknown as CourseDetail;

/** Return a loosely typed delete response so tests survive contract changes. */
function mockDeleteResponse(response: unknown) {
  vi.mocked(api.deleteQuestion).mockResolvedValue(
    response as Awaited<ReturnType<typeof api.deleteQuestion>>,
  );
}

/** Render the panel, open the Questions tab, and return the toast spy. */
async function renderQuestions(onToast = vi.fn()) {
  render(
    <MemoryRouter>
      <CurationPanel courseId="c1" open onClose={vi.fn()} onToast={onToast} />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("tab", { name: "Questions" }));
  await screen.findByText("Questions for Algebra");
  return onToast;
}

beforeEach(() => {
  vi.mocked(api.getNotes).mockResolvedValue(NOTES);
  vi.mocked(api.getQuiz).mockResolvedValue(QUIZ);
  vi.mocked(api.getCourse).mockResolvedValue(COURSE);
  mockDeleteResponse({ ok: true });
});

describe("CurationPanel question deletion", () => {
  it("warns before deletion that history and active drafts survive snapshots", async () => {
    const onToast = vi.fn();
    mockDeleteResponse({ ok: true, affected_sessions: 2 });
    await renderQuestions(onToast);

    expect(
      screen.getByText(/Deleting a question keeps submitted history/i),
    ).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Delete this question?")).toBeInTheDocument();
    expect(
      within(alert).getByText(/Existing submitted history is kept/i),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText(/active quiz sessions currently referencing this question/i),
    ).toBeInTheDocument();
    expect(within(alert).getByText(/immutable snapshot/i)).toBeInTheDocument();
    expect(
      within(alert).getByText(/active drafts are preserved rather than deleted/i),
    ).toBeInTheDocument();

    fireEvent.click(within(alert).getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(api.deleteQuestion).toHaveBeenCalledWith("q1"));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        "2 active sessions preserved from snapshot.",
        "info",
      ),
    );
    expect(onToast).toHaveBeenCalledWith("Question deleted", "success");
  });

  it("uses singular wording when one active session is preserved", async () => {
    const onToast = vi.fn();
    mockDeleteResponse({ ok: true, affected_sessions: 1 });
    await renderQuestions(onToast);

    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        "1 active session preserved from snapshot.",
        "info",
      ),
    );
  });

  it("keeps existing deletion feedback when affected_sessions is omitted", async () => {
    const onToast = vi.fn();
    mockDeleteResponse({ ok: true });
    await renderQuestions(onToast);

    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => expect(api.deleteQuestion).toHaveBeenCalledWith("q1"));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith("Question deleted", "success"),
    );
    expect(onToast).toHaveBeenCalledTimes(1);
  });
});
