/* Behavior tests for the TopicMergeDialog: group list without confidence
 * percentages, lazy preview, optioned single-request merge, undo, errors, and
 * cancel. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { DuplicateTopicGroup, MergePreview } from "../../types";
import { TopicMergeDialog } from "./TopicMergeDialog";

vi.mock("../../api", () => ({
  api: {
    previewTopicMerge: vi.fn(),
    mergeTopics: vi.fn(),
    undoTopicMerge: vi.fn(),
  },
}));

vi.mock("../motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../motion")>();
  return {
    ...actual,
    AnimatedModal: ({
      open,
      children,
      ariaLabel,
    }: {
      open: boolean;
      children?: React.ReactNode;
      ariaLabel?: string;
    }) =>
      open ? (
        <div role="dialog" aria-label={ariaLabel}>
          {children}
        </div>
      ) : null,
  };
});

const GROUPS: DuplicateTopicGroup[] = [
  {
    topic_ids: ["t1", "t2"],
    titles: ["Classes and Objects", "Object-oriented Classes"],
    reason: "Same normalized title",
    similarity: 0.92,
    title_similarity: 0.92,
    content_similarity: 0.8,
  },
  {
    topic_ids: ["t3", "t4"],
    titles: ["Streams", "Java Stream API"],
    reason: "Similar lesson content",
    similarity: 0.7,
    title_similarity: 0.7,
    content_similarity: 0.9,
  },
];

function makePreview(sourceId = "t2", targetId = "t1"): MergePreview {
  return {
    source: {
      id: sourceId,
      title: sourceId === "t2" ? "Object-oriented Classes" : "Java Stream API",
      note_summary: "Source lesson summary",
      note_section_count: 2,
      personal_note: "Source personal note",
      questions_count: 4,
      bookmarks_count: 1,
      highlights_count: 2,
      views_count: 1,
    },
    target: {
      id: targetId,
      title: targetId === "t1" ? "Classes and Objects" : "Streams",
      note_summary: "Target lesson summary",
      note_section_count: 3,
      personal_note: "Target personal note",
      questions_count: 6,
      bookmarks_count: 2,
      highlights_count: 0,
      views_count: 2,
    },
  };
}

function renderDialog(overrides: Partial<Parameters<typeof TopicMergeDialog>[0]> = {}) {
  const props = {
    courseId: "c1",
    open: true,
    groups: GROUPS,
    onClose: vi.fn(),
    onChanged: vi.fn().mockResolvedValue(undefined),
    onToast: vi.fn(),
    ...overrides,
  };
  const view = render(<TopicMergeDialog {...props} />);
  return { ...props, view };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.previewTopicMerge).mockImplementation(async (_courseId, sourceId, targetId) =>
    makePreview(sourceId, targetId),
  );
  vi.mocked(api.mergeTopics).mockResolvedValue({ topic_id: "t1", merge_id: "merge-9" });
  vi.mocked(api.undoTopicMerge).mockResolvedValue({ ok: true });
});

describe("TopicMergeDialog", () => {
  it("lists groups with reason (no confidence percent) and lazily previews the selected group", async () => {
    renderDialog();

    const dialog = screen.getByRole("dialog", { name: "Review duplicate topics" });
    expect(within(dialog).getByText("Classes and Objects ↔ Object-oriented Classes")).toBeInTheDocument();
    expect(within(dialog).getAllByText("Same normalized title").length).toBeGreaterThan(0);
    expect(within(dialog).getByText("Streams ↔ Java Stream API")).toBeInTheDocument();
    expect(within(dialog).getByText("Similar lesson content")).toBeInTheDocument();
    expect(within(dialog).queryByText(/%/)).not.toBeInTheDocument();

    await waitFor(() =>
      expect(api.previewTopicMerge).toHaveBeenCalledWith("c1", "t2", "t1"),
    );
    expect(await within(dialog).findByText("Source lesson summary")).toBeInTheDocument();
    expect(within(dialog).getByText("Target lesson summary")).toBeInTheDocument();
    expect(within(dialog).getByText("Source personal note")).toBeInTheDocument();
    expect(within(dialog).getByText("Target personal note")).toBeInTheDocument();

    const sourceCard = within(dialog).getByRole("region", {
      name: "Merge from: Object-oriented Classes",
    });
    expect(within(sourceCard).getByText("4")).toBeInTheDocument(); // questions
    expect(within(sourceCard).getByText("1")).toBeInTheDocument(); // bookmarks
    expect(within(sourceCard).getByText("2")).toBeInTheDocument(); // highlights
    const targetCard = within(dialog).getByRole("region", { name: "Keep: Classes and Objects" });
    expect(within(targetCard).getByText("6")).toBeInTheDocument();
    expect(within(targetCard).getByText("2")).toBeInTheDocument();

    // Defaults preserve all authored content.
    const lessonGroup = within(dialog).getByRole("group", { name: "Lesson content" });
    expect(within(lessonGroup).getByRole("radio", { name: "Combine both" })).toBeChecked();
    const notesGroup = within(dialog).getByRole("group", { name: "Personal notes" });
    expect(within(notesGroup).getByRole("radio", { name: "Preserve both" })).toBeChecked();

    // Selecting another group fetches that pair's preview.
    fireEvent.click(within(dialog).getByText("Streams ↔ Java Stream API"));
    await waitFor(() =>
      expect(api.previewTopicMerge).toHaveBeenCalledWith("c1", "t4", "t3"),
    );
  });

  it("executes one merge request with the chosen options and offers undo", async () => {
    const { onChanged, onToast } = renderDialog();
    const dialog = screen.getByRole("dialog", { name: "Review duplicate topics" });
    await within(dialog).findByText("Source lesson summary");

    const lessonGroup = within(dialog).getByRole("group", { name: "Lesson content" });
    fireEvent.click(within(lessonGroup).getByRole("radio", { name: "Keep source" }));
    const notesGroup = within(dialog).getByRole("group", { name: "Personal notes" });
    fireEvent.click(within(notesGroup).getByRole("radio", { name: "Keep target" }));

    fireEvent.click(within(dialog).getByRole("button", { name: "Merge topics" }));
    await waitFor(() =>
      expect(api.mergeTopics).toHaveBeenCalledWith("c1", "t2", "t1", {
        content_mode: "keep_source",
        personal_notes_mode: "keep_target",
      }),
    );
    expect(api.mergeTopics).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith("Topics merged.", "success");

    const status = await within(dialog).findByRole("status");
    expect(status).toHaveTextContent(
      "Merged “Object-oriented Classes” into “Classes and Objects”.",
    );
    const undo = within(dialog).getByRole("button", { name: "Undo merge" });
    fireEvent.click(undo);
    await waitFor(() => expect(api.undoTopicMerge).toHaveBeenCalledWith("c1", "merge-9"));
    expect(onToast).toHaveBeenCalledWith("Merge undone.", "success");
    expect(onChanged).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(within(dialog).queryByRole("status")).not.toBeInTheDocument());
  });

  it("supports choosing which topic survives in 3+ topic groups", async () => {
    const trio: DuplicateTopicGroup[] = [
      {
        topic_ids: ["a", "b", "c"],
        titles: ["Alpha", "Beta", "Gamma"],
        reason: "Same content",
        similarity: 1,
        title_similarity: 1,
        content_similarity: 1,
      },
    ];
    const { onClose } = renderDialog({ groups: trio });
    const dialog = screen.getByRole("dialog", { name: "Review duplicate topics" });
    await waitFor(() => expect(api.previewTopicMerge).toHaveBeenCalledWith("c1", "b", "a"));

    fireEvent.change(within(dialog).getByLabelText("Source topic"), {
      target: { value: "c" },
    });
    await waitFor(() => expect(api.previewTopicMerge).toHaveBeenCalledWith("c1", "c", "a"));
    expect(within(dialog).getByLabelText("Target topic")).toHaveValue("a");

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.mergeTopics).not.toHaveBeenCalled();
  });

  it("shows preview/merge errors with retry and hides undo when no merge id is returned", async () => {
    vi.mocked(api.previewTopicMerge).mockRejectedValueOnce(new Error("preview failed"));
    const { onChanged, onClose } = renderDialog({ onChanged: vi.fn().mockRejectedValue(new Error("reload failed")) });
    const dialog = screen.getByRole("dialog", { name: "Review duplicate topics" });

    const previewAlert = await within(dialog).findByRole("alert");
    expect(previewAlert).toHaveTextContent("preview failed");
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    expect(await within(dialog).findByText("Source lesson summary")).toBeInTheDocument();

    vi.mocked(api.mergeTopics).mockRejectedValueOnce(new Error("merge failed"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Merge topics" }));
    const mergeAlert = await within(dialog).findByRole("alert");
    expect(mergeAlert).toHaveTextContent("merge failed");
    expect(onChanged).not.toHaveBeenCalled();

    // A second try succeeds without a merge_id, so no undo action is shown.
    vi.mocked(api.mergeTopics).mockResolvedValueOnce({ topic_id: "t1" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Merge topics" }));
    const status = await within(dialog).findByRole("status");
    expect(status).toHaveTextContent("Merged");
    expect(within(dialog).queryByRole("button", { name: "Undo merge" })).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Close merge review" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
