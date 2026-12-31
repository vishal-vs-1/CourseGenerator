/* Dashboard behavior tests: simplified Library header, compact course cards
 * with reading progress only, tabs and canonical course menu actions, live
 * build signals, Continue row, Grid/List persistence, library import, and
 * course menu actions. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import { getCoverPreset } from "../components/dashboard/coverPresets";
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
  last_studied_topic_id: null,
  last_studied_topic_title: null,
  unassigned_questions: { total: 0, answered: 0, missed: 0 },
  remaining_read_minutes: 18,
  best_score: 100,
};

function makeCourse(overrides: Partial<CourseSummary> = {}): CourseSummary {
  return { ...BASE_COURSE, ...overrides };
}

/** Build an untouched course with no reading or quiz activity. */
function makeFreshCourse(overrides: Partial<CourseSummary> = {}): CourseSummary {
  return makeCourse({
    status: "not_started",
    completed_topics: 0,
    question_count: 3,
    questions_mastered: 0,
    questions_seen: 0,
    questions_missed: 0,
    mastery_pct: null,
    read_topics: 0,
    mastered_topics: 0,
    reading_pct: 0,
    coverage_pct: null,
    accuracy_pct: null,
    weak_topic_count: 0,
    full_quiz_best_score: null,
    full_quiz_latest_score: null,
    full_quiz_count: 0,
    mixed_sample_best_score: null,
    mixed_sample_latest_score: null,
    mixed_sample_avg_score: null,
    mixed_sample_count: 0,
    sessions_submitted: 0,
    has_draft_session: false,
    last_studied_at: null,
    last_studied_topic_id: null,
    last_studied_topic_title: null,
    unassigned_questions: { total: 0, answered: 0, missed: 0 },
    remaining_read_minutes: 0,
    best_score: null,
    ...overrides,
  });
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
    last_studied_topic_id: course.last_studied_topic_id,
    last_studied_topic_title: course.last_studied_topic_title,
    unassigned_questions: course.unassigned_questions,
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
    topic_quiz_latest_correct: null,
    topic_quiz_latest_total: null,
    topic_quiz_best_correct: null,
    topic_quiz_best_total: null,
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
    expect(screen.getByText("12 of 55 topics read")).toBeInTheDocument();
    // Reading progress shows one bar + count, never a duplicated percent.
    expect(screen.queryByText("22%")).not.toBeInTheDocument();
    expect(screen.queryByText(/Full quiz/)).not.toBeInTheDocument();
    expect(screen.queryByText(/mastered/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Missed:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unseen:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/~18 min left/)).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Due|Streak/i })).not.toBeInTheDocument();
    // Library search is visible immediately whenever courses exist.
    expect(screen.getByPlaceholderText("Search library…")).toBeInTheDocument();
    expect(screen.getByLabelText("Search library")).toBeInTheDocument();
  });

  it("shows simplified primary tabs plus attention tabs only when relevant", async () => {
    await renderCourses([
      makeCourse(),
      makeFreshCourse({ id: "c2", title: "Rust" }),
      makeCourse({ id: "c3", title: "Go", folder: "Backend", status: "complete" }),
    ]);
    expect(screen.getByRole("tab", { name: "All courses" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "In progress" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Completed" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Archived" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Favorites" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Processing" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Failed" })).not.toBeInTheDocument();
    // No secondary Active/Completed dropdown duplicates the tabs.
    expect(screen.queryByLabelText("Filter library")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Completed" }));
    expect(courseTitles()).toEqual(["Go"]);
    fireEvent.click(screen.getByRole("tab", { name: "In progress" }));
    expect(courseTitles()).toEqual(["Java Fundamentals"]);
    fireEvent.click(screen.getByRole("tab", { name: "All courses" }));
    expect(courseTitles()).toEqual(["Java Fundamentals", "Rust", "Go"]);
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

  it("filters by folder and course menu can favorite, pin, rename, and change cover", async () => {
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
    expect(within(menu).queryByRole("menuitem", { name: /Archive/i })).not.toBeInTheDocument();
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
  });

  it("opens an opaque alert dialog for course deletion and closes the menu", async () => {
    await renderCourses([makeCourse()]);
    fireEvent.click(screen.getByRole("button", { name: "Course actions for Java Fundamentals" }));
    const menu = await screen.findByRole("menu");
    expect(menu).toHaveClass("bg-surface");
    expect(menu).not.toHaveClass("panel");

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete course" }));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    const dialog = await screen.findByRole("alertdialog", {
      name: "Delete Java Fundamentals?",
    });
    expect(dialog).toHaveTextContent("Delete this course?");
    expect(api.deleteCourse).not.toHaveBeenCalled();

    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Course actions for Java Fundamentals" }));
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Delete course" }),
    );
    const confirmDialog = await screen.findByRole("alertdialog", {
      name: "Delete Java Fundamentals?",
    });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Delete course" }));
    await waitFor(() => expect(api.deleteCourse).toHaveBeenCalledWith("c1"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("toggles favorite from the menu and updates the card marker", async () => {
    await renderCourses([makeCourse(), makeCourse({ id: "c2", title: "Rust" })]);
    const menu = await openCourseMenu("Java Fundamentals");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Favorite" }));
    await waitFor(() => expect(api.updateCourse).toHaveBeenCalledWith("c1", { favorite: true }));
    const card = findCard("c1");
    expect(within(card).getByRole("img", { name: "Favorite" })).toBeInTheDocument();
  });

  it("shows last studied topic/date, unfinished quiz indicator, and ready-to-start state", async () => {
    const started = makeCourse({
      last_studied_topic_id: "t1",
      last_studied_topic_title: "Classes and Objects",
      last_studied_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      has_draft_session: true,
      read_topics: 18,
      topic_count: 55,
    });
    const fresh = makeFreshCourse({
      id: "c2",
      title: "Python Basics",
      topic_count: 12,
    });
    await renderCourses([started, fresh]);
    const startedCard = findCard("c1");
    expect(startedCard).toHaveClass("course-card");
    expect(within(startedCard).getByText("Classes and Objects")).toBeInTheDocument();
    expect(within(startedCard).getByText(/Last studied \d+m ago/)).toBeInTheDocument();
    expect(within(startedCard).getByText("18 of 55 topics read")).toBeInTheDocument();
    expect(within(startedCard).getByText("Unfinished quiz")).toBeInTheDocument();
    expect(within(startedCard).queryByText(/%/)).not.toBeInTheDocument();
    // Reading progress sits after the flexible spacer so it stays pinned just
    // above the action footer for every card, whatever optional rows exist.
    const startedSpacer = startedCard.querySelector<HTMLElement>(
      ':scope > div.flex-1[aria-hidden="true"]',
    );
    expect(startedSpacer?.nextElementSibling).toContainElement(
      within(startedCard).getByRole("progressbar"),
    );

    const freshCard = findCard("c2");
    const ready = within(freshCard).getByText("Ready to start");
    expect(ready).toBeInTheDocument();
    const freshSpacer = freshCard.querySelector<HTMLElement>(
      ':scope > div.flex-1[aria-hidden="true"]',
    );
    expect(freshSpacer?.nextElementSibling).toContainElement(ready);
    expect(within(freshCard).getByText("12 topics")).toBeInTheDocument();
    expect(within(freshCard).queryByText(/0 of 12/)).not.toBeInTheDocument();
    expect(within(freshCard).queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("shows progress and Continue instead of Ready to start once a course has activity", async () => {
    const viewed = makeFreshCourse({
      id: "c2",
      title: "Viewed Course",
      status: "not_started",
      topic_count: 20,
      last_studied_at: new Date().toISOString(),
      last_studied_topic_id: "t1",
      last_studied_topic_title: "Intro",
    });
    const draft = makeFreshCourse({
      id: "c3",
      title: "Draft Course",
      topic_count: 10,
      has_draft_session: true,
    });
    await renderCourses([viewed, draft]);

    const viewedCard = findCard("c2");
    expect(within(viewedCard).queryByText("Ready to start")).not.toBeInTheDocument();
    expect(within(viewedCard).getByText("0 of 20 topics read")).toBeInTheDocument();
    expect(within(viewedCard).getByRole("progressbar")).toBeInTheDocument();
    expect(within(viewedCard).getByRole("link", { name: "Continue" })).toBeInTheDocument();
    expect(within(viewedCard).queryByRole("link", { name: "Start" })).not.toBeInTheDocument();

    const draftCard = findCard("c3");
    expect(within(draftCard).queryByText("Ready to start")).not.toBeInTheDocument();
    expect(within(draftCard).getByText("Unfinished quiz")).toBeInTheDocument();
    expect(within(draftCard).getByText("0 of 10 topics read")).toBeInTheDocument();
    expect(within(draftCard).getByRole("link", { name: "Continue" })).toBeInTheDocument();

    // The In progress tab follows the same started/readiness decision.
    fireEvent.click(screen.getByRole("tab", { name: "In progress" }));
    expect(findCard("c2")).toBeInTheDocument();
    expect(findCard("c3")).toBeInTheDocument();

    // Compact list rows use the same started/readiness decision.
    fireEvent.click(screen.getByLabelText("List view"));
    await waitFor(() => expect(allCards()[0]).toHaveAttribute("data-view", "list"));
    expect(screen.queryByText("Ready to start")).not.toBeInTheDocument();
    const viewedRow = findCard("c2");
    expect(within(viewedRow).getByText(/0 of 20 topics read/)).toBeInTheDocument();
    expect(within(viewedRow).getByRole("progressbar")).toBeInTheDocument();
    expect(within(viewedRow).getByRole("link", { name: "Continue" })).toBeInTheDocument();
  });

  it("tints liquid-glass cards only around the pointer with the selected cover color", async () => {
    const rose = getCoverPreset("rose");
    expect(rose).not.toBeNull();
    await renderCourses([
      makeCourse({ id: "c-glass", title: "Glass Course", cover_color: "rose" }),
    ]);
    const card = findCard("c-glass");
    expect(card).toHaveClass("liquid-glass");
    expect(card.style.getPropertyValue("--glass-tint")).toBe(rose!.mid);
    expect(card.style.getPropertyValue("--glass-tint-2")).toBe(rose!.to);
    expect(card.style.getPropertyValue("--glass-glow")).toBe("");

    vi.spyOn(card, "getBoundingClientRect").mockReturnValue({
      x: 100,
      y: 40,
      left: 100,
      top: 40,
      width: 300,
      height: 200,
      right: 400,
      bottom: 240,
      toJSON: () => ({}),
    });
    fireEvent.pointerMove(card, { clientX: 220, clientY: 150, pointerType: "mouse" });
    expect(card.style.getPropertyValue("--glass-x")).toBe("-2%");
    expect(card.style.getPropertyValue("--glass-y")).toBe("1%");
    expect(card.style.getPropertyValue("--glass-glow")).toBe("1");

    fireEvent.pointerLeave(card);
    expect(card.style.getPropertyValue("--glass-glow")).toBe("0");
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

  it("shows Continue learning with a reading row and resumes in one click", async () => {
    vi.mocked(api.getProgress).mockResolvedValue(
      makeProgress(makeCourse(), { topics: [makeTopic()] }),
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
    const section = await screen.findByRole("region", { name: "Continue learning" });
    expect(within(section).getByRole("heading", { name: "Continue learning" })).toBeInTheDocument();
    expect(within(section).getByText("Classes and Objects")).toBeInTheDocument();
    const resume = within(section).getByRole("link", { name: "Resume reading →" });
    expect(resume).toHaveAttribute("href", "/courses/c1?topic=t1");
    expect(resume.className).toMatch(/btn-primary/);
    expect(api.getProgress).toHaveBeenCalledWith("c1");
  });

  it("resumes active drafts as quiz rows when no topic pointer exists", async () => {
    const draftCourse = makeCourse({ has_draft_session: true });
    vi.mocked(api.getProgress).mockResolvedValue(
      makeProgress(draftCourse, { sessions: [makeDraftSession()] }),
    );
    await renderCourses([draftCourse]);
    const section = await screen.findByRole("region", { name: "Continue learning" });
    expect(
      within(section).getByText("Practice quiz · 3 of 10 answered"),
    ).toBeInTheDocument();
    const resumeQuiz = within(section).getByRole("link", { name: "Resume quiz →" });
    expect(resumeQuiz).toHaveAttribute("href", "/sessions/sess-1");
    expect(resumeQuiz.className).toMatch(/btn-ghost/);
    expect(within(section).queryByRole("link", { name: "Resume reading →" })).not.toBeInTheDocument();
  });

  it("shows distinct reading and quiz actions with aligned explicit labels when both exist", async () => {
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
    const section = await screen.findByRole("region", { name: "Continue learning" });
    // Reading is most recent, so it is the active slide; navigate to the quiz
    // slide to verify both actions remain available with distinct styles.
    const resumeReading = within(section).getByRole("link", { name: "Resume reading →" });
    expect(resumeReading).toHaveAttribute("href", "/courses/c1?topic=t1");
    expect(resumeReading.className).toMatch(/btn-primary/);
    expect(within(section).queryByRole("link", { name: "Resume quiz →" })).not.toBeInTheDocument();
    fireEvent.click(within(section).getByRole("button", { name: "Next continue item" }));
    const resumeQuiz = within(section).getByRole("link", { name: "Resume quiz →" });
    expect(resumeQuiz).toHaveAttribute("href", "/sessions/sess-1");
    expect(resumeQuiz.className).not.toEqual(resumeReading.className);
    expect(resumeQuiz.className).toMatch(/btn-ghost/);
    // Rows stack cleanly on mobile with full-width actions there.
    expect(resumeQuiz.className).toMatch(/\bw-full\b/);
    expect(resumeQuiz.className).toMatch(/\bsm:w-auto\b/);
  });

  it("renders multiple unfinished quiz rows and fetches progress only for candidates", async () => {
    const c1 = makeCourse({ id: "c1", title: "Java", has_draft_session: true });
    const c2 = makeCourse({ id: "c2", title: "Python", has_draft_session: true });
    const c3 = makeCourse({ id: "c3", title: "Rust" });
    const c4 = makeCourse({ id: "c4", title: "Go" });
    vi.mocked(api.getProgress).mockImplementation(async (courseId: string) => {
      const course = [c1, c2, c3, c4].find((item) => item.id === courseId)!;
      return makeProgress(course, {
        sessions: [
          makeDraftSession({
            id: `sess-${courseId}`,
            answered: courseId === "c1" ? 4 : 7,
            total: 10,
          }),
        ],
      });
    });
    await renderCourses([c1, c2, c3, c4]);
    const section = await screen.findByRole("region", { name: "Continue learning" });
    expect(within(section).getByText("Practice quiz · 4 of 10 answered")).toBeInTheDocument();
    expect(within(section).getByText("Practice quiz · 7 of 10 answered")).toBeInTheDocument();
    expect(within(section).getByText("1 / 2")).toBeInTheDocument();
    expect(within(section).getAllByRole("link", { name: "Resume quiz →" })).toHaveLength(1);
    fireEvent.click(within(section).getByRole("button", { name: "Next continue item" }));
    expect(within(section).getByText("2 / 2")).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "Resume quiz →" })).toHaveAttribute(
      "href",
      "/sessions/sess-c2",
    );
    // Courses without drafts are never fetched (no N+1 across the library).
    expect(api.getProgress).toHaveBeenCalledTimes(2);
    expect(api.getProgress).toHaveBeenCalledWith("c1");
    expect(api.getProgress).toHaveBeenCalledWith("c2");
    expect(api.getProgress).not.toHaveBeenCalledWith("c3");
    expect(api.getProgress).not.toHaveBeenCalledWith("c4");
  });

  it("resolves the reading row from summary last-studied fields without fetching progress", async () => {
    const course = makeCourse({
      last_studied_topic_id: "t9",
      last_studied_topic_title: "Inheritance",
      last_studied_at: new Date().toISOString(),
    });
    await renderCourses([course]);
    const section = await screen.findByRole("region", { name: "Continue learning" });
    expect(within(section).getByText("Inheritance")).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "Resume reading →" })).toHaveAttribute(
      "href",
      "/courses/c1?topic=t9",
    );
    expect(api.getProgress).not.toHaveBeenCalled();
  });

  it("switches between Grid and List views, persists cg-library-view, and shows compact row metadata", async () => {
    const course = makeCourse({
      last_studied_topic_id: "t1",
      last_studied_topic_title: "Classes and Objects",
      last_studied_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      has_draft_session: true,
    });
    const view = await renderCourses([course]);
    fireEvent.click(screen.getByLabelText("List view"));
    expect(window.localStorage.getItem("cg-library-view")).toBe("list");
    await waitFor(() => expect(allCards()[0]).toHaveAttribute("data-view", "list"));
    const row = findCard("c1");
    expect(row).toHaveClass("course-card");
    expect(within(row).getByText(/12 of 55 topics read/)).toBeInTheDocument();
    expect(within(row).getByText(/Classes and Objects/)).toBeInTheDocument();
    expect(within(row).getByText(/Last studied \d+m ago/)).toBeInTheDocument();
    expect(within(row).getByText("Unfinished quiz")).toBeInTheDocument();
    expect(within(row).queryByText(/%/)).not.toBeInTheDocument();

    // List rows expose the same cover-color customization as grid cards.
    const menu = await openCourseMenu("Java Fundamentals");
    fireEvent.click(within(menu).getByLabelText("Cover color: Sage"));
    await waitFor(() => expect(mockLibrary[0].cover_color).toBe("emerald"));

    view.unmount();
    await renderCourses([course]);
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
