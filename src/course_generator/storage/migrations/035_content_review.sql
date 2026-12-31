-- Persist content-review report JSON on build runs for history/telemetry.
ALTER TABLE build_runs ADD COLUMN review_json TEXT;
