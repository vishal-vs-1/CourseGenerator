/* Dashboard behavior tests (R-01 / R-07 / R-08 / R-12 + library redesign).
 *
 * Responsibilities:
 * - Verify the My Library header, Continue learning banner, filter tabs,
 *   search/sort, Grid/List persistence, folder chips, favorite/pin/archive,
 *   inline rename, cover presets, processing/failed separation, remaining
 *   reading time/last-studied display, CreateCourseModal integration, and the
 *   preserved import/delete/onboarding behaviors.
 *
 * Boundaries:
 * - Component tests only: `../api` and `CreateCourseModal` are mocked; no
 *   network or backend is touched and time-dependent assertions use offsets
 *   from the current clock.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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

/* Lightweight stand-in for the modal so Dashboard wiring (open/close,
 * onCreated, onImport, defaultVisualEnabled) is exercised without duplicating
 * the modal's own form tests. */
vi.mock("../components/dashboard/CreateCourseModal", () => ({
  CreateCourseModal: ({
    open,
    onClose,
    onCreated,
    onImport,
    defaultVisualEnabled,
  }: {
    open: boolean;
    onClose: () => void;
    onCreated: (courseId: string) => void;
    onImport: (file: File) => Promise<void>;
    onToast?: (message: string, tone?: "success" | "info" | "error") => void;
    defaultVisualEnabled?: boolean;
  }) =>
    open ? (
      <div
        role="dialog"
        aria-label="Start a new course"
        data-default-visual={String(Boolean(defaultVisualEnabled))}
      >
        <button type="button" onClick={onClose}>
          Close new course dialog
        </button>
        <button type="button" onClick={() => onCreated("new-3")}>
          Simulate created course
        </button>
        <button
          type="button"
          onClick={() => {
            const file = new File([JSON.stringify({})], "modal.json", {
              type: "application/json",
            });
            void onImport(file).catch(() => undefined);
          }}
        >
          Simulate modal import
        </button>
      </div>
    ) : null,
}));

/** Base course summary populated with the scope-aware stats + library fields. */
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
  // Deliberately high legacy cross-scope score: the card must ignore it.
  best_score: 100,
};

/** Build a course summary with targeted overrides. */
function makeCourse(overrides: Partial<CourseSummary> = {}): CourseSummary {
  return { ...BASE_COURSE, ...overrides };
}

/** Build a configured/unconfigured settings payload. */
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

/** Build one build progress payload (running by default). */
function makeBuild(overrides: Partial<BuildProgress> = {}): BuildProgress {
  return {
    course_id: "c1",
    course_title: "Java Fundamentals",
    model: "test/model",
    mode: "build",
    status: "running",
    percent: 42,
    message: "Writing notes",
    error: null,
    steps: [],
    started_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    finished_at: null,
    cancel_requested: false,
    ...overrides,
  };
}

/** Build a progress payload seeded from a course summary. */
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

/** Build one in-progress draft session summary. */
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

/** Render Dashboard inside a MemoryRouter with lightweight destination routes. */
function renderDashboard() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/courses/:courseId" element={<p>Course workspace</p>} />
        <Route path="/courses/:courseId/quiz" element={<p>Practice page</p>} />
        <Route path="/courses/:courseId/flashcards" element={<p>Flashcards page</p>} />
        <Route path="/sessions/:sessionId" element={<p>Quiz session</p>} />
        <Route path="/settings" element={<p>Settings page</p>} />
        <Route path="*" element={<p>Other page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

/* In-memory "server" library so mocked PATCH responses echo a full, updated
 * course record (matching the real backend serializer). */
let mockLibrary: CourseSummary[] = [];

/** Configure list/build mocks, render, and wait for the initial data load. */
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
  if (courses.length > 0) {
    await screen.findAllByText(courses[0].title);
  } else {
    await screen.findByText("From raw videos to a study routine");
  }
  await waitFor(() => expect(api.getSettings).toHaveBeenCalled());
  return result;
}

/** Return all rendered course cards/rows in DOM order. */
function allCards(): HTMLElement[] {
  return screen.getAllByRole("article");
}

/** Return visible course titles in DOM order (first link inside each card). */
function courseTitles(): Array<string | null> {
  return allCards().map((card) => within(card).getAllByRole("link")[0]?.textContent ?? null);
}

/** Find the rendered card/row for one course id. */
function findCard(courseId: string): HTMLElement {
  const card = allCards().find((node) => node.getAttribute("data-course-id") === courseId);
  if (!card) throw new Error(`card ${courseId} not rendered`);
  return card;
}

/** Open the overflow menu for one course and return the menu element. */
async function openCourseMenu(title: string): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: `Course actions for ${title}` }));
  return screen.findByRole("menu");
}

beforeAll(() => {
  // jsdom lacks matchMedia; the motion primitives query it for reduced motion.
  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }
});

beforeEach(() => {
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
  // Continue resolution must not hit progress unless a real target exists.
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
  it("renders My Library, course-wise stats, reading time, and no forced review UI", async () => {
    await renderCourses([makeCourse()]);

    expect(screen.getByRole("heading", { name: "My Library" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New course" })).toBeInTheDocument();
    expect(screen.getByText("1 course · 80 sources · 55 topics")).toBeInTheDocument();
    expect(screen.getByText("55 topics · 80 sources · 165 questions")).toBeInTheDocument();
    expect(screen.getByText("12/55 topics complete")).toBeInTheDocument();
    expect(screen.getByText("42% mastered")).toBeInTheDocument();
    expect(screen.getByText("Full quiz: 72% best")).toBeInTheDocument();
    expect(screen.getByText("Missed: 4")).toBeInTheDocument();
    expect(screen.getByText("Unseen: 75")).toBeInTheDocument();
    expect(screen.getByText("~18 min left")).toBeInTheDocument();
    expect(screen.getByText("Not studied yet")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Filter by folder" })).not.toBeInTheDocument();

    // Deprecated cross-scope best_score (100%) and forced review UI are absent.
    expect(screen.queryByText(/100%/)).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(
      /spaced review|due today|study streak|best \/ avg quiz/i,
    );
    expect(document.body).not.toHaveTextContent(/active builds/i);
    expect(screen.queryByRole("region", { name: "Active builds" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Continue where you left off" }),
    ).not.toBeInTheDocument();
    expect(api.getProgress).not.toHaveBeenCalled();
    expect(api.activeBuilds).toHaveBeenCalledTimes(1);
  });

  it("shows No full quiz yet, dash mastery, No reading left, and hides quiet stats", async () => {
    const fresh = makeCourse({
      id: "c2",
      title: "Linear Algebra",
      status: "not_started",
      completed_topics: 0,
      question_count: 20,
      questions_mastered: 0,
      questions_seen: 0,
      questions_missed: 0,
      mastery_pct: null,
      full_quiz_best_score: null,
      full_quiz_latest_score: null,
      full_quiz_count: 0,
      sessions_submitted: 0,
      has_draft_session: false,
      best_score: 95,
      remaining_read_minutes: 0,
      last_studied_at: null,
    });
    await renderCourses([fresh]);

    expect(screen.getByText("No full quiz yet")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getByText("No reading left")).toBeInTheDocument();
    expect(screen.getByText("Not studied yet")).toBeInTheDocument();
    expect(screen.queryByText(/Missed:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unseen:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/95%/)).not.toBeInTheDocument();
  });

  it("formats older last-studied timestamps as dates and omits a missing reading estimate", async () => {
    const old = makeCourse({
      last_studied_at: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
      // Simulate an incomplete API payload that omits remaining_read_minutes.
      remaining_read_minutes: undefined as unknown as number,
    });
    await renderCourses([old]);

    expect(screen.getByText(/^Last studied [A-Z][a-z]{2} \d{1,2}/)).toBeInTheDocument();
    expect(screen.queryByText(/min left|No reading left/)).not.toBeInTheDocument();
  });

  it("shows Draft quiz and keeps Flashcards, backup export, and confirmed delete in the overflow menu", async () => {
    const course = makeCourse({ has_draft_session: true });
    window.localStorage.setItem(
      "cg-last-visited:c1",
      JSON.stringify({ courseId: "c1", topicId: null, topicTitle: null, at: Date.now() }),
    );
    await renderCourses([course]);

    expect(screen.getByText("Draft quiz")).toBeInTheDocument();
    // Secondary/destructive actions stay out of the card face.
    expect(screen.queryByRole("link", { name: "Flashcards" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Export backup/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete course" })).not.toBeInTheDocument();

    const menu = await openCourseMenu("Java Fundamentals");
    const flashcards = within(menu).getByRole("menuitem", { name: "Flashcards" });
    expect(flashcards).toHaveAttribute("href", "/courses/c1/flashcards");
    const backup = within(menu).getByRole("menuitem", { name: /export backup \(\.json\)/i });
    expect(backup).toHaveAttribute("href", "/api/courses/c1/export/json");
    expect(backup).toHaveAttribute("download");

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete course" }));
    expect(within(menu).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("button", { name: "Cancel" }));
    expect(within(menu).queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument();

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete course" }));
    fireEvent.click(within(menu).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.deleteCourse).toHaveBeenCalledWith("c1"));
    await waitFor(() => expect(window.localStorage.getItem("cg-last-visited:c1")).toBeNull());
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(api.listCourses).toHaveBeenCalledTimes(2);
  });

  it("supports keyboard navigation in the overflow menu", async () => {
    await renderCourses([makeCourse()]);
    const trigger = screen.getByRole("button", {
      name: /course actions for java fundamentals/i,
    });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });

    const menu = await screen.findByRole("menu");
    await waitFor(() =>
      expect(within(menu).getByRole("menuitem", { name: "Flashcards" })).toHaveFocus(),
    );
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(within(menu).getByRole("menuitem", { name: /export backup/i })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("exposes Most mastered sort, orders by mastery_pct with null last, and filters search", async () => {
    const low = makeCourse({
      id: "c-low",
      title: "Alpha Systems",
      mastery_pct: 20,
      topic_count: 10,
      source_count: 4,
    });
    const high = makeCourse({
      id: "c-high",
      title: "Zeta Mastery",
      mastery_pct: 91,
      topic_count: 8,
      source_count: 2,
    });
    const none = makeCourse({
      id: "c-none",
      title: "Mid No Quiz",
      mastery_pct: null,
      topic_count: 30,
      source_count: 9,
    });
    await renderCourses([low, high, none]);

    const select = screen.getByLabelText("Sort courses");
    expect(within(select).getByRole("option", { name: "Most mastered" })).toBeInTheDocument();
    expect(within(select).getByRole("option", { name: "Most topics" })).toBeInTheDocument();
    expect(within(select).getByRole("option", { name: "Most sources" })).toBeInTheDocument();

    fireEvent.change(select, { target: { value: "mastery" } });
    expect(courseTitles()).toEqual(["Zeta Mastery", "Alpha Systems", "Mid No Quiz"]);

    fireEvent.change(screen.getByLabelText("Search courses"), { target: { value: "zeta" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("Zeta Mastery")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getAllByRole("article")).toHaveLength(3);
  });

  it("refreshes courses and recent builds from the toolbar icon button", async () => {
    await renderCourses([makeCourse()]);
    const refresh = screen.getByRole("button", { name: "Refresh courses" });
    fireEvent.click(refresh);
    await waitFor(() => expect(api.listCourses).toHaveBeenCalledTimes(2));
    expect(api.activeBuilds).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(refresh).not.toBeDisabled());
  });

  it("renders the active build strip only when a build is running", async () => {
    await renderCourses([makeCourse()], { builds: [makeBuild()] });
    const region = screen.getByRole("region", { name: "Active builds" });
    expect(within(region).getByText("1 build running")).toBeInTheDocument();
    expect(within(region).getByText("42%")).toBeInTheDocument();
    expect(within(region).getByRole("link", { name: /Java Fundamentals/ })).toHaveAttribute(
      "href",
      "/courses/c1",
    );
  });

  it("hides the active build strip when no build is running", async () => {
    await renderCourses([makeCourse()], {
      builds: [makeBuild({ status: "complete", percent: 100 })],
    });
    expect(screen.queryByRole("region", { name: "Active builds" })).not.toBeInTheDocument();
    expect(screen.queryByText(/builds? running/i)).not.toBeInTheDocument();
  });

  it("shows the continue banner for a real last-visited topic and fetches only that course's progress", async () => {
    const course = makeCourse();
    vi.mocked(api.getProgress).mockResolvedValue(
      makeProgress(course, {
        topics: [
          {
            id: "t1",
            title: "Variables & Types",
            status: "started",
            accuracy: 60,
            answered: 5,
            total: 8,
            mastered: 3,
            missed: 2,
            topic_quiz_best_score: null,
            topic_quiz_latest_score: null,
            topic_quiz_count: 0,
            manually_completed: false,
          },
        ],
      }),
    );
    window.localStorage.setItem(
      "cg-last-visited:c1",
      JSON.stringify({
        courseId: "c1",
        topicId: "t1",
        topicTitle: "Variables & Types",
        at: Date.now() - 2 * 60 * 60 * 1000,
      }),
    );
    await renderCourses([course]);

    const region = await screen.findByRole("region", {
      name: "Continue where you left off",
    });
    expect(within(region).getByText("Continue learning")).toBeInTheDocument();
    expect(within(region).getByText("Java Fundamentals")).toBeInTheDocument();
    expect(within(region).getByText("Variables & Types")).toBeInTheDocument();
    expect(within(region).getByText(/opened 2h ago/)).toBeInTheDocument();
    expect(within(region).getByText("12/55 topics complete")).toBeInTheDocument();
    expect(within(region).getByText("42% mastered")).toBeInTheDocument();
    expect(within(region).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "22");
    expect(within(region).getByRole("link", { name: "Resume topic →" })).toHaveAttribute(
      "href",
      "/courses/c1?topic=t1",
    );
    expect(api.getProgress).toHaveBeenCalledTimes(1);
    expect(api.getProgress).toHaveBeenCalledWith("c1");
  });

  it("resolves a draft quiz from has_draft_session and fetches progress only for draft courses", async () => {
    const plain = makeCourse();
    const draftCourse = makeCourse({
      id: "c2",
      title: "Rust Ownership",
      has_draft_session: true,
    });
    vi.mocked(api.getProgress).mockImplementation(async (courseId: string) => {
      if (courseId === "c2") {
        return makeProgress(draftCourse, { sessions: [makeDraftSession()] });
      }
      throw new Error(`unexpected progress call for ${courseId}`);
    });
    await renderCourses([plain, draftCourse]);

    const region = await screen.findByRole("region", {
      name: "Continue where you left off",
    });
    expect(within(region).getByRole("link", { name: "Resume quiz" })).toHaveAttribute(
      "href",
      "/sessions/sess-1",
    );
    expect(within(region).getByText("Rust Ownership")).toBeInTheDocument();
    expect(region).toHaveTextContent(/Draft quiz 3\/10 answered/);
    expect(api.getProgress).toHaveBeenCalledTimes(1);
    expect(api.getProgress).toHaveBeenCalledWith("c2");
  });

  it("excludes archived courses from Continue resolution until the Archived tab is selected", async () => {
    const active = makeCourse({ id: "c-active", title: "Active Course" });
    const archived = makeCourse({
      id: "c-arch",
      title: "Archived Course",
      archived: true,
      has_draft_session: true,
    });
    vi.mocked(api.getProgress).mockResolvedValue(
      makeProgress(archived, { sessions: [makeDraftSession()] }),
    );
    window.localStorage.setItem(
      "cg-last-visited:c-arch",
      JSON.stringify({
        courseId: "c-arch",
        topicId: null,
        topicTitle: null,
        at: Date.now(),
      }),
    );
    await renderCourses([active, archived]);

    expect(
      screen.queryByRole("region", { name: "Continue where you left off" }),
    ).not.toBeInTheDocument();
    expect(api.getProgress).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: "Archived" }));
    const region = await screen.findByRole("region", {
      name: "Continue where you left off",
    });
    expect(within(region).getByText("Archived Course")).toBeInTheDocument();
    expect(within(region).getByRole("link", { name: "Resume quiz" })).toHaveAttribute(
      "href",
      "/sessions/sess-1",
    );
    expect(api.getProgress).toHaveBeenCalledWith("c-arch");
  });

  it("filters by All, In Progress, Completed, Favorites, Processing, Failed, and Archived tabs", async () => {
    const active = makeCourse({ id: "c-active", title: "Active Course", status: "started" });
    const completed = makeCourse({
      id: "c-done",
      title: "Done Course",
      status: "complete",
      completed_topics: 55,
      mastery_pct: 100,
    });
    const favorite = makeCourse({
      id: "c-fav",
      title: "Favorite Course",
      status: "not_started",
      favorite: true,
    });
    const processing = makeCourse({
      id: "c-proc",
      title: "Processing Course",
      status: "started",
      job_counts: { pending: 1, extracted: 2 },
    });
    const failed = makeCourse({
      id: "c-fail",
      title: "Failed Course",
      status: "started",
      job_counts: { dead: 2 },
    });
    const archived = makeCourse({
      id: "c-arch",
      title: "Archived Course",
      status: "started",
      archived: true,
      favorite: true,
      job_counts: { dead: 1 },
    });
    await renderCourses([active, completed, favorite, processing, failed, archived]);

    // Archived courses never appear in All.
    expect(courseTitles()).toEqual([
      "Active Course",
      "Done Course",
      "Favorite Course",
      "Processing Course",
      "Failed Course",
    ]);

    fireEvent.click(screen.getByRole("tab", { name: "In Progress" }));
    expect(courseTitles()).toEqual(["Active Course", "Processing Course", "Failed Course"]);

    fireEvent.click(screen.getByRole("tab", { name: "Completed" }));
    expect(courseTitles()).toEqual(["Done Course"]);

    fireEvent.click(screen.getByRole("tab", { name: "Favorites" }));
    // Archived favorite stays out of Favorites.
    expect(courseTitles()).toEqual(["Favorite Course"]);

    fireEvent.click(screen.getByRole("tab", { name: "Processing" }));
    expect(courseTitles()).toEqual(["Processing Course"]);

    fireEvent.click(screen.getByRole("tab", { name: "Failed" }));
    expect(courseTitles()).toEqual(["Failed Course"]);

    fireEvent.click(screen.getByRole("tab", { name: "Archived" }));
    expect(courseTitles()).toEqual(["Archived Course"]);

    fireEvent.click(screen.getByRole("tab", { name: "All" }));
    expect(courseTitles()).toHaveLength(5);
  });

  it("separates processing and failed signals and marks failed cards visually", async () => {
    const dead = makeCourse({ id: "c-dead", title: "Dead Sources", job_counts: { dead: 2 } });
    const buildFailed = makeCourse({ id: "c-bf", title: "Build Failed" });
    const running = makeCourse({ id: "c-run", title: "Running Build" });
    const ocr = makeCourse({ id: "c-ocr", title: "OCR Waiting", job_counts: { ocr_pending: 1 } });
    const builds = [
      makeBuild({
        course_id: "c-bf",
        course_title: "Build Failed",
        status: "failed",
        percent: 30,
      }),
      makeBuild({
        course_id: "c-run",
        course_title: "Running Build",
        status: "running",
        percent: 55,
      }),
    ];
    await renderCourses([dead, buildFailed, running, ocr], { builds });

    // Only running builds render in the strip; failed builds surface on cards.
    const activeStrip = screen.getByRole("region", { name: "Active builds" });
    expect(within(activeStrip).getByText("1 build running")).toBeInTheDocument();
    expect(within(activeStrip).getByText("55%")).toBeInTheDocument();

    const deadCard = findCard("c-dead");
    expect(within(deadCard).getByText("2 failed")).toBeInTheDocument();
    expect(within(deadCard).getByText("Started")).toBeInTheDocument();
    expect(deadCard).toHaveAttribute("data-failed", "true");
    expect(deadCard.style.borderLeftWidth).toBe("3px");

    const failedCard = findCard("c-bf");
    expect(within(failedCard).getByText("1 failed")).toBeInTheDocument();
    expect(within(failedCard).getByText("Started")).toBeInTheDocument();
    expect(failedCard).toHaveAttribute("data-failed", "true");

    const runningCard = findCard("c-run");
    expect(within(runningCard).getByText("Processing")).toBeInTheDocument();
    expect(within(runningCard).queryByText(/failed/i)).not.toBeInTheDocument();
    expect(runningCard).not.toHaveAttribute("data-failed");

    const ocrCard = findCard("c-ocr");
    expect(within(ocrCard).getByText("Processing")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Failed" }));
    expect(courseTitles()).toEqual(["Dead Sources", "Build Failed"]);

    fireEvent.click(screen.getByRole("tab", { name: "Processing" }));
    expect(courseTitles()).toEqual(["Running Build", "OCR Waiting"]);
  });

  it("toggles favorite from the menu, updates locally, and filters the Favorites tab", async () => {
    const alpha = makeCourse({ id: "c-alpha", title: "Alpha Systems" });
    const beta = makeCourse({ id: "c-beta", title: "Beta Systems" });
    await renderCourses([alpha, beta]);

    let menu = await openCourseMenu("Alpha Systems");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Favorite" }));
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenCalledWith("c-alpha", { favorite: true }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(within(findCard("c-alpha")).getByLabelText("Favorite")).toBeInTheDocument();
    // Local list update, not a full reload.
    expect(api.listCourses).toHaveBeenCalledTimes(1);

    menu = await openCourseMenu("Alpha Systems");
    expect(within(menu).getByRole("menuitem", { name: "Unfavorite" })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Unfavorite" }));
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenLastCalledWith("c-alpha", { favorite: false }),
    );
    await waitFor(() =>
      expect(within(findCard("c-alpha")).queryByLabelText("Favorite")).not.toBeInTheDocument(),
    );

    // Favorite again and confirm the Favorites tab only shows favorites.
    menu = await openCourseMenu("Alpha Systems");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Favorite" }));
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenLastCalledWith("c-alpha", { favorite: true }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("tab", { name: "Favorites" }));
    expect(courseTitles()).toEqual(["Alpha Systems"]);
  });

  it("pins courses first regardless of the chosen sort and toggles Unpin", async () => {
    const alpha = makeCourse({ id: "c-alpha", title: "Alpha Systems" });
    const beta = makeCourse({ id: "c-beta", title: "Beta Systems" });
    await renderCourses([alpha, beta]);

    fireEvent.change(screen.getByLabelText("Sort courses"), { target: { value: "name" } });
    expect(courseTitles()).toEqual(["Alpha Systems", "Beta Systems"]);

    let menu = await openCourseMenu("Beta Systems");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Pin" }));
    await waitFor(() => expect(api.updateCourse).toHaveBeenCalledWith("c-beta", { pinned: true }));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    // Pinned Beta jumps ahead of alphabetically earlier Alpha.
    expect(courseTitles()).toEqual(["Beta Systems", "Alpha Systems"]);
    expect(within(findCard("c-beta")).getByLabelText("Pinned")).toBeInTheDocument();

    menu = await openCourseMenu("Beta Systems");
    expect(within(menu).getByRole("menuitem", { name: "Unpin" })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Unpin" }));
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenLastCalledWith("c-beta", { pinned: false }),
    );
    await waitFor(() => expect(courseTitles()).toEqual(["Alpha Systems", "Beta Systems"]));
    expect(within(findCard("c-beta")).queryByLabelText("Pinned")).not.toBeInTheDocument();
  });

  it("archives and unarchives courses locally and exposes them in the Archived tab", async () => {
    const java = makeCourse({ id: "c1", title: "Java Fundamentals" });
    const rust = makeCourse({ id: "c2", title: "Rust Ownership" });
    await renderCourses([java, rust]);

    let menu = await openCourseMenu("Java Fundamentals");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Archive" }));
    await waitFor(() => expect(api.updateCourse).toHaveBeenCalledWith("c1", { archived: true }));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(courseTitles()).toEqual(["Rust Ownership"]);
    expect(api.listCourses).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: "Archived" }));
    expect(courseTitles()).toEqual(["Java Fundamentals"]);

    menu = await openCourseMenu("Java Fundamentals");
    expect(within(menu).getByRole("menuitem", { name: "Unarchive" })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Unarchive" }));
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenLastCalledWith("c1", { archived: false }),
    );
    expect(await screen.findByText("No courses in Archived")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "All" }));
    expect(courseTitles()).toEqual(["Java Fundamentals", "Rust Ownership"]);
  });

  it("renames a course inline, validates trimmed titles, and cancels on Escape", async () => {
    await renderCourses([makeCourse()]);

    let menu = await openCourseMenu("Java Fundamentals");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Rename" }));
    const input = within(menu).getByRole("textbox", { name: "Course title" });
    expect(input).toHaveValue("Java Fundamentals");

    // Whitespace-only titles are rejected before any API call.
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(within(menu).getByRole("button", { name: /save title/i }));
    expect(within(menu).getByRole("alert")).toHaveTextContent("Title can't be empty.");
    expect(api.updateCourse).not.toHaveBeenCalled();

    // Escape cancels the edit and closes the menu without saving.
    fireEvent.change(input, { target: { value: "Discard Me" } });
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Java Fundamentals" })).toBeInTheDocument();
    expect(api.updateCourse).not.toHaveBeenCalled();

    // Valid rename trims input and updates the card without a reload.
    menu = await openCourseMenu("Java Fundamentals");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Rename" }));
    const renameInput = within(menu).getByRole("textbox", { name: "Course title" });
    fireEvent.change(renameInput, { target: { value: "  Advanced Java  " } });
    fireEvent.click(within(menu).getByRole("button", { name: /save title/i }));
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenCalledWith("c1", { title: "Advanced Java" }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Advanced Java" })).toBeInTheDocument();
    expect(api.listCourses).toHaveBeenCalledTimes(1);
  });

  it("shows folder chips, filters by folder, moves courses to folders, and removes them", async () => {
    const math = makeCourse({ id: "c-math", title: "Algebra", folder: "Math" });
    const physics = makeCourse({ id: "c-phys", title: "Mechanics", folder: "Physics" });
    const unfiled = makeCourse({ id: "c-open", title: "Open Course" });
    await renderCourses([math, physics, unfiled]);

    let folderGroup = screen.getByRole("group", { name: "Filter by folder" });
    expect(within(folderGroup).getByRole("button", { name: "Math" })).toBeInTheDocument();
    expect(within(folderGroup).getByRole("button", { name: "Physics" })).toBeInTheDocument();
    expect(within(findCard("c-math")).getByText("Math")).toBeInTheDocument();

    fireEvent.click(within(folderGroup).getByRole("button", { name: "Math" }));
    expect(courseTitles()).toEqual(["Algebra"]);

    folderGroup = screen.getByRole("group", { name: "Filter by folder" });
    fireEvent.click(within(folderGroup).getByRole("button", { name: "All folders" }));
    expect(courseTitles()).toEqual(["Algebra", "Mechanics", "Open Course"]);

    // Move an unfiled course into a trimmed new folder.
    let menu = await openCourseMenu("Open Course");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Move to folder" }));
    // An input with a datalist suggestion list exposes the combobox role.
    const folderInput = within(menu).getByLabelText("Folder name");
    expect(folderInput).toHaveValue("");
    fireEvent.change(folderInput, { target: { value: "  Science  " } });
    fireEvent.click(within(menu).getByRole("button", { name: /save folder/i }));
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenCalledWith("c-open", { folder: "Science" }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(within(findCard("c-open")).getByText("Science")).toBeInTheDocument();
    folderGroup = screen.getByRole("group", { name: "Filter by folder" });
    expect(within(folderGroup).getByRole("button", { name: "Science" })).toBeInTheDocument();

    // Remove from folder sends folder: null.
    menu = await openCourseMenu("Open Course");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Move to folder" }));
    fireEvent.click(within(menu).getByRole("button", { name: "Remove from folder" }));
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenLastCalledWith("c-open", { folder: null }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(within(findCard("c-open")).queryByText("Science")).not.toBeInTheDocument();
  });

  it("applies cover color presets and resets to Auto from the menu swatches", async () => {
    await renderCourses([makeCourse()]);
    expect(findCard("c1").querySelector("[data-cover-preset]")).toHaveAttribute(
      "data-cover-preset",
      "auto",
    );

    let menu = await openCourseMenu("Java Fundamentals");
    const emerald = within(menu).getByRole("button", { name: "Cover color: Emerald" });
    expect(emerald).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(emerald);
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenCalledWith("c1", { cover_color: "emerald" }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(findCard("c1").querySelector("[data-cover-preset]")).toHaveAttribute(
      "data-cover-preset",
      "emerald",
    );

    menu = await openCourseMenu("Java Fundamentals");
    const auto = within(menu).getByRole("button", { name: "Cover color: Auto" });
    expect(auto).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(auto);
    await waitFor(() =>
      expect(api.updateCourse).toHaveBeenLastCalledWith("c1", { cover_color: null }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(findCard("c1").querySelector("[data-cover-preset]")).toHaveAttribute(
      "data-cover-preset",
      "auto",
    );
  });

  it("switches between Grid and List views, persists cg-library-view, and shows row metadata", async () => {
    const course = makeCourse({
      remaining_read_minutes: 12,
      last_studied_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    });
    const result = await renderCourses([course]);

    expect(window.localStorage.getItem("cg-library-view")).toBeNull();
    expect(screen.getByRole("button", { name: "Grid view" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    let card = allCards()[0];
    expect(card).toHaveAttribute("data-view", "grid");
    expect(within(card).getByText("~12 min left")).toBeInTheDocument();
    expect(within(card).getByText("Last studied 2h ago")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    expect(window.localStorage.getItem("cg-library-view")).toBe("list");
    expect(screen.getByRole("button", { name: "List view" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    card = allCards()[0];
    expect(card).toHaveAttribute("data-view", "list");
    expect(within(card).getByText("42% mastered")).toBeInTheDocument();
    expect(within(card).getByText("55 topics · 80 sources")).toBeInTheDocument();
    expect(within(card).getByText("~12 min left")).toBeInTheDocument();
    expect(within(card).getByText("Last studied 2h ago")).toBeInTheDocument();
    expect(within(card).getByText("Started")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      "/courses/c1",
    );

    // A fresh mount restores the persisted list view.
    result.unmount();
    renderDashboard();
    await screen.findByRole("heading", { name: "My Library" });
    await waitFor(() => expect(allCards()).toHaveLength(1));
    expect(screen.getByRole("button", { name: "List view" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(allCards()[0]).toHaveAttribute("data-view", "list");

    fireEvent.click(screen.getByRole("button", { name: "Grid view" }));
    expect(window.localStorage.getItem("cg-library-view")).toBe("grid");
    expect(allCards()[0]).toHaveAttribute("data-view", "grid");
  });

  it("shows contextual empty states and resets filters", async () => {
    await renderCourses([makeCourse()]);

    fireEvent.click(screen.getByRole("tab", { name: "Failed" }));
    expect(screen.getByText("No courses in Failed")).toBeInTheDocument();
    expect(screen.getByText("No failed jobs or builds right now.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show all courses" }));
    expect(courseTitles()).toEqual(["Java Fundamentals"]);
    expect(screen.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");

    fireEvent.change(screen.getByLabelText("Search courses"), { target: { value: "zzz" } });
    expect(screen.getByText("No courses match")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Clear search" })[0]);
    expect(courseTitles()).toEqual(["Java Fundamentals"]);
  });

  it("renders onboarding and opens CreateCourseModal for an empty library", async () => {
    vi.mocked(api.listCourses).mockResolvedValue({
      courses: [],
      default_visual_enabled: true,
    });
    renderDashboard();

    await screen.findByText("From raw videos to a study routine");
    await waitFor(() => expect(api.getSettings).toHaveBeenCalled());
    expect(screen.getByRole("heading", { name: "My Library" })).toBeInTheDocument();
    for (const step of ["Add material", "Build notes", "Practice", "Complete"]) {
      expect(screen.getByText(step)).toBeInTheDocument();
    }
    expect(screen.getByText("No courses yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refresh courses" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Course title" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New course" }));
    const dialog = await screen.findByRole("dialog", { name: "Start a new course" });
    expect(dialog).toHaveAttribute("data-default-visual", "true");
  });

  it("opens CreateCourseModal from the header button and cg:new-course, then refreshes and navigates on create", async () => {
    await renderCourses([makeCourse()], { defaultVisual: true });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New course" }));
    const dialog = await screen.findByRole("dialog", { name: "Start a new course" });
    expect(dialog).toHaveAttribute("data-default-visual", "true");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close new course dialog" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    act(() => {
      window.dispatchEvent(new Event("cg:new-course"));
    });
    const eventDialog = await screen.findByRole("dialog", { name: "Start a new course" });
    fireEvent.click(
      within(eventDialog).getByRole("button", { name: "Simulate created course" }),
    );
    expect(await screen.findByText("Course workspace")).toBeInTheDocument();
    await waitFor(() => expect(api.listCourses).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("warns when the gateway model is not configured", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(makeSettings(false));
    await renderCourses([makeCourse()]);

    expect(await screen.findByText("Connect an AI model to build courses.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open Settings/i })).toHaveAttribute(
      "href",
      "/settings",
    );
  });

  it("imports a backup through the hidden file input and opens the new course", async () => {
    vi.mocked(api.importCourse).mockResolvedValue({ id: "imp-1", title: "Imported Course" });
    await renderCourses([makeCourse()]);

    const file = new File([JSON.stringify({})], "backup.json", {
      type: "application/json",
    });
    fireEvent.change(screen.getByLabelText("Import course backup"), {
      target: { files: [file] },
    });
    await waitFor(() => expect(api.importCourse).toHaveBeenCalledWith(file));
    expect(await screen.findByText("Course workspace")).toBeInTheDocument();
  });

  it("wires CreateCourseModal's import handler to api.importCourse and opens the imported course", async () => {
    vi.mocked(api.importCourse).mockResolvedValue({ id: "imp-2", title: "Imported Course" });
    await renderCourses([makeCourse()]);

    fireEvent.click(screen.getByRole("button", { name: "New course" }));
    const dialog = await screen.findByRole("dialog", { name: "Start a new course" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Simulate modal import" }));
    await waitFor(() => expect(api.importCourse).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.importCourse).mock.calls[0][0]).toBeInstanceOf(File);
    expect(await screen.findByText("Course workspace")).toBeInTheDocument();
  });
});
