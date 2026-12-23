-- Per-course topic bookmarks (moved from browser localStorage; included in JSON backup).
CREATE TABLE IF NOT EXISTS bookmarks (
  course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id   TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (course_id, topic_id)
);
