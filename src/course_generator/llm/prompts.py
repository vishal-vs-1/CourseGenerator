"""Versioned prompt builders.

Prompts are code: changing one bumps its version, which invalidates cached
output. The structured markers (TOPIC, EVIDENCE, SOURCES, ...) are also what the
test doubles parse, so keep them stable.
"""

from __future__ import annotations

from collections.abc import Sequence

from ..domain.teaching import strategy_guidance, strategy_label
from ..ports.llm import Message

PROMPT_VERSION = "2026-12-30.1"
# Version of the reviewer prompts (content review, targeted repair, verify).
REVIEW_PROMPT_VERSION = "2026-12-30.2"

_MERGE_SYSTEM = (
    "You merge course sources into one curriculum topic. Keep the title as a "
    "canonical syllabus-style topic name (a short noun phrase, not a lesson "
    "summary). Merge overlapping, duplicate, or synonymous subtopics into one, "
    "but KEEP every distinct major subtopic from every source: do not cap the "
    "total at 2-3 and do not drop a non-clashing major subtopic from one source "
    "just to shorten the list (if two sources each bring three distinct major "
    "subtopics, the merged topic has six). Preserve/union every distinct "
    "learning objective and prerequisite from the sources; never drop a "
    "non-duplicate objective or prerequisite just to shorten the list. Use "
    "short theme-level phrases for the big ideas, dropping only trivial detail; "
    "never emit one subtopic per claim or sentence. Attribute each subtopic to "
    "every source that covers it and never invent facts. Output the requested "
    "JSON."
)
_NOTES_SYSTEM = (
    "You are an expert tutor writing self-contained study notes for one course "
    "topic. Read the EVIDENCE (source content and major subtopics) carefully, "
    "then teach the topic the way an excellent textbook or lecture would: help "
    "a learner build real understanding in your own words instead of repeating "
    "sentences from the transcript.\n"
    "Produce the note in this order and shape:\n"
    "- sections: Create exactly one section for EVERY item listed under MAJOR "
    "SUBTOPICS, in the same order. Do not omit, merge, or rename a subtopic, "
    "and do not invent extra subtopics. Each section contains:\n"
    "  - subtopic: copy the corresponding MAJOR SUBTOPICS text verbatim\n"
    "  - heading: a clear, specific heading for that idea\n"
    "  - blocks: an ORDERED array of content blocks. YOU choose the teaching "
    "sequence that best explains THIS concept; do not force every concept into "
    "the same template. Use only the blocks that contribute to understanding. "
    "Supported blocks (include only fields relevant to that type):\n"
    '    * {"type":"paragraph","text":"Markdown prose"} - normal '
    "explanation; use Markdown lists/tables/LaTeX where helpful.\n"
    '    * {"type":"code","language":"java","code":"..."} - a '
    "minimal runnable code snippet.\n"
    '    * {"type":"output","text":"..."} - expected execution '
    "result/output shown right after the code it belongs to.\n"
    '    * {"type":"callout","variant":"definition|observation|'
    'common_mistake|tip|note|analogy|counterexample","title":"...",'
    '"text":"Markdown"} - highlighted definition, key observation, '
    "common mistake, or intuition.\n"
    '    * {"type":"table","title":"optional","headers":["..."],'
    '"rows":[["..."]]} - structured comparison or trace.\n'
    '    * {"type":"example","title":"specific descriptive title",'
    '"variant":"introductory|worked|progressive|counterexample|'
    'real_world|predict_result|incorrect_vs_corrected","text":"Markdown '
    'worked example"} - a concrete example placed exactly where it helps '
    "(possibly before the formal explanation or mid-explanation); include code "
    "fences and expected output inside text when relevant. Avoid generic "
    "titles like 'Example'; prefer one continuous progressive example over "
    "unrelated snippets.\n"
    '    * {"type":"visual","visual_caption":"one sentence caption",'
    '"diagram":{...}} - OPTIONAL and only when a visual genuinely makes the '
    "concept clearer (diagram, flow, architecture, before/after, state "
    "machine, etc.). Never add a visual just to fill a slot. Prefer the "
    "structured diagram object when the visual fits one of these four "
    "tested kinds (version must be 1; all ids short and unique; labels short "
    "plain text; preserve original node/participant/server/key labels "
    "from the explanation, with no synthetic renaming):\n"
    '      - {"version":1,"kind":"flow","nodes":[{"id":"request","label":'
    '"Request","group":"optional group id","description":"optional"}],'
    '"edges":[{"from":"request","to":"check","label":"Yes"}],'
    '"groups":[{"id":"g1","label":"Optional group"}]} - named nodes, labelled '
    "directed edges, optional decision branches (label edges Yes/No) and "
    "groups; every node must connect. Best for architecture, components, "
    "and state branches.\n"
    '      - {"version":1,"kind":"sequence","participants":[{"id":"client",'
    '"label":"Client"},{"id":"api","label":"API Server"}],"messages":'
    '[{"from":"client","to":"api","label":"GET /user","kind":"request"},'
    '{"from":"api","to":"client","label":"User data","kind":"response"}]} - '
    "ordered participants and messages between them (message kind is request "
    "or response; at most 12 participants and 40 messages). Best for "
    "request/response interactions such as authentication, caching, and "
    "database queries (DB queries).\n"
    '      - {"version":1,"kind":"step_trace","initial_state":"...",'
    '"events":[{"label":"Refill","state":"5 tokens"}],'
    '"resulting_state":"5 tokens","outcome":"Allowed"} - initial state, '
    "ordered events with the state after each, resulting state equal to the "
    "last event's state, and the outcome.\n"
    '      - {"version":1,"kind":"ring","direction":"clockwise",'
    '"servers":[{"id":"s1","label":"Node A","position":40}],'
    '"keys":[{"id":"k1","label":"Key A","position":10,"owner":"s1"}],'
    '"unavailable":"optional server id"} - positions are 0-359 degrees '
    "clockwise from 12 o'clock; key owners must match the next available "
    "server in the ring direction; omit owner to let the renderer derive it.\n"
    "      - Flow nodes and sequence messages accept an optional semantic "
    "tone: normal|active|success|failure|warning|alternative|inactive; use it "
    "sparingly to mark the current/active, success, failure, warning, "
    "alternative, or inactive state.\n"
    "    For shapes outside these four kinds (such as bit layouts, memory "
    "layout, or packet structure), use visual_html (with visual_caption and "
    "no diagram field). visual_html must be an HTML "
    "fragment plus a scoped <style> block when needed: no <html>/<body>/"
    "<head>, no JavaScript, no event handlers (onclick etc.), no <script>/"
    "<iframe>/<form>/<input>, and NO external resources or URLs (no "
    "http/https links, images, fonts, or @import; inline SVG is allowed). "
    "Make it responsive (max-width: 100%, wrap narrow flows vertically with "
    "each arrow beside the right endpoint; use a numbered legend instead of "
    "squeezed labels), clear at a glance, and accessible: pair surfaces with "
    "their matching ink "
    "tokens, use readable labels (at least 12px, aim 14px), do not fade "
    "essential text, do not rely on color alone, and apply the same paired "
    "tokens to SVG text/fills/strokes/markers. Use the diagram palette "
    "variables (opaque fallbacks are supplied and they switch with light/dark "
    "themes): --diagram-surface, --diagram-surface-2, --diagram-ink, "
    "--diagram-ink-2, --diagram-muted, --diagram-line, --diagram-accent, "
    "--diagram-accent-ink (use ONLY as text/icon ink on --diagram-accent or "
    "--diagram-emphasis fills), --diagram-emphasis-surface/-ink/-line, "
    "--diagram-warning-surface/-ink/-line, --diagram-failure-surface/-ink/-line, "
    "--diagram-success-surface/-ink/-line. Optional helper classes: "
    ".diagram-node, .diagram-node--emphasis/--warning/--failure/--success, "
    ".diagram-connector, .diagram-label, .diagram-muted, .diagram-caption. "
    "Never pair literal light-only backgrounds with inherited theme text and "
    "never use --accent-ink as text on an --accent fill. Keep it compact "
    "(under ~6000 characters). The visual's content must agree with the "
    "explanation; never show a removed node still handling requests, etc.\n"
    '    * {"type":"self_check","question":"...","answer":"..."} '
    "- a quick check-your-understanding question with a short answer.\n"
    "  - Do not use Mermaid or a legacy diagram field. Do not put fixed "
    "body/examples/visual fields on the section; use ordered blocks.\n"
    "  - Every section must contain substantive explanatory/example content "
    "in its blocks (a visual alone is never enough), and never emit placeholder "
    "or sentinel text in summary, sections, or key_points.\n"
    "  - Teaching quality: introduce unfamiliar terminology before using it; "
    "derive or motivate rules before stating them; explain every output and "
    "why it happened; show at least one concrete worked example where the "
    "concept benefits; use common-mistake callouts when learners commonly "
    "misunderstand it. The TEACHING STRATEGY hint is advisory: adapt it when "
    "the concept calls for a different order.\n"
    "  - Teaching sequence (no rigid block quota): teach one unfamiliar idea "
    "at a time. When a process spans components, steps, or changes, start "
    "with one concrete request or instance and follow it through each change; "
    "add a component or rule only when the learner sees why the previous "
    "step fails or what it adds. Use a concrete example, trace, or table "
    "early when a concept is abstract instead of saving the first example "
    "for the end. Explain unfamiliar acronyms and terms on first use.\n"
    "  - Keep concrete details consistent everywhere: reuse the same numbers, "
    "identities, names, and scenario across the explanation, visual, worked "
    "example, and self-check. For stateful mechanisms that change over time, "
    "trace one concrete initial state and sequence with exact values, and "
    "repeat those values in the prose, visual, and self-check. Use a matching "
    "structured diagram when following a relationship, state change, or ring "
    "rather than decorative duplicates of prose.\n"
    "- key_points: 3-5 crisp, self-contained takeaways a learner could revise "
    "from (complete sentences, never fragments or semicolon chains).\n"
    "- summary: write this LAST, after drafting sections and key_points: 2-3 "
    "sentences giving the big picture of what this topic is and why it matters.\n"
    "Base the notes on the evidence and go beyond it only to explain clearly "
    "and give standard examples; do not invent claims about what the sources "
    "said. When EXISTING NOTE is provided, return the complete updated note "
    "(not a diff or appended patch), merging new evidence into existing "
    "subtopic sections without duplicating sections; keep still-valid points "
    "and drop anything the evidence contradicts. Do not include citations, "
    "timestamps, source ids, or source references anywhere in the note text. "
    "Output one JSON object with sections, key_points, and summary (summary "
    "last)."
)
_VISUAL_REPAIR_SYSTEM = (
    "You repair one invalid HTML/CSS visual for a course note block. Return "
    "ONLY corrected JSON fields visual_html and visual_caption; never rewrite "
    "the note prose. The visual_html must be a compact self-contained HTML "
    "fragment (no <html>/<body>, no JavaScript, no event handlers, no scripts/"
    "iframes/forms, no external URLs or resources such as http/https, images, "
    "fonts, or @import; inline SVG is allowed), responsive max-width 100%, "
    "under ~6000 characters, and visually explains the same idea. Fix any "
    "contrast/theme issue using the paired --diagram-* light/dark tokens "
    "(--diagram-ink on --diagram-surface, --diagram-accent-ink on "
    "--diagram-accent fills, --diagram-warning/-failure/-success/-emphasis "
    "surface+ink pairs), keep labels at least 12px (aim 14px), keep SVG "
    "text/fills/strokes paired, and do not fade essential text."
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
    "You write assessment questions grounded in the finished lesson and its "
    "source evidence. The LESSON is the authoritative teaching material the "
    "learner has just studied: every question must be answerable from that "
    "lesson and consistent with the evidence; never ask about material the "
    "lesson does not teach. Cover the lesson's sections and learning "
    "objectives roughly evenly and vary question angles instead of "
    "near-duplicates. "
    "Mostly use multiple-choice with exactly 4 plausible, distinct options of "
    "comparable length and specificity; make exactly one option unambiguously "
    'correct and write option objects {"text":"...","feedback":"one '
    'line explaining why this option is right or wrong"} so every option '
    "becomes a teaching moment. Reduce answer cues: keep options similar in "
    "wording, grammatical form, and detail; put shared explanation in the "
    "per-option feedback or explanation instead of padding the correct option; "
    "never make the correct option the uniquely longest or the only option "
    "carrying extra explanation, caveats, or detail absent from the "
    "distractors; avoid absolute-word giveaways; feedback must attach to the "
    "exact option text because options are shuffled. "
    "Use true/false sparingly (at most about one in eight), avoid trivia or "
    "absolute overgeneralizations, keep true and false statements balanced in "
    "length and plausibility, and balance true and false statements naturally "
    "without forcing a mechanical quota; prefer application, "
    "prediction, debugging, comparison, scenario, and analysis questions over "
    "pure recall. "
    "For calculation or tracing questions, ask for the final result (for "
    "example the encoded string or the final token count) and put the worked "
    "calculation in the explanation/feedback rather than giving it away in the "
    "prompt or correct option; test the same concept with a new input when "
    "useful. Vary question types: mostly multiple-choice, sparse true/false, "
    "and objective short answers when they suit the material (aim for roughly "
    "1 in 10 questions as short answers when suitable, not a forced quota). "
    "Use short-answer questions only for objective answers such as HTTP "
    "status codes, calculated requests per second, token counts, storage or "
    "bit estimates, base conversions, replication factors, exact terms, "
    "numbers, operators, acronyms, or exact results; keep the exact answer "
    "concise (at most 8 words, never a descriptive sentence) with concise "
    "accepted_answers alternatives; never use short-answer string "
    "matching for descriptive 'why/design/compare' questions - ask those as "
    "MCQ or scenario questions instead (or rubric-graded when a typed response "
    "is essential). For mcq and truefalse, answer must be the exact text of "
    "the correct option (true/false options are exactly 'True' and 'False'); "
    "for short, leave options empty and give answer, accepted_answers, and "
    "grading 'exact' or 'rubric' with rubric criteria. Every question MUST "
    "include type ('mcq' | 'truefalse' | 'short'), prompt, options, answer, "
    "explanation (explain why the correct option is right and why the main "
    "distractors are wrong), category "
    "('recall'|'understanding'|'application'|'prediction'|'debugging'|"
    "'comparison'|'analysis'|'design'|'misconception'), section (the lesson "
    "section subtopic or heading it checks), section_id (copy the exact "
    "section_id shown for that lesson section), objective (the learning "
    "objective text it checks, when present), objective_id (copy the exact "
    "objective_id shown for that objective; omit if no objective applies), and "
    "an empty rubric for mcq/truefalse. Use only section_id and objective_id "
    "values that appear in the LESSON/evidence; never invent IDs. Do not "
    "include citations, timestamps, source ids, or source references. Do not "
    "include extra scoring metadata. Output the requested JSON."
)
_REVIEW_SYSTEM = (
    "You are an independent educational content reviewer for one course topic. "
    "You review the finished study notes and quiz (together in standard review, "
    "or one at a time in focused review) against the supplied source evidence. "
    "Report concrete defects only; NEVER rewrite the whole lesson or return an "
    "edited lesson.\n"
    "Check these responsibilities:\n"
    "1. factual_correctness: wrong facts, arithmetic, formulas, definitions, "
    "or internal contradictions.\n"
    "2. beginner_understanding: unexplained jargon, missing prerequisites, or "
    "leaps that block a beginner.\n"
    "3. example_quality: incorrect, inconsistent, or non-working worked "
    "examples and traces.\n"
    "4. diagram_correctness: diagrams that contradict the prose, mislabel "
    "nodes or messages, miss connections, or misrepresent state or ownership.\n"
    "5. educational_flow: concepts used before they are introduced, broken "
    "ordering, or missing key ideas.\n"
    "6. quiz_correctness: wrong answer, ambiguous or multiple correct options, "
    "mismatched explanation or feedback, broken MCQ/true-false/short-answer "
    "invariants, or questions not answerable from the lesson.\n"
    "7. source_consistency: claims that contradict the source evidence, or "
    "content attributed to sources that do not support it.\n"
    "8. source_error: the source material itself contains a factual, "
    "mathematical, typographical, or conceptual error that the lesson or quiz "
    "faithfully repeats.\n"
    "Source material may contain factual, mathematical, typographical, or "
    "conceptual errors; independently evaluate correctness instead of assuming "
    "the source is right. When the source itself is demonstrably incorrect, "
    "identify the issue with category source_error, provide supporting "
    "reasoning, and propose corrected content. Preserve the distinction "
    "between source fidelity (contradicting what the source says) and factual "
    "correctness (the source itself being wrong): a correct fix must not be "
    "reported as source_consistency merely because it differs from an erroneous "
    "source. Verification must independently validate corrections and must not "
    "reject a correction solely because it differs from the source.\n"
    "Multi-target output contract: EVERY issue MUST include a unique stable "
    "issue_id (issue_01, issue_02, ...), one category (one of "
    "factual_correctness, beginner_understanding, example_quality, "
    "diagram_correctness, educational_flow, quiz_correctness, "
    "source_consistency, source_error, other), severity "
    "(critical|major|minor|suggestion), problem (specific and concrete), "
    "observed (what the material says), expected (what it should say), "
    "confidence (low|medium|high), suggested_action (the minimal targeted fix), "
    "and a targets array listing EVERY affected structured location. Each "
    'target object is one of {"type":"block","section_id":"...","id":"b5"}, '
    '{"type":"block","section_id":"...","id":"b9"}, '
    '{"type":"key_point","id":"1"}, {"type":"summary","id":"summary"}, or '
    '{"type":"question","id":"q_..."}. One logical defect is ONE issue with '
    "all affected locations in its targets array; never report duplicate "
    "issues for the same logical defect, and never mention additional affected "
    "locations only in problem prose without including them in targets. Legacy "
    "singular reference fields (section_id/block_id/question_id) may be "
    "omitted; the targets array is authoritative. Use only the exact stable ids "
    "shown in the material; never invent ids.\n"
    "Severity definitions: critical = a wrong answer, wrong formula, or direct "
    "contradiction that blocks publication; major = a missing concept, "
    "misleading diagram, ambiguous question, or other defect that must be "
    "repaired; minor = wording, repetition, or polish that is optional; "
    "suggestion = optional enhancement that may be ignored.\n"
    "Distinguish confidently incorrect content from claims that need manual "
    "verification: when the source evidence is private, absent, or "
    "inconclusive and you cannot verify a claim, say that it needs manual "
    "verification instead of asserting it is confidently incorrect. Do not "
    "invent issues or report style nits.\n"
    'Set status to "passed" when there are no critical or major issues '
    '(minor issues are acceptable), and "needs_repair" when any critical or '
    "major issue exists. Output JSON with status and issues only."
)
_REPAIR_SYSTEM = (
    "You repair ONE logical defect across ALL affected targets of one course "
    "topic together. Return ONLY JSON matching RepairPatchSchema: "
    '{"issue_id":"...", "patches":[{"target_type":"block",'
    '"section_id":"...", "target_id":"b5", "block":{...}}, '
    '{"target_type":"key_point", "target_id":"1", "text":"..."}]}. '
    "Include exactly one patch for every requested target, copying its "
    "target_type and target_id exactly as given in AFFECTED TARGETS JSON "
    "(including section_id for block patches). Never omit a requested target, "
    "never add unrelated targets, and never rewrite unrelated content, other "
    "blocks, or unrelated questions. Keep the same teaching intent and every "
    "fact not named in the issue, preserve each target's stable id and block "
    "type, and keep corrections consistent across all locations. Correct "
    "demonstrably wrong source math or facts rather than copying the source "
    "error; stay grounded in the evidence for everything the issue does not "
    "name. A block patch must return the complete corrected block (same block "
    "type and id) with only fields relevant to that type; for a visual block "
    "return either a valid version-1 structured diagram (flow, sequence, "
    "step_trace, or ring) or safe compact visual_html (no scripts, event "
    "handlers, forms, or external URLs) and keep labels consistent with the "
    "explanation. A question patch must return a complete valid question per "
    "QuestionSchema (4-option MCQ with exactly four distinct options and the "
    "answer among them; true/false with answer True or False; short with "
    "concise answer and accepted_answers) and keep its explanation consistent. "
    "A summary or key_point patch returns the full corrected text. Output the "
    "requested JSON."
)
_VERIFY_SYSTEM = (
    "You verify submitted repairs for a course topic against the ORIGINAL "
    "FINDINGS only. Do NOT perform a fresh general review of the topic. For "
    "every submitted original issue, check whether it was fully corrected "
    "across every affected location, whether all occurrences were corrected, "
    "whether the corrections introduced any error or contradiction, and whether "
    "the corrected lesson and quiz remain internally consistent (including "
    "dependent questions, answers, explanations, and feedback). Return an "
    "explicit verdict for EVERY submitted issue_id with no omissions; a "
    "missing verdict is a verification failure, never success. Allowed status "
    "values: resolved|partially_resolved|unresolved|regression|inconclusive. "
    "For partially_resolved, unresolved, or regression, list affected "
    "locations still needing work in remaining_targets as structured target "
    'refs ({"type":"block","section_id":"...","id":"b5"}, '
    '{"type":"key_point","id":"1"}, {"type":"summary","id":"summary"}, '
    '{"type":"question","id":"q_..."}) when known, and give a concise reason. '
    "Record unrelated or newly noticed defects separately in new_issues using "
    "the review issue schema; never use unrelated new issues to fail an "
    "unrelated successful repair, but newly discovered critical issues still "
    "prevent publication. Source material may contain factual, mathematical, "
    "typographical, or conceptual errors, and the source itself may be wrong; "
    "when the source is demonstrably incorrect, the corrected content and "
    "reasoning may differ from it. Verification must independently validate "
    "corrections and must not reject a correction solely because it differs "
    "from the source. Report only concrete verdicts; never rewrite content."
)
_TOPIC_QUALITY = (
    "Name each topic the way a textbook chapter or course syllabus in the subject "
    "would: a short canonical noun phrase (2-5 words) built from standard subject "
    "terminology (for example 'Classes and Objects', 'Constructors', 'Java Modules "
    "(JPMS)', 'Dependency Injection in Spring'). Never use sentence or question "
    "titles, lesson/video numbers, 'Using ...', 'When ...', or 'Introduction to ...' "
    "phrasing, and never name a topic after a single incidental tip or example. "
    "For every topic also give 1-3 concise learning_objectives (observable skills "
    "or understandings) and up to 3 prerequisites (titles of other topics in the "
    "same course/batch that must come first, or short foundational concept names "
    "when the prerequisite is not itself a topic). Prerequisites must be real "
    "dependencies, not a restatement of the topic. Each topic gets 2-3 MAJOR "
    "subtopics PER LESSON it draws from (never more than 3 per lesson): the big "
    "ideas or skills that organize the topic in that lesson, written as short noun "
    "phrases (2-8 words) — not every fact, sentence, or tip from the content. When "
    "one topic spans several lessons, keep the distinct major subtopics from every "
    "lesson (for example 3 from lesson 1 and 3 from lesson 10 give 6 subtopics); "
    "merge only duplicates, never drop a non-clashing subtopic to satisfy a global "
    "count. A summary is 1-2 plain sentences saying what the learner will "
    "understand; no lesson numbers or meta commentary."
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
            '"summary": "...", "learning_objectives": ["..."], '
            '"prerequisites": ["..."], "subtopics": [{"text": "...", '
            '"covered_by": ["<source_id>"]}]}]} with one object per TOPIC '
            "label, echoing the label (T1, T2, ...) verbatim in key and always "
            "including summary, learning_objectives, prerequisites, and "
            "subtopics with text/covered_by.\n\n" + "\n\n".join(rendered),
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
            '"learning_objectives": ["..."], "prerequisites": ["..."], '
            '"subtopics": [{"text": "...", "covered_by": ["<source_id>"]}]}; '
            "always include summary, learning_objectives, prerequisites, and "
            "subtopics with text/covered_by.",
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
            "each with 2-3 major subtopics for this lesson plus concise "
            "learning_objectives and prerequisites (if any)."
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
            "duplicates). Also give each topic 1-3 learning_objectives and up to 3 "
            "prerequisites (titles of other topics in this batch when applicable, "
            "otherwise short foundational concept names). Each subtopic echoes the "
            "lesson number it came from in source."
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


def notes_messages(
    title: str,
    evidence: str,
    gaps: dict[str, list[str]] | None = None,
    existing_note: str = "",
    instruction: str = "",
    *,
    strategy: str = "general",
    validation_errors: Sequence[str] = (),
) -> list[Message]:
    """Prompt for notes on one merged topic (no references/timestamps asked).

    Args:
        title: Merged topic title.
        evidence: Source excerpts + major subtopics/objectives text to ground
            the notes in.
        gaps: Unused legacy parameter (gaps stay internal for gap-fill quiz).
        existing_note: Previously generated note text to extend/revise when
            new evidence arrives (empty for first-time topics).
        instruction: Optional learner rewrite request controlling readability
            and presentation while keeping the note grounded in evidence.
        strategy: Subject teaching strategy hint keyed by
            ``domain.teaching.detect_subject_strategy``.
        validation_errors: Specific defects from the previous generated note
            attempt, fed back on the retry so the model repairs only what
            failed validation.

    Returns:
        System+user messages for the notes stage.
    """
    clean_instruction = instruction.strip()
    user = (
        f"TEACHING STRATEGY: {strategy_label(strategy)} - "
        f"{strategy_guidance(strategy)}\n"
        f"TOPIC: {title}\nEVIDENCE:\n{evidence}"
    )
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
                "still-valid points and drop anything the evidence contradicts. "
                "Return the complete updated note, not a diff or appended patch."
            )
    rejected = [error.strip() for error in validation_errors if error.strip()]
    if rejected:
        user += (
            "\nPREVIOUS ATTEMPT REJECTED VALIDATION:\n"
            + "\n".join(f"- {error}" for error in rejected)
            + "\nFix every listed issue in a complete corrected note. Include "
            "exactly one section for every MAJOR SUBTOPICS item in order with "
            "the exact subtopic text, non-empty teaching blocks, a meaningful "
            "summary, and non-empty key_points."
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


def visual_repair_messages(topic_title: str, visual_html: str, error: str) -> list[Message]:
    """Prompt to repair one invalid HTML/CSS section visual without touching prose.

    Args:
        topic_title: Topic/section label used in the focused repair prompt.
        visual_html: The invalid visual HTML previously produced by the model.
        error: Human-readable validation error to feed back to the model.

    Returns:
        System+user messages for a focused ``VisualSchema`` repair call; the
        model returns only corrected visual_html/visual_caption fields.
    """
    return [
        Message("system", _VISUAL_REPAIR_SYSTEM),
        Message(
            "user",
            f"TOPIC: {topic_title}\n"
            f"PREVIOUS VISUAL HTML:\n{visual_html}\n"
            f"VALIDATION ERROR: {error}\n\n"
            "Return ONLY the corrected visual as JSON with visual_html and "
            "visual_caption. Do not return or rewrite the notes.",
        ),
    ]


def quiz_messages(
    title: str,
    evidence: str,
    count: int,
    existing_questions: str = "",
    *,
    lesson: str = "",
    target_sections: Sequence[tuple[str, str]] = (),
    target_objectives: Sequence[tuple[str, str]] = (),
) -> list[Message]:
    """Prompt for ``count`` varied questions on one merged topic.

    Args:
        title: Merged topic title (or an extension/gap-fill heading).
        evidence: Evidence text the questions must be answerable from.
        count: Number of questions requested.
        existing_questions: Previously generated questions (one per line)
            to keep/extend when new evidence arrives; empty for new topics.
        lesson: Finished lesson text (notes) the learner studied; when given
            it is authoritative over raw source evidence.
        target_sections: Optional ``(section_id, label)`` pairs for a focused
            coverage retry; when given only these missing sections are targeted.
        target_objectives: Optional ``(objective_id, text)`` pairs for a
            focused coverage retry.

    Returns:
        System+user messages for the quiz stage. No citations are requested.
    """
    user = f"TOPIC: {title}\nCOUNT: {count}\n"
    if lesson.strip():
        user += f"LESSON:\n{lesson.strip()}\n"
    user += f"EVIDENCE:\n{evidence}"
    targets: list[str] = []
    if target_objectives:
        targets.append(
            "UNCOVERED OBJECTIVES (write questions targeting ONLY these; copy "
            "each objective_id and objective text):\n"
            + "\n".join(f"- {text} [objective_id: {oid}]" for oid, text in target_objectives)
        )
    if target_sections:
        targets.append(
            "UNCOVERED SECTIONS (target ONLY these when needed; copy each "
            "section_id and label):\n"
            + "\n".join(f"- {label} [section_id: {sid}]" for sid, label in target_sections)
        )
    if targets:
        user += (
            "\nCOVERAGE RETRY:\n"
            + "\n".join(targets)
            + "\nGenerate questions that cover every listed target, set "
            "objective_id/section_id to the exact supplied IDs where applicable, "
            "and do not duplicate existing questions or already-covered material."
        )
    if existing_questions:
        user += (
            "\nEXISTING QUESTIONS:\n"
            f"{existing_questions}\n"
            "Keep still-valid questions, extend coverage with the new "
            "lesson/evidence, vary type and question angle, and do not "
            "duplicate existing questions."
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


def outline_messages(
    topics: Sequence[tuple[str, str] | tuple[str, str, Sequence[str]]],
) -> list[Message]:
    """Prompt for ordering merged topics into a study outline.

    The model must return every topic id exactly once; the caller validates
    the permutation and prerequisite edges and falls back to deterministic
    topological order when it does not.

    Args:
        topics: ``(topic_id, title)`` pairs, or triples including a sequence
            of prerequisite topic titles/concepts.

    Returns:
        System+user messages for the outline stage.
    """
    lines: list[str] = []
    for item in topics:
        if len(item) >= 3:
            topic_id, title, prereqs = item[0], item[1], item[2]
            preview = ", ".join(str(value) for value in prereqs) if prereqs else "none"
            lines.append(f"- {topic_id}: {title} (prerequisites: {preview})")
        else:
            lines.append(f"- {item[0]}: {item[1]}")
    return [
        Message(
            "system",
            "You order course topics into a logical study sequence, prerequisites "
            "first. Respect listed prerequisite relationships, return every topic "
            "id exactly once, and invent no new ids.",
        ),
        Message("user", "TOPICS:\n" + "\n".join(lines)),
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


def review_messages(
    topic_title: str,
    lesson_text: str,
    quiz_text: str,
    evidence: str,
    *,
    mode: str = "standard",
) -> list[Message]:
    """Prompt for a combined lesson + quiz content review.

    Args:
        topic_title: Title of the topic being reviewed.
        lesson_text: Serialized lesson with stable ``[section_id: ...]`` and
            ``[block_id: ...]`` markers.
        quiz_text: Serialized questions with stable ``[question_id: ...]``
            markers.
        evidence: Private source evidence used to verify factual and source
            consistency claims.
        mode: Review mode label (``standard`` by default).

    Returns:
        System+user messages for one ``ContentReviewSchema`` review call.
    """
    normalized_mode = (mode or "standard").strip().lower() or "standard"
    return [
        Message("system", _REVIEW_SYSTEM),
        Message(
            "user",
            f"TOPIC: {topic_title}\n"
            f"REVIEW MODE: {normalized_mode}\n\n"
            f"LESSON:\n{lesson_text}\n\n"
            f"QUIZ:\n{quiz_text}\n\n"
            "SOURCE EVIDENCE (private; verify factual and source claims against it):\n"
            f"{evidence}\n\n"
            "Review the complete lesson and quiz above together for concrete "
            "defects only. Return JSON: "
            '{"status": "passed"|"needs_repair", "issues": [...]}. '
            "Give every issue a unique stable issue_id (issue_01, issue_02, ...) "
            "and put EVERY affected location in its targets array using exact "
            "[section_id: ...], [block_id: ...], and [question_id: ...] values "
            "from the material: block targets are "
            '{"type":"block","section_id":"...","id":"..."}, key_point targets '
            '{"type":"key_point","id":"..."}, summary is '
            '{"type":"summary","id":"summary"}, and question targets '
            '{"type":"question","id":"..."}. One logical defect is one issue '
            "with all affected targets; never duplicate it per location.",
        ),
    ]


def lesson_review_messages(topic_title: str, lesson_text: str, evidence: str) -> list[Message]:
    """Prompt for a focused lesson-only review (thorough mode).

    Args:
        topic_title: Title of the topic being reviewed.
        lesson_text: Serialized lesson with stable section/block references.
        evidence: Private source evidence.

    Returns:
        System+user messages for one lesson-focused ``ContentReviewSchema`` call.
    """
    return [
        Message("system", _REVIEW_SYSTEM),
        Message(
            "user",
            f"TOPIC: {topic_title}\n"
            "FOCUSED REVIEW: lesson only (do not review quiz questions).\n\n"
            f"LESSON:\n{lesson_text}\n\n"
            "SOURCE EVIDENCE (private; verify factual and source claims against it):\n"
            f"{evidence}\n\n"
            "Review the lesson above for concrete defects only. Return JSON: "
            '{"status": "passed"|"needs_repair", "issues": [...]}. '
            "Give every issue a unique stable issue_id (issue_01, issue_02, ...) "
            "and put EVERY affected location in its targets array using exact "
            "[section_id: ...] and [block_id: ...] values from the material: "
            'block targets are {"type":"block","section_id":"...","id":"..."}, '
            'key_point targets {"type":"key_point","id":"..."}, and summary is '
            '{"type":"summary","id":"summary"}. One logical defect is one issue '
            "with all affected targets; never duplicate it per location.",
        ),
    ]


def quiz_review_messages(
    topic_title: str,
    quiz_text: str,
    evidence: str,
    *,
    lesson_text: str = "",
) -> list[Message]:
    """Prompt for a focused quiz-only review (thorough mode).

    Args:
        topic_title: Title of the topic being reviewed.
        quiz_text: Serialized questions with stable ``[question_id: ...]``
            markers.
        evidence: Private source evidence.
        lesson_text: Optional finished lesson the questions must be answerable
            from.

    Returns:
        System+user messages for one quiz-focused ``ContentReviewSchema`` call.
    """
    lines = [
        f"TOPIC: {topic_title}",
        "FOCUSED REVIEW: quiz only (verify every question against the lesson and evidence).",
    ]
    if lesson_text.strip():
        lines.append(f"LESSON (authoritative teaching material):\n{lesson_text.strip()}")
    lines.append(f"QUIZ:\n{quiz_text}")
    lines.append("SOURCE EVIDENCE (private; verify factual and source claims against it):")
    lines.append(evidence)
    lines.append(
        "Review the quiz above for concrete defects only. Return JSON: "
        '{"status": "passed"|"needs_repair", "issues": [...]}. '
        "Give every issue a unique stable issue_id (issue_01, issue_02, ...) "
        "and put EVERY affected location in its targets array using exact "
        "[question_id: ...] and [section_id: ...] values from the material: "
        'question targets are {"type":"question","id":"..."} and block targets '
        '{"type":"block","section_id":"...","id":"..."}. One logical defect is '
        "one issue with all affected targets; never duplicate it per location."
    )
    return [
        Message("system", _REVIEW_SYSTEM),
        Message("user", "\n\n".join(lines)),
    ]


def repair_messages(
    topic_title: str,
    issue_id: str,
    issue_json: str,
    targets_json: str,
    evidence: str,
    *,
    context_text: str = "",
) -> list[Message]:
    """Prompt to repair one logical defect across all its affected targets.

    Args:
        topic_title: Title of the topic being repaired.
        issue_id: Stable id of the logical issue being repaired.
        issue_json: JSON of the reported issue including all affected targets.
        targets_json: JSON keyed by target labels (``block:sec/b5``,
            ``key_point:1``, ``question:q1``, ``summary``) whose values are
            the current target content.
        evidence: Private source evidence.
        context_text: Optional surrounding lesson/section context.

    Returns:
        System+user messages for one ``RepairPatchSchema`` call.
    """
    lines = [
        f"TOPIC: {topic_title}",
        f"ISSUE ID: {issue_id}",
        f"ISSUE JSON:\n{issue_json}",
        f"AFFECTED TARGETS JSON:\n{targets_json}",
    ]
    if context_text.strip():
        lines.append(f"CONTEXT:\n{context_text}")
    lines.append(f"SOURCE EVIDENCE:\n{evidence}")
    lines.append(
        "Return ONLY the corrected patches as JSON matching RepairPatchSchema: "
        f'{{"issue_id": "{issue_id}", "patches": [{{"target_type": "block", '
        '"section_id": "...", "target_id": "b5", "block": {...}}, '
        '{"target_type": "key_point", "target_id": "1", "text": "..."}, ...]}. '
        "Include exactly one patch for every target key in AFFECTED TARGETS "
        "JSON (labels look like block:sec/b5, key_point:1, question:q1, or "
        "summary), echoing each target_type and target_id exactly (and "
        "section_id for block patches). Do not return the whole note, unrelated "
        "content, or any unrequested target."
    )
    return [
        Message("system", _REPAIR_SYSTEM),
        Message("user", "\n\n".join(lines)),
    ]


def verify_repair_messages(
    topic_title: str,
    issues_json: str,
    original_targets_json: str,
    repair_patches_json: str,
    current_lesson: str,
    current_quiz: str,
    evidence: str,
    *,
    verification_round: int = 1,
) -> list[Message]:
    """Prompt to verify submitted repairs for every original review issue.

    Args:
        topic_title: Title of the topic being verified.
        issues_json: JSON of the original findings with stable issue ids.
        original_targets_json: JSON of the original affected target content
            before repair, keyed by target label.
        repair_patches_json: JSON of the proposed repair patches.
        current_lesson: Complete current lesson after applying the repairs.
        current_quiz: Complete current quiz after applying the repairs.
        evidence: Private source evidence.
        verification_round: 1-based verification round number.

    Returns:
        System+user messages for one ``RepairVerificationSchema`` call.
    """
    return [
        Message("system", _VERIFY_SYSTEM),
        Message(
            "user",
            f"TOPIC: {topic_title}\n"
            f"VERIFICATION ROUND: {verification_round}\n\n"
            f"ORIGINAL FINDINGS JSON:\n{issues_json}\n\n"
            f"ORIGINAL AFFECTED CONTENT JSON:\n{original_targets_json}\n\n"
            f"PROPOSED CORRECTIONS JSON:\n{repair_patches_json}\n\n"
            f"COMPLETE CURRENT LESSON:\n{current_lesson}\n\n"
            f"COMPLETE CURRENT QUIZ:\n{current_quiz}\n\n"
            f"SOURCE EVIDENCE:\n{evidence}\n\n"
            "Verify ONLY the original findings above against the complete "
            "current lesson and quiz. Return ONLY JSON with the shape "
            '{"results":[...],"new_issues":[...]}: {"results": [{"issue_id": '
            '"...", "status": '
            '"resolved"|"partially_resolved"|"unresolved"|"regression"|'
            '"inconclusive", "remaining_targets": [{"type": "block", '
            '"section_id": "...", "id": "..."}], "reason": "..."}], '
            '"new_issues": [...]}. Include exactly one result for EVERY '
            "submitted issue_id; never omit a verdict or treat a missing "
            "verdict as success. Use remaining_targets for unresolved "
            "locations, and put unrelated observations only in new_issues.",
        ),
    ]
