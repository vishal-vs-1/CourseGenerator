"""Offline course backup/restore: full JSON dump and import.

Unlike Markdown exports (notes/quiz only), a dump carries everything the
database knows for a course — sources with segments, topics/subtopics, notes,
questions with prompt versions and stats, practice sessions with drafts,
answers, frozen result snapshots, immutable question snapshots, original
started/submitted/interaction timestamps, and navigator state — so
backup/restore never needs the Markdown files. LLM cache rows are excluded
(there is no response cache).
"""

from __future__ import annotations

import json
from typing import Any

from .domain.enums import (
    JobState,
    QuestionOrigin,
    QuestionType,
    SegmentKind,
    SourceKind,
)
from .domain.models import (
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
from .domain.note_blocks import block_from_dict, block_to_dict
from .learner_backup import dump_learner_data, import_learner_data
from .llm.prompts import PROMPT_VERSION
from .notes.visuals import visual_html_error
from .storage.db import Database
from .storage.repos.bookmarks import BookmarkRepository
from .storage.repositories import (
    CourseRepository,
    JobRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SessionRepository,
    SourceRepository,
    TopicRepository,
    new_id,
    utcnow,
)

DUMP_FORMAT = "course-generator-dump/2"
_SUPPORTED_FORMATS = {"course-generator-dump/1", "course-generator-dump/2"}


def _citation_json(ref: SourceCitation | None) -> dict[str, Any] | None:
    """Serialize a SourceCitation (or None) for the dump."""
    if ref is None:
        return None
    return {
        "source_id": ref.source_id,
        "kind": ref.kind.value,
        "ts": ref.ts,
        "page": ref.page,
        "excerpt": ref.excerpt,
    }


def _section_json(section: NoteSection) -> dict[str, Any]:
    """Serialize one note section for the backup dump (new keys only if set)."""
    payload: dict[str, Any] = {"heading": section.heading, "body": section.body}
    if section.id:
        payload["id"] = section.id
    if section.blocks:
        payload["blocks"] = [block_to_dict(block) for block in section.blocks]
    if section.subtopic:
        payload["subtopic"] = section.subtopic
    if section.examples:
        payload["examples"] = [
            {"title": example.title, "body": example.body} for example in section.examples
        ]
    if section.diagram:
        payload["diagram"] = section.diagram
    if section.visual_html:
        payload["visual_html"] = section.visual_html
    if section.visual_caption:
        payload["visual_caption"] = section.visual_caption
    return payload


def _section_from_json(item: dict[str, Any]) -> NoteSection:
    """Parse one backup section, tolerating legacy sections without new fields."""
    raw_examples = item.get("examples")
    examples = tuple(
        NoteExample(title=str(example.get("title") or ""), body=str(example.get("body") or ""))
        for example in (raw_examples if isinstance(raw_examples, list) else [])
        if isinstance(example, dict)
    )
    raw_diagram = item.get("diagram")
    raw_visual = str(item.get("visual_html") or "")
    visual_html = (
        raw_visual.strip() if raw_visual.strip() and visual_html_error(raw_visual) is None else ""
    )
    visual_caption = str(item.get("visual_caption") or "") if visual_html else ""
    raw_blocks = item.get("blocks")
    blocks: list[NoteBlock] = []
    if isinstance(raw_blocks, list):
        for entry in raw_blocks:
            if not isinstance(entry, dict):
                continue
            block = block_from_dict(entry, validate_visual=True)
            # Unsafe/empty visual content must drop the whole visual block, not
            # leave a visible empty placeholder in the restored section.
            if block.type == "visual" and not block.visual_html.strip() and block.diagram is None:
                continue
            blocks.append(block)
    return NoteSection(
        heading=str(item.get("heading") or ""),
        body=str(item.get("body") or ""),
        id=str(item.get("id") or ""),
        subtopic=str(item.get("subtopic") or ""),
        examples=examples,
        diagram=raw_diagram if isinstance(raw_diagram, dict) else None,
        visual_html=visual_html,
        visual_caption=visual_caption,
        blocks=tuple(blocks),
    )


def _string_list(value: Any) -> list[str]:
    """Return non-empty string items from a dumped JSON list defensively."""
    if not isinstance(value, list):
        return []
    return [str(item) for item in value if str(item).strip()]


def _as_dict(value: Any) -> dict[str, Any]:
    """Return ``value`` when it is a dictionary, else an empty dictionary."""
    return value if isinstance(value, dict) else {}


def _parse_json(raw: Any, fallback: Any) -> Any:
    """Parse a JSON column defensively."""
    if raw is None:
        return fallback
    try:
        parsed = json.loads(str(raw))
    except ValueError:
        return fallback
    return parsed if isinstance(parsed, type(fallback)) else fallback


def dump_course(db: Database, course_id: str) -> dict[str, Any]:
    """Collect every stored row for one course into a JSON-serializable dict.

    Args:
        db: Open database.
        course_id: Course to dump.

    Returns:
        Nested dict with course, sources (each with its latest job and
        segments), topics (with subtopics, note, and questions), sessions,
        and playlist-batch progress.

    Raises:
        LookupError: No such course.
    """
    course = CourseRepository(db).get(course_id)  # LookupError when missing
    sources = SourceRepository(db)
    jobs = JobRepository(db)
    topics = TopicRepository(db)
    notes = NotesRepository(db)
    questions = QuestionRepository(db)

    source_rows = []
    segments_repo = SegmentRepository(db)
    for source in sources.list(course_id):
        job = jobs.latest_for_source(source.id)
        raw_source = db.query_one(
            "SELECT external_id, metadata_json FROM sources WHERE id = ?", (source.id,)
        )
        external_id = (
            str(raw_source["external_id"]) if raw_source and raw_source["external_id"] else None
        )
        metadata = _parse_json(raw_source["metadata_json"] if raw_source else None, {})
        segments = [
            {
                "id": segment.id,
                "kind": segment.kind.value,
                "text": segment.text,
                "start_s": segment.locator.start_s,
                "end_s": segment.locator.end_s,
                "page_start": segment.locator.page_start,
                "page_end": segment.locator.page_end,
                "confidence": segment.confidence,
            }
            for segment in segments_repo.list(source.id)
        ]
        source_rows.append(
            {
                "id": source.id,
                "kind": source.kind.value,
                "title": source.title,
                "location": source.location,
                "external_id": external_id,
                "duration_s": source.duration_s,
                "page_count": source.page_count,
                "page_start": source.page_start,
                "page_end": source.page_end,
                "metadata": metadata if metadata else None,
                "job": (
                    {
                        "state": job.state.value,
                        "retry_count": job.retry_count,
                        "error": job.error,
                    }
                    if job is not None
                    else None
                ),
                "segments": segments,
            }
        )

    notes_by_topic = notes.list_for_course(course_id)
    questions_by_topic: dict[str | None, list[dict[str, Any]]] = {}
    stats = questions.stats_for_course(course_id)
    mastery_details = questions.mastery_details_for_course(course_id)
    question_versions = {
        str(row["id"]): str(row["prompt_version"])
        for row in db.query(
            "SELECT id, prompt_version FROM questions WHERE course_id = ?", (course_id,)
        )
    }
    for question in questions.list_for_course(course_id):
        seen, correct, wrong = stats.get(question.id, (0, 0, 0))
        details = mastery_details.get(question.id)
        stats_payload: dict[str, Any] = {"seen": seen, "correct": correct, "wrong": wrong}
        if details:
            stats_payload["last_correct"] = details.get("last_correct")
            stats_payload["last_seen_at"] = details.get("last_seen_at")
        questions_by_topic.setdefault(question.topic_id, []).append(
            {
                "id": question.id,
                "origin": question.origin.value,
                "type": question.type.value,
                "prompt": question.prompt,
                "options": list(question.options),
                "answer": question.answer,
                "explanation": question.explanation,
                "difficulty": question.difficulty,
                "source_ref": _citation_json(question.source_ref),
                "prompt_version": question_versions.get(question.id, PROMPT_VERSION),
                "category": question.category,
                "objective": question.objective,
                "objective_id": question.objective_id,
                "section": question.section,
                "section_id": question.section_id,
                "accepted_answers": list(question.accepted_answers),
                "grading": question.grading,
                "rubric": list(question.rubric),
                "option_feedback": dict(question.option_feedback),
                "stats": stats_payload,
            }
        )

    topic_rows = []
    for topic in topics.course_topics(course_id):
        note = notes_by_topic.get(topic.id)
        topic_rows.append(
            {
                "id": topic.id,
                "title": topic.title,
                "summary": topic.summary,
                "position": topic.position,
                "learning_objectives": list(topic.learning_objectives),
                "learning_objective_ids": list(topic.learning_objective_ids),
                "prerequisites": list(topic.prerequisites),
                "subtopics": [
                    {
                        "text": subtopic.text,
                        "covered_by": list(subtopic.covered_by),
                        "refs": [_citation_json(ref) for ref in subtopic.refs],
                    }
                    for subtopic in topic.subtopics
                ],
                "note": (
                    {
                        "summary": note.summary,
                        "sections": [_section_json(section) for section in note.sections],
                        "examples": [
                            {"title": example.title, "body": example.body}
                            for example in note.examples
                        ],
                        "key_points": list(note.key_points),
                        "diagram": note.diagram,
                        "gaps": note.gaps,
                        "timestamps": [dict(item) for item in note.timestamps],
                        "prompt_version": note.prompt_version,
                    }
                    if note is not None
                    else None
                ),
                "questions": questions_by_topic.get(topic.id, []),
            }
        )

    session_rows = []
    # Sessions carry the course id in their scope instead of a foreign key.
    for row in db.query(
        "SELECT * FROM quiz_sessions WHERE json_extract(scope_json, '$.course_id') = ?"
        " ORDER BY created_at",
        (course_id,),
    ):
        stored_answers = _parse_json(row["answers_json"], {})
        draft_answers = _parse_json(row["draft_answers_json"], {})
        option_orders = _parse_json(row["option_orders_json"], {})
        question_ids = _parse_json(row["question_ids_json"], [])
        scope = _parse_json(row["scope_json"], {})
        raw_results = row["results_json"]
        parsed_results: Any = None
        if raw_results:
            try:
                parsed_results = json.loads(raw_results)
            except ValueError:
                parsed_results = None
        if not isinstance(parsed_results, list) or not parsed_results:
            parsed_results = None
        raw_flags = row["flags_json"]
        parsed_flags: Any = []
        if raw_flags:
            try:
                parsed_flags = json.loads(raw_flags)
            except ValueError:
                parsed_flags = []
        if not isinstance(parsed_flags, list):
            parsed_flags = []
        parsed_newly_mastered = _parse_json(row["newly_mastered_topic_ids_json"], [])
        parsed_snapshots = _parse_json(row["question_snapshots_json"], {})
        if not isinstance(parsed_snapshots, dict):
            parsed_snapshots = {}
        session_rows.append(
            {
                "id": row["id"],
                "scope": scope,
                "seed": int(row["seed"]),
                "question_ids": question_ids,
                "option_orders": option_orders,
                "answers": stored_answers,
                "draft_answers": draft_answers,
                "results": parsed_results,
                "current_index": int(row["current_index"] or 0),
                "flags": [str(flag) for flag in parsed_flags],
                "submitted": bool(row["submitted_at"]) or bool(stored_answers),
                "submitted_at": row["submitted_at"],
                "created_at": row["created_at"],
                "last_interacted_at": row["last_interacted_at"],
                "scope_kind": row["scope_kind"],
                "scope_label": row["scope_label"],
                "question_bank_size": row["question_bank_size"],
                "timer_expires_at": row["timer_expires_at"],
                "newly_mastered_topic_ids": [str(tid) for tid in parsed_newly_mastered],
                "question_snapshots": parsed_snapshots,
                # Keep the column-named alias so older consumers and exact
                # round-trip checks can read the snapshot map without renaming.
                "question_snapshots_json": parsed_snapshots,
            }
        )

    batches = [
        {
            "id": row["id"],
            "playlist_url": row["playlist_url"],
            "batch_size": int(row["batch_size"]),
            "next_index": int(row["next_index"]),
            "total": int(row["total"]),
        }
        for row in db.query(
            "SELECT * FROM playlist_batches WHERE course_id = ? ORDER BY created_at",
            (course_id,),
        )
    ]

    return {
        "format": DUMP_FORMAT,
        "course": {
            "id": course.id,
            "title": course.title,
            "visual_enabled": course.visual_enabled,
            "visual_timing": course.visual_timing,
            "visual_height": course.visual_height,
        },
        "sources": source_rows,
        "topics": topic_rows,
        "unassigned_questions": questions_by_topic.get(None, []),
        "sessions": session_rows,
        "playlist_batches": batches,
        "bookmarks": BookmarkRepository(db).list_rows(course_id),
        "learner": dump_learner_data(db, course_id),
    }


def import_course(db: Database, snapshot: dict[str, Any]) -> str:
    """Restore one full-course dump as a new course; returns its new id.

    Args:
        db: Open database.
        snapshot: Parsed JSON object produced by :func:`dump_course`.

    Returns:
        New course id.

    Raises:
        ValueError: The snapshot is malformed or unsupported.
    """
    if not isinstance(snapshot, dict):
        raise ValueError("course file must contain a JSON object")
    fmt = str(snapshot.get("format") or "")
    if fmt not in _SUPPORTED_FORMATS:
        raise ValueError(f"unsupported course file format: {fmt or 'missing'}")
    raw_course = snapshot.get("course")
    if not isinstance(raw_course, dict):
        raise ValueError("course file is missing the course section")
    title = str(raw_course.get("title") or "").strip()
    if not title:
        raise ValueError("course file has an empty course title")

    courses = CourseRepository(db)
    course = courses.create(
        title,
        visual_enabled=bool(raw_course.get("visual_enabled", False)),
        visual_timing=str(raw_course.get("visual_timing") or "after"),
        visual_height=int(raw_course.get("visual_height") or 480),
    )
    try:
        source_map = _import_sources(db, course.id, snapshot.get("sources"))
        topic_map = _import_topics(db, course.id, snapshot.get("topics"), source_map)
        question_map = _import_questions(db, course.id, snapshot, topic_map)
        _import_sessions(db, course.id, snapshot.get("sessions"), question_map, topic_map)
        _import_bookmarks(db, course.id, snapshot.get("bookmarks"), topic_map)
        import_learner_data(db, course.id, snapshot.get("learner"), topic_map, question_map)
    except Exception:
        # A failed import must not leave a half-created course behind.
        courses.delete(course.id)
        raise
    return course.id


def _import_sources(db: Database, course_id: str, raw_sources: Any) -> dict[str, str]:
    """Restore sources/segments/jobs; returns old->new source id map."""
    if raw_sources is None:
        raw_sources = []
    if not isinstance(raw_sources, list):
        raise ValueError("course file sources must be a list")
    sources = SourceRepository(db)
    segments = SegmentRepository(db)
    jobs = JobRepository(db)
    source_map: dict[str, str] = {}
    for raw in raw_sources:
        if not isinstance(raw, dict):
            raise ValueError("course file contains an invalid source entry")
        old_id = str(raw.get("id") or "")
        kind = SourceKind(str(raw.get("kind") or ""))
        title = str(raw.get("title") or "").strip() or "Imported source"
        location = str(raw.get("location") or "").strip()
        if not old_id or not location:
            raise ValueError("course file source is missing id or location")
        metadata = raw.get("metadata")
        if not isinstance(metadata, dict):
            metadata = None
        source = sources.add(
            course_id,
            kind,
            title,
            location,
            external_id=(str(raw["external_id"]) if raw.get("external_id") else None),
            duration_s=(float(raw["duration_s"]) if raw.get("duration_s") is not None else None),
            page_count=(int(raw["page_count"]) if raw.get("page_count") is not None else None),
            page_start=(int(raw["page_start"]) if raw.get("page_start") is not None else None),
            page_end=(int(raw["page_end"]) if raw.get("page_end") is not None else None),
            metadata=metadata,
        )
        source_map[old_id] = source.id
        # Restored content is treated as already extracted so a later build is
        # incremental rather than wiping imported topics on the next run.
        if metadata is None:
            sources.mark_topics_extracted(source.id, PROMPT_VERSION)
        job_id = jobs.enqueue(source.id)
        jobs.transition(job_id, JobState.PENDING, JobState.TOPICS_DONE)
        raw_segments = raw.get("segments")
        if isinstance(raw_segments, list) and raw_segments:
            built_segments: list[Segment] = []
            for item in raw_segments:
                if not isinstance(item, dict):
                    continue
                seg_kind = SegmentKind(str(item.get("kind") or "transcript"))
                text = str(item.get("text") or "")
                if not text:
                    continue
                # Text files and scanned pages are paged too, not only PDF text.
                paged = item.get("start_s") is None and item.get("page_start") is not None
                if seg_kind is SegmentKind.PDF_TEXT or paged:
                    page_start = int(item.get("page_start") or 1)
                    page_end = int(item.get("page_end") or page_start)
                    locator = Locator(page_start=page_start, page_end=page_end)
                else:
                    start_s = float(item.get("start_s") or 0.0)
                    raw_end = item.get("end_s")
                    end_s = float(raw_end) if raw_end is not None else start_s
                    locator = Locator(start_s=start_s, end_s=max(start_s, end_s))
                built_segments.append(
                    Segment(
                        id=new_id("seg"),
                        source_id=source.id,
                        kind=seg_kind,
                        text=text,
                        locator=locator,
                        confidence=float(item.get("confidence", 1.0)),
                    )
                )
            if built_segments:
                segments.add_many(source.id, built_segments)
    return source_map


def _import_topics(
    db: Database,
    course_id: str,
    raw_topics: Any,
    source_map: dict[str, str],
) -> dict[str, str]:
    """Restore topics/subtopics/notes; returns old->new topic id map."""
    if raw_topics is None:
        raw_topics = []
    if not isinstance(raw_topics, list):
        raise ValueError("course file topics must be a list")
    topics_repo = TopicRepository(db)
    notes_repo = NotesRepository(db)
    topic_map: dict[str, str] = {}
    for raw in raw_topics:
        if not isinstance(raw, dict):
            raise ValueError("course file contains an invalid topic entry")
        old_id = str(raw.get("id") or "")
        title = str(raw.get("title") or "").strip()
        if not old_id or not title:
            raise ValueError("course file topic is missing id or title")
        summary = str(raw.get("summary") or "")
        raw_objective_ids = raw.get("learning_objective_ids")
        new_topic_id = topics_repo.create_topic(
            course_id,
            title,
            summary,
            learning_objectives=_string_list(raw.get("learning_objectives")),
            prerequisites=_string_list(raw.get("prerequisites")),
            learning_objective_ids=(
                _string_list(raw_objective_ids) if isinstance(raw_objective_ids, list) else None
            ),
        )
        topic_map[old_id] = new_topic_id
        subtopics: list[Subtopic] = []
        raw_subtopics = raw.get("subtopics")
        if isinstance(raw_subtopics, list):
            for item in raw_subtopics:
                if not isinstance(item, dict):
                    continue
                text = str(item.get("text") or "").strip()
                if not text:
                    continue
                covered_by = tuple(
                    mapped
                    for sid in (item.get("covered_by") or [])
                    if (mapped := source_map.get(str(sid))) is not None
                )
                refs: list[SourceCitation] = []
                for ref in item.get("refs") or []:
                    if not isinstance(ref, dict):
                        continue
                    mapped = source_map.get(str(ref.get("source_id") or ""))
                    if mapped is None:
                        continue
                    try:
                        refs.append(
                            SourceCitation(
                                source_id=mapped,
                                kind=SourceKind(str(ref.get("kind") or "")),
                                ts=(str(ref["ts"]) if ref.get("ts") is not None else None),
                                page=(int(ref["page"]) if ref.get("page") is not None else None),
                                excerpt=(
                                    str(ref["excerpt"]) if ref.get("excerpt") is not None else None
                                ),
                            )
                        )
                    except (ValueError, TypeError):
                        continue
                if not covered_by and refs:
                    covered_by = tuple(dict.fromkeys(ref.source_id for ref in refs))
                subtopics.append(Subtopic(text=text, covered_by=covered_by, refs=tuple(refs)))
        if subtopics:
            topics_repo.replace_subtopics(new_topic_id, subtopics)
        raw_note = raw.get("note")
        if isinstance(raw_note, dict):
            raw_sections = raw_note.get("sections") or []
            raw_examples = raw_note.get("examples") or []
            raw_gaps = raw_note.get("gaps") or {}
            gaps = (
                {
                    source_map.get(str(sid), ""): [str(item) for item in items]
                    for sid, items in raw_gaps.items()
                    if source_map.get(str(sid)) and isinstance(items, list)
                }
                if isinstance(raw_gaps, dict)
                else {}
            )
            notes_repo.upsert(
                Note(
                    topic_id=new_topic_id,
                    summary=str(raw_note.get("summary") or ""),
                    key_points=tuple(str(item) for item in raw_note.get("key_points") or []),
                    diagram=(
                        raw_note.get("diagram")
                        if isinstance(raw_note.get("diagram"), dict)
                        else None
                    ),
                    gaps=gaps,
                    timestamps=tuple(
                        dict(item)
                        for item in raw_note.get("timestamps") or []
                        if isinstance(item, dict)
                    ),
                    prompt_version=str(raw_note.get("prompt_version") or PROMPT_VERSION),
                    sections=tuple(
                        _section_from_json(item) for item in raw_sections if isinstance(item, dict)
                    ),
                    examples=tuple(
                        NoteExample(
                            title=str(item.get("title") or ""),
                            body=str(item.get("body") or ""),
                        )
                        for item in raw_examples
                        if isinstance(item, dict)
                    ),
                )
            )
    return topic_map


def _import_questions(
    db: Database, course_id: str, snapshot: dict[str, Any], topic_map: dict[str, str]
) -> dict[str, str]:
    """Restore questions and their stats; returns old->new question id map."""
    raw_items: list[tuple[dict[str, Any], str | None]] = []
    topics = snapshot.get("topics") or []
    if isinstance(topics, list):
        for topic in topics:
            if not isinstance(topic, dict):
                continue
            new_topic = topic_map.get(str(topic.get("id") or ""))
            for question in topic.get("questions") or []:
                if isinstance(question, dict):
                    raw_items.append((question, new_topic))
    for question in snapshot.get("unassigned_questions") or []:
        if isinstance(question, dict):
            raw_items.append((question, None))

    questions_repo = QuestionRepository(db)
    question_map: dict[str, str] = {}
    pending: dict[str, list[Question]] = {}
    stats_rows: list[tuple[Any, ...]] = []
    for raw, new_topic_id in raw_items:
        old_id = str(raw.get("id") or "")
        if not old_id:
            continue
        try:
            origin = QuestionOrigin(str(raw.get("origin") or "video"))
            qtype = QuestionType(str(raw.get("type") or "mcq"))
        except ValueError:
            continue
        prompt = str(raw.get("prompt") or "").strip()
        answer = str(raw.get("answer") or "").strip()
        explanation = str(raw.get("explanation") or "").strip()
        if not prompt or not answer:
            continue
        options = tuple(str(item) for item in raw.get("options") or [] if str(item).strip())
        if qtype is QuestionType.MCQ and (len(options) < 2 or answer not in options):
            continue
        raw_feedback = raw.get("option_feedback")
        option_feedback = (
            {str(key): str(value) for key, value in raw_feedback.items() if str(key).strip()}
            if isinstance(raw_feedback, dict)
            else {}
        )
        grading_raw = str(raw.get("grading") or "exact").strip().lower().replace("-", "_")
        grading = (
            "rubric"
            if grading_raw
            in {"rubric", "descriptive", "self_assess", "self_assessment", "self assessment"}
            else "exact"
        )
        new_question_id = new_id("q")
        try:
            question = Question(
                id=new_question_id,
                course_id=course_id,
                topic_id=new_topic_id,
                origin=origin,
                type=qtype,
                prompt=prompt,
                options=options,
                answer=answer,
                explanation=explanation or "No explanation was stored.",
                difficulty=max(1, min(3, int(raw.get("difficulty") or 2))),
                source_ref=None,
                category=str(raw.get("category") or ""),
                objective=str(raw.get("objective") or ""),
                objective_id=str(raw.get("objective_id") or ""),
                section=str(raw.get("section") or ""),
                section_id=str(raw.get("section_id") or ""),
                accepted_answers=tuple(_string_list(raw.get("accepted_answers"))),
                grading=grading,
                rubric=tuple(_string_list(raw.get("rubric"))),
                option_feedback=option_feedback,
            )
        except ValueError:
            continue
        version = str(raw.get("prompt_version") or PROMPT_VERSION)
        pending.setdefault(version, []).append(question)
        question_map[old_id] = new_question_id
        stats = _as_dict(raw.get("stats"))
        seen = int(stats.get("seen") or 0)
        correct = int(stats.get("correct") or 0)
        wrong = int(stats.get("wrong") or 0)
        if seen or correct or wrong:
            raw_last = stats.get("last_correct")
            last_correct = (
                int(bool(raw_last))
                if raw_last is not None
                else (1 if wrong == 0 and correct > 0 else 0)
            )
            last_seen_at = str(stats.get("last_seen_at") or utcnow())
            stats_rows.append((new_question_id, seen, correct, wrong, last_seen_at, last_correct))
    for version, items in pending.items():
        questions_repo.add_many(items, version)
    if stats_rows:
        with db.transaction() as conn:
            conn.executemany(
                "INSERT OR REPLACE INTO question_stats"
                " (question_id, times_seen, correct, wrong, last_seen_at, last_correct)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                stats_rows,
            )
    return question_map


def _map_snapshot_questions(
    raw: dict[str, Any],
    course_id: str,
    question_map: dict[str, str],
    topic_map: dict[str, str],
) -> dict[str, dict[str, Any]]:
    """Remap a dumped session's question snapshots onto restored ids.

    Args:
        raw: Dumped session row.
        course_id: New course id.
        question_map: Old question id -> new question id.
        topic_map: Old topic id -> new topic id.

    Returns:
        Mapping new question id -> snapshot payload with remapped ids. Legacy
        dumps without snapshots, or snapshots for deleted questions, yield an
        empty mapping so the session falls back to legacy live-bank behavior.
    """
    raw_snapshots = raw.get("question_snapshots")
    if not isinstance(raw_snapshots, dict):
        raw_snapshots = raw.get("question_snapshots_json")
    if not isinstance(raw_snapshots, dict):
        return {}
    mapped: dict[str, dict[str, Any]] = {}
    for key, value in raw_snapshots.items():
        if not isinstance(value, dict):
            continue
        old_qid = str(key)
        new_qid = question_map.get(old_qid)
        if new_qid is None:
            payload_id = value.get("id")
            if payload_id is not None:
                new_qid = question_map.get(str(payload_id))
        if new_qid is None:
            continue
        payload = dict(value)
        payload["id"] = new_qid
        payload["course_id"] = course_id
        old_topic = payload.get("topic_id")
        payload["topic_id"] = topic_map.get(str(old_topic)) if old_topic is not None else None
        mapped[new_qid] = payload
    return mapped


def _import_sessions(
    db: Database,
    course_id: str,
    raw_sessions: Any,
    question_map: dict[str, str],
    topic_map: dict[str, str],
) -> None:
    """Restore practice sessions (snapshots, drafts, answers, timestamps)."""
    if raw_sessions is None:
        return
    if not isinstance(raw_sessions, list):
        raise ValueError("course file sessions must be a list")
    sessions = SessionRepository(db)
    for raw in raw_sessions:
        if not isinstance(raw, dict):
            continue
        old_question_ids = [str(qid) for qid in raw.get("question_ids") or []]
        remapped_qids = [question_map[qid] for qid in old_question_ids if qid in question_map]
        if not remapped_qids:
            continue
        old_scope = _as_dict(raw.get("scope"))
        scope: dict[str, Any] = {"course_id": course_id}
        if isinstance(old_scope.get("topic_ids"), list):
            mapped_topics: list[str] = []
            for tid in old_scope["topic_ids"]:
                raw_tid = str(tid)
                if raw_tid == "__unassigned__":
                    mapped_topics.append(raw_tid)
                elif raw_tid in topic_map:
                    mapped_topics.append(topic_map[raw_tid])
            if mapped_topics:
                scope["topic_ids"] = mapped_topics
        if isinstance(old_scope.get("question_ids"), list):
            mapped_requested = [
                question_map[str(qid)]
                for qid in old_scope["question_ids"]
                if str(qid) in question_map
            ]
            if mapped_requested:
                scope["question_ids"] = mapped_requested
        if old_scope.get("mode"):
            scope["mode"] = old_scope["mode"]
        raw_orders = _as_dict(raw.get("option_orders"))
        orders: dict[str, list[int]] = {}
        for old_qid, order in raw_orders.items():
            if old_qid in question_map and isinstance(order, list):
                orders[question_map[str(old_qid)]] = [int(i) for i in order]
        mapped_snapshots = _map_snapshot_questions(raw, course_id, question_map, topic_map)
        raw_created_value = raw.get("created_at")
        original_created_at = str(raw_created_value) if raw_created_value else utcnow()
        raw_submitted_value = raw.get("submitted_at")
        original_submitted_at = str(raw_submitted_value) if raw_submitted_value else None
        raw_interacted_value = raw.get("last_interacted_at")
        original_last_interacted_at = str(raw_interacted_value) if raw_interacted_value else None
        raw_timer_value = raw.get("timer_expires_at")
        original_timer_expires_at = str(raw_timer_value) if raw_timer_value else None
        raw_bank_size = raw.get("question_bank_size")
        session = sessions.create(
            json.dumps(scope),
            int(raw.get("seed") or 0),
            remapped_qids,
            orders,
            scope_kind=str(raw["scope_kind"]) if raw.get("scope_kind") else None,
            scope_label=str(raw["scope_label"]) if raw.get("scope_label") else None,
            question_bank_size=(
                int(raw_bank_size) if isinstance(raw_bank_size, (int, float)) else None
            ),
            # Restore the original deadline in the final timestamp update so an
            # expired timed draft still imports without being locked out.
            timer_expires_at=None,
            question_snapshots=mapped_snapshots or None,
            created_at=original_created_at,
            last_interacted_at=original_last_interacted_at,
        )
        raw_answers = _as_dict(raw.get("answers"))
        mapped_answers = {
            question_map[str(old_qid)]: str(value)
            for old_qid, value in raw_answers.items()
            if str(old_qid) in question_map
        }
        raw_draft = _as_dict(raw.get("draft_answers"))
        mapped_draft = {
            question_map[str(old_qid)]: str(value)
            for old_qid, value in raw_draft.items()
            if str(old_qid) in question_map
        }
        raw_results = raw.get("results")
        mapped_results: list[dict[str, Any]] | None = None
        if isinstance(raw_results, list):
            remapped: list[dict[str, Any]] = []
            for item in raw_results:
                if not isinstance(item, dict):
                    continue
                old_question = item.get("question")
                if not isinstance(old_question, dict):
                    continue
                old_qid = str(old_question.get("id") or "")
                new_qid = question_map.get(old_qid)
                if new_qid is None:
                    continue
                question_payload = dict(old_question)
                question_payload["id"] = new_qid
                question_payload["course_id"] = course_id
                old_topic = old_question.get("topic_id")
                question_payload["topic_id"] = (
                    topic_map.get(str(old_topic)) if old_topic is not None else None
                )
                remapped.append(
                    {
                        "question": question_payload,
                        "chosen": str(item.get("chosen") or ""),
                        "correct": bool(item.get("correct")),
                    }
                )
            if remapped:
                mapped_results = remapped
        raw_index = raw.get("current_index")
        current_index = int(raw_index) if isinstance(raw_index, (int, float)) else None
        raw_flags = raw.get("flags")
        flags = (
            [question_map[str(flag)] for flag in raw_flags if str(flag) in question_map]
            if isinstance(raw_flags, list)
            else None
        )
        raw_newly_mastered = raw.get("newly_mastered_topic_ids")
        mapped_newly_mastered: list[str] | None = None
        if isinstance(raw_newly_mastered, list):
            mapped_newly_mastered = [
                topic_map[str(tid)] for tid in raw_newly_mastered if str(tid) in topic_map
            ]
        submitted = bool(raw.get("submitted")) or bool(mapped_answers)
        if submitted:
            sessions.save_answers(
                session.id,
                mapped_answers,
                mapped_results,
                newly_mastered_topic_ids=mapped_newly_mastered,
                submitted_at=original_submitted_at,
                last_interacted_at=original_last_interacted_at,
            )
            if current_index is not None or flags is not None:
                db.execute(
                    "UPDATE quiz_sessions SET current_index = COALESCE(?, current_index),"
                    " flags_json = COALESCE(?, flags_json) WHERE id = ?",
                    (
                        current_index,
                        json.dumps(flags) if flags is not None else None,
                        session.id,
                    ),
                )
        elif mapped_draft or current_index is not None or flags is not None:
            sessions.save_draft(
                session.id,
                mapped_draft,
                current_index=current_index,
                flags=flags,
                last_interacted_at=original_last_interacted_at,
            )
        # Exact restoration preserves original NULL/legacy timestamps too (the
        # repository helpers otherwise stamp "now" for normal live writes).
        db.execute(
            "UPDATE quiz_sessions SET created_at = ?, submitted_at = ?,"
            " last_interacted_at = ?, timer_expires_at = ? WHERE id = ?",
            (
                original_created_at,
                original_submitted_at,
                original_last_interacted_at,
                original_timer_expires_at,
                session.id,
            ),
        )


def _import_bookmarks(
    db: Database,
    course_id: str,
    raw_bookmarks: Any,
    topic_map: dict[str, str],
) -> None:
    """Restore bookmarks with mapped topic ids (missing in legacy v1 dumps)."""
    if raw_bookmarks is None:
        return
    if not isinstance(raw_bookmarks, list):
        raise ValueError("course file bookmarks must be a list")
    repo = BookmarkRepository(db)
    for raw in raw_bookmarks:
        if isinstance(raw, str):
            old_topic_id = raw
        elif isinstance(raw, dict):
            old_topic_id = str(raw.get("topic_id") or "")
        else:
            raise ValueError("course file contains an invalid bookmark entry")
        new_topic_id = topic_map.get(old_topic_id)
        if new_topic_id:
            repo.add(course_id, new_topic_id)
