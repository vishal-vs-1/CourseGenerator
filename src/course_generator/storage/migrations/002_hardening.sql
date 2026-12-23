-- Hardening migration:
-- * the job-claim index covers claimed_at, which the claim query filters on;
-- * segment locators are unique per (source, kind), so a doubly-claimed job
--   cannot insert the same timeline evidence twice. Duplicates that already
--   exist (from before this guard) are removed first, keeping the earliest row.

DELETE FROM segments
WHERE rowid NOT IN (
  SELECT MIN(rowid) FROM segments
  GROUP BY source_id, kind, start_s, end_s, page_start, page_end
);

CREATE UNIQUE INDEX idx_segments_locator
  ON segments(source_id, kind, start_s, end_s, page_start, page_end);

DROP INDEX IF EXISTS idx_jobs_claim;
CREATE INDEX idx_jobs_claim ON jobs(state, next_attempt_at, claimed_at);
