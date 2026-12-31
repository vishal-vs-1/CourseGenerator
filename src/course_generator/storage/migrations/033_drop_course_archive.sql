-- Course archiving was removed; dropping the column also makes previously
-- archived rows visible again without any restore step.
ALTER TABLE courses DROP COLUMN archived_at;
