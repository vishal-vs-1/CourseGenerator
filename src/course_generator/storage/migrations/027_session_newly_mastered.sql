-- Persist first-submit mastery transitions so GET results can replay them when
-- client sessionStorage is unavailable. Legacy rows keep NULL (treated as []).
ALTER TABLE quiz_sessions ADD COLUMN newly_mastered_topic_ids_json TEXT;
