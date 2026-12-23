/* Dashboard behavior tests (R-01 / R-07 / R-08 / R-12).
 *
 * Responsibilities:
 * - Verify the dashboard omits forced review/streak UI and cross-course quiz
 *   averages, renders honest course-wise stats, and preserves the compact
 *   header, overflow menu, sorting, empty onboarding, continue card, import,
 *   and create-modal flows.
 *
 * Boundaries:
 * - Component tests only: `../api` is fully mocked; no network or backend is
 *   touched and all time-dependent assertions use a fixed relative offset.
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
    exportJsonUrl: vi.fn(),
  },
}));

/** Base course summary populated with the scope-aware stats fields. */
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

/** Build one running build progress payload. */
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

/** Configure list/build mocks, render, and wait for the initial data load. */
async function renderCourses(
  courses: CourseSummary[],
  options: { defaultVisual?: boolean; builds?: BuildProgress[] } = {},
) {
  vi.mocked(api.listCourses).mockResolvedValue({
    courses,
    default_visual_enabled: options.defaultVisual ?? false,
  });
  vi.mocked(api.activeBuilds).mockResolvedValue({ builds: options.builds ?? [] });
  renderDashboard();
  if (courses.length > 0) {
    await screen.findAllByText(courses[0].title);
  } else {
    await screen.findByText("From raw videos to a study routine");
  }
  await waitFor(() => expect(api.getSettings).toHaveBeenCalled());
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
  vi.mocked(api.exportJsonUrl).mockImplementation(
    (courseId: string) => `/api/courses/${courseId}/export/json`,
  );
  vi.mocked(api.listCourses).mockResolvedValue({
    courses: [makeCourse()],
    default_visual_enabled: false,
  });
  vi.mocked(api.activeBuilds).mockResolvedValue({ builds: [] });
  vi.mocked(api.getSettings).mockResolvedValue(makeSettings(true));
  // Continue resolution must not hit progress unless a real target exists.
  vi.mocked(api.getProgress).mockRejectedValue(new Error("progress should not be called"));
  vi.mocked(api.deleteCourse).mockResolvedValue({ ok: true });
});

describe("Dashboard", () => {
  it("renders the compact library summary and course-wise stats without forced review UI", async () => {
    await renderCourses([makeCourse()]);

    expect(screen.getByRole("heading", { name: "Your courses" })).toBeInTheDocument();
    expect(screen.getByText("1 course · 80 sources · 55 topics")).toBeInTheDocument();
    expect(screen.getByText("55 topics · 80 sources · 165 questions")).toBeInTheDocument();
    expect(screen.getByText("12/55 topics complete")).toBeInTheDocument();
    expect(screen.getByText("42% mastered")).toBeInTheDocument();
    expect(screen.getByText("Full quiz: 72% best")).toBeInTheDocument();
    expect(screen.getByText("Missed: 4")).toBeInTheDocument();
    expect(screen.getByText("Unseen: 75")).toBeInTheDocument();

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

  it("shows No full quiz yet, dash mastery, and hides quiet missed/unseen stats", async () => {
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
    });
    await renderCourses([fresh]);

    expect(screen.getByText("No full quiz yet")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.queryByText(/Missed:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unseen:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/95%/)).not.toBeInTheDocument();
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

    fireEvent.click(
      screen.getByRole("button", { name: /course actions for java fundamentals/i }),
    );
    const menu = await screen.findByRole("menu");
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
    const orderedTitles = screen
      .getAllByRole("article")
      .map((card) => within(card).getAllByRole("link")[0].textContent);
    expect(orderedTitles).toEqual(["Zeta Mastery", "Alpha Systems", "Mid No Quiz"]);

    fireEvent.change(screen.getByLabelText("Search courses"), { target: { value: "zeta" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("Zeta Mastery")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getAllByRole("article")).toHaveLength(3);
  });

  it("refreshes courses and active builds from the toolbar icon button", async () => {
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

  it("shows the continue card for a real last-visited topic and fetches only that course's progress", async () => {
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
    expect(within(region).getByText("Variables & Types")).toBeInTheDocument();
    expect(within(region).getByText(/opened 2h ago/)).toBeInTheDocument();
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

  it("renders the inline create form and 4-step onboarding for an empty library", async () => {
    vi.mocked(api.listCourses).mockResolvedValue({
      courses: [],
      default_visual_enabled: true,
    });
    vi.mocked(api.createCourse).mockResolvedValue({
      id: "new-1",
      title: "Rust Ownership",
      visual_enabled: true,
    });
    renderDashboard();

    await screen.findByText("From raw videos to a study routine");
    const titleInput = screen.getByRole("textbox", { name: "New course title" });
    expect(titleInput).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeChecked();
    for (const step of ["Add material", "Build notes", "Practice", "Complete"]) {
      expect(screen.getByText(step)).toBeInTheDocument();
    }
    expect(screen.queryByText("No courses yet")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refresh courses" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New course" })).not.toBeInTheDocument();

    fireEvent.change(titleInput, { target: { value: "Rust Ownership" } });
    fireEvent.click(screen.getByRole("button", { name: /create course/i }));
    await waitFor(() =>
      expect(api.createCourse).toHaveBeenCalledWith("Rust Ownership", true),
    );
    expect(await screen.findByText("Course workspace")).toBeInTheDocument();
  });

  it("opens the create modal from the header button and cg:new-course event", async () => {
    vi.mocked(api.createCourse).mockResolvedValue({
      id: "new-2",
      title: "Rust Ownership",
      visual_enabled: false,
    });
    await renderCourses([makeCourse()], { defaultVisual: true });
    expect(screen.queryByRole("textbox", { name: "New course title" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New course" }));
    const dialog = await screen.findByRole("dialog", { name: "Start a new course" });
    expect(within(dialog).getByRole("checkbox")).toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close new course dialog" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    act(() => {
      window.dispatchEvent(new Event("cg:new-course"));
    });
    const eventDialog = await screen.findByRole("dialog", { name: "Start a new course" });
    fireEvent.change(within(eventDialog).getByRole("textbox", { name: "New course title" }), {
      target: { value: "Rust Ownership" },
    });
    fireEvent.click(within(eventDialog).getByRole("checkbox"));
    fireEvent.click(within(eventDialog).getByRole("button", { name: /create course/i }));
    await waitFor(() =>
      expect(api.createCourse).toHaveBeenCalledWith("Rust Ownership", false),
    );
  });

  it("warns when the gateway model is not configured", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(makeSettings(false));
    await renderCourses([makeCourse()]);

    expect(await screen.findByText("No gateway model configured.")).toBeInTheDocument();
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
});
