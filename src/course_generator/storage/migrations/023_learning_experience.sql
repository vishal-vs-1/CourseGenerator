-- Learning-experience refinement: course library metadata, manual topic
-- completion, personal notes, immutable quiz result snapshots, navigator
-- state, question reports, and selection-created flashcards.

ALTER TABLE courses ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
ALTER TABLE courses ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE courses ADD COLUMN archived_at TEXT;
ALTER TABLE courses ADD COLUMN folder TEXT;
ALTER TABLE courses ADD COLUMN cover_color TEXT;

CREATE TABLE IF NOT EXISTS topic_completions (
  topic_id     TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  completed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS topic_personal_notes (
  topic_id   TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  content    TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

ALTER TABLE quiz_sessions ADD COLUMN results_json TEXT;
ALTER TABLE quiz_sessions ADD COLUMN current_index INTEGER NOT NULL DEFAULT 0;
ALTER TABLE quiz_sessions ADD COLUMN flags_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS question_reports (
  id          TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  reason      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_question_reports_course ON question_reports(course_id);

CREATE TABLE IF NOT EXISTS custom_flashcards (
  id         TEXT PRIMARY KEY,
  course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id   TEXT REFERENCES topics(id) ON DELETE SET NULL,
  front      TEXT NOT NULL,
  back       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_custom_flashcards_course ON custom_flashcards(course_id);
