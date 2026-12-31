/* Behavior tests for FlashcardsPage: self-paced filters (All cards default,
 * Needs review, Unseen), ?topic= scoping with URL sync, rating flow and
 * completion copy. Uses a mocked `api` module plus MemoryRouter; no network. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type { CourseDetail, Flashcard, FlashcardsPayload, ReviewState } from "../types";
import FlashcardsPage from "./FlashcardsPage";

vi.mock("../api", () => ({
  api: {
    getCourse: vi.fn(),
    getFlashcards: vi.fn(),
    rateFlashcard: vi.fn(),
  },
}));

const COURSE_ID = "course-1";
const TOPIC_ALGEBRA = "t1";
const TOPIC_GEOMETRY = "t2";

/** Build a review-state payload matching the backend serializer. */
function makeState(
  lastRating: number | null,
  repetitions = lastRating === null ? 0 : 1,
): ReviewState {
  return {
    ease_factor: 2.5,
    interval_days: lastRating === null ? 0 : 1,
    repetitions,
    next_review_at: lastRating === null ? null : "2026-12-30T00:00:00Z",
    last_rating: lastRating,
  };
}

/** Build one deterministic flashcard for the mocked deck. */
function makeCard(
  id: string,
  front: string,
  back: string,
  topicId: string,
  topicTitle: string,
  lastRating: number | null,
): Flashcard {
  return {
    id,
    front,
    back,
    topic_id: topicId,
    topic_title: topicTitle,
    source: "note",
    state: makeState(lastRating),
    due: lastRating === null || lastRating <= 1,
  };
}

// Last ratings cover every filter bucket: Again (0), Hard (1), Good (2), unseen (null).
const CARDS: Flashcard[] = [
  makeCard("card-again", "Front card-again", "Back card-again", TOPIC_ALGEBRA, "Algebra", 0),
  makeCard("card-hard", "Front card-hard", "Back card-hard", TOPIC_ALGEBRA, "Algebra", 1),
  makeCard("card-good", "Front card-good", "Back card-good", TOPIC_GEOMETRY, "Geometry", 2),
  makeCard(
    "card-unseen",
    "Front card-unseen",
    "Back card-unseen",
    TOPIC_ALGEBRA,
    "Algebra",
    null,
  ),
];

const DECK: FlashcardsPayload = {
  course: { id: COURSE_ID, title: "Test Course" },
  cards: CARDS,
  count: CARDS.length,
  // Legacy synthetic due count stays non-zero on purpose: the page must ignore it.
  due_count: 3,
};

/** Minimal course detail payload; the page only reads the course title. */
const DETAIL = {
  course: { id: COURSE_ID, title: "Test Course" },
} as unknown as CourseDetail;

/** Renders the current search string beside the route so tests can assert URL sync. */
function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-search">{location.search}</output>;
}

/** Render the flashcards route at the given URL inside MemoryRouter. */
function renderDeck(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/courses/:courseId/flashcards" element={<FlashcardsPage />} />
        <Route path="/courses/:courseId" element={<div>Course page</div>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

/** Render embedded deck inside a Practice-like course route with optional callback. */
function renderEmbeddedDeck(
  initialTopicId: string | null = null,
  onTopicChange?: (topicId: string | null) => void,
) {
  return render(
    <MemoryRouter
      initialEntries={[`/courses/${COURSE_ID}?tab=practice&topic=${TOPIC_ALGEBRA}`]}
    >
      <Routes>
        <Route
          path="/courses/:courseId"
          element={
            <FlashcardsPage
              embedded
              initialTopicId={initialTopicId}
              onTopicChange={onTopicChange}
            />
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

/** Mimic the backend rating response including updated review state + due flag. */
async function fakeRate(_courseId: string, cardId: string, rating: 0 | 1 | 2 | 3) {
  return {
    card_id: cardId,
    rating,
    state: makeState(rating),
    due: rating <= 1,
  };
}

beforeEach(() => {
  vi.mocked(api.getCourse).mockResolvedValue(DETAIL);
  vi.mocked(api.getFlashcards).mockResolvedValue(DECK);
  vi.mocked(api.rateFlashcard).mockImplementation(fakeRate);
});

describe("FlashcardsPage", () => {
  it("opens on All cards from ?topic= with honest copy and no due wording", async () => {
    renderDeck(`/courses/${COURSE_ID}/flashcards?topic=${TOPIC_ALGEBRA}`);

    expect(await screen.findByText("Front card-again")).toBeInTheDocument();

    const allTab = screen.getByRole("tab", { name: "All cards" });
    expect(allTab).toHaveAttribute("aria-selected", "true");
    expect(allTab).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("tab", { name: "Needs review" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    expect(screen.getByRole("tab", { name: "Unseen" })).toHaveAttribute(
      "aria-selected",
      "false",
    );

    // Legacy due wording and controls are gone even though due_count was non-zero.
    expect(screen.queryByRole("tab", { name: /due/i })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(
      /due only|due today|nothing due|caught up for today/i,
    );

    // Header counts reflect the selected topic scope (Algebra: 3 cards).
    expect(screen.getByText("3 cards · 2 needs review · 1 unseen · Algebra")).toBeInTheDocument();

    // ?topic=t1 scopes the initial queue to Algebra while the selector mirrors it.
    expect(screen.getByText("Card 1 of 3")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by topic")).toHaveValue(TOPIC_ALGEBRA);
    expect(screen.queryByText("Front card-good")).not.toBeInTheDocument();
    expect(api.getFlashcards).toHaveBeenCalledTimes(1);
    expect(api.getFlashcards).toHaveBeenCalledWith(COURSE_ID);
  });

  it("updates the deck and ?topic= without refetching when the topic selector changes", async () => {
    renderDeck(`/courses/${COURSE_ID}/flashcards?topic=${TOPIC_ALGEBRA}`);
    expect(await screen.findByText("Front card-again")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter by topic"), {
      target: { value: TOPIC_GEOMETRY },
    });

    expect(screen.getByTestId("location-search")).toHaveTextContent(`?topic=${TOPIC_GEOMETRY}`);
    expect(await screen.findByText("Front card-good")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText("Front card-again")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Card 1 of 1")).toBeInTheDocument();
    expect(screen.getByText(/All cards · Geometry/)).toBeInTheDocument();
    expect(api.getFlashcards).toHaveBeenCalledTimes(1);
  });

  it("narrows the deck to Needs review (last rating 0/1) and Unseen (never rated)", async () => {
    renderDeck(`/courses/${COURSE_ID}/flashcards`);
    expect(await screen.findByText("Front card-again")).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 4")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Needs review" }));
    expect(screen.getByRole("tab", { name: "Needs review" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "All cards" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    // Only the Again (0) and Hard (1) cards remain in the queue.
    expect(screen.getByText("Card 1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Front card-again")).toBeInTheDocument();
    expect(screen.queryByText("Front card-good")).not.toBeInTheDocument();
    expect(screen.queryByText("Front card-unseen")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Unseen" }));
    expect(await screen.findByText("Front card-unseen")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText("Front card-again")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Card 1 of 1")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Unseen" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByText("Front card-good")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "All cards" }));
    expect(await screen.findByText("Front card-again")).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 4")).toBeInTheDocument();
  });

  it("omits inline shortcut hints from the flashcard UI", async () => {
    renderDeck(`/courses/${COURSE_ID}/flashcards?topic=${TOPIC_ALGEBRA}`);
    expect(await screen.findByText("Front card-again")).toBeInTheDocument();

    expect(document.querySelectorAll(".kbd")).toHaveLength(0);
    expect(screen.queryByText("Space to reveal")).not.toBeInTheDocument();
    expect(screen.queryByText("Space to flip back")).not.toBeInTheDocument();
    expect(screen.queryByText(/press Space|keys 1/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Shortcuts")).not.toBeInTheDocument();
    expect(screen.getByText("Click the card to see the answer")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reveal the answer" }));
    expect(await screen.findByRole("button", { name: /Good/ })).toBeInTheDocument();
    expect(document.querySelectorAll(".kbd")).toHaveLength(0);
    expect(screen.queryByText(/keys 1/i)).not.toBeInTheDocument();
  });

  it("only accepts rating keys after reveal and advances once the API confirms", async () => {
    renderDeck(`/courses/${COURSE_ID}/flashcards?topic=${TOPIC_ALGEBRA}`);
    expect(await screen.findByText("Front card-again")).toBeInTheDocument();

    // Rating shortcuts do nothing before the answer is revealed.
    fireEvent.keyDown(window, { key: "3" });
    expect(api.rateFlashcard).not.toHaveBeenCalled();

    // Clicking the card flips it and exposes the rating buttons.
    fireEvent.click(screen.getByRole("button", { name: "Reveal the answer" }));
    expect(await screen.findByRole("button", { name: /Good/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show the question side" })).toBeInTheDocument();

    // Keyboard "3" maps to Good (rating 2) and advances to the next card.
    fireEvent.keyDown(window, { key: "3" });
    await waitFor(() =>
      expect(api.rateFlashcard).toHaveBeenCalledWith(COURSE_ID, "card-again", 2),
    );
    expect(await screen.findByText("Front card-hard")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText("Front card-again")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Card 2 of 3")).toBeInTheDocument();
    expect(api.rateFlashcard).toHaveBeenCalledTimes(1);
  });

  it("shows Deck complete with tally and restarts Review missed on needs_review", async () => {
    renderDeck(`/courses/${COURSE_ID}/flashcards?topic=${TOPIC_ALGEBRA}`);
    expect(await screen.findByText("Front card-again")).toBeInTheDocument();

    // Card 1 (was Again) → Good.
    fireEvent.click(screen.getByRole("button", { name: /show answer/i }));
    fireEvent.click(screen.getByRole("button", { name: /Good/ }));
    expect(await screen.findByText("Front card-hard")).toBeInTheDocument();

    // Card 2 (was Hard) → Again, so it belongs in Needs review afterwards.
    fireEvent.click(screen.getByRole("button", { name: /show answer/i }));
    fireEvent.click(screen.getByRole("button", { name: /Again/ }));
    expect(await screen.findByText("Front card-unseen")).toBeInTheDocument();

    // Card 3 (unseen) → Good.
    fireEvent.click(screen.getByRole("button", { name: /show answer/i }));
    fireEvent.click(screen.getByRole("button", { name: /Good/ }));

    expect(await screen.findByRole("heading", { name: "Deck complete" })).toBeInTheDocument();
    const summary = screen.getByRole("region", { name: "Deck complete" });
    expect(within(summary).getByText("3 cards reviewed")).toBeInTheDocument();
    expect(within(summary).getByText("Again").parentElement).toHaveTextContent("1Again");
    expect(within(summary).getByText("Hard").parentElement).toHaveTextContent("0Hard");
    expect(within(summary).getByText("Good").parentElement).toHaveTextContent("2Good");
    expect(within(summary).getByText("Easy").parentElement).toHaveTextContent("0Easy");
    expect(within(summary).getByRole("link", { name: "Back to course" })).toHaveAttribute(
      "href",
      `/courses/${COURSE_ID}`,
    );

    // Review missed opens the Needs review filter scoped to the current topic.
    fireEvent.click(within(summary).getByRole("button", { name: "Review missed" }));
    expect(screen.getByRole("tab", { name: "Needs review" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByText("Front card-hard")).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 1")).toBeInTheDocument();
  });

  it("Shuffle all restarts a shuffled All cards pass and empty filters offer recovery", async () => {
    renderDeck(`/courses/${COURSE_ID}/flashcards?topic=${TOPIC_GEOMETRY}`);
    expect(await screen.findByText("Front card-good")).toBeInTheDocument();

    // Geometry has one card; rating it finishes the pass without a Review missed action.
    fireEvent.click(screen.getByRole("button", { name: /show answer/i }));
    fireEvent.click(screen.getByRole("button", { name: /Good/ }));
    expect(await screen.findByRole("heading", { name: "Deck complete" })).toBeInTheDocument();
    const summary = screen.getByRole("region", { name: "Deck complete" });
    expect(within(summary).getByText("1 card reviewed")).toBeInTheDocument();
    expect(
      within(summary).queryByRole("button", { name: "Review missed" }),
    ).not.toBeInTheDocument();

    // Shuffle all keeps the topic scope, enables shuffle, and resets to All cards.
    fireEvent.click(within(summary).getByRole("button", { name: "Shuffle all" }));
    expect(screen.getByRole("tab", { name: "All cards" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("location-search")).toHaveTextContent(`?topic=${TOPIC_GEOMETRY}`);
    expect(await screen.findByText("Front card-good")).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 1")).toBeInTheDocument();
    expect(screen.getByText(/All cards · Geometry · shuffled/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Shuffle" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // The rated Geometry card is no longer in Needs review, so the filter is empty.
    fireEvent.click(screen.getByRole("tab", { name: "Needs review" }));
    expect(await screen.findByText("No cards in this filter")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/caught up|due today|due only/i);
    expect(screen.getByRole("button", { name: "Study all" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset filters" })).toBeInTheDocument();

    // Study all keeps the topic scope while switching the filter back to All cards.
    fireEvent.click(screen.getByRole("button", { name: "Study all" }));
    expect(screen.getByRole("tab", { name: "All cards" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("location-search")).toHaveTextContent(`?topic=${TOPIC_GEOMETRY}`);
    expect(await screen.findByText("Front card-good")).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 1")).toBeInTheDocument();

    // Reset filters clears both the topic query and any narrowed filter.
    fireEvent.click(screen.getByRole("tab", { name: "Needs review" }));
    expect(await screen.findByText("No cards in this filter")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(screen.getByLabelText("Filter by topic")).toHaveValue("all");
    expect(screen.getByTestId("location-search").textContent).toBe("");
    expect(await screen.findByText(/Front card-/)).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 4")).toBeInTheDocument();
  });

  it("keeps the revealed card on a rating error and lets the learner retry", async () => {
    vi.mocked(api.rateFlashcard).mockRejectedValueOnce(new Error("network down"));
    renderDeck(`/courses/${COURSE_ID}/flashcards?topic=${TOPIC_GEOMETRY}`);
    expect(await screen.findByText("Front card-good")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /show answer/i }));
    fireEvent.click(screen.getByRole("button", { name: /Good/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("network down");
    expect(screen.getByText("Front card-good")).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 1")).toBeInTheDocument();

    // Retry succeeds on the same card and completes the pass.
    fireEvent.click(screen.getByRole("button", { name: /Good/ }));
    expect(await screen.findByRole("heading", { name: "Deck complete" })).toBeInTheDocument();
    expect(api.rateFlashcard).toHaveBeenCalledTimes(2);
  });

  it("embedded deck ignores the reader ?topic, reports topic changes, and hides Back to course", async () => {
    const onTopicChange = vi.fn();
    const first = renderEmbeddedDeck(null, onTopicChange);
    expect(await screen.findByText("Front card-again")).toBeInTheDocument();
    // URL still has topic=t1 from the reader, but without an explicit seed the
    // embedded deck stays on All cards and offers no Back to course link.
    expect(screen.getByText("Card 1 of 4")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by topic")).toHaveValue("all");
    expect(screen.queryByRole("link", { name: "Back to course" })).not.toBeInTheDocument();
    first.unmount();

    const seeded = renderEmbeddedDeck(TOPIC_ALGEBRA, onTopicChange);
    expect(await screen.findByText("Front card-again")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by topic")).toHaveValue(TOPIC_ALGEBRA);
    expect(onTopicChange).toHaveBeenCalledWith(TOPIC_ALGEBRA);
    seeded.unmount();

    vi.mocked(api.getFlashcards).mockResolvedValueOnce({
      ...DECK,
      cards: [],
      count: 0,
    });
    const emptyDeck = renderEmbeddedDeck(null, onTopicChange);
    expect(await screen.findByText("No flashcards yet")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Back to course" })).not.toBeInTheDocument();
    emptyDeck.unmount();
  });

  it("embedded deck hides Back to course in empty-filter and deck-complete states", async () => {
    const emptyFilter = renderEmbeddedDeck(TOPIC_GEOMETRY);
    expect(await screen.findByText("Front card-good")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Needs review/ }));
    expect(await screen.findByText("No cards in this filter")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Back to course" })).not.toBeInTheDocument();
    emptyFilter.unmount();

    renderEmbeddedDeck(TOPIC_GEOMETRY);
    expect(await screen.findByText("Front card-good")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /show answer/i }));
    fireEvent.click(screen.getByRole("button", { name: /Good/ }));
    expect(await screen.findByRole("heading", { name: "Deck complete" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Back to course" })).not.toBeInTheDocument();
  });

  it("ignores flashcard keyboard shortcuts while an overlay dialog is open", async () => {
    renderDeck(`/courses/${COURSE_ID}/flashcards?topic=${TOPIC_ALGEBRA}`);
    expect(await screen.findByText("Front card-again")).toBeInTheDocument();

    const overlay = document.createElement("div");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    document.body.appendChild(overlay);
    try {
      fireEvent.keyDown(window, { key: " " });
      expect(screen.getByRole("button", { name: "Reveal the answer" })).toBeInTheDocument();

      overlay.remove();
      fireEvent.click(screen.getByRole("button", { name: "Reveal the answer" }));
      expect(await screen.findByRole("button", { name: /Good/ })).toBeInTheDocument();

      const ratingOverlay = document.createElement("div");
      ratingOverlay.setAttribute("role", "dialog");
      ratingOverlay.setAttribute("aria-modal", "true");
      document.body.appendChild(ratingOverlay);
      try {
        fireEvent.keyDown(window, { key: "3" });
        expect(api.rateFlashcard).not.toHaveBeenCalled();
        expect(screen.getByText("Front card-again")).toBeInTheDocument();
      } finally {
        ratingOverlay.remove();
      }
    } finally {
      overlay.remove();
    }
  });
});
