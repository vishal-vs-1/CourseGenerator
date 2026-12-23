-- Per-course video download height cap for the visual pass (480p default;
-- the file is fetched even when OCR is deferred, and reused later).
ALTER TABLE courses ADD COLUMN visual_height INTEGER NOT NULL DEFAULT 480;
