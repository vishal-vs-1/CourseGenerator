-- Progress-model fixes: separate first/last topic views, persist session scope
-- classification + original bank size, and store a server-side timer expiry.
ALTER TABLE topic_views ADD COLUMN last_viewed_at TEXT;
UPDATE topic_views SET last_viewed_at = viewed_at WHERE last_viewed_at IS NULL;

ALTER TABLE quiz_sessions ADD COLUMN scope_kind TEXT;
ALTER TABLE quiz_sessions ADD COLUMN scope_label TEXT;
ALTER TABLE quiz_sessions ADD COLUMN question_bank_size INTEGER;
ALTER TABLE quiz_sessions ADD COLUMN timer_expires_at TEXT;
