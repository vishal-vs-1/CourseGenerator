-- Persisted build run history + token telemetry (Phase 3, P3-05).
CREATE TABLE IF NOT EXISTS build_runs (
  id              TEXT PRIMARY KEY,
  course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  mode            TEXT NOT NULL,
  model           TEXT,
  thinking_mode   TEXT,
  status          TEXT NOT NULL,
  message         TEXT,
  error           TEXT,
  steps_json      TEXT NOT NULL DEFAULT '[]',
  usage_json      TEXT NOT NULL DEFAULT '{}',
  topics_count    INTEGER,
  notes_count     INTEGER,
  questions_count INTEGER,
  started_at      TEXT NOT NULL,
  finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_build_runs_course ON build_runs(course_id, started_at DESC);
