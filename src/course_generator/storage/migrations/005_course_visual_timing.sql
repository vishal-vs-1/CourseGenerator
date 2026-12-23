-- Per-course OCR timing: 'during' runs the visual pass inline in the
-- pipeline; 'after' defers it until the user asks for pictures, so notes
-- and quizzes can be built from transcripts first.
ALTER TABLE courses ADD COLUMN visual_timing TEXT NOT NULL DEFAULT 'after';
