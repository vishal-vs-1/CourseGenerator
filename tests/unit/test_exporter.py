"""Unit tests for the offline full-course dump (exporter + `dump` command)."""

import json
from pathlib import Path

import pytest

from course_generator.cli import main
from course_generator.domain.enums import (
    QuestionOrigin,
    QuestionType,
    SegmentKind,
    SourceKind,
)
from course_generator.domain.models import (
    Locator,
    Note,
    NoteBlock,
    NoteExample,
    NoteSection,
    Question,
    Segment,
    SourceCitation,
    Subtopic,
)
from course_generator.exporter import dump_course, import_course
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    JobRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SessionRepository,
    SourceRepository,
    TopicRepository,
)


def _seed(db: Database) -> str:
    """Minimal course with one source, topic, note, question, session."""
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(
        course.id, SourceKind.YOUTUBE_VIDEO, "Video", "https://youtu.be/v"
    )
    JobRepository(db).enqueue(source.id)
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_1",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text="ownership moves values",
                locator=Locator(start_s=0.0, end_s=30.0),
            )
        ],
    )
    topic_id = TopicRepository(db).create_topic(course.id, "Ownership", "summary")
    TopicRepository(db).replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="moves transfer ownership",
                covered_by=(source.id,),
                refs=(
                    SourceCitation(source_id=source.id, kind=SourceKind.YOUTUBE_VIDEO, ts="00:00"),
                ),
            )
        ],
    )
    NotesRepository(db).upsert(
        Note(
            topic_id=topic_id,
            summary="Ownership prevents double frees.",
            key_points=("Moves transfer ownership.",),
            diagram=None,
            gaps={source.id: []},
            timestamps=({"ref": "00:00", "note": "intro"},),
            prompt_version="v1",
            sections=(NoteSection(heading="How it works", body="One owner at a time."),),
            examples=(NoteExample(title="Move", body="let b = a;"),),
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
                source_ref=SourceCitation(
                    source_id=source.id, kind=SourceKind.YOUTUBE_VIDEO, ts="00:00"
                ),
            )
        ],
        "v1",
    )
    scope = json.dumps({"course_id": course.id})
    session = SessionRepository(db).create(scope, 7, ["q1"], {"q1": [0, 1]})
    SessionRepository(db).save_answers(session.id, {"q1": "Double frees"})
    return course.id


def test_dump_contains_everything_and_round_trips(tmp_path: Path) -> None:
    """All stored rows land in one JSON-serializable document."""
    db = Database(tmp_path / "dump.db")
    try:
        course_id = _seed(db)
        snapshot = dump_course(db, course_id)
    finally:
        db.close()

    assert snapshot["format"] == "course-generator-dump/2"
    assert snapshot["course"]["title"] == "Rust"
    [source] = snapshot["sources"]
    assert source["title"] == "Video"
    assert source["job"]["state"] == "pending"
    assert [seg["text"] for seg in source["segments"]] == ["ownership moves values"]
    [topic] = snapshot["topics"]
    assert topic["title"] == "Ownership"
    assert topic["subtopics"][0]["covered_by"] == [source["id"]]
    assert topic["subtopics"][0]["refs"][0]["ts"] == "00:00"
    assert topic["note"]["summary"] == "Ownership prevents double frees."
    assert topic["note"]["sections"] == [
        {"heading": "How it works", "body": "One owner at a time."}
    ]
    assert topic["note"]["examples"] == [{"title": "Move", "body": "let b = a;"}]
    [question] = topic["questions"]
    assert question["prompt"] == "What does ownership prevent?"
    assert question["stats"] == {"seen": 0, "correct": 0, "wrong": 0}
    assert snapshot["unassigned_questions"] == []
    [session] = snapshot["sessions"]
    assert session["answers"] == {"q1": "Double frees"}
    assert snapshot["playlist_batches"] == []
    # The whole snapshot must survive a JSON round trip (it is the file).
    assert json.loads(json.dumps(snapshot))["course"]["id"] == course_id


def test_dump_missing_course_raises_lookup_error(tmp_path: Path) -> None:
    """Unknown course ids fail loudly instead of dumping an empty shell."""
    db = Database(tmp_path / "dump.db")
    try:
        with pytest.raises(LookupError, match="course not found"):
            dump_course(db, "c_missing")
    finally:
        db.close()


def test_dump_cli_writes_json_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`course-gen dump` writes `<course_id>.json`; unknown ids exit 2."""
    db_path = tmp_path / "cli.db"
    monkeypatch.setenv("COURSE_DB_PATH", str(db_path))
    db = Database(db_path)
    course_id = _seed(db)
    db.close()

    out_dir = tmp_path / "exports"
    assert main(["dump", course_id, "--out", str(out_dir)]) == 0
    payload = json.loads((out_dir / f"{course_id}.json").read_text(encoding="utf-8"))
    assert payload["course"]["title"] == "Rust"
    assert payload["topics"][0]["note"] is not None

    assert main(["dump", "c_missing", "--out", str(out_dir)]) == 2


def test_import_round_trips_blocks_topic_metadata_question_fields_and_drops_bad_visuals(
    tmp_path: Path,
) -> None:
    """Dumps preserve blocks/metadata; import drops unsafe visual blocks safely."""
    db = Database(tmp_path / "blocks.db")
    try:
        course = CourseRepository(db).create("Rust")
        topics = TopicRepository(db)
        topic_id = topics.create_topic(
            course.id,
            "Ownership",
            "Memory rules.",
            learning_objectives=["Explain moves", "Identify owners"],
            prerequisites=["Stack vs heap"],
        )
        NotesRepository(db).upsert(
            Note(
                topic_id=topic_id,
                summary="Ownership prevents double frees.",
                key_points=(),
                diagram=None,
                gaps={},
                timestamps=(),
                prompt_version="v3",
                sections=(
                    NoteSection(
                        heading="Move semantics",
                        body="",
                        subtopic="Moves",
                        blocks=(
                            NoteBlock(type="paragraph", text="A move transfers ownership."),
                            NoteBlock(type="code", language="rust", code="let b = a;"),
                            NoteBlock(
                                type="table",
                                headers=("Type", "Copy"),
                                rows=(("i32", "yes"),),
                            ),
                            NoteBlock(
                                type="visual",
                                visual_html='<div class="flow">Owner moves</div>',
                                visual_caption="Move flow",
                            ),
                            NoteBlock(
                                type="visual",
                                visual_html="<script>alert(1)</script>",
                                visual_caption="Unsafe visual",
                            ),
                            NoteBlock(
                                type="self_check",
                                question="How many owners?",
                                answer="One.",
                            ),
                        ),
                    ),
                ),
            )
        )
        QuestionRepository(db).add_many(
            [
                Question(
                    id="q_meta",
                    course_id=course.id,
                    topic_id=topic_id,
                    origin=QuestionOrigin.VIDEO,
                    type=QuestionType.MCQ,
                    prompt="Which keyword moves?",
                    options=("move", "clone"),
                    answer="move",
                    explanation="A move transfers ownership.",
                    difficulty=2,
                    source_ref=None,
                    category="application",
                    objective="Explain moves",
                    section="Move semantics",
                    accepted_answers=("move semantics",),
                    grading="rubric",
                    rubric=("Names move", "Explains transfer"),
                    option_feedback={"move": "Transfers ownership.", "clone": "Copies."},
                )
            ],
            "v3",
        )

        snapshot = dump_course(db, course.id)
        exported = snapshot["topics"][0]
        assert exported["learning_objectives"] == ["Explain moves", "Identify owners"]
        assert exported["prerequisites"] == ["Stack vs heap"]
        assert exported["note"]["sections"][0]["blocks"][0] == {
            "type": "paragraph",
            "text": "A move transfers ownership.",
        }
        exported_question = exported["questions"][0]
        assert exported_question["category"] == "application"
        assert exported_question["objective"] == "Explain moves"
        assert exported_question["section"] == "Move semantics"
        assert exported_question["accepted_answers"] == ["move semantics"]
        assert exported_question["grading"] == "rubric"
        assert exported_question["rubric"] == ["Names move", "Explains transfer"]
        assert exported_question["option_feedback"] == {
            "move": "Transfers ownership.",
            "clone": "Copies.",
        }

        new_course_id = import_course(db, snapshot)
        restored_topic = TopicRepository(db).course_topics(new_course_id)[0]
        assert restored_topic.learning_objectives == ("Explain moves", "Identify owners")
        assert restored_topic.prerequisites == ("Stack vs heap",)

        restored_note = NotesRepository(db).get(restored_topic.id)
        assert restored_note is not None
        blocks = restored_note.sections[0].blocks
        assert [block.type for block in blocks] == [
            "paragraph",
            "code",
            "table",
            "visual",
            "self_check",
        ]
        assert blocks[1].language == "rust" and blocks[1].code == "let b = a;"
        assert blocks[2].headers == ("Type", "Copy")
        assert blocks[2].rows == (("i32", "yes"),)
        assert blocks[3].visual_html == '<div class="flow">Owner moves</div>'
        assert blocks[3].visual_caption == "Move flow"
        assert blocks[4].question == "How many owners?"
        assert blocks[4].answer == "One."

        restored_questions = QuestionRepository(db).list_for_course(new_course_id)
        assert len(restored_questions) == 1
        restored_question = restored_questions[0]
        assert restored_question.category == "application"
        assert restored_question.objective == "Explain moves"
        assert restored_question.section == "Move semantics"
        assert restored_question.accepted_answers == ("move semantics",)
        assert restored_question.grading == "rubric"
        assert restored_question.rubric == ("Names move", "Explains transfer")
        assert restored_question.option_feedback == {
            "move": "Transfers ownership.",
            "clone": "Copies.",
        }
    finally:
        db.close()
