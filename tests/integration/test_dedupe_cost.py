"""Duplicate detection embeds each question once per build."""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from pathlib import Path

from course_generator.domain.enums import SourceKind
from course_generator.storage.db import Database
from course_generator.storage.repositories import CourseRepository, TopicRepository
from tests.integration.test_build import BookLLM, add_source, make_builder


class EmbedCountingLLM(BookLLM):
    """Counts how often every question text is embedded."""

    def __init__(self) -> None:
        self.texts: Counter[str] = Counter()

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        self.texts.update(text for text in texts if "_____" in text)
        return super().embed(texts)


def test_no_question_is_embedded_twice(tmp_path: Path) -> None:
    """Later topics reuse the embeddings of earlier ones."""
    db = Database(tmp_path / "test.db")
    try:
        course = CourseRepository(db).create("Rust")
        add_source(db, course.id, SourceKind.PDF, "Book")
        llm = EmbedCountingLLM()

        make_builder(db, llm).build(course.id)

        assert len(TopicRepository(db).course_topics(course.id)) == 2
        assert llm.texts
        assert max(llm.texts.values()) == 1
    finally:
        db.close()
