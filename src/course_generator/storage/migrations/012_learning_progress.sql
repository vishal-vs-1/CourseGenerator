-- Learner progress and resumable practice, plus optional PDF page selection.
ALTER TABLE quiz_sessions ADD COLUMN draft_answers_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE quiz_sessions ADD COLUMN submitted_at TEXT;
ALTER TABLE question_stats ADD COLUMN last_correct INTEGER;
ALTER TABLE sources ADD COLUMN page_start INTEGER;
ALTER TABLE sources ADD COLUMN page_end INTEGER;
