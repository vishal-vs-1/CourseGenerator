/* Behavior tests for PersonalNotesPanel: load on topic change, manual save,
 * debounced autosave, failure retry without an automatic retry loop, and
 * separate persistence from generated notes (mocked api, no network). */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import { PersonalNotesPanel } from "./PersonalNotesPanel";

vi.mock("../../api", () => ({
  api: {
    getPersonalNote: vi.fn(),
    savePersonalNote: vi.fn(),
  },
}));

beforeEach(() => {
  vi.mocked(api.getPersonalNote).mockResolvedValue({
    topic_id: "t1",
    content: "Existing note",
    updated_at: "2026-01-01T00:00:00Z",
  });
  vi.mocked(api.savePersonalNote).mockImplementation(async (_courseId, topicId, content) => ({
    topic_id: topicId,
    content,
    updated_at: "2026-01-02T00:00:00Z",
  }));
});

describe("PersonalNotesPanel", () => {
  it("loads the topic note and saves edits with the Save button", async () => {
    render(<PersonalNotesPanel courseId="course-1" topicId="t1" autosaveDelayMs={5000} />);

    expect(screen.getByRole("heading", { name: "My notes" })).toBeInTheDocument();
    const textarea = await screen.findByLabelText("My notes for this topic");
    expect(textarea).toHaveValue("Existing note");
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    fireEvent.change(textarea, { target: { value: "Updated personal note" } });
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).not.toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.savePersonalNote).toHaveBeenCalledWith(
        "course-1",
        "t1",
        "Updated personal note",
      ),
    );
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("autosaves after the debounce window", async () => {
    render(<PersonalNotesPanel courseId="course-1" topicId="t1" autosaveDelayMs={20} />);
    const textarea = await screen.findByLabelText("My notes for this topic");

    fireEvent.change(textarea, { target: { value: "Autosaved thought" } });
    await waitFor(() =>
      expect(api.savePersonalNote).toHaveBeenCalledWith("course-1", "t1", "Autosaved thought"),
    );
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("reloads when the topic changes", async () => {
    const { rerender } = render(
      <PersonalNotesPanel courseId="course-1" topicId="t1" autosaveDelayMs={5000} />,
    );
    expect(await screen.findByLabelText("My notes for this topic")).toHaveValue("Existing note");

    vi.mocked(api.getPersonalNote).mockResolvedValueOnce({
      topic_id: "t2",
      content: "",
      updated_at: null,
    });
    rerender(<PersonalNotesPanel courseId="course-1" topicId="t2" autosaveDelayMs={5000} />);
    await waitFor(() =>
      expect(api.getPersonalNote).toHaveBeenLastCalledWith("course-1", "t2"),
    );
    expect(await screen.findByLabelText("My notes for this topic")).toHaveValue("");
  });

  it("shows a load error with a working Retry action", async () => {
    vi.mocked(api.getPersonalNote).mockRejectedValueOnce(new Error("offline"));
    render(<PersonalNotesPanel courseId="course-1" topicId="t1" autosaveDelayMs={5000} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByLabelText("My notes for this topic")).toHaveValue("Existing note");
    expect(api.getPersonalNote).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed save, does not autosave-loop, and recovers on Retry", async () => {
    vi.mocked(api.savePersonalNote).mockRejectedValueOnce(new Error("disk full"));
    render(<PersonalNotesPanel courseId="course-1" topicId="t1" autosaveDelayMs={15} />);
    const textarea = await screen.findByLabelText("My notes for this topic");

    fireEvent.change(textarea, { target: { value: "Important thought" } });
    expect(await screen.findByText(/Couldn't save your notes: disk full/)).toBeInTheDocument();
    expect(textarea).toHaveValue("Important thought");

    // Give the debounce several chances; a failed attempt must not retry itself.
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    expect(api.savePersonalNote).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(api.savePersonalNote).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });
});
