-- Pre-merge snapshots so a topic merge can be undone atomically.
-- The JSON captures both topic rows plus every dependent row the merge can
-- move, merge, or delete (subtopics, notes, questions/stats, history, cards).
CREATE TABLE IF NOT EXISTS topic_merge_snapshots (
  id              TEXT PRIMARY KEY,
  course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  source_topic_id TEXT NOT NULL,
  target_topic_id TEXT NOT NULL,
  snapshot_json   TEXT NOT NULL,
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_topic_merge_snapshots_course
  ON topic_merge_snapshots(course_id, created_at);
