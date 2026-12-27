-- Keep exactly one previous version (note + topic questions snapshot) per topic
-- so an accepted regeneration can be swapped back to the previous version.
CREATE TABLE IF NOT EXISTS topic_previous_versions (
  topic_id      TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  snapshot_json TEXT NOT NULL,
  saved_at      TEXT NOT NULL
);
