"""End-to-end journey through the web app (SPA + JSON API).

course -> PDF source -> every worker stage -> build -> notes -> quiz session
-> submitted answers -> on-demand explanation.
"""

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.llm.schemas import (
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
)
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


class BookLLM(StubLLM):
    """Deterministic heuristics plus whole-content book topic extraction."""

    def complete(self, **kwargs: object) -> object:
        schema = kwargs.get("schema")
        if schema is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Intro",
                        summary="Introductory compression material.",
                        subtopics=[ContentSubtopicSchema(text="Dictionaries stay small.")],
                    ),
                    ContentTopicSchema(
                        title="Body",
                        summary="Compression details in the body.",
                        subtopics=[ContentSubtopicSchema(text="Brotli wins on repeats.")],
                    ),
                ]
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """The web app with a throwaway database and no background worker."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
        workers_enabled=False,
    )
    with TestClient(create_app(settings, llm=BookLLM())) as test_client:
        yield test_client


def _make_course(client: TestClient, title: str) -> str:
    """Create a course through the API; returns its id."""
    response = client.post("/api/courses", json={"title": title})
    assert response.status_code == 201
    return response.json()["id"]


def _job_state(client: TestClient, course_id: str, source_id: str) -> str:
    """Latest job state for one source in the course detail payload."""
    detail = client.get(f"/api/courses/{course_id}").json()
    for source in detail["sources"]:
        if source["id"] == source_id:
            assert source["job"] is not None
            return str(source["job"]["state"])
    raise AssertionError(f"source {source_id} missing from course {course_id}")


@pytest.mark.integration
def test_full_user_journey(client: TestClient) -> None:
    """The whole arc: course, PDF, stages, build, notes, session, explanation."""
    fitz = pytest.importorskip("fitz")

    # 1. Create a course.
    course_id = _make_course(client, "Compression")

    # 2. Upload a generated PDF with a table of contents.
    doc = fitz.open()
    for index in range(3):
        page = doc.new_page()
        page.insert_text((72, 72), f"Page {index + 1} " + "compression words " * 60)
    doc.set_toc([[1, "Intro", 1], [1, "Body", 3]])
    pdf = doc.tobytes()
    doc.close()
    upload = client.post(
        f"/api/courses/{course_id}/pdf",
        files={"file": ("book.pdf", pdf, "application/pdf")},
    )
    assert upload.status_code == 201
    source_id = upload.json()["source"]["id"]

    # 3. Run every worker stage (ingest, extract, enrich, topics).
    for _ in range(5):
        assert client.app.state.worker.run_once()
    assert _job_state(client, course_id, source_id) == "topics_done"

    # 4. Build merged topics, notes, and quiz (background thread).
    build = client.post(f"/api/courses/{course_id}/build", json={"model": "test-model"})
    assert build.status_code == 200
    client.app.state.wait_for_build(course_id)

    # 5. Read the merged notes.
    notes = client.get(f"/api/courses/{course_id}/notes").json()
    titles = [topic["title"] for topic in notes["topics"]]
    assert "Intro" in titles or "Body" in titles
    assert notes["notes"], "expected generated notes"

    # 6. Start a randomized session.
    session = client.post(f"/api/courses/{course_id}/session", json={"count": 10})
    assert session.status_code == 201
    session_id = session.json()["session_id"]

    # 7. Submit every answer correctly.
    rows = client.app.state.db.query("SELECT id, answer FROM questions ORDER BY id")
    assert rows
    by_id = {row["id"]: row["answer"] for row in rows}
    results = client.post(f"/api/sessions/{session_id}/results", json={"answers": by_id})
    assert results.status_code == 200
    assert all(item["correct"] for item in results.json()["results"])

    # 8. Ask for a simpler explanation of the first answer.
    first = rows[0]
    explain = client.get(
        f"/api/sessions/{session_id}/explain/{first['id']}",
        params={"style": "simple", "answer": first["answer"]},
    )
    assert explain.status_code == 200
    assert "In simple terms" in explain.json()["text"]


class FakeVisualAnalyzer:
    """Returns one OCR segment so the web wiring can be asserted offline."""

    def analyze(self, source_id: str, video_path: Path) -> list[object]:
        from course_generator.domain.enums import SegmentKind
        from course_generator.domain.models import Locator, Segment

        return [
            Segment(
                id="seg_ocr",
                source_id=source_id,
                kind=SegmentKind.OCR,
                text="slide text",
                locator=Locator(start_s=1.0, end_s=2.0),
            )
        ]


def test_visual_analyzer_runs_through_web_flow(tmp_path: Path) -> None:
    """A video with captions flows through the visual stage to OCR segments."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "visual.db",
        workers_enabled=False,
        visual_enabled=True,
        visual_timing="during",  # inline OCR; deferred is covered elsewhere
    )
    app = create_app(settings, visual=FakeVisualAnalyzer())  # type: ignore[arg-type]
    with TestClient(app) as client:
        course_id = _make_course(client, "Visual")
        vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhello\n"

        upload = client.post(
            f"/api/courses/{course_id}/video",
            files={
                "file": ("lecture.mp4", b"fake video", "video/mp4"),
                "captions": ("lecture.vtt", vtt.encode(), "text/vtt"),
            },
        )
        assert upload.status_code == 201

        for _ in range(5):
            assert client.app.state.worker.run_once()

        rows = client.app.state.db.query("SELECT text FROM segments WHERE kind = 'ocr'")
        assert [row["text"] for row in rows] == ["slide text"]


class FakeTranscriber:
    """ASR hook stand-in for the web flow; no model is loaded."""

    def transcribe(self, media_path: Path) -> list[tuple[float, float, str]]:
        return [(0.0, 5.0, "words from the asr hook")]


def test_asr_fallback_runs_through_web_flow(tmp_path: Path) -> None:
    """A caption-less video falls back to the injected ASR transcriber."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "asr.db",
        workers_enabled=False,
    )
    app = create_app(settings, transcriber=FakeTranscriber())  # type: ignore[arg-type]
    with TestClient(app) as client:
        course_id = _make_course(client, "ASR")

        upload = client.post(
            f"/api/courses/{course_id}/video",
            files={"file": ("lecture.mp4", b"fake video", "video/mp4")},
        )
        assert upload.status_code == 201

        for _ in range(5):
            assert client.app.state.worker.run_once()

        rows = client.app.state.db.query("SELECT text FROM segments WHERE kind = 'transcript'")
        assert [row["text"] for row in rows] == ["words from the asr hook"]
