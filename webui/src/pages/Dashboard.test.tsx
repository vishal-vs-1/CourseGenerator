/* Dashboard behavior tests: simplified Library header, compact course cards
 * with reading progress only, filters/archive menu, live build signals,
 * Continue row, Grid/List persistence, library import, and course menu actions. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type {
  BuildProgress,
  CourseProgress,
  CourseSummary,
  SessionSummary,
  SettingsStatus,
} from "../types";
import Dashboard from "./Dashboard";

vi.mock("../api", () => ({
  api: {
    listCourses: vi.fn(),
    activeBuilds: vi.fn(),
    getSettings: vi.fn(),
    getProgress: vi.fn(),
    createCourse: vi.fn(),
    importCourse: vi.fn(),
    deleteCourse: vi.fn(),
    updateCourse: vi.fn(),
    exportJsonUrl: vi.fn(),
  },
}));

vi.mock("../components/dashboard/CreateCourseModal", () => ({
  CreateCourseModal: ({
    open,
    onClose,
    onCreated,
    defaultVisualEnabled,
  }: {
    open: boolean;
    onClose: () => void;
    onCreated: (courseId: string) => void;
    defaultVisualEnabled?: boolean;
  }) =>
    open ? (
      <div role="dialog" aria-label="New course" data-default-visual={String(Boolean(defaultVisualEnabled))}>
        <button type="button" onClick={onClose}>
          Close new course dialog
        </button>
        <button type="button" onClick={() => onCreated("new-3")}>
          Simulate created course
        </button>
      </div>
    ) : null,
}));

const BASE_COURSE: CourseSummary = {
  id: "c1",
  title: "Java Fundamentals",
  visual_enabled: false,
  visual_timing: "fixed",
  visual_height: 720,
  source_count: 80,
  topic_count: 55,
  job_counts: {},
  status: "started",
  completed_topics: 12,
  favorite: false,
  pinned: false,
  archived: false,
  folder: null,
  cover_color: null,
  question_count: 165,
  questions_mastered: 69,
  questions_seen: 90,
  questions_missed: 4,
  mastery_pct: 42,
  read_topics: 12,
  mastered_topics: 40,
  reading_pct: 22,
  coverage_pct: 55,
  accuracy_pct: 77,
  weak_topic_count: 2,
  full_quiz_best_score: 72,
  full_quiz_latest_score: 72,
  full_quiz_count: 1,
  mixed_sample_best_score: null,
  mixed_sample_latest_score: null,
  mixed_sample_avg_score: null,
  mixed_sample_count: 0,
  sessions_submitted: 1,
  has_draft_session: false,
  last_studied_at: null,
  remaining_read_minutes: 18,
  best_score: 100,
};

function makeCourse(overrides: Partial<CourseSummary> = {}): CourseSummary {
  return { ...BASE_COURSE, ...overrides };
}

function makeSettings(configured = true): SettingsStatus {
  return {
    key_configured: configured,
    env_key: configured,
    stored_model: configured ? "test/model" : null,
    env_model: "test/model",
    thinking_mode: "default",
    models: ["test/model"],
    model_catalog: [],
    model_error: "",
    configured,
  };
}

function makeProgress(
  course: CourseSummary,
  overrides: Partial<CourseProgress> = {},
): CourseProgress {
  return {
    course_id: course.id,
    status: course.status,
    completed_topics: course.completed_topics,
    topic_count: course.topic_count,
    next_topic_id: null,
    topics: [],
    sessions: [],
    question_count: course.question_count,
    questions_mastered: course.questions_mastered,
    questions_seen: course.questions_seen,
    questions_missed: course.questions_missed,
    mastery_pct: course.mastery_pct,
    read_topics: course.read_topics,
    mastered_topics: course.mastered_topics,
    reading_pct: course.reading_pct,
    coverage_pct: course.coverage_pct,
    accuracy_pct: course.accuracy_pct,
    weak_topic_count: course.weak_topic_count,
    full_quiz_best_score: course.full_quiz_best_score,
    full_quiz_latest_score: course.full_quiz_latest_score,
    full_quiz_count: course.full_quiz_count,
    mixed_sample_best_score: course.mixed_sample_best_score,
    mixed_sample_latest_score: course.mixed_sample_latest_score,
    mixed_sample_avg_score: course.mixed_sample_avg_score,
    mixed_sample_count: course.mixed_sample_count,
    sessions_submitted: course.sessions_submitted,
    has_draft_session: course.has_draft_session,
    last_studied_at: course.last_studied_at,
    remaining_read_minutes: course.remaining_read_minutes,
    best_score: course.best_score,
    ...overrides,
  };
}

function makeDraftSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "sess-1",
    created_at: "2026-01-01T00:00:00Z",
    submitted_at: null,
    submitted: false,
    answered: 3,
    total: 10,
    score: null,
    has_draft: true,
    scope_kind: "full_course",
    scope_label: "Full course",
    topic_ids: [],
    mode: "all",
    ...overrides,
  };
}

function makeTopic(
  overrides: Partial<CourseProgress["topics"][number]> = {},
): CourseProgress["topics"][number] {
  return {
    id: "t1",
    title: "Classes and Objects",
    status: "started",
    reading_status: "reading",
    accuracy: null,
    coverage_pct: 0,
    answered: 0,
    total: 3,
    mastered: 0,
    missed: 0,
    wrong_count: 0,
    topic_quiz_best_score: null,
    topic_quiz_latest_score: null,
    topic_quiz_count: 0,
    manually_completed: false,
    read: false,
    completed_at: null,
    first_viewed_at: null,
    last_viewed_at: null,
    last_practiced_at: null,
    weak: false,
    ...overrides,
  };
}

function renderDashboard() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/courses/:courseId" element={<p>Course workspace</p>} />
        <Route path="/sessions/:sessionId" element={<p>Quiz session</p>} />
        <Route path="/settings" element={<p>Settings page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

let mockLibrary: CourseSummary[] = [];

async function renderCourses(
  courses: CourseSummary[],
  options: { defaultVisual?: boolean; builds?: BuildProgress[] } = {},
) {
  mockLibrary = courses.map((course) => ({ ...course }));
  vi.mocked(api.listCourses).mockResolvedValue({
    courses: mockLibrary,
    default_visual_enabled: options.defaultVisual ?? false,
  });
  vi.mocked(api.activeBuilds).mockResolvedValue({ builds: options.builds ?? [] });
  const result = renderDashboard();
  if (courses.length > 0) await screen.findAllByText(courses[0].title);
  else await screen.findByText("How it works");
  await waitFor(() => expect(api.getSettings).toHaveBeenCalled());
  return result;
}

function allCards(): HTMLElement[] {
  return screen.getAllByRole("article");
}

function courseTitles(): Array<string | null> {
  return allCards().map((card) => within(card).getAllByRole("link")[0]?.textContent ?? null);
}

function findCard(courseId: string): HTMLElement {
  const card = allCards().find((node) => node.getAttribute("data-course-id") === courseId);
  if (!card) throw new Error(`card ${courseId} not rendered`);
  return card;
}

async function openCourseMenu(title: string): Promise<HTMLElement> {
  // Let any previous menu finish its exit animation before opening another.
  await waitFor(() => expect(screen.queryAllByRole("menu")).toHaveLength(0));
  fireEvent.click(screen.getByRole("button", { name: `Course actions for ${title}` }));
  return screen.findByRole("menu");
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mockLibrary = [makeCourse()];
  vi.mocked(api.exportJsonUrl).mockImplementation(
    (courseId: string) => `/api/courses/${courseId}/export/json`,
  );
  vi.mocked(api.listCourses).mockResolvedValue({
    courses: mockLibrary,
    default_visual_enabled: false,
  });
  vi.mocked(api.activeBuilds).mockResolvedValue({ builds: [] });
  vi.mocked(api.getSettings).mockResolvedValue(makeSettings(true));
  vi.mocked(api.getProgress).mockRejectedValue(new Error("progress should not be called"));
  vi.mocked(api.deleteCourse).mockResolvedValue({ ok: true });
  vi.mocked(api.updateCourse).mockImplementation(async (courseId, patch) => {
    const index = mockLibrary.findIndex((course) => course.id === courseId);
    if (index < 0) throw new Error(`course ${courseId} not found`);
    const next = { ...mockLibrary[index], ...patch };
    mockLibrary[index] = next;
    return {
      course: {
        id: next.id,
        title: next.title,
        favorite: next.favorite,
        pinned: next.pinned,
        archived: next.archived,
        folder: next.folder,
        cover_color: next.cover_color,
      },
    };
  });
});

describe("Dashboard", () => {
  it("renders a compact Library with reading progress only and no forced review UI", async () => {
    await renderCourses([makeCourse()]);
    expect(screen.getByRole("heading", { name: "Library" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New course" })).toBeInTheDocument();
    expect(screen.getByText(/12 of 55 completed/)).toBeInTheDocument();
    expect(screen.queryByText(/Full quiz/)).not.toBeInTheDocument();
    expect(screen.queryByText(/mastered/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Missed:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unseen:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/~18 min left/)).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Due|Streak/i })).not.toBeInTheDocument();
    // Small library keeps the local search field hidden until requested.
    expect(screen.queryByPlaceholderText("Search courses\u2026")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Search courses" }));
    expect(screen.getByLabelText("Search courses")).toBeInTheDocument();
  });

  it("shows only primary tabs plus attention tabs, and moves Completed/Archived into the filter dropdown", async () => {
    await renderCourses([
      makeCourse(),
      makeCourse({ id: "c2", title: "Rust", status: "not_started", read_topics: 0 }),
      makeCourse({ id: "c3", title: "Go", folder: "Backend", favorite: true }),
      makeCourse({ id: "c4", title: "Archived Course", archived: true }),
    ]);
    expect(screen.getByRole("tab", { name: "All" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "In progress" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Favorites" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Processing" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Failed" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Archived" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter library"), {
      target: { value: "archived" },
    });
    expect(courseTitles()).toEqual(["Archived Course"]);
    fireEvent.change(screen.getByLabelText("Filter library"), {
      target: { value: "completed" },
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Favorites" }));
    expect(courseTitles()).toEqual(["Go"]);
  });

  it("shows Processing and Failed tabs only when needed and marks failed cards", async () => {
    await renderCourses(
      [
        makeCourse({ job_counts: { pending: 1 } }),
        makeCourse({ id: "c2", title: "Rust", job_counts: { dead: 2 } }),
      ],
    );
    expect(screen.getByRole("tab", { name: /Processing/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Failed/ })).toBeInTheDocument();
    const failedCard = findCard("c2");
    expect(within(failedCard).getByText("2 failed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Failed/ }));
    expect(courseTitles()).toEqual(["Rust"]);
  });

  it("filters by folder and course menu can favorite, pin, rename, archive, and change cover", async () => {
    await renderCourses([
      makeCourse({ folder: "Backend" }),
      makeCourse({ id: "c2", title: "Rust" }),
    ]);
    expect(screen.getByRole("group", { name: "Filter by folder" })).toBeInTheDocument();
    // The folder is rendered once per card (in the metadata subtitle).
    expect(within(findCard("c1")).getAllByText(/Backend/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Backend" }));
    expect(courseTitles()).toEqual(["Java Fundamentals"]);

    const menu = await openCourseMenu("Java Fundamentals");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Favorite" }));
    await waitFor(() => expect(mockLibrary[0].favorite).toBe(true));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    const pinnedMenu = await openCourseMenu("Java Fundamentals");
    fireEvent.click(within(pinnedMenu).getByRole("menuitem", { name: "Pin" }));
    await waitFor(() => expect(mockLibrary[0].pinned).toBe(true));
    expect(courseTitles()[0]).toBe("Java Fundamentals");

    const renameMenu = await openCourseMenu("Java Fundamentals");
    fireEvent.click(within(renameMenu).getByRole("menuitem", { name: "Rename" }));
    fireEvent.change(within(renameMenu).getByLabelText("Course title"), {
      target: { value: "Java Core" },
    });
    fireEvent.click(within(renameMenu).getByRole("button", { name: "Save title" }));
    await waitFor(() => expect(screen.getByText("Java Core")).toBeInTheDocument());

    const coverMenu = await openCourseMenu("Java Core");
    fireEvent.click(within(coverMenu).getByLabelText("Cover color: Sage"));
    await waitFor(() => expect(mockLibrary[0].cover_color).toBe("emerald"));

    const archiveMenu = await openCourseMenu("Java Core");
    fireEvent.click(within(archiveMenu).getByRole("menuitem", { name: "Archive" }));
    await waitFor(() => expect(mockLibrary[0].archived).toBe(true));
    await waitFor(() => expect(screen.queryByText("Java Core")).not.toBeInTheDocument());
  });

  it("toggles favorite from the menu, updates locally, and filters the Favorites tab", async () => {
    await renderCourses([makeCourse(), makeCourse({ id: "c2", title: "Rust" })]);
    const menu = await openCourseMenu("Java Fundamentals");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Favorite" }));
    await waitFor(() => expect(api.updateCourse).toHaveBeenCalledWith("c1", { favorite: true }));
    fireEvent.click(screen.getByRole("tab", { name: "Favorites" }));
    expect(courseTitles()).toEqual(["Java Fundamentals"]);
  });

  it("hosts backup import in the Library actions menu and opens the imported course", async () => {
    vi.mocked(api.importCourse).mockResolvedValue({ id: "imp-1", title: "Imported Course" });
    await renderCourses([makeCourse()]);
    fireEvent.click(screen.getByLabelText("Library actions"));
    const input = screen.getByLabelText("Import course backup");
    const file = new File(["{}"], "backup.json", { type: "application/json" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(api.importCourse).toHaveBeenCalledWith(file));
    expect(await screen.findByText("Course workspace")).toBeInTheDocument();
  });

  it("closes the Library actions menu on Escape and outside click", async () => {
    await renderCourses([makeCourse()]);
    const trigger = screen.getByLabelText("Library actions");
    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "Library actions" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Library actions" })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "Library actions" })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("heading", { name: "Library" }));
    expect(screen.queryByRole("menu", { name: "Library actions" })).not.toBeInTheDocument();
  });

  it("sorts courses by mastery and source count", async () => {
    await renderCourses([
      makeCourse({ id: "a", title: "Alpha", mastery_pct: 20, source_count: 10 }),
      makeCourse({ id: "b", title: "Beta", mastery_pct: 80, source_count: 2 }),
      makeCourse({ id: "c", title: "Gamma", mastery_pct: null, source_count: 5 }),
    ]);
    const sort = screen.getByLabelText("Sort courses");
    fireEvent.change(sort, { target: { value: "mastery" } });
    expect(courseTitles()).toEqual(["Beta", "Alpha", "Gamma"]);
    fireEvent.change(sort, { target: { value: "sources" } });
    expect(courseTitles()).toEqual(["Alpha", "Gamma", "Beta"]);
  });

  it("leaves running build progress to the global BuildDock", async () => {
    const running: BuildProgress = {
      course_id: "c1",
      course_title: "Java Fundamentals",
      model: "test/model",
      mode: "build",
      status: "running",
      percent: 34,
      message: "Writing notes",
      error: null,
      steps: [],
      started_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:01:00Z",
      finished_at: null,
      cancel_requested: false,
    };
    await renderCourses([makeCourse()], { builds: [running] });
    expect(screen.queryByRole("region", { name: "Active builds" })).not.toBeInTheDocument();
    expect(screen.queryByText(/build running/i)).not.toBeInTheDocument();
  });

  it("shows a compact Continue row for the last visited topic and resumes in one click", async () => {
    vi.mocked(api.getProgress).mockResolvedValue(
      makeProgress(makeCourse(), {
        topics: [
          {
            id: "t1",
            title: "Classes and Objects",
            status: "started",
            reading_status: "reading",
            accuracy: null,
            coverage_pct: 0,
            answered: 0,
            total: 3,
            mastered: 0,
            missed: 0,
            wrong_count: 0,
            topic_quiz_best_score: null,
            topic_quiz_latest_score: null,
            topic_quiz_count: 0,
            manually_completed: false,
            read: false,
            completed_at: null,
            first_viewed_at: null,
            last_viewed_at: null,
            last_practiced_at: null,
            weak: false,
          },
        ],
      }),
    );
    window.localStorage.setItem(
      "cg-last-visited:c1",
      JSON.stringify({
        courseId: "c1",
        topicId: "t1",
        topicTitle: "Classes and Objects",
        at: Date.now(),
      }),
    );
    await renderCourses([makeCourse()]);
    const section = await screen.findByRole("region", { name: "Continue" });
    expect(within(section).getByText("Classes and Objects")).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "Resume →" })).toHaveAttribute(
      "href",
      "/courses/c1?topic=t1",
    );
    expect(api.getProgress).toHaveBeenCalledWith("c1");
  });

  it("resumes an active draft from the Continue row when no topic pointer exists", async () => {
    const draftCourse = makeCourse({ has_draft_session: true });
    vi.mocked(api.getProgress).mockResolvedValue(
      makeProgress(draftCourse, { sessions: [makeDraftSession()] }),
    );
    await renderCourses([draftCourse]);
    const section = await screen.findByRole("region", { name: "Continue" });
    expect(within(section).getByText("Saved quiz · 3 of 10 answered")).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "Resume →" })).toHaveAttribute(
      "href",
      "/sessions/sess-1",
    );
  });

  it("shows a visible Resume quiz action when both a topic and draft exist", async () => {
    const draftCourse = makeCourse({ has_draft_session: true });
    vi.mocked(api.getProgress).mockResolvedValue(
      makeProgress(draftCourse, {
        topics: [makeTopic()],
        sessions: [makeDraftSession()],
      }),
    );
    window.localStorage.setItem(
      "cg-last-visited:c1",
      JSON.stringify({
        courseId: "c1",
        topicId: "t1",
        topicTitle: "Classes and Objects",
        at: Date.now(),
      }),
    );
    await renderCourses([draftCourse]);
    const section = await screen.findByRole("region", { name: "Continue" });
    const resumeQuiz = within(section).getByRole("link", { name: "Resume quiz" });
    expect(resumeQuiz).toHaveAttribute("href", "/sessions/sess-1");
    expect(resumeQuiz.className).not.toMatch(/\bhidden\b/);
    expect(within(section).getByRole("link", { name: "Resume →" })).toHaveAttribute(
      "href",
      "/courses/c1?topic=t1",
    );
  });

  it("switches between Grid and List views, persists cg-library-view, and shows compact row metadata", async () => {
    const view = await renderCourses([makeCourse()]);
    fireEvent.click(screen.getByLabelText("List view"));
    expect(window.localStorage.getItem("cg-library-view")).toBe("list");
    await waitFor(() => expect(allCards()[0]).toHaveAttribute("data-view", "list"));
    expect(screen.getByText(/12 of 55 completed/)).toBeInTheDocument();
    view.unmount();
    await renderCourses([makeCourse()]);
    expect(allCards()[0]).toHaveAttribute("data-view", "list");
    fireEvent.click(screen.getByLabelText("Grid view"));
    expect(window.localStorage.getItem("cg-library-view")).toBe("grid");
  });

  it("opens the New course modal and handles created courses", async () => {
    await renderCourses([makeCourse()]);
    fireEvent.click(screen.getByRole("button", { name: "New course" }));
    expect(await screen.findByRole("dialog", { name: "New course" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Simulate created course" }));
    expect(await screen.findByText("Course workspace")).toBeInTheDocument();
  });

  it("shows the unconfigured warning and onboarding for an empty library", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(makeSettings(false));
    await renderCourses([]);
    expect(screen.getByText(/Connect an AI model/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "How it works" })).toBeInTheDocument();
    expect(screen.getByText("Read topics")).toBeInTheDocument();
    expect(screen.getByText(/Mark topics as read/)).toBeInTheDocument();
    expect(screen.queryByText(/100% of questions/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: /Open Settings/ }));
    expect(await screen.findByText("Settings page")).toBeInTheDocument();
  });
});
