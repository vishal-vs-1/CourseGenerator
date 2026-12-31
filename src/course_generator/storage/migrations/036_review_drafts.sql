-- Unpublished draft content for topics whose reviewed output was blocked or
-- failed during content review. Keeps the attempted notes/questions recoverable
-- so a later review retry can promote them without regenerating from sources.
CREATE TABLE IF NOT EXISTS review_drafts (
  topic_id       TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  note_json      TEXT NOT NULL,
  questions_json TEXT NOT NULL DEFAULT '[]',
  review_json    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_review_drafts_course ON review_drafts(course_id);
