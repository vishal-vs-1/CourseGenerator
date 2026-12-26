-- Immutable quiz question snapshots captured at session creation, plus a
-- separate last-interacted timestamp so started/draft/submitted activity stays
-- distinguishable. Legacy rows keep NULL and fall back to the live bank.
ALTER TABLE quiz_sessions ADD COLUMN question_snapshots_json TEXT;
ALTER TABLE quiz_sessions ADD COLUMN last_interacted_at TEXT;
