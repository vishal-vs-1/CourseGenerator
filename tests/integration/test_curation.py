"""Integration tests for P4-05 manual curation and previewed regeneration."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.courses.build import CourseBuilder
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
    NoteSection,
    Question,
    Segment,
    SourceCitation,
    Subtopic,
)
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "curation.db",
        workers_enabled=False,
    )
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def _seed_course(client: TestClient, *, with_topic: bool = True) -> dict[str, Any]:
    """Create a course with one topic backed by a source, segment, note, and question."""
    course_id = client.post("/api/courses", json={"title": "Curated"}).json()["id"]
    db = client.app.state.db
    source = SourceRepository(db).add(course_id, SourceKind.PDF, "Book", "upload:curation")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_cur_1",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=(
                    "Ownership gives every value exactly one responsible binding at a time. "
                    "Borrowing allows many shared references or one mutable reference safely. "
                    "Lifetimes guarantee references never outlive the values they point to."
                ),
                locator=Locator(page_start=1, page_end=1),
            )
        ],
    )
    topic_id = TopicRepository(db).create_topic(course_id, "Ownership", "Memory rules.")
    TopicRepository(db).replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="Unique owner",
                covered_by=(source.id,),
                refs=(
                    SourceCitation(
                        source_id=source.id, kind=SourceKind.PDF, page=1, excerpt="owner"
                    ),
                ),
            )
        ],
    )
    note = Note(
        topic_id=topic_id,
        summary="Original summary.",
        key_points=("Original point.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=(NoteSection("Original heading", "Original body."),),
    )
    NotesRepository(db).upsert(note)
    question = Question(
        id="q_cur_1",
        course_id=course_id,
        topic_id=topic_id,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="Which keyword transfers ownership?",
        options=("move", "copy", "clone"),
        answer="move",
        explanation="Moves transfer ownership.",
        difficulty=2,
        source_ref=None,
    )
    QuestionRepository(db).add_many([question], PROMPT_VERSION)
    return {
        "course_id": course_id,
        "source_id": source.id,
        "topic_id": topic_id,
        "question_id": question.id,
    }


def test_manual_note_edit_is_stamped_and_survives_incremental_rebuild(
    client: TestClient,
) -> None:
    """PUT note marks edited; generated upserts skip it unless explicitly overwritten."""
    seeded = _seed_course(client)
    course_id, topic_id = seeded["course_id"], seeded["topic_id"]
    response = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={
            "summary": "My manual summary.",
            "key_points": ["Point A", "Point B"],
            "sections": [{"heading": "Manual section", "body": "Hand-written body."}],
            "examples": [{"title": "My example", "body": "let x = 1;"}],
        },
    )
    assert response.status_code == 200
    note = response.json()["note"]
    assert note["summary"] == "My manual summary."
    assert note["edited"] is True
    assert note["sections"][0]["heading"] == "Manual section"
    assert note["sections"][0]["body"] == "Hand-written body."
    assert note["sections"][0]["id"].startswith("sec_")

    db = client.app.state.db
    generated = Note(
        topic_id=topic_id,
        summary="Rebuilt summary.",
        key_points=("Rebuilt point",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=(NoteSection("Rebuilt", "Rebuilt body"),),
    )
    NotesRepository(db).upsert(generated)
    stored = NotesRepository(db).get(topic_id)
    assert stored is not None and stored.summary == "My manual summary."
    assert stored.key_points == ("Point A", "Point B")

    NotesRepository(db).upsert(generated, overwrite_manual=True)
    overwritten = NotesRepository(db).get(topic_id)
    assert overwritten is not None and overwritten.summary == "Rebuilt summary."
    assert overwritten.edited_at is None


def test_build_skips_manually_edited_notes_before_llm_calls(client: TestClient) -> None:
    """Manually edited notes are excluded from note generation before any LLM call."""
    seeded = _seed_course(client)
    course_id, topic_id = seeded["course_id"], seeded["topic_id"]
    response = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={"summary": "Manual summary stays.", "key_points": ["Manual point"]},
    )
    assert response.status_code == 200

    class _CountingLLM(StubLLM):
        def __init__(self) -> None:
            self.calls: list[str] = []

        def complete(self, **kwargs: Any) -> Any:
            schema = kwargs["schema"]
            self.calls.append(getattr(schema, "__name__", str(schema)))
            return super().complete(**kwargs)

    db = client.app.state.db
    llm = _CountingLLM()
    builder = CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
        courses=CourseRepository(db),
    )
    # Even when the topic is marked touched by a build, manual notes skip the LLM.
    generated = builder._generate_notes(course_id, {topic_id})
    assert generated == 0
    assert llm.calls == []
    stored = NotesRepository(db).get(topic_id)
    assert stored is not None
    assert stored.edited_at is not None
    assert stored.summary == "Manual summary stays."


def test_topic_rename_reorder_merge_and_delete(client: TestClient) -> None:
    """Topic management preserves questions through merge and keeps bank on delete."""
    seeded = _seed_course(client)
    course_id = seeded["course_id"]
    db = client.app.state.db
    topics = TopicRepository(db)
    second_id = topics.create_topic(course_id, "Borrowing", "Refs.")
    topics.replace_subtopics(
        second_id,
        [
            Subtopic(text="Unique owner", covered_by=(seeded["source_id"],), refs=()),
            Subtopic(text="References", covered_by=(seeded["source_id"],), refs=()),
        ],
    )

    renamed = client.patch(
        f"/api/courses/{course_id}/topics/{seeded['topic_id']}",
        json={"title": "Ownership Rules", "summary": "Updated."},
    )
    assert renamed.status_code == 200
    assert renamed.json()["topic"]["title"] == "Ownership Rules"
    assert (
        client.patch(
            f"/api/courses/{course_id}/topics/{seeded['topic_id']}", json={"title": "  "}
        ).status_code
        == 400
    )

    reorder = client.post(
        f"/api/courses/{course_id}/topics/reorder",
        json={"topic_ids": [second_id, seeded["topic_id"]]},
    )
    assert reorder.status_code == 200
    ordered = [topic.id for topic in topics.course_topics(course_id)]
    assert ordered == [second_id, seeded["topic_id"]]
    assert (
        client.post(
            f"/api/courses/{course_id}/topics/reorder", json={"topic_ids": [second_id]}
        ).status_code
        == 400
    )

    merge = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={"source_topic_id": second_id, "target_topic_id": seeded["topic_id"]},
    )
    assert merge.status_code == 200
    assert merge.json()["topic_id"] == seeded["topic_id"]
    assert merge.json()["merge_id"]
    remaining = topics.course_topics(course_id)
    assert [topic.id for topic in remaining] == [seeded["topic_id"]]
    merged_subtopics = {sub.text for sub in remaining[0].subtopics}
    assert merged_subtopics == {"Unique owner", "References"}
    moved = QuestionRepository(db).get(seeded["question_id"])
    assert moved.topic_id == seeded["topic_id"]

    deleted = client.delete(f"/api/courses/{course_id}/topics/{seeded['topic_id']}")
    assert deleted.status_code == 200
    assert topics.course_topics(course_id) == []
    assert NotesRepository(db).get(seeded["topic_id"]) is None
    # Questions survive topic deletion as an unassigned bank question.
    survivor = QuestionRepository(db).get(seeded["question_id"])
    assert survivor.topic_id is None


def test_question_patch_flag_delete_and_validation(client: TestClient) -> None:
    """Question edits validate MCQ invariants, expose flags, and delete cleanly."""
    seeded = _seed_course(client)
    course_id, qid = seeded["course_id"], seeded["question_id"]
    client.post(f"/api/courses/{course_id}/session", json={})

    invalid = client.patch(
        f"/api/questions/{qid}",
        json={"answer": "not-an-option"},
    )
    assert invalid.status_code == 400
    assert "one of the options" in invalid.json()["detail"]
    assert client.patch("/api/questions/q_missing", json={"prompt": "x"}).status_code == 404

    updated = client.patch(
        f"/api/questions/{qid}",
        json={
            "prompt": "Edited prompt?",
            "options": ["a", "b"],
            "answer": "a",
            "explanation": "Edited explanation.",
            "difficulty": 3,
            "flagged": True,
        },
    )
    assert updated.status_code == 200
    question = updated.json()["question"]
    assert question["prompt"] == "Edited prompt?"
    assert question["options"] == ["a", "b"]
    assert question["answer"] == "a"
    assert question["flagged"] is True
    assert question["edited"] is True
    quiz = client.get(f"/api/courses/{course_id}/quiz").json()["questions"]
    assert quiz[0]["flagged"] is True

    # Rebuilds preserve manually edited/flagged questions instead of wiping them.
    db = client.app.state.db
    assert QuestionRepository(db).delete_for_topic(seeded["topic_id"], preserve_manual=True) == 0
    assert [q.id for q in QuestionRepository(db).list_for_course(course_id)] == [qid]

    deleted = client.delete(f"/api/questions/{qid}")
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True, "affected_sessions": 1}
    assert client.delete(f"/api/questions/{qid}").status_code == 404
    assert client.get(f"/api/courses/{course_id}/quiz").json()["questions"] == []


def test_single_topic_regenerate_preview_is_non_mutating_then_accept_persists(
    client: TestClient,
) -> None:
    """Preview returns proposed note/questions without writing; accept persists them."""
    seeded = _seed_course(client)
    course_id, topic_id = seeded["course_id"], seeded["topic_id"]
    db = client.app.state.db
    before_note = NotesRepository(db).get(topic_id)
    before_questions = QuestionRepository(db).list_for_course(course_id)

    preview = client.post(
        f"/api/courses/{course_id}/topics/{topic_id}/regenerate",
        params={"preview": "true"},
        json={"instruction": "Add more concrete examples."},
    )
    assert preview.status_code == 200
    payload = preview.json()
    assert payload["preview"] is True
    assert payload["topic"] == {"id": topic_id, "title": "Ownership"}
    assert payload["proposed_note"]["summary"]
    assert payload["proposed_questions"]
    assert payload["current_note"]["summary"] == "Original summary."
    # Preview must not mutate database state.
    assert NotesRepository(db).get(topic_id) == before_note
    assert QuestionRepository(db).list_for_course(course_id) == before_questions

    accept = client.post(
        f"/api/courses/{course_id}/topics/{topic_id}/regenerate/accept",
        json={
            "note": payload["proposed_note"],
            "questions": payload["proposed_questions"],
        },
    )
    assert accept.status_code == 200
    accepted = accept.json()
    assert accepted["note"]["summary"] == payload["proposed_note"]["summary"]
    assert accepted["note"]["edited"] is False
    stored = NotesRepository(db).get(topic_id)
    assert stored is not None and stored.summary == payload["proposed_note"]["summary"]
    assert len(QuestionRepository(db).list_for_course(course_id)) == len(
        payload["proposed_questions"]
    )


def test_regenerate_instruction_and_redo_swap_single_previous_version(
    client: TestClient,
) -> None:
    """Instruction reaches the note prompt; accept snapshots one previous version."""
    seeded = _seed_course(client)
    course_id, topic_id = seeded["course_id"], seeded["topic_id"]
    db = client.app.state.db
    seen: list[str] = []

    class RecordingStub(StubLLM):
        def complete(self, **kwargs: Any) -> Any:
            seen.append(kwargs["messages"][-1].content)
            return super().complete(**kwargs)

    client.app.state.builder._llm = RecordingStub()

    previous_before = client.get(f"/api/courses/{course_id}/topics/{topic_id}/regenerate/previous")
    assert previous_before.status_code == 200
    assert previous_before.json() == {"available": False, "saved_at": None}

    preview = client.post(
        f"/api/courses/{course_id}/topics/{topic_id}/regenerate",
        params={"preview": "true"},
        json={"instruction": "Explain it more simply with a short example."},
    )
    assert preview.status_code == 200
    assert any("Explain it more simply with a short example." in message for message in seen)
    payload = preview.json()
    assert payload["current_note"]["summary"] == "Original summary."
    assert "no REWRITE" not in payload["proposed_note"]["summary"]

    accept = client.post(
        f"/api/courses/{course_id}/topics/{topic_id}/regenerate/accept",
        json={
            "note": payload["proposed_note"],
            "questions": payload["proposed_questions"],
        },
    )
    assert accept.status_code == 200
    accepted = accept.json()
    assert accepted["previous_version"]["available"] is True
    assert NotesRepository(db).get(topic_id).summary == payload["proposed_note"]["summary"]

    # Exactly one previous-version row is kept, and Redo swaps current/last.
    assert db.query_one("SELECT COUNT(*) AS n FROM topic_previous_versions")["n"] == 1
    redo = client.post(f"/api/courses/{course_id}/topics/{topic_id}/regenerate/redo")
    assert redo.status_code == 200
    restored = redo.json()
    assert restored["note"]["summary"] == "Original summary."
    assert any(q["id"] == seeded["question_id"] for q in restored["questions"])
    assert restored["previous_version"]["available"] is True
    assert db.query_one("SELECT COUNT(*) AS n FROM topic_previous_versions")["n"] == 1

    # Swapping back returns the accepted version.
    redo_again = client.post(f"/api/courses/{course_id}/topics/{topic_id}/regenerate/redo")
    assert redo_again.status_code == 200
    assert redo_again.json()["note"]["summary"] == payload["proposed_note"]["summary"]

    # No previous version returns a clear 400/404 error, not a crash.
    db.execute("DELETE FROM topic_previous_versions")
    missing = client.post(f"/api/courses/{course_id}/topics/{topic_id}/regenerate/redo")
    assert missing.status_code in {400, 404, 409}


def test_single_topic_regenerate_requires_rewrite_instruction(client: TestClient) -> None:
    """Regeneration without a non-blank rewrite instruction is rejected."""
    seeded = _seed_course(client)
    url = f"/api/courses/{seeded['course_id']}/topics/{seeded['topic_id']}/regenerate"
    for kwargs in ({}, {"json": {}}, {"json": {"instruction": "   "}}):
        response = client.post(url, params={"preview": "true"}, **kwargs)
        assert response.status_code == 400
        assert "describe how you want this topic rewritten" in response.json()["detail"].lower()


def test_single_topic_regenerate_apply_without_preview(client: TestClient) -> None:
    """Non-preview regenerate writes the generated note and questions immediately."""
    seeded = _seed_course(client)
    response = client.post(
        f"/api/courses/{seeded['course_id']}/topics/{seeded['topic_id']}/regenerate",
        json={"instruction": "Explain ownership with more examples."},
    )
    assert response.status_code == 200
    assert response.json()["note"]["summary"] != "Original summary."
    assert response.json()["questions"]


def test_manual_note_update_and_question_patch_preserve_blocks_and_assessment_fields(
    client: TestClient,
) -> None:
    """Block note edits round-trip and question patches persist new metadata."""
    seeded = _seed_course(client)
    course_id, topic_id, qid = (
        seeded["course_id"],
        seeded["topic_id"],
        seeded["question_id"],
    )
    db = client.app.state.db
    response = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={
            "summary": "Blocks summary.",
            "sections": [
                {
                    "heading": "Block section",
                    "blocks": [
                        {"type": "paragraph", "text": "First paragraph."},
                        {
                            "type": "callout",
                            "variant": "tip",
                            "title": "Remember",
                            "text": "Moves transfer ownership.",
                        },
                        {
                            "type": "example",
                            "title": "Swap",
                            "text": "let b = a;",
                        },
                    ],
                }
            ],
        },
    )
    assert response.status_code == 200, response.text
    stored = NotesRepository(db).get(topic_id)
    assert stored is not None
    assert [block.type for block in stored.sections[0].blocks] == [
        "paragraph",
        "callout",
        "example",
    ]
    assert stored.sections[0].blocks[1].variant == "tip"

    # Updating only the summary must round-trip existing blocks unchanged.
    summary_only = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={"summary": "Updated summary."},
    )
    assert summary_only.status_code == 200
    preserved = NotesRepository(db).get(topic_id)
    assert preserved is not None
    assert [block.type for block in preserved.sections[0].blocks] == [
        "paragraph",
        "callout",
        "example",
    ]
    assert preserved.sections[0].blocks[2].text == "let b = a;"

    patched = client.patch(
        f"/api/questions/{qid}",
        json={
            "category": "application",
            "objective": "Explain ownership",
            "section": "Original heading",
            "accepted_answers": ["move", "transfer"],
            "grading": "rubric",
            "rubric": ["Names the keyword", "Explains why"],
            "option_feedback": {"move": "Transfers ownership.", "copy": "Does not."},
        },
    )
    assert patched.status_code == 200, patched.text
    stored_question = QuestionRepository(db).get(qid)
    assert stored_question.category == "application"
    assert stored_question.objective == "Explain ownership"
    assert stored_question.section == "Original heading"
    assert stored_question.accepted_answers == ("move", "transfer")
    assert stored_question.grading == "rubric"
    assert stored_question.rubric == ("Names the keyword", "Explains why")
    assert stored_question.option_feedback == {
        "move": "Transfers ownership.",
        "copy": "Does not.",
    }


def test_replace_note_and_questions_copies_block_notes_and_new_question_fields(
    client: TestClient,
) -> None:
    """Accepted regeneration persists ordered blocks and assessment metadata."""
    seeded = _seed_course(client)
    course_id, topic_id = seeded["course_id"], seeded["topic_id"]
    db = client.app.state.db
    note = Note(
        topic_id=topic_id,
        summary="Regenerated summary.",
        key_points=("Fresh point",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=(
            NoteSection(
                heading="Fresh heading",
                body="",
                blocks=(
                    NoteBlock(type="paragraph", text="Fresh block."),
                    NoteBlock(
                        type="self_check",
                        question="Fresh check?",
                        answer="Fresh answer.",
                    ),
                ),
            ),
        ),
    )
    question = Question(
        id="q_fresh_meta",
        course_id=course_id,
        topic_id=topic_id,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.SHORT,
        prompt="Explain ownership briefly.",
        options=(),
        answer="One owner.",
        explanation="Ownership rules.",
        difficulty=2,
        source_ref=None,
        category="understanding",
        objective="Explain ownership",
        section="Fresh heading",
        accepted_answers=("Single owner",),
        grading="rubric",
        rubric=("Mentions owner", "Mentions transfer"),
    )
    from course_generator.storage.repos.curation import CurationRepository

    CurationRepository(db).replace_note_and_questions(course_id, topic_id, note, [question])
    stored_note = NotesRepository(db).get(topic_id)
    assert stored_note is not None
    blocks = stored_note.sections[0].blocks
    assert [block.type for block in blocks] == ["paragraph", "self_check"]
    assert blocks[1].question == "Fresh check?"
    assert blocks[1].answer == "Fresh answer."
    stored_question = QuestionRepository(db).get("q_fresh_meta")
    assert stored_question.category == "understanding"
    assert stored_question.objective == "Explain ownership"
    assert stored_question.section == "Fresh heading"
    assert stored_question.accepted_answers == ("Single owner",)
    assert stored_question.grading == "rubric"
    assert stored_question.rubric == ("Mentions owner", "Mentions transfer")


def test_topic_merge_preserves_blocks_and_dedupes_by_block_text(client: TestClient) -> None:
    """Merging block notes keeps target blocks and distinguishes different block text."""
    seeded = _seed_course(client)
    course_id, target_id = seeded["course_id"], seeded["topic_id"]
    db = client.app.state.db
    topics = TopicRepository(db)
    # Seed the source topic via repository then keep the explicit id usable.
    created_source = topics.create_topic(course_id, "Borrowing", "Refs.")
    notes = NotesRepository(db)
    notes.upsert(
        Note(
            topic_id=target_id,
            summary="Target note.",
            key_points=(),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version=PROMPT_VERSION,
            sections=(
                NoteSection(
                    heading="Shared heading",
                    body="",
                    blocks=(NoteBlock(type="paragraph", text="Target block text."),),
                ),
            ),
        ),
        overwrite_manual=True,
    )
    notes.upsert(
        Note(
            topic_id=created_source,
            summary="Source note.",
            key_points=(),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version=PROMPT_VERSION,
            sections=(
                NoteSection(
                    heading="Shared heading",
                    body="",
                    blocks=(NoteBlock(type="paragraph", text="Source block text."),),
                ),
                NoteSection(
                    heading="Shared heading",
                    body="",
                    blocks=(NoteBlock(type="paragraph", text="Target block text."),),
                ),
            ),
        ),
        overwrite_manual=True,
    )
    merge = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={"source_topic_id": created_source, "target_topic_id": target_id},
    )
    assert merge.status_code == 200, merge.text
    merged = notes.get(target_id)
    assert merged is not None
    assert len(merged.sections) == 2
    block_texts = [section.blocks[0].text for section in merged.sections]
    assert block_texts == ["Target block text.", "Source block text."]
