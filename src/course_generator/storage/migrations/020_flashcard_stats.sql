-- Spaced-repetition scheduling for deterministic note/quiz flashcards.
CREATE TABLE IF NOT EXISTS flashcard_stats (
  card_id        TEXT PRIMARY KEY,
  course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  ease_factor    REAL NOT NULL DEFAULT 2.5,
  interval_days  REAL NOT NULL DEFAULT 0,
  repetitions    INTEGER NOT NULL DEFAULT 0,
  next_review_at TEXT,
  last_rating    INTEGER,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flashcard_stats_course ON flashcard_stats(course_id);
