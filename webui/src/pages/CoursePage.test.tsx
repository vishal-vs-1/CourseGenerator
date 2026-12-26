/* CoursePage behavior tests: duplicate-topic groups render in full and merge
 * every topic into the first sequentially, while reader focus mode mirrors on
 * <body> and hides the course header until exited. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import CoursePage from "./CoursePage";

const state = vi.hoisted(() => ({
  data: null as any,
  build: null as any,
  materials: null as any,
  pushToast: vi.fn(),
}));

vi.mock("../api", () => ({
  api: {
    mergeTopics: vi.fn(),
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

vi.mock("../components/motion", () => ({
  AnimatedModal: () => null,
}));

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
  GenerateDialog: () => null,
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
    archived: false,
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

beforeEach(() => {
  vi.clearAllMocks();
  state.data = makeData();
  state.build = makeBuild();
  state.materials = makeMaterials();
  document.body.classList.remove("reader-focus-mode");
  vi.mocked(api.mergeTopics).mockResolvedValue({ topic_id: "a0" });
});

describe("CoursePage", () => {
  it("renders every duplicate group and merges all topic ids into the first", async () => {
    const groups = Array.from({ length: 5 }, (_, index) => ({
      topic_ids: [`a${index}`, `b${index}`, `c${index}`],
      titles: [`Dup A ${index}`, `Dup B ${index}`, `Dup C ${index}`],
      similarity: 0.92,
      content_similarity: 0.8,
      reason: "Same normalized title",
    }));
    state.data = makeData({ detail: makeDetail({ duplicate_topics: groups }) });
    renderPage();

    expect(screen.getAllByText(/Possibly duplicate:/)).toHaveLength(5);
    expect(screen.getByRole("heading", { name: "Materials" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sources" })).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: "Merge" })[0]);
    await waitFor(() => expect(api.mergeTopics).toHaveBeenCalledTimes(2));
    expect(api.mergeTopics).toHaveBeenNthCalledWith(1, "c1", "b0", "a0");
    expect(api.mergeTopics).toHaveBeenNthCalledWith(2, "c1", "c0", "a0");
    expect(state.data.refreshAll).toHaveBeenCalled();
    expect(state.pushToast).toHaveBeenCalledWith({ message: "Topics merged.", tone: "success" });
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
