/* Flashcards study screen: self-paced deck of deterministic cards derived from
 * notes and quiz questions; flip to reveal and rate recall with
 * Again/Hard/Good/Easy (0-3) as a personal self-assessment.
 *
 * Responsibilities:
 * - Load the course title and deck, and expose self-paced filters (All cards,
 *   Needs review, Unseen), topic scoping (?topic=<id>), and shuffle.
 * - Flip the active card with a spring rotation and submit ratings to the
 *   backend; advance only after the API confirms the updated review state so an
 *   error never loses card position.
 * - Render loading, error, empty-deck, empty-filter and deck-complete states.
 *
 * Boundaries: scheduling math and persistence live on the server; this page
 * only keeps local deck state in sync for the active pass and never surfaces
 * synthetic "due" urgency. */

import { Select } from "../components/Select";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowLeft,
  Check,
  Eye,
  EyeOff,
  Keyboard,
  Layers,
  RefreshCw,
  RotateCcw,
  Shuffle,
} from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";

import { api } from "../api";
import { hasOpenOverlay } from "../components/ShortcutHelp";
import { EASE_OUT_EXPO, SlidingPill } from "../components/motion";
import { EmptyState, ErrorBanner, ProgressBar, Skeleton, Spinner } from "../components/ui";
import type { Flashcard, ReviewState } from "../types";

type Rating = 0 | 1 | 2 | 3;
type FilterMode = "all" | "needs_review" | "unseen";

/* Sentinel topic key for cards without a topic (kept out of real topic ids). */
const GENERAL_TOPIC = "__general__";

const RATING_ORDER: Rating[] = [0, 1, 2, 3];

/* Horizontal distance (px) cards travel when entering/leaving a pass. */
const CARD_SLIDE_PX = 20;

/* Human labels for the self-paced study filters. */
const FILTER_LABELS: Record<FilterMode, string> = {
  all: "All cards",
  needs_review: "Needs review",
  unseen: "Unseen",
};

/* Forward slide: the next card enters from the right, the rated card exits left. */
const CARD_VARIANTS = {
  enter: (reduce: boolean) => ({ opacity: 0, x: reduce ? 0 : CARD_SLIDE_PX }),
  center: { opacity: 1, x: 0 },
  exit: (reduce: boolean) => ({ opacity: 0, x: reduce ? 0 : -CARD_SLIDE_PX }),
};

const RATING_META: Record<
  Rating,
  { label: string; key: string; hint: string; tint: string }
> = {
  0: { label: "Again", key: "1", hint: "Missed it", tint: "tint-rose" },
  1: { label: "Hard", key: "2", hint: "Struggled", tint: "tint-amber" },
  2: { label: "Good", key: "3", hint: "Got it", tint: "tint-green" },
  3: { label: "Easy", key: "4", hint: "Instant", tint: "tint-green" },
};

/** Fresh per-pass tally of ratings. */
function emptyTally(): Record<Rating, number> {
  return { 0: 0, 1: 0, 2: 0, 3: 0 };
}

/** Fisher-Yates shuffle returning a new array (client-side only). */
function shuffled<T>(items: T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

/** Stable filter key for a card's topic (General cards get a sentinel key). */
function topicKeyOf(card: Flashcard): string {
  return card.topic_id ?? GENERAL_TOPIC;
}

/** True when a card was last self-rated Again (0) or Hard (1). */
function isNeedsReview(card: Flashcard): boolean {
  const state = card.state as Partial<ReviewState> | null | undefined;
  const rating = state?.last_rating;
  return rating === 0 || rating === 1;
}

/**
 * True when a card has never been rated. `last_rating === null` is the primary
 * signal; payloads without `last_rating` fall back to `repetitions === 0`.
 */
function isUnseen(card: Flashcard): boolean {
  const state = card.state as Partial<ReviewState> | null | undefined;
  if (!state) return true;
  if (state.last_rating === null) return true;
  if (state.last_rating === undefined) {
    return state.repetitions === undefined || state.repetitions === 0;
  }
  return false;
}

/** Build the ordered queue of card ids for the active filter/topic/shuffle. */
function buildQueue(
  cards: Flashcard[],
  filterMode: FilterMode,
  topicKey: string,
  shouldShuffle: boolean,
): string[] {
  const eligible = cards.filter((card) => {
    if (topicKey !== "all" && topicKeyOf(card) !== topicKey) return false;
    if (filterMode === "needs_review") return isNeedsReview(card);
    if (filterMode === "unseen") return isUnseen(card);
    return true;
  });
  return (shouldShuffle ? shuffled(eligible) : eligible).map((card) => card.id);
}

/** Quiet back link shown above every deck state. */
function BackToCourse({ courseId }: { courseId: string }) {
  return (
    <Link to={`/courses/${courseId}`} className="btn-quiet -ml-2 text-sm">
      <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
      Back to course
    </Link>
  );
}

/** Footer strip listing the keyboard shortcuts available while studying. */
function KeyboardHints() {
  return (
    <footer className="text-muted border-line flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t pt-4 text-xs">
      <span className="text-ink2 inline-flex items-center gap-1.5 font-medium">
        <Keyboard className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
        Shortcuts
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="kbd">Space</span> flip
      </span>
      {RATING_ORDER.map((rating) => (
        <span key={rating} className="inline-flex items-center gap-1.5">
          <span className="kbd">{RATING_META[rating].key}</span> {RATING_META[rating].label}
        </span>
      ))}
    </footer>
  );
}

export interface FlashcardsPageProps {
  /** Course id override when embedded in the unified Practice tab. */
  courseId?: string;
  /** Initial topic scope passed from the reader/More link. */
  initialTopicId?: string | null;
  /** Hide the standalone Back to course link when embedded. */
  embedded?: boolean;
  /**
   * Optional controlled topic-scope callback used by the embedded Practice
   * tab so the chosen deck topic survives Quiz/Flashcards remounts.
   */
  onTopicChange?: (topicId: string | null) => void;
}

export default function FlashcardsPage({
  courseId: courseIdProp,
  initialTopicId = null,
  embedded = false,
  onTopicChange,
}: FlashcardsPageProps = {}) {
  const params = useParams();
  const courseId = courseIdProp || params.courseId || "";
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTopic = embedded ? initialTopicId : searchParams.get("topic");
  const requestedTopicRef = useRef<string | null>(requestedTopic);
  const onTopicChangeRef = useRef(onTopicChange);
  useEffect(() => {
    requestedTopicRef.current = requestedTopic;
    onTopicChangeRef.current = onTopicChange;
  }, [requestedTopic, onTopicChange]);
  // `null` means reduced motion is unavailable; treat it as "do not reduce".
  const reduceMotion = useReducedMotion() === true;
  const [courseTitle, setCourseTitle] = useState("");
  const [cards, setCards] = useState<Flashcard[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Study always opens on the full deck; learners opt into narrower filters.
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [topicKey, setTopicKey] = useState("all");
  const [shuffle, setShuffle] = useState(false);
  const [queue, setQueue] = useState<string[]>([]);
  const [cursor, setCursor] = useState(0);
  const [flipped, setFlipped] = useState(false);
  // Once the answer has been shown for the current card, rating controls stay
  // visible on both faces until the card is rated or the pass restarts.
  const [revealed, setRevealed] = useState(false);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [ratingError, setRatingError] = useState<string | null>(null);
  const [tally, setTally] = useState<Record<Rating, number>>(emptyTally);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [detail, deck] = await Promise.all([
        api.getCourse(courseId),
        api.getFlashcards(courseId),
      ]);
      // A topic-scoped link from the reader seeds the deck filter.
      const wantedTopic = requestedTopicRef.current;
      const initialTopic =
        wantedTopic && deck.cards.some((card) => topicKeyOf(card) === wantedTopic)
          ? wantedTopic
          : "all";
      setCourseTitle(detail.course.title || deck.course.title || "Course");
      setCards(deck.cards);
      setFilterMode("all");
      setTopicKey(initialTopic);
      // Keep an embedded parent in sync when the requested topic was absent.
      onTopicChangeRef.current?.(initialTopic === "all" ? null : initialTopic);
      setShuffle(false);
      setQueue(buildQueue(deck.cards, "all", initialTopic, false));
      setCursor(0);
      setFlipped(false);
      setRevealed(false);
      setRatingError(null);
      setTally(emptyTally());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
      setCards(null);
    } finally {
      setLoading(false);
    }
  }, [courseId]);

  useEffect(() => {
    setCards(null);
    setCourseTitle("");
    void load();
  }, [load]);

  const cardById = useMemo(
    () => new Map((cards ?? []).map((card) => [card.id, card])),
    [cards],
  );

  // Header/filter counts always reflect the selected topic scope, never the
  // whole deck while a topic filter is active.
  const scopedCards = useMemo(
    () =>
      (cards ?? []).filter((card) => {
        if (topicKey === "all") return true;
        if (topicKey !== "all") return topicKeyOf(card) === topicKey;
        return true;
      }),
    [cards, topicKey],
  );
  const totalCount = scopedCards.length;
  const needsReviewCount = useMemo(
    () => scopedCards.filter(isNeedsReview).length,
    [scopedCards],
  );
  const unseenCount = useMemo(() => scopedCards.filter(isUnseen).length, [scopedCards]);

  const topicOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const card of cards ?? []) {
      const key = topicKeyOf(card);
      if (!options.has(key)) options.set(key, card.topic_title || "General");
    }
    return [...options.entries()].map(([id, title]) => ({ id, title }));
  }, [cards]);

  // Cards rated Again/Hard inside the active topic scope; drives "Review missed".
  const selectionReviewCount = useMemo(
    () => scopedCards.filter(isNeedsReview).length,
    [scopedCards],
  );

  const currentCard = cursor < queue.length ? (cardById.get(queue[cursor]) ?? null) : null;
  const queueFinished = queue.length > 0 && cursor >= queue.length;
  const progressPct = queue.length
    ? Math.round((Math.min(cursor, queue.length) / queue.length) * 100)
    : 0;
  const topicLabel = topicOptions.find((option) => option.id === topicKey)?.title;
  const hasCustomFilters = filterMode !== "all" || topicKey !== "all";

  // Empty-filter explanations stay honest and point back to the full deck.
  const topicSuffix = topicKey !== "all" && topicLabel ? ` in ${topicLabel}` : "";
  const emptyFilterHint =
    filterMode === "needs_review"
      ? `No cards${topicSuffix} were last rated Again or Hard. Study all cards or reset the filters.`
      : filterMode === "unseen"
        ? `Every card${topicSuffix} has already been rated at least once. Study all cards or reset the filters.`
        : "No cards match the current filters. Reset the filters to see the full deck.";

  /** Reset the pass (and optionally filter/topic/shuffle) from the live deck. */
  function restartWith(nextFilter: FilterMode, nextTopic: string, nextShuffle: boolean) {
    if (!cards) return;
    if (!embedded) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (nextTopic === "all") next.delete("topic");
          else next.set("topic", nextTopic);
          return next;
        },
        { replace: true },
      );
    }
    setFilterMode(nextFilter);
    setTopicKey(nextTopic);
    onTopicChangeRef.current?.(nextTopic === "all" ? null : nextTopic);
    setShuffle(nextShuffle);
    setQueue(buildQueue(cards, nextFilter, nextTopic, nextShuffle));
    setCursor(0);
    setFlipped(false);
    setRevealed(false);
    setRatingError(null);
    setTally(emptyTally());
  }

  /** Flip the active card; ignores flips while a rating write is in flight. */
  const flip = useCallback(() => {
    if (!currentCard || ratingBusy) return;
    setRevealed(true);
    setFlipped((prev) => !prev);
  }, [currentCard, ratingBusy]);

  /** Persist a rating, then advance; on failure keep the card and its flip. */
  const rateCard = useCallback(
    async (rating: Rating) => {
      if (!currentCard || ratingBusy) return;
      setRatingBusy(true);
      setRatingError(null);
      try {
        const response = await api.rateFlashcard(courseId, currentCard.id, rating);
        // api.ts narrows the response to card_id/rating, but the backend also
        // returns the new review state and due flag used to keep the deck fresh.
        const payload = response as {
          card_id: string;
          rating: number;
          state?: ReviewState;
          due?: boolean;
        };
        setCards((prev) => {
          if (!prev) return prev;
          return prev.map((card) => {
            if (card.id !== currentCard.id) return card;
            // Fall back to the submitted rating if a response omits state so
            // the self-paced filters still reflect what the learner chose.
            const nextState = payload.state ?? { ...card.state, last_rating: rating };
            const nextDue = typeof payload.due === "boolean" ? payload.due : rating <= 1;
            return { ...card, state: nextState, due: nextDue };
          });
        });
        setTally((prev) => ({ ...prev, [rating]: prev[rating] + 1 }));
        setCursor((prev) => prev + 1);
        setFlipped(false);
        setRevealed(false);
      } catch (err: unknown) {
        // Stay on the same revealed card so the learner can retry the rating.
        setRatingError(err instanceof Error ? err.message : String(err));
      } finally {
        setRatingBusy(false);
      }
    },
    [courseId, currentCard, ratingBusy],
  );

  // Space/Enter flip when focus is not on a control; 1-4 rate a revealed card.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      // Overlays own the keyboard; never flip or rate a card underneath them.
      if (hasOpenOverlay()) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || target.isContentEditable) {
          return;
        }
      }
      if (!currentCard) return;
      const isInteractive = Boolean(target?.closest("button, a, [role='button']"));
      if (event.key === " " || event.key === "Spacebar" || event.key === "Enter") {
        // Focused controls handle their own activation; the card handles its
        // own Enter/Space so it does not flip twice.
        if (isInteractive) return;
        event.preventDefault();
        flip();
        return;
      }
      if (revealed && !ratingBusy) {
        const rating = (
          { "1": 0, "2": 1, "3": 2, "4": 3 } as Record<string, Rating>
        )[event.key];
        if (rating !== undefined) {
          event.preventDefault();
          void rateCard(rating);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [currentCard, revealed, ratingBusy, flip, rateCard]);

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-6" aria-busy="true">
        {embedded ? null : <BackToCourse courseId={courseId} />}
        <div className="space-y-2">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
        <div className="panel space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-8 w-28" />
            <Skeleton className="h-8 w-28" />
            <Skeleton className="ml-auto h-8 w-24" />
          </div>
          <Skeleton className="h-72 w-full !rounded-2xl sm:h-80" />
          <div className="mx-auto flex gap-2">
            <Skeleton className="h-9 w-36" />
          </div>
        </div>
        <span className="sr-only">Loading flashcards…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        {embedded ? null : <BackToCourse courseId={courseId} />}
        <ErrorBanner message={error} />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary" onClick={() => void load()}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!cards || cards.length === 0) {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        {embedded ? null : <BackToCourse courseId={courseId} />}
        <EmptyState
          title="No flashcards yet"
          hint="Flashcards are generated from the course's note key points, sections, and quiz questions. Build the course first, then come back to study."
          action={
            embedded ? undefined : (
              <Link to={`/courses/${courseId}`} className="btn-primary">
                Back to course
              </Link>
            )
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {embedded ? null : <BackToCourse courseId={courseId} />}

      <header>
        {embedded ? (
          <h2 className="text-ink text-lg font-semibold">Flashcards</h2>
        ) : (
          <h1 className="text-ink mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            {courseTitle || "Course"}
          </h1>
        )}
        <p className="text-muted mt-1 text-xs">
          {totalCount} card{totalCount === 1 ? "" : "s"} · {needsReviewCount} needs review ·{" "}
          {unseenCount} unseen
          {topicKey !== "all" && topicLabel ? ` · ${topicLabel}` : ""}
        </p>
      </header>

      <section
        className="panel flex flex-wrap items-center gap-2 p-3 sm:p-4"
        aria-label="Deck controls"
      >
        <SlidingPill<FilterMode>
          ariaLabel="Card filter"
          value={filterMode}
          disabled={ratingBusy}
          onChange={(next) => {
            if (next !== filterMode) restartWith(next, topicKey, shuffle);
          }}
          options={[
            {
              value: "all",
              // Counts are visual only so each tab's accessible name stays crisp.
              label: (
                <>
                  All cards
                  <span className="text-faint tabular-nums" aria-hidden="true">
                    {totalCount}
                  </span>
                </>
              ),
            },
            {
              value: "needs_review",
              label: (
                <>
                  Needs review
                  <span className="text-faint tabular-nums" aria-hidden="true">
                    {needsReviewCount}
                  </span>
                </>
              ),
            },
            {
              value: "unseen",
              label: (
                <>
                  Unseen
                  <span className="text-faint tabular-nums" aria-hidden="true">
                    {unseenCount}
                  </span>
                </>
              ),
            },
          ]}
        />

        {topicOptions.length > 1 ? (
          <Select
            className="input !w-auto !py-2 text-xs sm:text-sm"
            value={topicKey}
            disabled={ratingBusy}
            onChange={(event) => restartWith(filterMode, event.target.value, shuffle)}
            aria-label="Filter by topic"
          >
            <option value="all">All topics</option>
            {topicOptions.map((topic) => (
              <option key={topic.id} value={topic.id}>
                {topic.title}
              </option>
            ))}
          </Select>
        ) : null}

        <button
          type="button"
          disabled={ratingBusy}
          aria-pressed={shuffle}
          onClick={() => restartWith(filterMode, topicKey, !shuffle)}
          className={`btn-ghost ml-auto !px-3 !py-2 text-xs ${
            shuffle ? "!border-accentline !bg-accentsoft !text-accentink" : ""
          }`}
          title="Shuffle card order"
        >
          <Shuffle className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
          Shuffle
        </button>
      </section>

      {queue.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-muted flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-ink2 font-medium" aria-live="polite">
              {queueFinished
                ? `Completed ${queue.length} of ${queue.length}`
                : `Card ${Math.min(cursor + 1, queue.length)} of ${queue.length}`}
            </span>
            <span>
              {FILTER_LABELS[filterMode]}
              {topicKey !== "all" && topicLabel ? ` · ${topicLabel}` : ""}
              {shuffle ? " · shuffled" : ""}
            </span>
          </div>
          <ProgressBar pct={progressPct} />
        </div>
      ) : null}

      {queue.length === 0 ? (
        <section className="panel px-6 py-10 text-center sm:py-12" aria-live="polite">
          <span className="tint-neutral mx-auto flex h-12 w-12 items-center justify-center rounded-full border">
            <Layers className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
          </span>
          <p className="eyebrow mt-4">Empty filter</p>
          <h2 className="text-ink mt-1 text-xl font-semibold tracking-tight">
            No cards in this filter
          </h2>
          <p className="text-muted mx-auto mt-1.5 max-w-md text-sm leading-relaxed">
            {emptyFilterHint}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              className="btn-primary"
              onClick={() => restartWith("all", topicKey, shuffle)}
            >
              <Layers className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              Study all
            </button>
            {hasCustomFilters ? (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => restartWith("all", "all", shuffle)}
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                Reset filters
              </button>
            ) : null}
            {embedded ? null : (
              <Link to={`/courses/${courseId}`} className="btn-ghost">
                Back to course
              </Link>
            )}
          </div>
        </section>
      ) : queueFinished ? (
        <section
          className="panel animate-rise px-6 py-10 text-center sm:py-12"
          aria-live="polite"
          aria-label="Deck complete"
        >
          <span className="tint-green mx-auto flex h-12 w-12 items-center justify-center rounded-full border">
            <Check className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
          </span>
          <p className="eyebrow mt-4">Session complete</p>
          <h2 className="text-ink mt-1 text-xl font-semibold tracking-tight">Deck complete</h2>
          <p className="text-muted mx-auto mt-1.5 max-w-md text-sm leading-relaxed">
            {queue.length} card{queue.length === 1 ? "" : "s"} reviewed
          </p>
          <div className="mx-auto mt-5 grid max-w-md grid-cols-2 gap-2 sm:grid-cols-4">
            {RATING_ORDER.map((rating) => {
              const meta = RATING_META[rating];
              return (
                <div
                  key={rating}
                  className={`${meta.tint} rounded-lg border px-3 py-2 text-center`}
                >
                  <p className="text-lg font-semibold tabular-nums">{tally[rating]}</p>
                  <p className="text-xs font-medium">{meta.label}</p>
                </div>
              );
            })}
          </div>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {selectionReviewCount > 0 ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => restartWith("needs_review", topicKey, shuffle)}
              >
                <RotateCcw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                Review missed
                <span className="tabular-nums opacity-75" aria-hidden="true">
                  {selectionReviewCount}
                </span>
              </button>
            ) : null}
            <button
              type="button"
              className={selectionReviewCount > 0 ? "btn-ghost" : "btn-primary"}
              onClick={() => restartWith("all", topicKey, true)}
            >
              <Shuffle className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              Shuffle all
            </button>
            {hasCustomFilters ? (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => restartWith("all", "all", shuffle)}
              >
                Reset filters
              </button>
            ) : null}
            {embedded ? null : (
              <Link to={`/courses/${courseId}`} className="btn-ghost">
                Back to course
              </Link>
            )}
          </div>
        </section>
      ) : (
        <section aria-label="Flashcard" className="space-y-4">
          <AnimatePresence mode="wait" initial={false} custom={reduceMotion}>
            {currentCard ? (
              <motion.div
                key={currentCard.id}
                custom={reduceMotion}
                variants={CARD_VARIANTS}
                initial="enter"
                animate="center"
                exit="exit"
                transition={{ duration: reduceMotion ? 0 : 0.2, ease: EASE_OUT_EXPO }}
                className="space-y-4"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="chip tint-neutral">
                    <Layers className="h-3 w-3" strokeWidth={1.9} aria-hidden="true" />
                    {currentCard.topic_title || "General"}
                  </span>
                  <span
                    className={`chip ${
                      "tint-neutral"
                    }`}
                  >
                    {currentCard.source === "question" ? "Question" : "Note"}
                  </span>
                </div>

                <div style={{ perspective: "1400px" }}>
                  <motion.div
                    role="button"
                    tabIndex={0}
                    aria-label={flipped ? "Show the question side" : "Reveal the answer"}
                    onClick={flip}
                    onKeyDown={(event) => {
                      if (event.key === " " || event.key === "Enter") {
                        event.preventDefault();
                        flip();
                      }
                    }}
                    className="relative h-72 w-full cursor-pointer select-none sm:h-80"
                    style={{ transformStyle: "preserve-3d" }}
                    initial={false}
                    animate={{ rotateY: flipped ? 180 : 0 }}
                    transition={
                      reduceMotion
                        ? { duration: 0 }
                        : { type: "spring", stiffness: 260, damping: 24 }
                    }
                  >
                    <div
                      className="border-line bg-surface absolute inset-0 flex flex-col overflow-hidden rounded-2xl border p-5 shadow-[var(--shadow-panel)] sm:p-7"
                      style={{ backfaceVisibility: "hidden", WebkitBackfaceVisibility: "hidden" }}
                      aria-hidden={flipped}
                    >
                      <div className="text-muted flex items-center justify-between gap-2 text-xs font-semibold">
                        <span>Question</span>
                        <span className="text-faint flex items-center gap-1.5 normal-case tracking-normal">
                          <Eye className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                          Space to reveal
                        </span>
                      </div>
                      <div className="flex min-h-0 flex-1 overflow-y-auto py-4">
                        <p className="text-ink my-auto w-full text-center text-xl leading-relaxed font-semibold tracking-tight sm:text-2xl">
                          {currentCard.front}
                        </p>
                      </div>
                      <p className="text-faint text-center text-xs">
                        Click the card or press Space to see the answer
                      </p>
                    </div>

                    <div
                      className="border-line bg-surface absolute inset-0 flex flex-col overflow-hidden rounded-2xl border p-5 shadow-[var(--shadow-panel)] sm:p-7"
                      style={{
                        backfaceVisibility: "hidden",
                        WebkitBackfaceVisibility: "hidden",
                        transform: "rotateY(180deg)",
                      }}
                      aria-hidden={!flipped}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                        <span className="text-accentink">Answer</span>
                        <span className="text-faint flex items-center gap-1.5 normal-case tracking-normal">
                          <EyeOff className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                          Space to flip back
                        </span>
                      </div>
                      <div className="flex min-h-0 flex-1 overflow-y-auto py-4">
                        <p className="text-ink2 my-auto w-full text-center text-base leading-relaxed whitespace-pre-line sm:text-lg">
                          {currentCard.back}
                        </p>
                      </div>
                      <p className="text-faint text-center text-xs">
                        Rate your recall with the buttons below or keys 1–4
                      </p>
                    </div>
                  </motion.div>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    className="btn-ghost !py-2 text-xs sm:text-sm"
                    onClick={flip}
                    disabled={ratingBusy}
                  >
                    {flipped ? (
                      <EyeOff className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                    )}
                    {flipped ? "Show question" : "Show answer"}
                    <span className="kbd">Space</span>
                  </button>
                </div>

                {revealed ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {RATING_ORDER.map((rating) => {
                        const meta = RATING_META[rating];
                        return (
                          <button
                            key={rating}
                            type="button"
                            disabled={ratingBusy}
                            onClick={() => void rateCard(rating)}
                            className={`${meta.tint} flex flex-col items-center gap-0.5 rounded-xl border px-3 py-2 text-xs font-semibold transition hover:-translate-y-0.5 disabled:pointer-events-none disabled:opacity-55 sm:text-sm`}
                          >
                            <span className="flex items-center gap-1.5">
                              <span className="kbd">{meta.key}</span>
                              {meta.label}
                            </span>
                            <span className="text-xs font-normal opacity-80">{meta.hint}</span>
                          </button>
                        );
                      })}
                    </div>
                    {ratingBusy ? (
                      <p className="text-muted flex items-center justify-center gap-2 text-xs">
                        <Spinner className="h-3.5 w-3.5" />
                        Saving rating…
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-muted text-center text-xs">
                    Reveal the answer to rate your recall with <span className="kbd">1</span>–
                    <span className="kbd">4</span>.
                  </p>
                )}

                {ratingError ? <ErrorBanner message={ratingError} /> : null}
              </motion.div>
            ) : null}
          </AnimatePresence>
        </section>
      )}

      <KeyboardHints />
    </div>
  );
}
