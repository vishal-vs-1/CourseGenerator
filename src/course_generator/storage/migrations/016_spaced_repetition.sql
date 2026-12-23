-- Spaced repetition metadata on question_stats + daily study activity.
ALTER TABLE question_stats ADD COLUMN ease_factor REAL NOT NULL DEFAULT 2.5;
ALTER TABLE question_stats ADD COLUMN interval_days REAL NOT NULL DEFAULT 0;
ALTER TABLE question_stats ADD COLUMN repetitions INTEGER NOT NULL DEFAULT 0;
ALTER TABLE question_stats ADD COLUMN next_review_at TEXT;
ALTER TABLE question_stats ADD COLUMN last_rating INTEGER;

CREATE TABLE IF NOT EXISTS study_activity (
  day TEXT PRIMARY KEY,
  reviews INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0
);
