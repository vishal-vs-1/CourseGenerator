-- Personal annotations (highlights) and grounded "Ask this course" chat history.
CREATE TABLE IF NOT EXISTS highlights (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id      TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  section_index INTEGER NOT NULL DEFAULT 0,
  quote         TEXT NOT NULL,
  note_text     TEXT NOT NULL DEFAULT '',
  color         TEXT NOT NULL DEFAULT 'yellow',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_highlights_course ON highlights(course_id, topic_id);

CREATE TABLE IF NOT EXISTS chat_threads (
  id         TEXT PRIMARY KEY,
  course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id   TEXT,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_threads_course ON chat_threads(course_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id             TEXT PRIMARY KEY,
  thread_id      TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  role           TEXT NOT NULL,
  content        TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_thread ON chat_messages(thread_id, created_at);
