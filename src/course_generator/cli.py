"""Command-line entrypoint.

Thin by design: parse arguments, then delegate to the web app or the renderers.
No business rules live here.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence
from pathlib import Path

from .config import Settings
from .exporter import dump_course
from .render.markdown import render_notes, render_quiz
from .storage.db import Database
from .storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    TopicRepository,
)


def build_parser() -> argparse.ArgumentParser:
    """Build the ``course-gen`` argument parser.

    Returns:
        Parser with ``serve`` (host/port), ``export`` (course id, out dir),
        and ``dump`` (course id, full JSON snapshot) subcommands.
    """
    parser = argparse.ArgumentParser(prog="course-gen", description="Course Generator")
    sub = parser.add_subparsers(dest="command", required=True)

    serve = sub.add_parser("serve", help="run the local web app")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8081)

    export = sub.add_parser("export", help="write notes and quiz Markdown")
    export.add_argument("course_id")
    export.add_argument("--out", default="exports")

    dump = sub.add_parser("dump", help="write the full course database snapshot as JSON")
    dump.add_argument("course_id")
    dump.add_argument("--out", default="exports")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Dispatch one command and return a process exit code.

    Args:
        argv: Arguments to parse; None means ``sys.argv``.

    Returns:
        0 on success; 2 when ``export``/``dump`` names an unknown course
        (message on stderr, no traceback).
    """
    args = build_parser().parse_args(argv)
    if args.command == "serve":
        import uvicorn

        from .web.app import create_app

        uvicorn.run(create_app(Settings.from_env()), host=args.host, port=args.port)
        return 0
    try:
        from .logging_setup import configure_logging

        configure_logging(Settings.from_env().data_dir)
        if args.command == "dump":
            return _dump(args.course_id, Path(args.out))
        return _export(args.course_id, Path(args.out))
    except LookupError as exc:
        # A mistyped course id should be a clean message, not a traceback.
        print(f"error: {exc}", file=sys.stderr)
        return 2


def _dump(course_id: str, out_dir: Path) -> int:
    """Write ``<course_id>.json`` — every stored row for the course."""
    import json

    db = Database(Settings.from_env().db_path)
    try:
        snapshot = dump_course(db, course_id)  # LookupError handled in main
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / f"{course_id}.json").write_text(
            json.dumps(snapshot, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        return 0
    finally:
        db.close()


def _export(course_id: str, out_dir: Path) -> int:
    """Write ``notes.md`` and ``quiz.md`` for a course into ``out_dir``."""
    db = Database(Settings.from_env().db_path)
    try:
        course = CourseRepository(db).get(course_id)  # LookupError handled in main
        topics = TopicRepository(db).course_topics(course_id)
        notes = NotesRepository(db).list_for_course(course_id)
        questions = QuestionRepository(db).list_for_course(course_id)
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "notes.md").write_text(
            render_notes(course.title, topics, notes), encoding="utf-8"
        )
        (out_dir / "quiz.md").write_text(render_quiz(course.title, questions), encoding="utf-8")
        return 0
    finally:
        db.close()
