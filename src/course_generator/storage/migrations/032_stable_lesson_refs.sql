-- Stable lesson references: persisted objective IDs and quiz question
-- section/objective IDs. Legacy rows keep empty values/textual fallbacks.

ALTER TABLE topics ADD COLUMN learning_objective_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE questions ADD COLUMN section_id TEXT NOT NULL DEFAULT '';
ALTER TABLE questions ADD COLUMN objective_id TEXT NOT NULL DEFAULT '';
