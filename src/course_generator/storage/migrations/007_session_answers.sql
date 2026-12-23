-- Persist submitted session answers so results survive a page refresh.
-- Older sessions default to '{}' (never submitted); the results endpoint
-- grades whatever is stored and reports submitted=false when empty.
ALTER TABLE quiz_sessions ADD COLUMN answers_json TEXT NOT NULL DEFAULT '{}';
