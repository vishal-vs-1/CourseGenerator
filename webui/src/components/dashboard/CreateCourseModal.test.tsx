/* Component tests for the unified CreateCourseModal.
 *
 * Responsibilities:
 * - Verify create + sequential add flow across multiple material types,
 *   duplicate YouTube blocking, bare-course creation, createCourse failure,
 *   partial-add failure toasts, playlist handoff navigation, advanced prefs
 *   persistence/prefill, PDF preview object-URL revocation, drag/drop
 *   auto-detection, validation, Escape/backdrop close behavior, and backup
 *   import error handling.
 *
 * Boundaries:
 * - `../../api` is fully mocked; MemoryRouter renders a probe Select route.
 *   No network, backend, or real timers are involved.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { PlaylistItem, SourceItem } from "../../types";
import { CREATE_PREFS_KEY } from "../creation/draft";
import CreateCourseModal from "./CreateCourseModal";

vi.mock("../../api", () => ({
  api: {
    createCourse: vi.fn(),
    setCourseVisual: vi.fn(),
    addYouTube: vi.fn(),
    uploadPdf: vi.fn(),
    uploadVideo: vi.fn(),
    addArticle: vi.fn(),
    uploadAudio: vi.fn(),
    uploadText: vi.fn(),
  },
}));

/** Build a SourceItem payload returned by the mocked API. */
function makeSource(title: string): SourceItem {
  return {
    id: "src-1",
    course_id: "new-1",
    kind: "youtube_video",
    title,
    location: "",
    duration_s: null,
    page_count: null,
    page_start: null,
    page_end: null,
    file_url: null,
    job: null,
  };
}

/** Build one playlist item for the handoff payload. */
function makePlaylistItem(index: number): PlaylistItem {
  return {
    index,
    video_id: `vid-${index}`,
    title: `Lesson ${index + 1}`,
    duration_s: 300,
    thumbnail_url: null,
  };
}

/** Route probe that exposes what SelectPage would receive. */
function SelectProbe() {
  const { courseId = "" } = useParams();
  const location = useLocation();
  const state = (location.state as { items?: PlaylistItem[]; url?: string } | null) ?? null;
  return (
    <div>
      <h1>Select videos</h1>
      <p data-testid="select-course">{courseId}</p>
      <p data-testid="select-url">{state?.url ?? ""}</p>
      <p data-testid="select-items">{state?.items?.length ?? 0}</p>
      <p data-testid="select-search">{location.search}</p>
    </div>
  );
}

interface HarnessProps {
  defaultVisualEnabled?: boolean;
  onClose?: () => void;
  onCreated?: (courseId: string) => void;
  onImport?: (file: File) => Promise<void>;
  onToast?: (message: string, tone?: "success" | "info" | "error") => void;
}

/** Controlled host reproducing the Dashboard props contract. */
function Harness({
  defaultVisualEnabled = false,
  onClose,
  onCreated,
  onImport,
  onToast,
}: HarnessProps) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open create dialog
      </button>
      <CreateCourseModal
        open={open}
        onClose={() => {
          setOpen(false);
          onClose?.();
        }}
        onCreated={(courseId) => onCreated?.(courseId)}
        onImport={onImport ?? (async () => undefined)}
        onToast={onToast}
        defaultVisualEnabled={defaultVisualEnabled}
      />
    </div>
  );
}

/** Render a harness inside a MemoryRouter with a Select-page probe route. */
function renderHarness(props: HarnessProps = {}) {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<Harness {...props} />} />
        <Route path="/courses/:courseId/select" element={<SelectProbe />} />
        <Route path="/courses/:courseId" element={<p>Course workspace</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

/** Base resolved values for every API method used by the modal. */
function mockDefaultApi() {
  vi.mocked(api.createCourse).mockResolvedValue({
    id: "new-1",
    title: "Course",
    visual_enabled: false,
  });
  vi.mocked(api.setCourseVisual).mockResolvedValue({
    visual_enabled: false,
    visual_timing: "after",
    visual_height: 480,
  });
  vi.mocked(api.addYouTube).mockResolvedValue({ type: "single", source: makeSource("Video") });
  vi.mocked(api.uploadPdf).mockResolvedValue({ source: makeSource("PDF") });
  vi.mocked(api.uploadVideo).mockResolvedValue({ source: makeSource("Video") });
  vi.mocked(api.addArticle).mockResolvedValue({ source: makeSource("Article") });
  vi.mocked(api.uploadAudio).mockResolvedValue({ source: makeSource("Audio") });
  vi.mocked(api.uploadText).mockResolvedValue({ source: makeSource("Text") });
}

let createObjectURLMock: ReturnType<typeof vi.fn>;
let revokeObjectURLMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockDefaultApi();
  createObjectURLMock = vi.fn(() => "blob:mock-preview");
  revokeObjectURLMock = vi.fn();
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createObjectURLMock,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeObjectURLMock,
  });
});

describe("CreateCourseModal", () => {
  it("renders the accessible dialog and validates the required course name", async () => {
    renderHarness();
    const dialog = await screen.findByRole("dialog", { name: "New course" });
    expect(within(dialog).getByRole("heading", { name: "New course" })).toBeInTheDocument();

    for (const label of ["YouTube", "PDF", "Video", "Website", "Audio", "Text / Markdown"]) {
      expect(within(dialog).getByRole("tab", { name: label })).toBeInTheDocument();
    }
    expect(within(dialog).getByRole("tab", { name: "YouTube" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(dialog).queryByText(/No materials staged yet/i)).not.toBeInTheDocument();
    // Material list stays hidden until at least one material is staged.
    expect(within(dialog).queryByRole("region", { name: "Materials" })).not.toBeInTheDocument();
    // Extract slide text is visible immediately; OCR timing lives in Advanced.
    expect(within(dialog).getByRole("checkbox", { name: /Extract slide text/i })).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("OCR timing")).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText("Enter a course name.")).toBeInTheDocument();
    expect(api.createCourse).not.toHaveBeenCalled();
  });

  it("stages pasted text and uploads it as a Markdown File without a backend change", async () => {
    const onCreated = vi.fn();
    renderHarness({ onCreated });
    await screen.findByRole("dialog", { name: "New course" });
    fireEvent.change(screen.getByLabelText("Course name"), {
      target: { value: "Rust Notes" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "Text / Markdown" }));
    fireEvent.change(screen.getByLabelText("Or paste text"), {
      target: { value: "# Rust Notes\nOwnership rules" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));

    expect(screen.getByText("Rust Notes")).toBeInTheDocument();
    expect(screen.getByText("Pasted text · 28 characters")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Materials" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("new-1"));

    expect(api.uploadText).toHaveBeenCalledTimes(1);
    const uploaded = vi.mocked(api.uploadText).mock.calls[0][1];
    expect(uploaded).toBeInstanceOf(File);
    expect(uploaded.name).toBe("pasted-text.md");
    expect(uploaded.type).toBe("text/markdown");
    expect(uploaded.size).toBeGreaterThan(0);
  });

  it("stages multiple material types and adds them in order after creating the course", async () => {
    const onCreated = vi.fn();
    const onToast = vi.fn();
    renderHarness({ onCreated, onToast });

    const titleInput = await screen.findByLabelText("Course name");
    fireEvent.change(titleInput, { target: { value: "Operating Systems" } });

    fireEvent.change(screen.getByLabelText("Link"), {
      target: { value: "https://www.youtube.com/watch?v=abc123XYZ00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));

    fireEvent.click(screen.getByRole("tab", { name: "PDF" }));
    const pdfFile = new File(["%PDF-1.4"], "operating-systems.pdf", {
      type: "application/pdf",
      lastModified: 10,
    });
    fireEvent.change(screen.getByLabelText("Choose PDF file"), {
      target: { files: [pdfFile] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));

    fireEvent.click(screen.getByRole("tab", { name: "Website" }));
    fireEvent.change(screen.getByLabelText("Link"), {
      target: { value: "https://example.com/blog/rust-ownership" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));

    fireEvent.click(screen.getByRole("tab", { name: "Text / Markdown" }));
    const notesFile = new File(["# Notes"], "lecture-notes.md", { type: "text/markdown" });
    fireEvent.change(screen.getByLabelText("Choose text file"), {
      target: { files: [notesFile] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));

    expect(screen.getByText("(4)")).toBeInTheDocument();
    expect(screen.getByText("https://www.youtube.com/watch?v=abc123XYZ00")).toBeInTheDocument();
    expect(screen.getByText("operating-systems.pdf")).toBeInTheDocument();
    expect(screen.getByText("https://example.com/blog/rust-ownership")).toBeInTheDocument();
    expect(screen.getByText("lecture-notes.md")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("new-1"));

    expect(api.createCourse).toHaveBeenCalledWith("Operating Systems", false);
    expect(api.setCourseVisual).toHaveBeenCalledWith("new-1", false, "after", 480);
    expect(api.addYouTube).toHaveBeenCalledWith(
      "new-1",
      "https://www.youtube.com/watch?v=abc123XYZ00",
    );
    expect(api.uploadPdf).toHaveBeenCalledWith("new-1", pdfFile);
    expect(api.addArticle).toHaveBeenCalledWith(
      "new-1",
      "https://example.com/blog/rust-ownership",
    );
    expect(api.uploadText).toHaveBeenCalledWith("new-1", notesFile);

    // Sequential order: create -> apply OCR -> adds in queue order.
    const createOrder = vi.mocked(api.createCourse).mock.invocationCallOrder[0];
    const visualOrder = vi.mocked(api.setCourseVisual).mock.invocationCallOrder[0];
    const youtubeOrder = vi.mocked(api.addYouTube).mock.invocationCallOrder[0];
    const pdfOrder = vi.mocked(api.uploadPdf).mock.invocationCallOrder[0];
    const articleOrder = vi.mocked(api.addArticle).mock.invocationCallOrder[0];
    const textOrder = vi.mocked(api.uploadText).mock.invocationCallOrder[0];
    expect(createOrder).toBeLessThan(visualOrder);
    expect(visualOrder).toBeLessThan(youtubeOrder);
    expect(youtubeOrder).toBeLessThan(pdfOrder);
    expect(pdfOrder).toBeLessThan(articleOrder);
    expect(articleOrder).toBeLessThan(textOrder);

    expect(onToast).toHaveBeenCalledWith(
      "Created “Operating Systems” and added 4 materials.",
      "success",
    );
  });

  it("auto-suggests the course name from the first staged material", async () => {
    renderHarness();
    const titleInput = (await screen.findByLabelText("Course name")) as HTMLInputElement;
    expect(titleInput.value).toBe("");

    fireEvent.click(screen.getByRole("tab", { name: "PDF" }));
    const pdfFile = new File(["%PDF-1.4"], "operating_systems_101.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(screen.getByLabelText("Choose PDF file"), {
      target: { files: [pdfFile] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));

    await waitFor(() => expect(titleInput.value).toBe("Operating Systems 101"));
    expect(screen.getByText(/Suggested from your material/i)).toBeInTheDocument();

    // A second material does not replace the suggestion from the first.
    fireEvent.click(screen.getByRole("tab", { name: "YouTube" }));
    fireEvent.change(screen.getByLabelText("Link"), {
      target: { value: "https://youtu.be/abc123XYZ00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));
    expect(titleInput.value).toBe("Operating Systems 101");
  });

  it("does not overwrite a user-typed course name when staging material", async () => {
    renderHarness();
    const titleInput = (await screen.findByLabelText("Course name")) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "My Custom Title" } });
    fireEvent.change(screen.getByLabelText("Link"), {
      target: { value: "https://youtu.be/abc123XYZ00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));
    expect(titleInput.value).toBe("My Custom Title");
  });

  it("blocks duplicate YouTube URLs before submission", async () => {
    renderHarness();
    const urlInput = await screen.findByLabelText("Link");
    fireEvent.change(urlInput, {
      target: { value: "https://www.youtube.com/watch?v=abc123XYZ00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));

    // Same video expressed as a youtu.be short link with a tracking param.
    fireEvent.change(urlInput, { target: { value: "https://youtu.be/abc123XYZ00?si=abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));
    expect(
      await screen.findByText("That YouTube URL is already in your materials."),
    ).toBeInTheDocument();
    // The rejected duplicate did not clear the field or add a second row.
    expect((urlInput as HTMLInputElement).value).toBe("https://youtu.be/abc123XYZ00?si=abc");
    expect(screen.getByRole("button", { name: /Remove https:\/\/www.youtube.com/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove https:\/\/youtu.be/ })).not.toBeInTheDocument();

    // A different video is accepted and clears the composer for the next URL.
    fireEvent.change(urlInput, { target: { value: "https://youtu.be/zzz999ZZZ99" } });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));
    expect(screen.getByText("(2)")).toBeInTheDocument();
    expect((urlInput as HTMLInputElement).value).toBe("");
  });

  it("creates a bare course when no materials are staged", async () => {
    const onCreated = vi.fn();
    const onToast = vi.fn();
    renderHarness({ onCreated, onToast });
    fireEvent.change(await screen.findByLabelText("Course name"), {
      target: { value: "Empty Course" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("new-1"));
    expect(api.createCourse).toHaveBeenCalledWith("Empty Course", false);
    expect(api.addYouTube).not.toHaveBeenCalled();
    expect(api.uploadPdf).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith("Created “Empty Course”.", "success");
  });

  it("adds a pasted link that was never queued", async () => {
    const onCreated = vi.fn();
    renderHarness({ onCreated });
    fireEvent.change(await screen.findByLabelText("Course name"), {
      target: { value: "Pasted" },
    });
    fireEvent.change(screen.getByLabelText("Link"), {
      target: { value: "https://youtu.be/abc123XYZ00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("new-1"));
    expect(api.addYouTube).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.addYouTube).mock.calls[0][1]).toBe("https://youtu.be/abc123XYZ00");
  });

  it("reports an invalid unqueued link instead of creating an empty course", async () => {
    renderHarness();
    fireEvent.change(await screen.findByLabelText("Course name"), {
      target: { value: "Broken" },
    });
    fireEvent.change(screen.getByLabelText("Link"), { target: { value: "not a link" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(api.createCourse).not.toHaveBeenCalled();
  });

  it("stays open and shows an inline error when course creation fails", async () => {
    const onCreated = vi.fn();
    const onToast = vi.fn();
    vi.mocked(api.createCourse).mockRejectedValueOnce(new Error("title is required"));
    renderHarness({ onCreated, onToast });

    fireEvent.change(await screen.findByLabelText("Course name"), {
      target: { value: "Broken" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText("title is required")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "New course" })).toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
    expect(api.setCourseVisual).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create" })).not.toBeDisabled(),
    );
  });

  it("toasts partial add failures and still calls onCreated", async () => {
    const onCreated = vi.fn();
    const onToast = vi.fn();
    vi.mocked(api.addArticle).mockRejectedValueOnce(new Error("URL is blocked"));
    renderHarness({ onCreated, onToast });

    fireEvent.change(await screen.findByLabelText("Course name"), {
      target: { value: "Partial" },
    });
    fireEvent.change(screen.getByLabelText("Link"), {
      target: { value: "https://youtu.be/abc123XYZ00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));

    fireEvent.click(screen.getByRole("tab", { name: "Website" }));
    fireEvent.change(screen.getByLabelText("Link"), {
      target: { value: "https://example.com/blocked" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));

    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("new-1"));

    expect(api.addYouTube).toHaveBeenCalledTimes(1);
    expect(api.addArticle).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith(
      "Created “Partial”, but 1 material could not be added: https://example.com/blocked — URL is blocked",
      "error",
    );
  });

  it("navigates to Select with playlist state and url query on playlist handoff", async () => {
    const onCreated = vi.fn();
    const onClose = vi.fn();
    const playlistItems = [makePlaylistItem(0), makePlaylistItem(1)];
    vi.mocked(api.addYouTube).mockResolvedValueOnce({
      type: "playlist",
      items: playlistItems,
    });
    const url = "https://www.youtube.com/playlist?list=PL42";
    renderHarness({ onCreated, onClose });

    fireEvent.change(await screen.findByLabelText("Course name"), {
      target: { value: "Playlist Course" },
    });
    fireEvent.change(screen.getByLabelText("Link"), { target: { value: url } });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByTestId("select-course")).toHaveTextContent("new-1");
    expect(screen.getByTestId("select-url")).toHaveTextContent(url);
    expect(screen.getByTestId("select-items")).toHaveTextContent("2");
    expect(screen.getByTestId("select-search").textContent).toBe(
      `?url=${encodeURIComponent(url)}`,
    );
    expect(api.addYouTube).toHaveBeenCalledWith("new-1", url);
    // Handoff closes the modal directly and routes to Select; the host's
    // onCreated navigation is skipped so it cannot override the Select route.
    expect(onClose).toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("remembers advanced options in cg-create-prefs and prefills the next open", async () => {
    const onCreated = vi.fn();
    const first = renderHarness({ onCreated });

    expect(await screen.findByRole("dialog", { name: "New course" })).toBeInTheDocument();
    // Extract slide text is always visible; timing/quality stay behind Advanced.
    const visualCheckbox = screen.getByRole("checkbox", { name: /Extract slide text/i });
    expect(visualCheckbox).not.toBeChecked();
    expect(screen.queryByLabelText("OCR timing")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Advanced options/i }));
    fireEvent.click(screen.getByText("OCR details"));
    expect(visualCheckbox).not.toBeChecked();
    expect(screen.getByLabelText("OCR timing")).toBeDisabled();
    expect(screen.getByLabelText("OCR video height")).toBeDisabled();

    fireEvent.click(visualCheckbox);
    fireEvent.change(screen.getByLabelText("OCR timing"), { target: { value: "during" } });
    fireEvent.change(screen.getByLabelText("OCR video height"), { target: { value: "720" } });
    fireEvent.click(screen.getByRole("tab", { name: "PDF" }));
    fireEvent.change(screen.getByLabelText("Course name"), {
      target: { value: "Prefs Course" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("new-1"));

    expect(api.createCourse).toHaveBeenCalledWith("Prefs Course", true);
    expect(api.setCourseVisual).toHaveBeenCalledWith("new-1", true, "during", 720);
    expect(JSON.parse(window.localStorage.getItem(CREATE_PREFS_KEY) ?? "{}")).toEqual({
      visualEnabled: true,
      visualTiming: "during",
      visualHeight: 720,
      lastSourceType: "pdf",
    });

    first.unmount();
    renderHarness({ defaultVisualEnabled: false });
    await screen.findByRole("dialog", { name: "New course" });
    // Last used source type is restored.
    expect(screen.getByRole("tab", { name: "PDF" })).toHaveAttribute("aria-selected", "true");
    // PDF-only drafts hide the video-only OCR timing/quality advanced section.
    expect(screen.queryByRole("button", { name: /Advanced options/i })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Extract slide text/i })).toBeChecked();
    // Switching to a video material brings back the restored video OCR prefs.
    fireEvent.click(screen.getByRole("tab", { name: "YouTube" }));
    fireEvent.click(screen.getByRole("button", { name: /Advanced options/i }));
    fireEvent.click(screen.getByText("OCR details"));
    expect(screen.getByLabelText("OCR timing")).toHaveValue("during");
    expect(screen.getByLabelText("OCR video height")).toHaveValue("720");
  });

  it("uses a fixed dialog width and hides video-only OCR controls for PDF drafts", async () => {
    renderHarness();
    const dialog = await screen.findByRole("dialog", { name: "New course" });
    expect(dialog.className).toContain("!w-[min(94vw,42rem)]");

    const visualCheckbox = screen.getByRole("checkbox", { name: /Extract slide text/i });
    fireEvent.click(visualCheckbox);
    fireEvent.click(screen.getByRole("button", { name: /Advanced options/i }));
    fireEvent.click(screen.getByText("OCR details"));
    expect(screen.getByLabelText("OCR timing")).toBeInTheDocument();
    expect(screen.getByLabelText("OCR video height")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "PDF" }));
    expect(screen.queryByRole("button", { name: /Advanced options/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("OCR timing")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("OCR video height")).not.toBeInTheDocument();

    // Staging a PDF keeps the video-only OCR details hidden.
    const pdfFile = new File(["%PDF-1.4"], "guide.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Choose PDF file"), {
      target: { files: [pdfFile] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));
    expect(screen.queryByRole("button", { name: /Advanced options/i })).not.toBeInTheDocument();

    // Adding a video material makes the video OCR details relevant again.
    fireEvent.click(screen.getByRole("tab", { name: "Video" }));
    expect(screen.getByRole("button", { name: /Advanced options/i })).toBeInTheDocument();
  });

  it("prefills Visual OCR from defaultVisualEnabled when no prefs are stored", async () => {
    renderHarness({ defaultVisualEnabled: true });
    await screen.findByRole("dialog", { name: "New course" });
    // Visible above Advanced options without expanding anything.
    expect(screen.getByRole("checkbox", { name: /Extract slide text/i })).toBeChecked();
    expect(screen.queryByLabelText("OCR timing")).not.toBeInTheDocument();
    expect(window.localStorage.getItem(CREATE_PREFS_KEY)).toBeNull();
  });

  it("previews a PDF through an object URL and revokes it on close/unmount", async () => {
    const view = renderHarness();
    await screen.findByRole("dialog", { name: "New course" });
    fireEvent.click(screen.getByRole("tab", { name: "PDF" }));
    const pdfFile = new File(["%PDF-1.4"], "book.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Choose PDF file"), {
      target: { files: [pdfFile] },
    });

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const frame = await screen.findByTitle("PDF preview: book.pdf");
    expect(frame).toHaveAttribute("src", "blob:mock-preview");
    expect(createObjectURLMock).toHaveBeenCalledWith(pdfFile);
    expect(screen.getByRole("link", { name: /Open in new tab/i })).toHaveAttribute(
      "href",
      "blob:mock-preview",
    );
    expect(revokeObjectURLMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Hide preview" }));
    expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:mock-preview");
    expect(screen.queryByTitle("PDF preview: book.pdf")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByTitle("PDF preview: book.pdf");
    expect(createObjectURLMock).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(2);
  });

  it("auto-detects dropped PDF/video files, accepts captions, and removes queue items", async () => {
    renderHarness();
    await screen.findByRole("dialog", { name: "New course" });
    const panel = screen.getByRole("tabpanel");

    const pdfFile = new File(["%PDF-1.4"], "dropped-guide.pdf", {
      type: "application/pdf",
      lastModified: 3,
    });
    fireEvent.dragOver(panel, { dataTransfer: { files: [pdfFile] } });
    fireEvent.drop(panel, { dataTransfer: { files: [pdfFile] } });
    expect(screen.getByRole("tab", { name: "PDF" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("dropped-guide.pdf")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));
    expect(screen.queryByLabelText(/From page/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove dropped-guide.pdf" }));
    expect(screen.queryByText(/No materials staged yet/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Video" }));
    const captionsFile = new File(["WEBVTT"], "lesson.vtt", { type: "text/vtt" });
    fireEvent.drop(screen.getByRole("tabpanel"), {
      dataTransfer: { files: [captionsFile] },
    });
    expect(screen.getByText("lesson.vtt")).toBeInTheDocument();

    const videoFile = new File(["video-bytes"], "lesson.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByLabelText("Choose video file"), {
      target: { files: [videoFile] },
    });
    // Video preview uses a native player backed by a revocable object URL.
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const player = await screen.findByLabelText("Video preview: lesson.mp4");
    expect(player).toHaveAttribute("src", "blob:mock-preview");
    fireEvent.click(screen.getByRole("button", { name: "Hide preview" }));
    expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:mock-preview");

    fireEvent.click(screen.getByRole("button", { name: "Add another material" }));
    expect(screen.getByText("lesson.mp4")).toBeInTheDocument();
    expect(screen.getByText(/captions lesson.vtt/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove lesson.mp4" })).toBeInTheDocument();
  });

  it("closes on Cancel and Escape (even from an input) but locks while submitting", async () => {
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const pending: {
      resolve: ((value: { id: string; title: string; visual_enabled: boolean }) => void) | null;
    } = { resolve: null };
    vi.mocked(api.createCourse).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          pending.resolve = resolve;
        }),
    );
    renderHarness({ onClose, onCreated });

    await screen.findByRole("dialog", { name: "New course" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "New course" })).not.toBeInTheDocument(),
    );

    // Reopen: Escape from a focused input closes the dialog.
    fireEvent.click(screen.getByRole("button", { name: "Open create dialog" }));
    const titleInput = await screen.findByLabelText("Course name");
    titleInput.focus();
    fireEvent.keyDown(titleInput, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "New course" })).not.toBeInTheDocument(),
    );

    // Reopen: while a create request is pending, Escape and Cancel are ignored.
    fireEvent.click(screen.getByRole("button", { name: "Open create dialog" }));
    const slowTitle = await screen.findByLabelText("Course name");
    fireEvent.change(slowTitle, { target: { value: "Slow Course" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(api.createCourse).toHaveBeenCalledTimes(1));
    const createButton = screen.getByRole("button", { name: "Create" });
    expect(createButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(slowTitle, { key: "Escape" });
    fireEvent.keyDown(slowTitle, { key: "Escape", bubbles: true });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(2);

    await act(async () => {
      pending.resolve?.({ id: "new-1", title: "Slow Course", visual_enabled: false });
    });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("new-1"));
  });

  it("no longer shows backup import in the creation modal", async () => {
    renderHarness();
    await screen.findByRole("dialog", { name: "New course" });
    expect(screen.queryByLabelText("Import backup file")).not.toBeInTheDocument();
  });
});
