-- Topic reading views mark topics/courses as Started without affecting quiz mastery.
CREATE TABLE IF NOT EXISTS topic_views (
  topic_id  TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  viewed_at TEXT NOT NULL
);
