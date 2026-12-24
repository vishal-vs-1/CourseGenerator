-- Topics whose notes or quiz still have to be written. Rows are added when a
-- merge changes a topic and removed when that stage is saved, so a failed or
-- cancelled build resumes instead of repeating work that is already done.
CREATE TABLE IF NOT EXISTS topic_pending_work (
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  stage    TEXT NOT NULL CHECK (stage IN ('notes', 'quiz')),
  PRIMARY KEY (topic_id, stage)
);
