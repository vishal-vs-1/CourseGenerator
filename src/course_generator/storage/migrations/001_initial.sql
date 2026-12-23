-- Initial schema: courses, sources, jobs, timeline, topics, notes, quiz bank.
-- Mirrors docs/LLD.md section 4. Values stored in TEXT columns are the string
-- values of the domain enums; tests/unit/test_enums.py pins them.

-- Courses and sources -------------------------------------------------------

CREATE TABLE courses (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE sources (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,          -- youtube_video | local_video | pdf
  external_id   TEXT,                  -- youtube id or file hash
  title         TEXT NOT NULL,
  location      TEXT NOT NULL,         -- URL or path
  duration_s    REAL,                  -- media only
  page_count    INTEGER,               -- PDF only
  metadata_json TEXT,
  created_at    TEXT NOT NULL,
  UNIQUE (course_id, kind, location)    -- re-adding the same content is a no-op
);

-- Background jobs -----------------------------------------------------------

CREATE TABLE jobs (
  id              TEXT PRIMARY KEY,
  source_id       TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  state           TEXT NOT NULL DEFAULT 'pending',
  retry_count     INTEGER NOT NULL DEFAULT 0,
  error           TEXT,
  next_attempt_at TEXT,                -- backoff scheduling
  claimed_at      TEXT,
  updated_at      TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_jobs_claim ON jobs(state, next_attempt_at);

-- Timeline evidence ---------------------------------------------------------

CREATE TABLE segments (
  id         TEXT PRIMARY KEY,
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  text       TEXT NOT NULL,
  start_s    REAL,                     -- media locator
  end_s      REAL,
  page_start INTEGER,                  -- document locator
  page_end   INTEGER,
  confidence REAL NOT NULL DEFAULT 1.0,
  meta_json  TEXT
);
CREATE INDEX idx_segments_source ON segments(source_id, start_s, page_start);

-- Topics: per-source first, then merged across sources -----------------------

CREATE TABLE source_topics (
  id         TEXT PRIMARY KEY,
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  summary    TEXT,
  start_s    REAL,
  end_s      REAL,
  page_start INTEGER,
  page_end   INTEGER,
  position   INTEGER NOT NULL
);

CREATE TABLE topics (
  id        TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title     TEXT NOT NULL,
  summary   TEXT,
  position  INTEGER NOT NULL
);

CREATE TABLE topic_links (
  topic_id        TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  source_topic_id TEXT NOT NULL REFERENCES source_topics(id) ON DELETE CASCADE,
  similarity      REAL,
  PRIMARY KEY (topic_id, source_topic_id)
);

CREATE TABLE topic_subtopics (
  id              TEXT PRIMARY KEY,
  topic_id        TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  text            TEXT NOT NULL,
  covered_by_json TEXT NOT NULL,       -- source ids
  refs_json       TEXT NOT NULL        -- [{source_id, kind, ts|page}]
);

-- Generated artifacts -------------------------------------------------------

CREATE TABLE notes (
  id              TEXT PRIMARY KEY,
  topic_id        TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  summary         TEXT NOT NULL,
  key_points_json TEXT NOT NULL,
  diagram_json    TEXT,                -- {kind, mermaid, caption} or NULL
  gaps_json       TEXT,                -- per source: missing subtopics
  timestamps_json TEXT NOT NULL,
  prompt_version  TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_notes_topic ON notes(topic_id);

CREATE TABLE questions (
  id               TEXT PRIMARY KEY,
  course_id        TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id         TEXT REFERENCES topics(id) ON DELETE SET NULL,
  origin           TEXT NOT NULL,      -- video | extension | gapfill
  type             TEXT NOT NULL,
  prompt           TEXT NOT NULL,
  options_json     TEXT,               -- canonical order; shuffled per session
  answer           TEXT NOT NULL,      -- answer TEXT, never an index
  explanation      TEXT NOT NULL,
  difficulty       INTEGER NOT NULL DEFAULT 2,
  source_ref_json  TEXT,               -- {source_id, kind, ts|page, excerpt}
  content_hash     TEXT NOT NULL UNIQUE,
  prompt_version   TEXT NOT NULL,
  created_at       TEXT NOT NULL
);
CREATE INDEX idx_questions_course_topic ON questions(course_id, topic_id);

CREATE TABLE question_stats (
  question_id  TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  times_seen   INTEGER NOT NULL DEFAULT 0,
  correct      INTEGER NOT NULL DEFAULT 0,
  wrong        INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT
);

CREATE TABLE quiz_sessions (
  id                 TEXT PRIMARY KEY,
  scope_json         TEXT NOT NULL,
  seed               INTEGER NOT NULL,
  question_ids_json  TEXT NOT NULL,   -- ordered selection
  option_orders_json TEXT NOT NULL,   -- per-question permutation
  created_at         TEXT NOT NULL
);

CREATE TABLE explanations (
  question_id    TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  style          TEXT NOT NULL,
  answer_hash    TEXT NOT NULL DEFAULT '',  -- why_wrong depends on user's answer
  prompt_version TEXT NOT NULL,
  text           TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  PRIMARY KEY (question_id, style, answer_hash, prompt_version)
);

CREATE TABLE playlist_selections (
  id                TEXT PRIMARY KEY,
  course_id         TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  playlist_url      TEXT NOT NULL,
  selected_ids_json TEXT NOT NULL,
  strategy          TEXT NOT NULL,     -- interactive | explicit | all
  created_at        TEXT NOT NULL
);

-- Caches and artifacts ------------------------------------------------------

CREATE TABLE llm_cache (
  cache_key      TEXT PRIMARY KEY,
  task           TEXT NOT NULL,
  model          TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  response_json  TEXT NOT NULL,
  created_at     TEXT NOT NULL
);

CREATE TABLE artifacts (
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,           -- captions | audio | video | pdf | keyframes
  path       TEXT NOT NULL,
  sha256     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (source_id, kind)
);
