-- Per-course visual-analysis switch (OCR pass). New courses inherit the
-- server-level default at creation time; existing courses start off and can
-- be toggled from the course page before adding content.

ALTER TABLE courses ADD COLUMN visual_enabled INTEGER NOT NULL DEFAULT 0;
