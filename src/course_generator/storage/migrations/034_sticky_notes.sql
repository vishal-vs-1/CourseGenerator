-- Sticky notes are separate from highlights: move legacy highlight note_text
-- into their own table, then remove note_text from highlights.
CREATE TABLE IF NOT EXISTS sticky_notes (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id      TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  section_index INTEGER NOT NULL DEFAULT 0,
  quote         TEXT NOT NULL,
  note_text     TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sticky_notes_course ON sticky_notes(course_id, topic_id);

INSERT OR IGNORE INTO sticky_notes
  (id, course_id, topic_id, section_index, quote, note_text, created_at, updated_at)
SELECT 'sn_' || id, course_id, topic_id, section_index, quote, trim(note_text),
       created_at, created_at
FROM highlights WHERE trim(note_text) <> '';

ALTER TABLE highlights DROP COLUMN note_text;
