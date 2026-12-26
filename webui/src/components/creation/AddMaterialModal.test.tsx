/* AddMaterialModal regression tests: partial failure retry semantics, pending
 * composer input clearing (including pasted-text uploads), and close guards
 * while an add batch is submitting. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AddMaterialModal } from "./AddMaterialModal";

vi.mock("../creation/MaterialComposer", () => ({
  MaterialComposer: ({
    onStage,
    onPendingChange,
    disabled,
  }: {
    onStage: (item: {
      id: string;
      type: "youtube" | "website" | "text";
      url: string;
      file: null;
      captions: null;
      text?: string;
      pageStart: string;
      pageEnd: string;
    }) => { ok: boolean; error?: string };
    onPendingChange?: (
      item: {
        id: string;
        type: "website";
        url: string;
        file: null;
        captions: null;
        pageStart: string;
        pageEnd: string;
      } | null,
    ) => void;
    disabled?: boolean;
  }) => (
    <div>
      <input
        aria-label="Mock pending URL"
        disabled={disabled}
        onChange={(event) => {
          const value = event.target.value;
          onPendingChange?.(
            value
              ? {
                  id: "pending-1",
                  type: "website",
                  url: value,
                  file: null,
                  captions: null,
                  pageStart: "",
                  pageEnd: "",
                }
              : null,
          );
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          onStage({
            id: "",
            type: "youtube",
            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            file: null,
            captions: null,
            pageStart: "",
            pageEnd: "",
          })
        }
      >
        Stage video
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          onStage({
            id: "",
            type: "website",
            url: "https://example.com/post",
            file: null,
            captions: null,
            pageStart: "",
            pageEnd: "",
          })
        }
      >
        Stage site
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          onStage({
            id: "",
            type: "text",
            url: "",
            file: null,
            captions: null,
            text: "# Pasted notes\nLine two",
            pageStart: "",
            pageEnd: "",
          })
        }
      >
        Stage pasted text
      </button>
    </div>
  ),
}));

vi.mock("../creation/draft", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./draft")>();
  return {
    ...actual,
    validateMaterial: vi.fn(() => ""),
    addStagedMaterial: vi.fn(),
  };
});

import { addStagedMaterial } from "../creation/draft";

function renderModal() {
  const props = {
    courseId: "c1",
    open: true,
    onClose: vi.fn(),
    onAdded: vi.fn().mockResolvedValue(undefined),
    onToast: vi.fn(),
  };
  render(
    <MemoryRouter initialEntries={["/courses/c1"]}>
      <Routes>
        <Route path="/courses/:id" element={<AddMaterialModal {...props} />} />
        <Route path="/courses/:id/select" element={<div>Select videos</div>} />
      </Routes>
    </MemoryRouter>,
  );
  return props;
}

beforeEach(() => {
  vi.mocked(addStagedMaterial).mockReset();
});

describe("AddMaterialModal partial failures", () => {
  it("drops successful materials and retries only the failed one", async () => {
    vi.mocked(addStagedMaterial)
      .mockResolvedValueOnce({ kind: "added", title: "Video" })
      .mockRejectedValueOnce(new Error("Bad website"))
      .mockResolvedValueOnce({ kind: "added", title: "Site" });
    const props = renderModal();

    fireEvent.click(screen.getByRole("button", { name: "Stage video" }));
    fireEvent.click(screen.getByRole("button", { name: "Stage site" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/could not be added/);
    });
    expect(screen.queryByText("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).not.toBeInTheDocument();
    expect(screen.getByText("https://example.com/post")).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(addStagedMaterial).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(props.onClose).toHaveBeenCalledTimes(1);
    });
    expect(addStagedMaterial).toHaveBeenCalledTimes(3);
    expect(vi.mocked(addStagedMaterial).mock.calls[2][1]).toMatchObject({
      type: "website",
      url: "https://example.com/post",
    });
    expect(props.onToast).toHaveBeenCalledWith("Added 1 material.", "success");
  });

  it("clears pending typed input after staging it so a retry never duplicates it", async () => {
    vi.mocked(addStagedMaterial)
      .mockRejectedValueOnce(new Error("Bad pending site"))
      .mockResolvedValueOnce({ kind: "added", title: "Site" });
    const props = renderModal();

    fireEvent.change(screen.getByLabelText("Mock pending URL"), {
      target: { value: "https://example.com/pending" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/could not be added/);
    });
    expect(addStagedMaterial).toHaveBeenCalledTimes(1);
    expect(vi.mocked(addStagedMaterial).mock.calls[0][1]).toMatchObject({
      type: "website",
      url: "https://example.com/pending",
    });
    // The composer remounted empty, so only the failed staged row remains.
    expect(screen.getByLabelText("Mock pending URL")).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(props.onClose).toHaveBeenCalledTimes(1);
    });
    expect(addStagedMaterial).toHaveBeenCalledTimes(2);
    expect(vi.mocked(addStagedMaterial).mock.calls[1][1]).toMatchObject({
      type: "website",
      url: "https://example.com/pending",
    });
  });

  it("stages pasted text material content for upload", async () => {
    vi.mocked(addStagedMaterial).mockResolvedValueOnce({ kind: "added", title: "Text" });
    const props = renderModal();
    fireEvent.click(screen.getByRole("button", { name: "Stage pasted text" }));
    expect(screen.getByText("Pasted notes")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addStagedMaterial).mock.calls[0][1]).toMatchObject({
      type: "text",
      text: "# Pasted notes\nLine two",
    });
  });

  it("ignores Escape and backdrop clicks while an add request is in flight", async () => {
    const pending: { resolve: ((value: { kind: "added"; title: string }) => void) | null } = {
      resolve: null,
    };
    vi.mocked(addStagedMaterial).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          pending.resolve = resolve;
        }),
    );
    const props = renderModal();
    fireEvent.click(screen.getByRole("button", { name: "Stage video" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => expect(addStagedMaterial).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close dialog" })).toBeDisabled();

    fireEvent.keyDown(document.body, { key: "Escape" });
    const backdrop = document.querySelector('.fixed.inset-0 > [aria-hidden="true"]');
    expect(backdrop).not.toBeNull();
    if (backdrop) fireEvent.click(backdrop);
    expect(props.onClose).not.toHaveBeenCalled();

    pending.resolve?.({ kind: "added", title: "Video" });
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
  });
});
