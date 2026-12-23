"""Unit tests for the CLI entrypoint."""

from pathlib import Path

import pytest

from course_generator.cli import build_parser, main
from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Note, Question
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    TopicRepository,
)


def test_parser_reads_serve_options() -> None:
    args = build_parser().parse_args(["serve", "--port", "9000"])

    assert args.command == "serve"
    assert args.port == 9000
    assert args.host == "127.0.0.1"


def test_default_serve_port_is_8081() -> None:
    assert build_parser().parse_args(["serve"]).port == 8081


def test_parser_requires_a_command() -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args([])


def test_export_writes_notes_and_quiz(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    db_path = tmp_path / "cli.db"
    monkeypatch.setenv("COURSE_DB_PATH", str(db_path))
    db = Database(db_path)
    course = CourseRepository(db).create("Rust")
    topic_id = TopicRepository(db).create_topic(course.id, "Ownership", "summary")
    NotesRepository(db).upsert(
        Note(
            topic_id=topic_id,
            summary="Ownership prevents double frees.",
            key_points=("Moves transfer ownership.",),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version="v1",
        )
    )
    QuestionRepository(db).add_many(
        [
            Question(
                id="q1",
                course_id=course.id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="What does ownership prevent?",
                options=("Double frees", "Copies"),
                answer="Double frees",
                explanation="Each value has one owner.",
                difficulty=2,
                source_ref=None,
            )
        ],
        "v1",
    )
    db.close()

    out_dir = tmp_path / "exports"
    assert main(["export", course.id, "--out", str(out_dir)]) == 0

    notes = (out_dir / "notes.md").read_text(encoding="utf-8")
    quiz = (out_dir / "quiz.md").read_text(encoding="utf-8")
    assert "# Rust" in notes
    assert "Ownership prevents double frees." in notes
    assert "What does ownership prevent?" in quiz
