-- YouTube playlist URLs saved per course so they can be re-checked for new videos.
CREATE TABLE IF NOT EXISTS source_playlists (
  id              TEXT PRIMARY KEY,
  course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  url             TEXT NOT NULL,
  title           TEXT NOT NULL DEFAULT '',
  last_checked_at TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (course_id, url)
);
CREATE INDEX IF NOT EXISTS idx_source_playlists_course ON source_playlists(course_id);
