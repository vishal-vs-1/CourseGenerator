-- Structured curriculum metadata + assessment fields.
-- Notes keep ordered blocks inside sections_json (no column change needed);
-- questions gain cognitive/objective/section links, accepted short answers,
-- rubric grading, per-option feedback, and a lesson hash for rebuild freshness.
-- Topics gain learning objectives and prerequisite topic/concept names for
-- prerequisite-aware outline ordering.

ALTER TABLE topics ADD COLUMN learning_objectives_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE topics ADD COLUMN prerequisites_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE questions ADD COLUMN category TEXT NOT NULL DEFAULT '';
ALTER TABLE questions ADD COLUMN objective TEXT NOT NULL DEFAULT '';
ALTER TABLE questions ADD COLUMN section TEXT NOT NULL DEFAULT '';
ALTER TABLE questions ADD COLUMN accepted_answers_json TEXT;
ALTER TABLE questions ADD COLUMN grading TEXT NOT NULL DEFAULT 'exact';
ALTER TABLE questions ADD COLUMN rubric_json TEXT;
ALTER TABLE questions ADD COLUMN option_feedback_json TEXT;
ALTER TABLE questions ADD COLUMN lesson_hash TEXT NOT NULL DEFAULT '';
