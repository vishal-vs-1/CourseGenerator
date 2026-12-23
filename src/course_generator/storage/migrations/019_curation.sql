-- Manual curation markers: edited notes survive incremental rebuilds and
-- questions can be flagged for review without deleting learner history.
ALTER TABLE notes ADD COLUMN edited_at TEXT;
ALTER TABLE questions ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0;
ALTER TABLE questions ADD COLUMN edited_at TEXT;
