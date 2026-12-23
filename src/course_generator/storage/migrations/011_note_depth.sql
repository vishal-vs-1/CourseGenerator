-- Deep study notes: in-depth explanation sections and worked examples.
-- Existing rows keep NULL until regenerated (the notes prompt version bump
-- makes the next build regenerate them).
ALTER TABLE notes ADD COLUMN sections_json TEXT;
ALTER TABLE notes ADD COLUMN examples_json TEXT;
