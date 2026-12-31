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
    updateQuestion: vi.fn(),
    updateNote: vi.fn(),
    getPreviousTopicVersion: vi.fn(),
    regenerateTopic: vi.fn(),
    acceptTopicRegeneration: vi.fn(),
    redoPreviousTopicVersion: vi.fn(),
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
  vi.mocked(api.getPreviousTopicVersion).mockResolvedValue({ available: false, saved_at: null });
});

describe("CurationPanel question deletion", () => {
  it("warns before deletion that history and active drafts survive snapshots", async () => {
    const onToast = vi.fn();
    mockDeleteResponse({ ok: true, affected_sessions: 2 });
    await renderQuestions(onToast);

    expect(screen.getByRole("button", { name: "Close curation panel" })).toHaveAttribute(
      "title",
      "Close",
    );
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


describe("CurationPanel question editing", () => {
  it("removes difficulty editing while saving other fields and keeping legacy payloads", async () => {
    vi.mocked(api.updateQuestion).mockResolvedValueOnce({
      question: { ...QUIZ.questions[0], explanation: "Updated explanation.", edited: true },
    } as never);
    await renderQuestions();

    expect(screen.queryByLabelText(/difficulty/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Difficulty$/)).not.toBeInTheDocument();

    const explanation = screen.getByLabelText("Explanation");
    fireEvent.change(explanation, { target: { value: "Updated explanation." } });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() =>
      expect(api.updateQuestion).toHaveBeenCalledWith(
        "q1",
        expect.objectContaining({
          explanation: "Updated explanation.",
          flagged: false,
          prompt: "What is 2 + 2?",
        }),
      ),
    );
    const savedBody = vi.mocked(api.updateQuestion).mock.calls[0][1];
    expect(savedBody).not.toHaveProperty("difficulty");
  });
});

describe("CurationPanel topic regeneration", () => {
  it("requires a non-blank rewrite instruction before previewing", async () => {
    render(
      <MemoryRouter>
        <CurationPanel courseId="c1" open onClose={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "Regenerate" }));
    const instruction = await screen.findByLabelText(/How should the note read/);
    const preview = screen.getByRole("button", { name: /Preview regeneration/ });
    expect(instruction).toBeRequired();
    expect(screen.queryByText(/\(optional\)/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Describe how you want the note/)).not.toBeInTheDocument();
    expect(preview).toBeDisabled();
    fireEvent.change(instruction, { target: { value: "   " } });
    expect(preview).toBeDisabled();
    fireEvent.change(instruction, { target: { value: "Add more examples." } });
    expect(preview).toBeEnabled();
  });

  it("sends the rewrite instruction and exposes Redo for the previous version", async () => {
    vi.mocked(api.getPreviousTopicVersion).mockResolvedValueOnce({
      available: false,
      saved_at: null,
    });
    const proposed = {
      topic_id: "t1",
      summary: "Simpler proposed summary.",
      sections: [{ heading: "Simpler heading", body: "Simpler body." }],
      examples: [],
      key_points: ["Simpler point."],
      diagram: null,
      prompt_version: "2026-12-26",
      edited: false,
    };
    vi.mocked(api.regenerateTopic).mockResolvedValueOnce({
      preview: true,
      topic: { id: "t1", title: "Algebra" },
      current_note: null,
      proposed_note: proposed,
      current_questions: QUIZ.questions,
      proposed_questions: QUIZ.questions,
    } as never);
    vi.mocked(api.acceptTopicRegeneration).mockResolvedValueOnce({
      note: proposed,
      questions: QUIZ.questions as never,
      previous_version: { available: true, saved_at: "2026-12-26T00:00:00Z" },
    } as never);
    vi.mocked(api.redoPreviousTopicVersion).mockResolvedValueOnce({
      note: null,
      questions: QUIZ.questions as never,
      previous_version: { available: true, saved_at: "2026-12-26T00:01:00Z" },
    } as never);

    const onChanged = vi.fn();
    const onToast = vi.fn();
    render(
      <MemoryRouter>
        <CurationPanel
          courseId="c1"
          open
          onClose={vi.fn()}
          onChanged={onChanged}
          onToast={onToast}
        />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "Regenerate" }));
    await waitFor(() =>
      expect(api.getPreviousTopicVersion).toHaveBeenCalledWith("c1", "t1"),
    );
    expect(screen.queryByRole("button", { name: /Redo previous version/ })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/How should the note read/), {
      target: { value: "Explain it more simply." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Preview regeneration/ }));
    await waitFor(() =>
      expect(api.regenerateTopic).toHaveBeenCalledWith(
        "c1",
        "t1",
        true,
        "Explain it more simply.",
      ),
    );
    expect(await screen.findByText("Simpler proposed summary.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Accept new" }));
    await waitFor(() =>
      expect(api.acceptTopicRegeneration).toHaveBeenCalledWith(
        "c1",
        "t1",
        expect.objectContaining({
          note: expect.objectContaining({ summary: "Simpler proposed summary." }),
        }),
      ),
    );
    const redo = await screen.findByRole("button", { name: /Redo previous version/ });
    fireEvent.click(redo);
    await waitFor(() => expect(api.redoPreviousTopicVersion).toHaveBeenCalledWith("c1", "t1"));
    expect(await screen.findByText("Previous version restored.")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });
});

describe("CurationPanel note editing", () => {
  it("preserves per-section subtopic, examples, and diagram when saving edits", async () => {
    const section = {
      subtopic: "Lexical Scope",
      heading: "Captured bindings",
      body: "Original body.",
      examples: [{ title: "Counter", body: "makeCounter()" }],
      visual_html: '<div class="flow">Scope to Closure</div>',
      visual_caption: "Capture flow visual",
      diagram: {
        kind: "flowchart",
        mermaid: "flowchart LR\n  A --> B",
        caption: "Capture flow",
      },
    };
    vi.mocked(api.getNotes).mockResolvedValue({
      ...NOTES,
      notes: {
        t1: {
          topic_id: "t1",
          summary: "Summary.",
          sections: [section],
          examples: [],
          key_points: ["Point."],
          diagram: null,
          prompt_version: "2026-12-27",
          edited: false,
        },
      },
    });
    vi.mocked(api.updateNote).mockResolvedValue({
      note: {
        topic_id: "t1",
        summary: "Summary.",
        sections: [section],
        examples: [],
        key_points: ["Point."],
        diagram: null,
        prompt_version: "2026-12-27",
        edited: true,
      },
    } as never);
    render(
      <MemoryRouter>
        <CurationPanel courseId="c1" open onClose={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "Note" }));
    const headingInput = await screen.findByPlaceholderText("Section heading");
    fireEvent.change(headingInput, { target: { value: "Edited heading" } });
    fireEvent.click(screen.getByRole("button", { name: /Save note/i }));
    await waitFor(() =>
      expect(api.updateNote).toHaveBeenCalledWith(
        "c1",
        "t1",
        expect.objectContaining({
          sections: [
            expect.objectContaining({
              heading: "Edited heading",
              body: "Original body.",
              subtopic: "Lexical Scope",
              examples: [{ title: "Counter", body: "makeCounter()" }],
              visual_html: '<div class="flow">Scope to Closure</div>',
              visual_caption: "Capture flow visual",
              diagram: {
                kind: "flowchart",
                mermaid: "flowchart LR\n  A --> B",
                caption: "Capture flow",
              },
            }),
          ],
        }),
      ),
    );
  });

  it("preserves ordered blocks untouched when saving heading/body edits", async () => {
    const blocks = [
      { type: "paragraph" as const, text: "Explain the closure." },
      { type: "code" as const, language: "js", code: "const f = () => x;" },
      { type: "self_check" as const, question: "What is captured?", answer: "x." },
    ];
    const section = { heading: "Captured", body: "", blocks };
    vi.mocked(api.getNotes).mockResolvedValue({
      ...NOTES,
      notes: {
        t1: {
          topic_id: "t1",
          summary: "Summary.",
          sections: [section],
          examples: [],
          key_points: ["Point."],
          diagram: null,
          prompt_version: "2026-12-27",
          edited: false,
        },
      },
    });
    vi.mocked(api.updateNote).mockResolvedValue({
      note: {
        topic_id: "t1",
        summary: "Summary.",
        sections: [section],
        examples: [],
        key_points: ["Point."],
        diagram: null,
        prompt_version: "2026-12-27",
        edited: true,
      },
    } as never);
    render(
      <MemoryRouter>
        <CurationPanel courseId="c1" open onClose={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "Note" }));
    const headingInput = await screen.findByPlaceholderText("Section heading");
    fireEvent.change(headingInput, { target: { value: "Edited blocks heading" } });
    fireEvent.click(screen.getByRole("button", { name: /Save note/i }));
    await waitFor(() =>
      expect(api.updateNote).toHaveBeenCalledWith(
        "c1",
        "t1",
        expect.objectContaining({
          sections: [
            expect.objectContaining({
              heading: "Edited blocks heading",
              body: "",
              blocks,
            }),
          ],
        }),
      ),
    );
  });

  it("displays block text as fallback in the regeneration preview diff", async () => {
    const proposed = {
      topic_id: "t1",
      summary: "Proposed block summary.",
      sections: [
        {
          heading: "Block preview",
          body: "",
          blocks: [
            { type: "paragraph", text: "Fallback paragraph text." },
            { type: "example", title: "Sample title", text: "Example body text." },
          ],
        },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "2026-12-27",
      edited: false,
    };
    vi.mocked(api.regenerateTopic).mockResolvedValueOnce({
      preview: true,
      topic: { id: "t1", title: "Algebra" },
      current_note: null,
      proposed_note: proposed,
      current_questions: QUIZ.questions,
      proposed_questions: QUIZ.questions,
    } as never);
    render(
      <MemoryRouter>
        <CurationPanel courseId="c1" open onClose={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "Regenerate" }));
    fireEvent.change(screen.getByLabelText(/How should the note read/), {
      target: { value: "Use blocks." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Preview regeneration/ }));
    expect(await screen.findByText(/Fallback paragraph text\./)).toBeInTheDocument();
    expect(screen.getByText(/Example body text\./)).toBeInTheDocument();
  });
});
