-- Global SQLite FTS5 search index kept in sync by triggers (Phase 3, P3-06).
CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  course_id UNINDEXED,
  topic_id UNINDEXED,
  title,
  body,
  tokenize = 'porter unicode61'
);

INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
SELECT 'course', id, id, NULL, title, ''
FROM courses;

INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
SELECT 'topic', id, course_id, id, title, COALESCE(summary, '')
FROM topics;

INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
SELECT 'note', n.id, t.course_id, n.topic_id, t.title,
       COALESCE(n.summary, '') || ' ' || COALESCE(n.key_points_json, '') || ' ' ||
       COALESCE(n.sections_json, '') || ' ' || COALESCE(n.examples_json, '')
FROM notes n JOIN topics t ON t.id = n.topic_id;

INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
SELECT 'question', q.id, q.course_id, q.topic_id, q.prompt,
       COALESCE(q.options_json, '') || ' ' || COALESCE(q.answer, '') || ' ' ||
       COALESCE(q.explanation, '')
FROM questions q;

INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
SELECT 'segment', g.id, s.course_id, NULL, '', g.text
FROM segments g JOIN sources s ON s.id = g.source_id
WHERE g.kind IN ('transcript', 'ocr', 'pdf_text', 'text');

-- Courses
CREATE TRIGGER IF NOT EXISTS search_courses_ai AFTER INSERT ON courses BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('course', NEW.id, NEW.id, NULL, NEW.title, '');
END;
CREATE TRIGGER IF NOT EXISTS search_courses_au AFTER UPDATE OF title ON courses BEGIN
  DELETE FROM search_index WHERE entity_type = 'course' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('course', NEW.id, NEW.id, NULL, NEW.title, '');
END;
CREATE TRIGGER IF NOT EXISTS search_courses_ad AFTER DELETE ON courses BEGIN
  DELETE FROM search_index WHERE entity_type = 'course' AND entity_id = OLD.id;
END;

-- Topics
CREATE TRIGGER IF NOT EXISTS search_topics_ai AFTER INSERT ON topics BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('topic', NEW.id, NEW.course_id, NEW.id, NEW.title, COALESCE(NEW.summary, ''));
END;
CREATE TRIGGER IF NOT EXISTS search_topics_au AFTER UPDATE OF title, summary ON topics BEGIN
  DELETE FROM search_index WHERE entity_type = 'topic' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('topic', NEW.id, NEW.course_id, NEW.id, NEW.title, COALESCE(NEW.summary, ''));
END;
CREATE TRIGGER IF NOT EXISTS search_topics_ad AFTER DELETE ON topics BEGIN
  DELETE FROM search_index WHERE entity_type = 'topic' AND entity_id = OLD.id;
  DELETE FROM search_index WHERE entity_type = 'note' AND entity_id IN
    (SELECT id FROM notes WHERE topic_id = OLD.id);
END;

-- Notes
CREATE TRIGGER IF NOT EXISTS search_notes_ai AFTER INSERT ON notes BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  SELECT 'note', NEW.id, t.course_id, NEW.topic_id, t.title,
         COALESCE(NEW.summary, '') || ' ' || COALESCE(NEW.key_points_json, '') || ' ' ||
         COALESCE(NEW.sections_json, '') || ' ' || COALESCE(NEW.examples_json, '')
  FROM topics t WHERE t.id = NEW.topic_id;
END;
CREATE TRIGGER IF NOT EXISTS search_notes_au AFTER UPDATE ON notes BEGIN
  DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  SELECT 'note', NEW.id, t.course_id, NEW.topic_id, t.title,
         COALESCE(NEW.summary, '') || ' ' || COALESCE(NEW.key_points_json, '') || ' ' ||
         COALESCE(NEW.sections_json, '') || ' ' || COALESCE(NEW.examples_json, '')
  FROM topics t WHERE t.id = NEW.topic_id;
END;
CREATE TRIGGER IF NOT EXISTS search_notes_ad AFTER DELETE ON notes BEGIN
  DELETE FROM search_index WHERE entity_type = 'note' AND entity_id = OLD.id;
END;

-- Questions
CREATE TRIGGER IF NOT EXISTS search_questions_ai AFTER INSERT ON questions BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('question', NEW.id, NEW.course_id, NEW.topic_id, NEW.prompt,
          COALESCE(NEW.options_json, '') || ' ' || COALESCE(NEW.answer, '') || ' ' ||
          COALESCE(NEW.explanation, ''));
END;
CREATE TRIGGER IF NOT EXISTS search_questions_au AFTER UPDATE ON questions BEGIN
  DELETE FROM search_index WHERE entity_type = 'question' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  VALUES ('question', NEW.id, NEW.course_id, NEW.topic_id, NEW.prompt,
          COALESCE(NEW.options_json, '') || ' ' || COALESCE(NEW.answer, '') || ' ' ||
          COALESCE(NEW.explanation, ''));
END;
CREATE TRIGGER IF NOT EXISTS search_questions_ad AFTER DELETE ON questions BEGIN
  DELETE FROM search_index WHERE entity_type = 'question' AND entity_id = OLD.id;
END;

-- Searchable segments (transcripts/OCR/PDF/text only)
CREATE TRIGGER IF NOT EXISTS search_segments_ai AFTER INSERT ON segments
WHEN NEW.kind IN ('transcript', 'ocr', 'pdf_text', 'text') BEGIN
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  SELECT 'segment', NEW.id, s.course_id, NULL, '', NEW.text
  FROM sources s WHERE s.id = NEW.source_id;
END;

CREATE TRIGGER IF NOT EXISTS search_segments_ad AFTER DELETE ON segments BEGIN
  DELETE FROM search_index WHERE entity_type = 'segment' AND entity_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS search_segments_au AFTER UPDATE OF text, kind ON segments BEGIN
  DELETE FROM search_index WHERE entity_type = 'segment' AND entity_id = OLD.id;
  INSERT INTO search_index (entity_type, entity_id, course_id, topic_id, title, body)
  SELECT 'segment', NEW.id, s.course_id, NULL, '', NEW.text
  FROM sources s WHERE s.id = NEW.source_id
  AND NEW.kind IN ('transcript', 'ocr', 'pdf_text', 'text');
END;
