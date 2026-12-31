"""Deterministic LLM test double.

It is intentionally simple: sentence summaries, cloze questions, and
per-source subtopics. Production never imports this module; builds require a
real gateway model. Tests use it for stable, offline output.
"""

from __future__ import annotations

import hashlib
import math
import re
from collections.abc import Sequence
from typing import TypeVar

from pydantic import BaseModel

from course_generator.domain.errors import ValidationError
from course_generator.llm.schemas import (
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
    ExplanationSchema,
    NoteBlockSchema,
    NoteSectionSchema,
    NotesSchema,
    QuestionSchema,
    QuizSchema,
    SubtopicSchema,
    TopicMergeSchema,
)
from course_generator.ports.llm import Message

T = TypeVar("T", bound=BaseModel)
_DIM = 256
_WORD = re.compile(r"[a-z0-9]+")
_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9-]{4,}")


def _sentences(text: str, minimum: int = 20) -> list[str]:
    """Split prose into usable sentences, dropping fragments."""
    parts = re.split(r"(?<=[.!?])\s+", " ".join(text.split()))
    return [part.strip() for part in parts if len(part.strip()) >= minimum]


def _value(text: str, header: str) -> str:
    """Value after ``HEADER:`` on its own line."""
    match = re.search(rf"^{re.escape(header)}:\s*(.+)$", text, re.MULTILINE)
    return match.group(1).strip() if match else ""


def _section(text: str, header: str) -> str:
    """Text after ``HEADER:`` until the next ``UPPER:`` header or end."""
    match = re.search(rf"^{re.escape(header)}:\s*$", text, re.MULTILINE)
    if match is None:
        return ""
    rest = text[match.end() :]
    stop = re.search(r"^[A-Z][A-Z ]+:\s*$", rest, re.MULTILINE)
    return (rest[: stop.start()] if stop else rest).strip()


class StubLLM:
    """Offline ``LLMPort`` implementation with deterministic heuristics."""

    def resolve_model(self, task: str) -> str:
        """The stub has a single pseudo-model for every task."""
        return "stub"

    def embed_model_name(self) -> str:
        """The stub's pseudo embedding model id."""
        return "stub"

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """Hashed bag-of-words vectors; stable across processes via sha256."""
        vectors: list[list[float]] = []
        for text in texts:
            vector = [0.0] * _DIM
            for word in _WORD.findall(text.lower()):
                index = int.from_bytes(hashlib.sha256(word.encode()).digest()[:4], "big") % _DIM
                vector[index] += 1.0
            norm = math.sqrt(sum(value * value for value in vector)) or 1.0
            vectors.append([value / norm for value in vector])
        return vectors

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Produce the requested schema from the last user message."""
        text = messages[-1].content if messages else ""
        if schema is NotesSchema:
            result: BaseModel = self._notes(text)
        elif schema is QuizSchema:
            result = self._quiz(text)
        elif schema is TopicMergeSchema:
            result = self._merge(text)
        elif schema is ContentTopicsSchema:
            result = self._content_topics(text, messages)
        elif schema is ExplanationSchema:
            result = self._explain(text)
        elif schema.__name__ == "SameTopicSchema":
            # Keep the offline stub dependency-free: compare title words rather
            # than importing the schema just for an isinstance check.
            words_a = set(_WORD.findall(_value(text, "TOPIC A").lower()))
            words_b = set(_WORD.findall(_value(text, "TOPIC B").lower()))
            union = words_a | words_b
            same = bool(union) and len(words_a & words_b) / len(union) >= 0.5
            result = schema.model_validate({"same_topic": same})
        else:
            raise ValidationError(f"stub cannot produce {schema.__name__}")
        # Validate through the requested schema so the return type is exactly T.
        return schema.model_validate(result.model_dump())

    def _notes(self, text: str) -> NotesSchema:
        topic = _value(text, "TOPIC") or "Topic"
        evidence = self._notes_evidence(text)
        sentences = _sentences(evidence)
        summary = " ".join(sentences[:2])[:400] or evidence[:200]
        if len(summary) < 20 or len(summary.split()) < 3:
            summary = f"{summary} Study notes for {topic}.".strip()
        # Parse numbered subtopics from the new evidence block when present so
        # the stub returns one labeled section with inline examples per item.
        subtopics = [
            match.strip()
            for match in re.findall(r"^\d+\.\s+(.+)$", evidence, re.MULTILINE)
            if match.strip()
        ]
        if not subtopics:
            subtopics = [topic]
        sections: list[NoteSectionSchema] = []
        for index, subtopic in enumerate(subtopics):
            body_sentences = sentences[index : index + 3] or [evidence[:200]]
            section_body = " ".join(body_sentences)[:600] or evidence[:200] or "No details."
            example_sentence = (
                sentences[index + 1] if len(sentences) > index + 1 else (evidence[:200] or summary)
            )
            blocks: list[NoteBlockSchema] = [
                NoteBlockSchema(type="paragraph", text=section_body),
            ]
            # Only the first section gets a visual: visuals are optional and
            # should appear only where they genuinely help.
            if index == 0:
                blocks.append(
                    NoteBlockSchema(
                        type="visual",
                        visual_html=(
                            '<div class="stub-visual">'
                            f"<strong>{subtopic}</strong>"
                            f"<p>{example_sentence or 'Visual summary.'}</p>"
                            "</div>"
                        ),
                        visual_caption=f"Visual summary for {subtopic}",
                    )
                )
            blocks.append(
                NoteBlockSchema(
                    type="example",
                    title=f"Worked example: {subtopic[:60]}",
                    variant="worked",
                    text=example_sentence or "Example.",
                )
            )
            sections.append(
                NoteSectionSchema(
                    subtopic=subtopic,
                    heading=subtopic if subtopics != [topic] else topic,
                    blocks=blocks,
                )
            )
        key_points = [sentence[:200] for sentence in sentences[2:5]]
        if not key_points:
            key_points = [sentence[:200] for sentence in sentences[:2]] or [
                summary or f"Key ideas about {topic}."
            ]
        return NotesSchema(
            topic=topic,
            summary=summary or "No summary.",
            sections=sections,
            key_points=key_points,
        )

    @staticmethod
    def _notes_evidence(text: str) -> str:
        """Extract the notes evidence content below the EVIDENCE header."""
        match = re.search(r"^EVIDENCE:\s*$", text, re.MULTILINE)
        rest = text[match.end() :] if match else text
        stop = re.search(r"^(?:EXISTING NOTE|REWRITE INSTRUCTION|TOPIC)\b.*$", rest, re.MULTILINE)
        if stop is not None:
            rest = rest[: stop.start()]
        lines = [
            line
            for line in rest.splitlines()
            if line.strip() != "SOURCE CONTENT:" and not line.startswith("MAJOR SUBTOPICS")
        ]
        return "\n".join(lines).strip() or rest.strip()

    @staticmethod
    def _lesson_sections(text: str) -> list[tuple[str, str]]:
        """Extract ``(label, section_id)`` pairs from the LESSON text."""
        lesson = _section(text, "LESSON")
        lines = lesson.splitlines()
        sections: list[tuple[str, str]] = []
        for index, line in enumerate(lines):
            if not line.startswith("## "):
                continue
            label = re.sub(r"^## ", "", line).strip()
            label = re.sub(r" \(subtopic: .*\)$", "", label).strip()
            sid = ""
            if index + 1 < len(lines):
                match = re.match(r"^\[section_id:\s*([^\]]+)\]", lines[index + 1].strip())
                if match:
                    sid = match.group(1).strip()
            sections.append((label, sid))
        return sections

    def _quiz(self, text: str) -> QuizSchema:
        count = int(_value(text, "COUNT") or "3")
        evidence = _section(text, "EVIDENCE")
        section_match = re.search(r"^- (.+)$", evidence, re.MULTILINE)
        fallback_section = section_match.group(1).strip() if section_match else ""
        lesson_sections = self._lesson_sections(text)
        target_sections = [
            (label.strip(), sid.strip())
            for label, sid in re.findall(r"^- (.+?) \[section_id: ([^\]]+)\]$", text, re.MULTILINE)
        ]
        objective_pairs = [
            (objective.strip(), oid.strip())
            for objective, oid in re.findall(
                r"^- (.+?) \[objective_id: ([^\]]+)\]$", text, re.MULTILINE
            )
        ]
        target_objectives = objective_pairs[:]
        sections = target_sections or lesson_sections
        objectives = target_objectives
        questions: list[QuestionSchema] = []
        for sentence in _sentences(evidence, minimum=40):
            words = list(dict.fromkeys(_TOKEN.findall(sentence)))
            if len(words) < 2:
                continue
            answer = max(words, key=len)
            prompt = sentence.replace(answer, "_____", 1)
            if "_____" not in prompt:
                continue
            distractors = [word for word in words if word != answer][:3]
            filler = 1
            while len(distractors) < 3:
                candidate = f"Distractor{filler}"
                filler += 1
                if candidate != answer and candidate not in distractors:
                    distractors.append(candidate)
            options = [
                {
                    "text": option,
                    "feedback": (
                        f"Correct: {option} fits the sentence."
                        if option == answer
                        else f"Incorrect: {option} does not fit the sentence."
                    ),
                }
                for option in [answer, *distractors]
            ]
            index = len(questions)
            if sections:
                section_label, section_id = sections[index % len(sections)]
            else:
                section_label, section_id = fallback_section, ""
            objective_text, objective_id = (
                objectives[index % len(objectives)] if objectives else ("", "")
            )
            questions.append(
                QuestionSchema(
                    type="mcq",
                    prompt=prompt,
                    options=options,
                    answer=answer,
                    explanation=f"The passage says: {sentence}",
                    difficulty=2,
                    category="understanding",
                    objective=objective_text,
                    objective_id=objective_id,
                    section=section_label,
                    section_id=section_id,
                    grading="exact",
                )
            )
            if len(questions) >= count:
                break
        return QuizSchema(questions=questions)

    def _content_topics(
        self, text: str, messages: Sequence[Message] | None = None
    ) -> ContentTopicsSchema:
        """Deterministic whole-content topics (offline extraction).

        A batched prompt (LESSONS block) yields one topic per numbered
        lesson, echoing the lesson number in ``source``; the single-lesson
        prompt yields one topic with no ``source``.
        """
        lessons = _section(text, "LESSONS")
        if lessons:
            topics: list[ContentTopicSchema] = []
            parts = re.split(r"(?m)^(\d+)\.\s+", lessons)
            for index in range(1, len(parts), 2):
                number = int(parts[index])
                body = parts[index + 1] if index + 1 < len(parts) else ""
                one = self._topic_from_content(body)
                if one is not None:
                    one.source = number
                    topics.append(one)
            return ContentTopicsSchema(topics=topics)
        one = self._topic_from_content(_section(text, "CONTENT") or text)
        return ContentTopicsSchema(topics=[one] if one is not None else [])

    @staticmethod
    def _topic_from_content(content: str) -> ContentTopicSchema | None:
        """One topic (title, summary, claims) from plain lesson text."""
        sentences = _sentences(content)
        if not sentences:
            return None
        title = " ".join(sentences[0].split()[:8]) or "Topic"
        summary = " ".join(sentences[:2])[:400] or content[:200]
        # Major subtopics only: at most three per topic, matching the prompt contract.
        claims = sentences[2:5] or sentences[1:2]
        return ContentTopicSchema(
            title=title[:120],
            summary=summary,
            subtopics=[ContentSubtopicSchema(text=claim[:200]) for claim in claims],
            learning_objectives=[f"Explain {title[:80]} in your own words."],
            prerequisites=[],
        )

    def _merge(self, text: str) -> TopicMergeSchema:
        title = _value(text, "MERGED TOPIC") or "Topic"
        sources = _section(text, "SOURCES")
        subtopics: list[SubtopicSchema] = []
        for source_id, summary in re.findall(r"^\[([^\]]+)\]\s*(.+)$", sources, re.MULTILINE):
            for sentence in _sentences(summary)[:3]:
                subtopics.append(SubtopicSchema(text=sentence, covered_by=[source_id]))
        merged = " ".join(subtopic.text for subtopic in subtopics[:2])[:400]
        return TopicMergeSchema(
            title=title,
            summary=merged,
            subtopics=subtopics,
            learning_objectives=[f"Explain {title[:80]} in your own words."],
            prerequisites=[],
        )

    def _explain(self, text: str) -> ExplanationSchema:
        correct = _value(text, "CORRECT")
        user_answer = _value(text, "USER ANSWER")
        style = _value(text, "STYLE") or "simple"
        excerpt = _section(text, "EXCERPT")
        sentences = _sentences(excerpt)
        basis = sentences[0] if sentences else excerpt[:160]
        if style == "why_wrong" and user_answer and user_answer != "none":
            lead = f"Your answer was '{user_answer}', but the correct one is '{correct}'."
        elif style == "example":
            lead = f"For example: {basis}"
        else:
            lead = f"In simple terms: {basis}"
        return ExplanationSchema(text=lead)
