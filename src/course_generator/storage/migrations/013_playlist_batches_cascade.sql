-- Playlist batches: cascade-delete queued batch rows with their course.
-- SQLite cannot change a foreign key in place, so rebuild the table and copy
-- every existing row. Columns, defaults, and constraints match 004_playlist_batches,
-- with playlist_batches.course_id now REFERENCES courses(id) ON DELETE CASCADE.
CREATE TABLE playlist_batches_new (
    id TEXT PRIMARY KEY,
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    playlist_url TEXT NOT NULL,
    batch_size INTEGER NOT NULL,
    next_index INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL,
    items_json TEXT NOT NULL,
    current_source_ids_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT INTO playlist_batches_new (
    id,
    course_id,
    playlist_url,
    batch_size,
    next_index,
    total,
    items_json,
    current_source_ids_json,
    created_at,
    updated_at
)
SELECT
    id,
    course_id,
    playlist_url,
    batch_size,
    next_index,
    total,
    items_json,
    current_source_ids_json,
    created_at,
    updated_at
FROM playlist_batches;

DROP TABLE playlist_batches;

ALTER TABLE playlist_batches_new RENAME TO playlist_batches;
