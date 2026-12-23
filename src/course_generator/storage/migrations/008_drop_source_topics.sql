-- Remove the source_topics layer entirely: extraction now writes course
-- topics directly (content-only numbered chunks), and provenance lives on
-- subtopic refs (source_id + ts/page). topic_links goes with it.
DROP TABLE IF EXISTS topic_links;
DROP TABLE IF EXISTS source_topics;
