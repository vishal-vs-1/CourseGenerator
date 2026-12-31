/* CoursePage behavior tests: Materials lazily loads duplicate groups, shows a
 * compact notice, and opens the merge review dialog for a single optioned
 * merge request; reader focus mode mirrors on <body> and hides the header. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import CoursePage from "./CoursePage";

const state = vi.hoisted(() => ({
  data: null as any,
  build: null as any,
  materials: null as any,
  generateBuild: null as any,
  pushToast: vi.fn(),
}));

vi.mock("../api", () => ({
  api: {
    mergeTopics: vi.fn(),
    previewTopicMerge: vi.fn(),
    undoTopicMerge: vi.fn(),
    getDuplicateTopics: vi.fn(),
    updateCourse: vi.fn(),
  },
}));

vi.mock("../components/ToastProvider", () => ({
  useToast: () => ({ pushToast: state.pushToast }),
}));

vi.mock("../components/course/useCourseData", () => ({
  useCourseData: () => state.data,
}));

vi.mock("../components/course/useCourseBuild", () => ({
  useCourseBuild: () => state.build,
}));

vi.mock("../components/course/useCourseMaterials", () => ({
  useCourseMaterials: () => state.materials,
}));

vi.mock("../components/course/useCourseReader", async () => {
  const React = await import("react");
  return {
    useCourseReader: () => {
      const [focusMode, setFocusMode] = React.useState(false);
      return {
        focusMode,
        onToggleFocusMode: () => setFocusMode((value) => !value),
        bookmarks: new Set<string>(),
        bookmarksOnly: false,
        onToggleBookmarksOnly: vi.fn(),
        toggleBookmark: vi.fn(),
        topicQuery: "",
        setTopicQuery: vi.fn(),
        filteredTopics: [],
        activeSection: null,
        setActiveSection: vi.fn(),
        startingQuiz: false,
        onQuizTopic: vi.fn(),
        onOpenVisualSettings: vi.fn(),
        jumpToSources: vi.fn(),
      };
    },
  };
});

vi.mock("../components/course/CourseHeader", () => ({
  CourseHeader: () => <div data-testid="course-header" />,
}));

vi.mock("../components/course/TopicReader", () => ({
  TopicReader: ({
    focusMode,
    onToggleFocusMode,
  }: {
    focusMode: boolean;
    onToggleFocusMode: () => void;
  }) => (
    <div data-testid="topic-reader">
      <button type="button" onClick={onToggleFocusMode}>
        {focusMode ? "Exit focus mode" : "Focus mode"}
      </button>
    </div>
  ),
}));

vi.mock("../components/motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/motion")>();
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

vi.mock("../components/creation/AddMaterialModal", () => ({
  AddMaterialModal: () => null,
}));

vi.mock("../components/features/AskDrawer", () => ({
  AskDrawer: () => null,
}));

vi.mock("../components/features/BuildHistoryPanel", () => ({
  BuildHistoryPanel: () => null,
}));

vi.mock("../components/features/CoveragePanel", () => ({
  CoveragePanel: () => null,
}));

vi.mock("../components/features/CurationPanel", () => ({
  CurationPanel: () => null,
}));

vi.mock("../components/features/PlaylistSyncPanel", () => ({
  PlaylistSyncPanel: () => null,
}));

vi.mock("../components/features/SourcePlayer", () => ({
  SourcePlayer: () => null,
}));

vi.mock("../components/course/CourseBackupCard", () => ({
  CourseBackupCard: () => null,
}));

vi.mock("../components/course/CourseDialogs", () => ({
  EditCourseDialog: () => null,
  GenerateDialog: ({ open, build }: { open: boolean; build?: unknown }) => {
    state.generateBuild = build;
    return open ? (
      <div role="dialog" aria-label="Generation settings">
        Generate dialog
      </div>
    ) : null;
  },
}));

vi.mock("../components/course/CoursePracticeTab", () => ({
  CoursePracticeTab: () => null,
}));

vi.mock("../components/course/CourseStatusStrip", () => ({
  CourseStatusStrip: () => null,
}));

vi.mock("../components/course/EmptyCourseState", () => ({
  EmptyCourseState: () => null,
}));

vi.mock("../components/course/ModelFallbackModal", () => ({
  ModelFallbackModal: () => null,
}));

vi.mock("../components/course/QuickSetup", () => ({
  QuickSetup: () => null,
}));

vi.mock("../components/course/ReaderRail", () => ({
  ReaderRail: () => null,
}));

vi.mock("../components/course/TopicSidebar", () => ({
  TopicMobileDisclosure: () => null,
  TopicSidebar: () => null,
}));

function makeTopic(id = "t1", title = "Topic 1") {
  return { id, title, summary: "", position: 0, subtopics: [] };
}

function makeDetail(overrides: Record<string, unknown> = {}) {
  return {
    course: { id: "c1", title: "Java" },
    sources: [],
    building: false,
    topic_count: 1,
    status: "started",
    completed_topics: 0,
    read_topics: 0,
    reading_pct: 0,
    generation: { notes_current: 0, questions_total: 0 },
    build_progress: null,
    topics: [makeTopic()],
    duplicate_topics: [],
    visual_enabled: false,
    visual_timing: "after",
    visual_height: 480,
    playlist_batches: [],
    favorite: false,
    pinned: false,
    folder: null,
    cover_color: null,
    ...overrides,
  };
}

function makeBuild() {
  return {
    cancelling: false,
    buildingBusy: false,
    onCancelBuild: vi.fn(),
    setAutoBuild: vi.fn(),
    fallbackPrompt: null,
    buildModel: null,
    buildModels: [],
    modelOptions: [],
    buildModelValid: false,
    buildThinking: "medium",
    savingDefault: false,
    saveDefaultNotice: null,
    saveDefaultError: null,
    buildError: null,
    reviewMode: "standard",
    reviewerModel: "",
    reviewerThinking: "off",
    setReviewMode: vi.fn(),
    setReviewerModel: vi.fn(),
    setReviewerThinking: vi.fn(),
    onBuildModelChange: vi.fn(),
    onThinkingChange: vi.fn(),
    onSaveAsDefault: vi.fn(),
    onBuildClick: vi.fn(),
    onUseDefault: vi.fn(),
    autoBuild: false,
    onToggleAutoBuild: vi.fn(),
  };
}

function makeMaterials() {
  return {
    deadCount: 0,
    visibleSources: [],
    totalSources: 0,
    doneCount: 0,
    sourceQuery: "",
    setSourceQuery: vi.fn(),
    stateFilter: "all",
    setStateFilter: vi.fn(),
    onRetryDead: vi.fn(),
    onRetry: vi.fn(),
    onDeleteSource: vi.fn(),
    busy: false,
    addQuickMaterial: vi.fn(),
    onQuickBuild: vi.fn(),
    onToggleVisual: vi.fn(),
    onTimingChange: vi.fn(),
    onHeightChange: vi.fn(),
    onAddPictures: vi.fn(),
    onEnableVisualAndRetry: vi.fn(),
  };
}

function makeData(overrides: Record<string, unknown> = {}) {
  const detail = (overrides.detail as ReturnType<typeof makeDetail> | undefined) ?? makeDetail();
  return {
    courseId: "c1",
    view: "materials",
    setView: vi.fn(),
    detail,
    notesMap: {},
    notesLoaded: true,
    notesLoading: false,
    notesError: null,
    retryNotes: vi.fn(),
    error: null,
    refreshing: false,
    onRefresh: vi.fn(),
    selectedTopic: null,
    selectedIndex: 0,
    selectedPrev: null,
    selectedNext: null,
    selectedNote: null,
    selectedMinutes: null,
    topicQuizCount: undefined,
    showQuickSetup: false,
    setSelectedTopicId: vi.fn(),
    refreshAll: vi.fn().mockResolvedValue(undefined),
    load: vi.fn().mockResolvedValue(undefined),
    buildHistoryKey: 0,
    ...overrides,
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/courses/c1"]}>
      <CoursePage />
    </MemoryRouter>,
  );
}

function makeGroups() {
  return Array.from({ length: 3 }, (_, index) => ({
    topic_ids: [`a${index}`, `b${index}`],
    titles: [`Dup A ${index}`, `Dup B ${index}`],
    similarity: 0.92,
    title_similarity: 0.92,
    content_similarity: 0.8,
    reason: "Same normalized title",
  }));
}

function makePreview() {
  return {
    source: {
      id: "b0",
      title: "Dup B 0",
      note_summary: "Source lesson summary",
      note_section_count: 2,
      personal_note: "Source personal note",
      questions_count: 4,
      bookmarks_count: 1,
      highlights_count: 2,
      views_count: 3,
    },
    target: {
      id: "a0",
      title: "Dup A 0",
      note_summary: "Target lesson summary",
      note_section_count: 3,
      personal_note: "Target personal note",
      questions_count: 6,
      bookmarks_count: 2,
      highlights_count: 0,
      views_count: 5,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.data = makeData();
  state.build = makeBuild();
  state.materials = makeMaterials();
  state.generateBuild = null;
  document.body.classList.remove("reader-focus-mode");
  vi.mocked(api.mergeTopics).mockResolvedValue({ topic_id: "a0", merge_id: "merge-1" });
  vi.mocked(api.previewTopicMerge).mockResolvedValue(makePreview());
  vi.mocked(api.undoTopicMerge).mockResolvedValue({ ok: true });
  vi.mocked(api.getDuplicateTopics).mockResolvedValue({ groups: makeGroups() });
});

describe("CoursePage", () => {
  it("shows one compact duplicate notice and merges via the review dialog in one request", async () => {
    renderPage();

    expect(await screen.findByText("3 possible duplicate groups")).toBeInTheDocument();
    expect(screen.queryByText(/Possibly duplicate:/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Merge" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Materials" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sources" })).toBeInTheDocument();
    expect(api.getDuplicateTopics).toHaveBeenCalledWith("c1");

    fireEvent.click(screen.getByRole("button", { name: "Review →" }));
    const dialog = await screen.findByRole("dialog", { name: "Review duplicate topics" });
    expect(within(dialog).getByText("Dup A 0 ↔ Dup B 0")).toBeInTheDocument();
    expect(within(dialog).getAllByText("Same normalized title").length).toBeGreaterThan(0);
    expect(within(dialog).queryByText(/%/)).not.toBeInTheDocument();

    await waitFor(() =>
      expect(api.previewTopicMerge).toHaveBeenCalledWith("c1", "b0", "a0"),
    );
    expect(await within(dialog).findByText("Source lesson summary")).toBeInTheDocument();
    expect(within(dialog).getByText("Target lesson summary")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Merge topics" }));
    await waitFor(() => expect(api.mergeTopics).toHaveBeenCalledTimes(1));
    expect(api.mergeTopics).toHaveBeenCalledWith("c1", "b0", "a0", {
      content_mode: "combine",
      personal_notes_mode: "preserve_both",
    });
    await waitFor(() => expect(state.data.refreshAll).toHaveBeenCalled());
    expect(state.pushToast).toHaveBeenCalledWith({ message: "Topics merged.", tone: "success" });
    // Duplicate groups reload after the merge succeeds.
    await waitFor(() =>
      expect(vi.mocked(api.getDuplicateTopics).mock.calls.length).toBeGreaterThan(1),
    );
  });

  it("does not fetch duplicate suggestions outside Materials", async () => {
    state.data = makeData({ view: "learn" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("course-header")).toBeInTheDocument());
    expect(api.getDuplicateTopics).not.toHaveBeenCalled();
  });

  it("passes review state and handlers through to the Generate dialog", () => {
    const setReviewMode = vi.fn();
    const setReviewerModel = vi.fn();
    const setReviewerThinking = vi.fn();
    state.build = {
      ...makeBuild(),
      reviewMode: "thorough",
      reviewerModel: "model-b",
      reviewerThinking: "high",
      setReviewMode,
      setReviewerModel,
      setReviewerThinking,
    };
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));

    expect(state.generateBuild).toMatchObject({
      reviewMode: "thorough",
      reviewerModel: "model-b",
      reviewerThinking: "high",
      onReviewModeChange: setReviewMode,
      onReviewerModelChange: setReviewerModel,
      onReviewerThinkingChange: setReviewerThinking,
    });
  });

  it("auto-closes the Generate dialog once a build starts", () => {
    const { rerender } = renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    expect(screen.getByRole("dialog", { name: "Generation settings" })).toBeInTheDocument();

    state.data = makeData({ detail: makeDetail({ building: true }) });
    rerender(
      <MemoryRouter initialEntries={["/courses/c1"]}>
        <CoursePage />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("dialog", { name: "Generation settings" })).not.toBeInTheDocument();
  });

  it("mirrors focus mode on <body> and hides the course header until exited", () => {
    const topic = makeTopic();
    state.data = makeData({
      view: "learn",
      detail: makeDetail({ topics: [topic] }),
      selectedTopic: topic,
    });
    renderPage();

    expect(screen.getByTestId("course-header")).toBeInTheDocument();
    expect(document.body).not.toHaveClass("reader-focus-mode");

    fireEvent.click(screen.getByRole("button", { name: "Focus mode" }));
    expect(document.body).toHaveClass("reader-focus-mode");
    expect(screen.queryByTestId("course-header")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Exit focus mode" }));
    expect(document.body).not.toHaveClass("reader-focus-mode");
    expect(screen.getByTestId("course-header")).toBeInTheDocument();
  });
});
