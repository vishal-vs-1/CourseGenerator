-- Playlist batching: only one chunk of a playlist is registered at a time;
-- the feeder registers the next chunk once the current chunk's jobs are all
-- terminal. Spacing chunks past the timedtext quota window (~15 min of ML
-- work per batch) lets every batch re-secure captions instead of latching
-- the whole playlist to ASR after the first ~45 requests.
CREATE TABLE playlist_batches (
    id TEXT PRIMARY KEY,
    course_id TEXT NOT NULL REFERENCES courses(id),
    playlist_url TEXT NOT NULL,
    batch_size INTEGER NOT NULL,
    next_index INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL,
    items_json TEXT NOT NULL,
    current_source_ids_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
