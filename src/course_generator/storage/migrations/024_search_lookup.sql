-- Fast FTS5 maintenance: map (entity_type, entity_id) to search_index rowid so
-- update/delete triggers operate on an indexed lookup instead of scanning the
-- entire virtual table once per row (course/source deletion was O(n^2)).

CREATE TABLE IF NOT EXISTS search_index_lookup (
  doc_rowid   INTEGER PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_search_lookup_entity
  ON search_index_lookup(entity_type, entity_id);

-- Backfill the lookup from rows indexed by migration 015 and later triggers.
INSERT OR REPLACE INTO search_index_lookup (doc_rowid, entity_type, entity_id)
SELECT rowid, entity_type, entity_id FROM search_index;

-- Recreate every search sync trigger against the indexed lookup.
DROP TRIGGER IF EXISTS search_courses_ai;
DROP TRIGGER IF EXISTS search_courses_au;
DROP TRIGGER IF EXISTS search_courses_ad;
DROP TRIGGER IF EXISTS search_topics_ai;
DROP TRIGGER IF EXISTS search_topics_au;
DROP TRIGGER IF EXISTS search_topics_ad;
DROP TRIGGER IF EXISTS search_notes_ai;
DROP TRIGGER IF EXISTS search_notes_au;
DROP TRIGGER IF EXISTS search_notes_ad;
DROP TRIGGER IF EXISTS search_questions_ai;
DROP TRIGGER IF EXISTS search_questions_au;
DROP TRIGGER IF EXISTS search_questions_ad;
DROP TRIGGER IF EXISTS search_segments_ai;
DROP TRIGGER IF EXISTS search_segments_ad;
DROP TRIGGER IF EXISTS search_segments_au;

-- Courses
CREATE TRIGGER search_courses_ai AFTER INSERT ON courses BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('course', NEW.id, NEW.id, NULL, NEW.title, '');
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'course' AND entity_id = NEW.id;
END;
CREATE TRIGGER search_courses_au AFTER UPDATE OF title ON courses BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE entity_type = 'course' AND entity_id = OLD.id
  );
  DELETE FROM search_index_lookup
  WHERE entity_type = 'course' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('course', NEW.id, NEW.id, NULL, NEW.title, '');
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'course' AND entity_id = NEW.id;
END;
CREATE TRIGGER search_courses_ad AFTER DELETE ON courses BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE entity_type = 'course' AND entity_id = OLD.id
  );
  DELETE FROM search_index_lookup
  WHERE entity_type = 'course' AND entity_id = OLD.id;
END;

-- Topics
CREATE TRIGGER search_topics_ai AFTER INSERT ON topics BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('topic', NEW.id, NEW.course_id, NEW.id, NEW.title, COALESCE(NEW.summary, ''));
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'topic' AND entity_id = NEW.id;
END;
CREATE TRIGGER search_topics_au AFTER UPDATE OF title, summary ON topics BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE entity_type = 'topic' AND entity_id = OLD.id
  );
  DELETE FROM search_index_lookup
  WHERE entity_type = 'topic' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('topic', NEW.id, NEW.course_id, NEW.id, NEW.title, COALESCE(NEW.summary, ''));
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'topic' AND entity_id = NEW.id;
END;
CREATE TRIGGER search_topics_ad AFTER DELETE ON topics BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE (entity_type = 'topic' AND entity_id = OLD.id)
       OR (entity_type = 'note' AND entity_id IN
           (SELECT id FROM notes WHERE topic_id = OLD.id))
  );
  DELETE FROM search_index_lookup
  WHERE (entity_type = 'topic' AND entity_id = OLD.id)
     OR (entity_type = 'note' AND entity_id IN
         (SELECT id FROM notes WHERE topic_id = OLD.id));
END;

-- Notes
CREATE TRIGGER search_notes_ai AFTER INSERT ON notes BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  SELECT 'note', NEW.id, t.course_id, NEW.topic_id, t.title,
         COALESCE(NEW.summary, '') || ' ' || COALESCE(NEW.key_points_json, '') || ' ' ||
         COALESCE(NEW.sections_json, '') || ' ' || COALESCE(NEW.examples_json, '')
  FROM topics t WHERE t.id = NEW.topic_id;
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'note' AND entity_id = NEW.id;
END;
CREATE TRIGGER search_notes_au AFTER UPDATE ON notes BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE entity_type = 'note' AND entity_id = OLD.id
  );
  DELETE FROM search_index_lookup
  WHERE entity_type = 'note' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  SELECT 'note', NEW.id, t.course_id, NEW.topic_id, t.title,
         COALESCE(NEW.summary, '') || ' ' || COALESCE(NEW.key_points_json, '') || ' ' ||
         COALESCE(NEW.sections_json, '') || ' ' || COALESCE(NEW.examples_json, '')
  FROM topics t WHERE t.id = NEW.topic_id;
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'note' AND entity_id = NEW.id;
END;
CREATE TRIGGER search_notes_ad AFTER DELETE ON notes BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE entity_type = 'note' AND entity_id = OLD.id
  );
  DELETE FROM search_index_lookup
  WHERE entity_type = 'note' AND entity_id = OLD.id;
END;

-- Questions
CREATE TRIGGER search_questions_ai AFTER INSERT ON questions BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('question', NEW.id, NEW.course_id, NEW.topic_id, NEW.prompt,
          COALESCE(NEW.options_json, '') || ' ' || COALESCE(NEW.answer, '') || ' ' ||
          COALESCE(NEW.explanation, ''));
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'question' AND entity_id = NEW.id;
END;
CREATE TRIGGER search_questions_au AFTER UPDATE ON questions BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE entity_type = 'question' AND entity_id = OLD.id
  );
  DELETE FROM search_index_lookup
  WHERE entity_type = 'question' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('question', NEW.id, NEW.course_id, NEW.topic_id, NEW.prompt,
          COALESCE(NEW.options_json, '') || ' ' || COALESCE(NEW.answer, '') || ' ' ||
          COALESCE(NEW.explanation, ''));
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'question' AND entity_id = NEW.id;
END;
CREATE TRIGGER search_questions_ad AFTER DELETE ON questions BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE entity_type = 'question' AND entity_id = OLD.id
  );
  DELETE FROM search_index_lookup
  WHERE entity_type = 'question' AND entity_id = OLD.id;
END;

-- Searchable segments (transcripts/OCR/PDF/text only)
CREATE TRIGGER search_segments_ai AFTER INSERT ON segments
WHEN NEW.kind IN ('transcript', 'ocr', 'pdf_text', 'text') BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  SELECT 'segment', NEW.id, s.course_id, NULL, '', NEW.text
  FROM sources s WHERE s.id = NEW.source_id;
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'segment' AND entity_id = NEW.id;
END;
CREATE TRIGGER search_segments_ad AFTER DELETE ON segments BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE entity_type = 'segment' AND entity_id = OLD.id
  );
  DELETE FROM search_index_lookup
  WHERE entity_type = 'segment' AND entity_id = OLD.id;
END;
CREATE TRIGGER search_segments_au AFTER UPDATE OF text, kind ON segments BEGIN
  DELETE FROM search_index WHERE rowid IN (
    SELECT doc_rowid FROM search_index_lookup
    WHERE entity_type = 'segment' AND entity_id = OLD.id
  );
  DELETE FROM search_index_lookup
  WHERE entity_type = 'segment' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  SELECT 'segment', NEW.id, s.course_id, NULL, '', NEW.text
  FROM sources s WHERE s.id = NEW.source_id
  AND NEW.kind IN ('transcript', 'ocr', 'pdf_text', 'text');
  INSERT INTO search_index_lookup (doc_rowid, entity_type, entity_id)
  SELECT rowid, entity_type, entity_id FROM search_index
  WHERE rowid = last_insert_rowid() AND entity_type = 'segment' AND entity_id = NEW.id;
END;
