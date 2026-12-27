"""Versioned prompt builders.

Prompts are code: changing one bumps its version, which invalidates cached
output. The structured markers (TOPIC, EVIDENCE, SOURCES, ...) are also what the
test doubles parse, so keep them stable.
"""

from __future__ import annotations

from collections.abc import Sequence

from ..ports.llm import Message

PROMPT_VERSION = "2026-12-26"

_MERGE_SYSTEM = (
    "You merge course sources into one curriculum topic. Keep the title as a "
    "canonical syllabus-style topic name (a short noun phrase, not a lesson "
    "summary). Merge overlapping, duplicate, or synonymous subtopics into one, "
    "but KEEP every distinct major subtopic from every source: do not cap the "
    "total at 2-3 and do not drop a non-clashing major subtopic from one source "
    "just to shorten the list (if two sources each bring three distinct major "
    "subtopics, the merged topic has six). Use short theme-level phrases for "
    "the big ideas, dropping only trivial detail; never emit one subtopic per "
    "claim or sentence. Attribute each subtopic to every source that covers it "
    "and never invent facts. Output the requested JSON."
)
_NOTES_SYSTEM = (
    "You are an expert tutor writing deep, self-contained study notes for one "
    "course topic. Read the EVIDENCE (the source excerpts and the topic's major "
    "subtopics) carefully, then explain the topic the way an excellent textbook "
    "or lecture would: help the learner truly understand the material in your "
    "own words instead of repeating sentences from the transcript. Produce "
    "these fields:\n"
    "- summary: 2-3 sentences giving the big picture of what this topic is and "
    "why it matters.\n"
    "- sections: 2-4 substantial sections, one per major idea. Each has a clear "
    "heading and a multi-paragraph explanation covering what the concept means, "
    "how it works, how the parts connect, and important details or common "
    "mistakes. Be specific, in-depth, and coherent — never a list of one-line "
    "claims.\n"
    "- examples: 1-3 concrete worked examples that make the ideas click: code "
    "snippets for programming topics (with a short explanation of what happens) "
    "or a realistic scenario/analogy for other subjects. Examples must be "
    "accurate and illustrate the taught concepts.\n"
    "- key_points: 3-5 crisp, self-contained takeaways a learner could revise "
    "from (complete sentences, never fragments or semicolon chains).\n"
    "Base the notes on the evidence and go beyond it only to explain clearly "
    "and give standard examples; do not invent claims about what the sources "
    "said. Do not include citations, timestamps, source ids, or source "
    "references anywhere in the note text. Omit the diagram unless a flow "
    "genuinely helps. Output the requested JSON."
)
_DIAGRAM_REPAIR_SYSTEM = (
    "You repair one invalid Mermaid diagram for a course note. Return ONLY a "
    "corrected Mermaid diagram via the requested JSON fields (kind, mermaid, "
    "caption); never rewrite or return the note prose. The diagram must start "
    "with a known Mermaid type such as 'flowchart LR', keep brackets balanced, "
    "contain no Markdown code fences, and stay small (at most 15 nodes and 60 "
    "lines). Output the requested JSON."
)
_QUIZ_SYSTEM = (
    "You write varied quiz questions grounded in the evidence. Every answer "
    "must be supported by the evidence. Make the bank diverse: mostly "
    "multiple-choice (4 options), with some true/false and occasional "
    "short-answer questions where the material fits; vary difficulty 1-3 and "
    "question angles instead of asking several near-identical questions. For "
    "mcq and truefalse, answer must be the exact text of the correct option "
    "(true/false options are exactly 'True' and 'False'); for short, leave "
    "options empty and give a concise answer. Do not include citations, "
    "timestamps, source ids, or source references. Every question MUST include "
    "type ('mcq' | 'truefalse' | 'short'), prompt, options, answer, and "
    "explanation. Output the requested JSON."
)
_TOPIC_QUALITY = (
    "Name each topic the way a textbook chapter or course syllabus in the subject "
    "would: a short canonical noun phrase (2-5 words) built from standard subject "
    "terminology (for example 'Classes and Objects', 'Constructors', 'Java Modules "
    "(JPMS)', 'Dependency Injection in Spring'). Never use sentence or question "
    "titles, lesson/video numbers, 'Using ...', 'When ...', or 'Introduction to ...' "
    "phrasing, and never name a topic after a single incidental tip or example. "
    "Each topic gets 2-3 MAJOR subtopics PER LESSON it draws from (never more than "
    "3 per lesson): the big ideas or skills that organize the topic in that lesson, "
    "written as short noun phrases (2-8 words) — not every fact, sentence, or tip "
    "from the content. When one topic spans several lessons, keep the distinct "
    "major subtopics from every lesson (for example 3 from lesson 1 and 3 from "
    "lesson 10 give 6 subtopics); merge only duplicates, never drop a non-clashing "
    "subtopic to satisfy a global count. A summary is 1-2 plain sentences saying "
    "what the learner will understand; no lesson numbers or meta commentary."
)
_CONTENT_TOPIC_SYSTEM = (
    "You are a curriculum designer turning one lesson's full content into study "
    "topics for a course. You are given plain prose with no timestamps, ids, or "
    "markers. Decide topics ONLY from what is actually taught: ignore small talk, "
    "intros, and admin chatter, and never invent facts. "
    + _TOPIC_QUALITY
    + " Identify the 1-3 main topics of this lesson. Each subtopic is a major "
    "subtopic phrase (no timestamps, source ids, or locators). If REFERENCE notes "
    "are provided, use them only to choose accurate canonical names — never add "
    "material from them that the content does not teach. Output the requested JSON."
)
_BATCH_CONTENT_SYSTEM = (
    "You are a curriculum designer organizing several numbered lessons into study "
    "topics for a course. You are given the lessons' full contents (1., 2., 3., ...) "
    "as plain prose with no timestamps, ids, titles, or markers. Read ALL lessons "
    "first, then identify the major curriculum topics taught across the whole batch "
    "— typically 2-6 topics, one when everything serves a single subject, never one "
    "topic per lesson mechanically. Group related material from different lessons "
    "under ONE canonical topic (for example lessons on bean wiring, @Autowired, and "
    "@Qualifier belong together under 'Dependency Injection in Spring'); keep "
    "genuinely different subjects apart. Never create a topic for a single "
    "incidental tip or interview question. "
    + _TOPIC_QUALITY
    + " Every subtopic echoes the lesson number that teaches it in `source` (the "
    "1-based number of its lesson line); if a subtopic draws on several lessons, "
    "give the main one. Decide topics only from what is actually taught; titles, "
    "file names, and chapter names are not evidence. If REFERENCE notes are "
    "provided, use them only to choose accurate canonical names — never add "
    "material they mention that the lessons do not teach. Output the requested JSON."
)
_TOPIC_MATCH_SYSTEM = (
    "You match new lesson topics to existing course topics by subject. "
    "Judge by the CONTENT excerpts when present, not titles alone — series "
    "parts like 'Part 1' and 'Part 2' differ in content. Pair only topics "
    "about the same subject; leave others unmatched. Output the requested JSON."
)


def merge_batch_messages(
    blocks: Sequence[tuple[str, str, Sequence[tuple[str, str]]]],
) -> list[Message]:
    """Prompt to merge several topics in one call.

    Args:
        blocks: ``(key, title, [(source_id, summary), ...])`` per topic; the
            key is a short alias (``T1``) echoed back in the response.

    Returns:
        System+user messages for the batched merge stage.
    """
    rendered = []
    for key, title, sources in blocks:
        source_lines = "\n".join(f"[{source_id}] {summary}" for source_id, summary in sources)
        rendered.append(f"TOPIC {key}: {title}\nSOURCES:\n{source_lines}")
    return [
        Message("system", _MERGE_SYSTEM),
        Message(
            "user",
            'Return JSON {"topics": [{"key": "T1", "title": "...", '
            '"summary": "...", "subtopics": [{"text": "...", '
            '"covered_by": ["<source_id>"]}]}]} with one object per TOPIC '
            "label, echoing the label (T1, T2, ...) verbatim in key and always "
            "including summary and subtopics with text/covered_by.\n\n" + "\n\n".join(rendered),
        ),
    ]


def merge_messages(title: str, sources: Sequence[tuple[str, str]]) -> list[Message]:
    """Prompt for merging one topic across its linked sources.

    Args:
        title: Working title of the merged topic.
        sources: ``(source_id, summary)`` pairs, one per linked source topic.

    Returns:
        System+user messages for the merge stage.
    """
    blocks = "\n".join(f"[{source_id}] {summary}" for source_id, summary in sources)
    return [
        Message("system", _MERGE_SYSTEM),
        Message(
            "user",
            f"MERGED TOPIC: {title}\nSOURCES:\n{blocks}\n\n"
            'Return JSON {"title": "...", "summary": "...", '
            '"subtopics": [{"text": "...", "covered_by": ["<source_id>"]}]}; '
            "always include summary and subtopics with text/covered_by.",
        ),
    ]


def _context_block(subject: str, reference: str) -> str:
    """Subject + optional web-reference lines placed before content blocks.

    Kept before ``CONTENT:``/``LESSONS:`` because test doubles and parsers read
    the block after those markers as pure lesson text.
    """
    lines: list[str] = []
    if subject.strip():
        lines.append(f"SUBJECT: {subject.strip()}")
    if reference.strip():
        lines.append(
            "REFERENCE (web lookup; use only to choose standard topic names, "
            "never as source content):"
        )
        lines.extend(f"- {line.strip()}" for line in reference.splitlines() if line.strip())
    return "\n".join(lines) + ("\n\n" if lines else "")


def _research_instruction(allow_research: bool) -> str:
    """Trailing instruction telling the model when to ask for a web lookup."""
    if allow_research:
        return (
            " If you meet a concept, tool, or term you cannot confidently identify "
            "or name with standard curriculum terminology from your own knowledge, "
            "list up to 3 short lookup queries in research_terms instead of "
            "guessing; the app will fetch reference notes and ask you to finalize. "
            "Leave research_terms empty when you are confident."
        )
    return " research_terms must be an empty list; finalize the topics now."


def content_topics_messages(
    content: str,
    *,
    subject: str = "",
    reference: str = "",
    allow_research: bool = True,
) -> list[Message]:
    """Prompt for the major curriculum topics of ONE lesson's whole content.

    Args:
        content: Full transcript or book text, plain prose with no
            timestamps, ids, or markers.
        subject: Course subject (course title), used only for canonical naming.
        reference: Optional web-reference notes for canonical naming.
        allow_research: When True the model may list ``research_terms`` it
            wants looked up before finalizing.

    Returns:
        System+user messages for the topic-extraction stage; the model
        answers with topics plus major subtopics (no locators — the app
        grounds each subtopic back to a source timestamp/page).
    """
    return [
        Message("system", _CONTENT_TOPIC_SYSTEM),
        Message(
            "user",
            "Identify the 1-3 main curriculum topics taught in this content, "
            "each with 2-3 major subtopics for this lesson."
            + _research_instruction(allow_research)
            + "\n\n"
            + _context_block(subject, reference)
            + f"CONTENT:\n{content}",
        ),
    ]


def batch_content_topics_messages(
    numbered: Sequence[str],
    *,
    subject: str = "",
    reference: str = "",
    allow_research: bool = True,
) -> list[Message]:
    """Prompt for one whole batch of lessons in ONE call.

    Args:
        numbered: One full lesson text per item; the builder numbers them
            (``1. ...``, ``2. ...``) and the model echoes the lesson number
            on each subtopic's ``source`` field.
        subject: Course subject (course title), used only for canonical naming.
        reference: Optional web-reference notes for canonical naming.
        allow_research: When True the model may list ``research_terms`` it
            wants looked up before finalizing.

    Returns:
        System+user messages for the batched topic-extraction stage.
    """
    block = "\n\n".join(f"{index}. {text}" for index, text in enumerate(numbered, start=1))
    return [
        Message("system", _BATCH_CONTENT_SYSTEM),
        Message(
            "user",
            "Read all numbered lessons, then identify the major curriculum "
            "topics taught across the batch. Give each topic 2-3 major subtopics "
            "per lesson it draws from; if a topic spans lessons, keep every "
            "distinct major subtopic from each lesson (no global cap; only merge "
            "duplicates). Each subtopic echoes the lesson number it came from in "
            "source."
            + _research_instruction(allow_research)
            + "\n\n"
            + _context_block(subject, reference)
            + f"LESSONS:\n{block}",
        ),
    ]


def topic_match_messages(
    existing: Sequence[tuple[str, str, str]],
    new_topics: Sequence[tuple[str, str, str]],
    excerpts: dict[str, str] | None = None,
) -> list[Message]:
    """Prompt asking which new topics belong to which existing course topics.

    Args:
        existing: ``(course_topic_id, title, summary)`` triples already built.
        new_topics: ``(source_topic_id, title, summary)`` triples awaiting
            merge (typically the newest batch).
        excerpts: Optional transcript text per topic id (source topics for
            the new batch, course topics for the existing side), so the
            model decides by content rather than by title similarity.

    Returns:
        System+user messages for the topic-matching stage. The model
        answers with structured matches; anything unmatched is created new.
    """

    def line(topic_id: str, title: str, summary: str) -> str:
        text = f"[{topic_id}] {title}: {summary}"
        excerpt = (excerpts or {}).get(topic_id, "")
        if excerpt:
            text += f"\nCONTENT: {excerpt[:800]}"
        return text

    existing_lines = "\n".join(line(tid, t, s) for tid, t, s in existing)
    new_lines = "\n".join(line(tid, t, s) for tid, t, s in new_topics)
    return [
        Message("system", _TOPIC_MATCH_SYSTEM),
        Message(
            "user",
            f"EXISTING TOPICS:\n{existing_lines}\nNEW TOPICS:\n{new_lines}",
        ),
    ]


def notes_batch_messages(
    blocks: Sequence[tuple[str, str, str, str]],
) -> list[Message]:
    """Prompt for notes on a bounded chunk of topics in one call.

    Args:
        blocks: ``(topic_id, title, evidence, existing_note)`` per topic;
            ``existing_note`` is empty for first-time topics.

    Returns:
        System+user messages for the batched notes stage. Output items are
        keyed by topic id so one truncated item cannot sink the chunk.
    """
    rendered = []
    for topic_id, title, evidence, existing_note in blocks:
        block = f"TOPIC {topic_id}: {title}\nEVIDENCE:\n{evidence}"
        if existing_note:
            block += (
                "\nEXISTING NOTE:\n"
                f"{existing_note}\n"
                "Update and extend the existing note with the new evidence; keep "
                "still-valid points and drop anything the evidence contradicts."
            )
        rendered.append(block)
    return [
        Message("system", _NOTES_SYSTEM),
        Message(
            "user",
            "Return exactly one note per TOPIC label, echoing the label "
            "(T1, T2, ...) verbatim in topic_id.\n\n" + "\n\n".join(rendered),
        ),
    ]


def quiz_batch_messages(
    blocks: Sequence[tuple[str, str, str, str]],
    count: int,
) -> list[Message]:
    """Prompt for questions on a bounded chunk of topics in one call.

    Args:
        blocks: ``(topic_id, title, evidence, existing_questions)`` per topic;
            ``existing_questions`` is pre-rendered text (possibly empty).
        count: Questions requested per topic.

    Returns:
        System+user messages for the batched quiz stage. No citations or
        source references are requested.
    """
    rendered = []
    for topic_id, title, evidence, existing_questions in blocks:
        block = f"TOPIC {topic_id}: {title}\nCOUNT: {count}\nEVIDENCE:\n{evidence}"
        if existing_questions:
            block += (
                "\nEXISTING QUESTIONS:\n"
                f"{existing_questions}\n"
                "Keep still-valid questions, extend coverage with the new "
                "evidence, vary type/difficulty, and do not duplicate existing "
                "questions."
            )
        rendered.append(block)
    return [
        Message("system", _QUIZ_SYSTEM),
        Message(
            "user",
            "Return one entry per TOPIC label, echoing the label (T1, T2, ...) "
            "verbatim in topic_id. Vary question types and difficulty across "
            "the set; every question must include type, prompt, options, "
            "answer, and explanation.\n\n" + "\n\n".join(rendered),
        ),
    ]


def notes_messages(
    title: str,
    evidence: str,
    gaps: dict[str, list[str]] | None = None,
    existing_note: str = "",
    instruction: str = "",
) -> list[Message]:
    """Prompt for notes on one merged topic (no references/timestamps asked).

    Args:
        title: Merged topic title.
        evidence: Source excerpts + major subtopics text to ground the notes in.
        gaps: Unused legacy parameter (gaps stay internal for gap-fill quiz).
        existing_note: Previously generated note text to extend/revise when
            new evidence arrives (empty for first-time topics).
        instruction: Optional learner rewrite request controlling readability
            and presentation while keeping the note grounded in evidence.

    Returns:
        System+user messages for the notes stage.
    """
    clean_instruction = instruction.strip()
    user = f"TOPIC: {title}\nEVIDENCE:\n{evidence}"
    if clean_instruction:
        user += (
            "\nREWRITE INSTRUCTION:\n"
            f"{clean_instruction}\n"
            "Rewrite the note according to this instruction while staying "
            "grounded in the EVIDENCE; keep the full deep-note fields "
            "(summary, sections, examples, key_points)."
        )
    if existing_note:
        if clean_instruction:
            user += (
                "\nEXISTING NOTE (reference):\n"
                f"{existing_note}\n"
                "Use the existing note only as context; follow the REWRITE "
                "INSTRUCTION and keep facts supported by the evidence."
            )
        else:
            user += (
                "\nEXISTING NOTE:\n"
                f"{existing_note}\n"
                "Update and extend the existing note with the new evidence; keep "
                "still-valid points and drop anything the evidence contradicts."
            )
    return [
        Message("system", _NOTES_SYSTEM),
        Message("user", user),
    ]


def diagram_repair_messages(topic_title: str, mermaid: str, error: str) -> list[Message]:
    """Prompt to repair one invalid Mermaid diagram without touching note prose.

    Args:
        topic_title: Title of the topic the diagram illustrates.
        mermaid: The invalid Mermaid source previously produced by the model.
        error: Human-readable validation error to feed back to the model.

    Returns:
        System+user messages for a focused ``DiagramSchema`` repair call; the
        model returns only the corrected diagram, never the full note.
    """
    return [
        Message("system", _DIAGRAM_REPAIR_SYSTEM),
        Message(
            "user",
            f"TOPIC: {topic_title}\n"
            f"PREVIOUS DIAGRAM:\n{mermaid}\n"
            f"VALIDATION ERROR: {error}\n\n"
            "Return ONLY the corrected diagram as JSON with kind, mermaid, and "
            "caption. Do not return or rewrite the notes.",
        ),
    ]


def quiz_messages(
    title: str,
    evidence: str,
    count: int,
    existing_questions: str = "",
) -> list[Message]:
    """Prompt for ``count`` varied questions on one merged topic.

    Args:
        title: Merged topic title (or an extension/gap-fill heading).
        evidence: Evidence text the questions must be answerable from.
        count: Number of questions requested.
        existing_questions: Previously generated questions (one per line)
            to keep/extend when new evidence arrives; empty for new topics.

    Returns:
        System+user messages for the quiz stage. No citations are requested.
    """
    user = f"TOPIC: {title}\nCOUNT: {count}\nEVIDENCE:\n{evidence}"
    if existing_questions:
        user += (
            "\nEXISTING QUESTIONS:\n"
            f"{existing_questions}\n"
            "Keep still-valid questions, extend coverage with the new "
            "evidence, vary type/difficulty, and do not duplicate existing "
            "questions."
        )
    return [
        Message("system", _QUIZ_SYSTEM),
        Message("user", user),
    ]


def explain_messages(
    question: str,
    correct: str,
    user_answer: str | None,
    style: str,
    excerpt: str,
    options: Sequence[str] = (),
    explanation: str = "",
) -> list[Message]:
    """Prompt for a short, style-specific explanation of one answer.

    Includes the question's options and its static explanation when given, so
    a ``why_wrong`` explanation can say why each distractor is wrong.

    Args:
        question: The quiz prompt.
        correct: The correct answer text.
        user_answer: What the user chose, or None if unanswered.
        style: Explanation style name (validated by the caller).
        excerpt: Source excerpt (or static explanation) to ground facts in.
        options: The question's options, when available.
        explanation: The question's static explanation, when available.

    Returns:
        System+user messages for the explain stage.
    """
    lines = [
        f"QUESTION: {question}",
        f"CORRECT: {correct}",
        f"USER ANSWER: {user_answer or 'none'}",
        f"STYLE: {style}",
    ]
    if options:
        lines.append(f"OPTIONS:\n{chr(10).join(f'- {option}' for option in options)}")
    if explanation:
        lines.append(f"EXPLANATION:\n{explanation}")
    lines.append(f"EXCERPT: {excerpt}")
    return [
        Message(
            "system",
            "You explain a quiz answer in the requested style. Be brief, concrete, "
            "and use only the excerpt for facts.",
        ),
        Message("user", "\n".join(lines)),
    ]


def outline_messages(topics: Sequence[tuple[str, str]]) -> list[Message]:
    """Prompt for ordering merged topics into a study outline.

    The model must return every topic id exactly once; the caller validates
    the permutation and falls back to deterministic order when it does not.

    Args:
        topics: ``(topic_id, title)`` pairs to order.

    Returns:
        System+user messages for the outline stage.
    """
    listing = "\n".join(f"- {topic_id}: {title}" for topic_id, title in topics)
    return [
        Message(
            "system",
            "You order course topics into a logical study sequence, prerequisites "
            "first. Return every topic id exactly once and invent no new ids.",
        ),
        Message("user", f"TOPICS:\n{listing}"),
    ]


def same_topic_messages(
    title_a: str,
    summary_a: str,
    title_b: str,
    summary_b: str,
) -> list[Message]:
    """Prompt for adjudicating a borderline topic pair.

    Args:
        title_a: First topic's title.
        summary_a: First topic's summary.
        title_b: Second topic's title.
        summary_b: Second topic's summary.

    Returns:
        System+user messages for the same-topic judge.
    """
    return [
        Message(
            "system",
            "Decide whether two course topics describe the same concept. Answer "
            "only with the requested JSON; prefer false when unsure.",
        ),
        Message(
            "user",
            f"TOPIC A: {title_a}\nSUMMARY A: {summary_a}\n"
            f"TOPIC B: {title_b}\nSUMMARY B: {summary_b}",
        ),
    ]


def ask_course_messages(question: str, chunks: Sequence[dict[str, str]]) -> list[Message]:
    """Prompt for grounded "Ask this course" answers over retrieved segments.

    Args:
        question: Learner question.
        chunks: Retrieved segment dictionaries with keys ``source_id``,
            ``segment_id``, ``title``, ``locator``, ``text``.

    Returns:
        System+user messages for the ask task.
    """
    lines = [f"QUESTION: {question}", "", "COURSE SEGMENTS:"]
    for index, chunk in enumerate(chunks, start=1):
        lines.append(
            f"[{index}] SEGMENT_ID: {chunk.get('segment_id', '')} | "
            f"SOURCE_ID: {chunk.get('source_id', '')} | "
            f"TITLE: {chunk.get('title', '')} | LOCATOR: {chunk.get('locator', '')}"
        )
        lines.append(str(chunk.get("text", ""))[:1600])
        lines.append("")
    return [
        Message(
            "system",
            "You answer study questions using ONLY the supplied course segments. "
            "Never use outside facts or invent citations. If the segments do not "
            "answer the question, say so briefly. Return JSON with answer and "
            "citations: each citation must copy a supplied source_id (and "
            "segment_id/ts/page when applicable).",
        ),
        Message("user", "\n".join(lines).strip()),
    ]
