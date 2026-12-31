"""Subject-aware teaching strategy selection and prompt guidance.

Responsibilities:
- Classify a course/topic into a broad subject family from its title so the
  notes prompt can suggest an appropriate teaching flow.
- Provide short, advisory block-sequence guidance for each strategy. The flow
  is a default, never a rigid template: the model still chooses the blocks
  that best teach each concept.

Boundaries:
- Pure text classification; no persistence, configuration, or LLM calls.
"""

from __future__ import annotations

import re

# Advisory teaching flows per subject family. Kept as short block names plus
# explanatory text so prompts stay compact and block-oriented.
STRATEGY_GUIDANCE: dict[str, str] = {
    "programming": (
        "Prefer a problem -> concept -> minimal code -> output -> explanation -> "
        "modification -> common mistake -> practice sequence when it fits. Introduce "
        "terminology only when the learner needs it, show complete runnable snippets, "
        "state expected outputs, and explain why the output happens. Introduce one "
        "unfamiliar idea at a time and keep the same concrete input/output across "
        "prose, code, and checkpoints."
    ),
    "algorithms": (
        "Prefer problem -> sample input -> naive approach and its limitation -> "
        "optimized idea -> step-by-step trace -> implementation -> complexity -> edge "
        "cases. Use tables or diagrams for traces and state inputs/outputs explicitly. "
        "Start with a small concrete input early and reuse the same values through the "
        "trace and visual."
    ),
    "system_design": (
        "Prefer requirements -> naive solution -> bottleneck -> improved architecture -> "
        "request flow -> failure scenario -> trade-offs -> design exercise. Introduce "
        "one component or idea at a time by following a single concrete request through "
        "each change; add the next layer only when the current bottleneck or failure is "
        "clear. Diagrams should show real components, flows, or before/after states, "
        "not decorative fact boxes; explain every node and connection and keep the same "
        "concrete values. In hashing or partitioning examples, show physical server "
        "identities alongside numeric/modulo indexes before calculating key movement, "
        "including what happens to keys when a server fails or joins. For rate limiting, "
        "token buckets, or other stateful mechanisms, use one consistent concrete trace "
        "(for example a full four-token bucket refilling one token every 15 seconds, "
        "requests at seconds 0-4, and a sixth request at second 16: the fifth request "
        "fails and the sixth passes) and repeat those exact values in the prose, visual, "
        "and self-check."
    ),
    "mathematics": (
        "Prefer intuition -> variables and notation -> formula -> derivation -> worked "
        "calculation -> graph or visual -> practice. Show each algebra step and check "
        "the result with a concrete value. Place one concrete example early and reuse "
        "the same numbers in the derivation, visual, and practice."
    ),
    "history": (
        "Prefer background -> timeline -> causes -> events -> consequences -> "
        "interpretations -> revision questions. Distinguish established facts from "
        "interpretations and avoid invented dates."
    ),
    "science": (
        "Prefer observation -> question -> underlying principle -> diagram or experiment "
        "-> explanation -> application. Define quantities and units before using them."
    ),
    "general": (
        "Open with a concrete motivation or example when a concept is unfamiliar, then "
        "give the definition and a worked demonstration; use plain prose, tables, code, "
        "diagrams, or checkpoints only where each genuinely helps."
    ),
}

_KEYWORDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "system_design",
        (
            "system design",
            "distributed system",
            "microservice",
            "scalab",
            "architecture",
            "database design",
            "rate limiter",
            "caching",
        ),
    ),
    (
        "algorithms",
        (
            "algorithm",
            "data structure",
            "complexity",
            "sorting",
            "searching",
            "dynamic programming",
            "graph theory",
        ),
    ),
    (
        "programming",
        (
            "java",
            "javascript",
            "typescript",
            "python",
            "rust",
            "golang",
            "c++",
            "c#",
            "programming",
            "software",
            "design pattern",
            "spring",
            "react",
            "sql",
            "html",
            "css",
            "kubernetes",
            "docker",
            "git",
            "coding",
            "developer",
        ),
    ),
    (
        "mathematics",
        (
            "math",
            "algebra",
            "calculus",
            "statistics",
            "probability",
            "geometry",
            "linear algebra",
            "discrete",
        ),
    ),
    (
        "history",
        ("history", "civilization", "war", "revolution", "empire", "ancient"),
    ),
    (
        "science",
        (
            "physics",
            "chemistry",
            "biology",
            "science",
            "astronomy",
            "geology",
            "neuroscience",
            "medicine",
        ),
    ),
)


def detect_subject_strategy(course_title: str, topic_title: str = "") -> str:
    """Classify a course/topic title into a teaching strategy family.

    Args:
        course_title: Course title (primary signal).
        topic_title: Optional topic title for concept-specific overrides.

    Returns:
        One of ``programming``, ``algorithms``, ``system_design``,
        ``mathematics``, ``history``, ``science`` or ``general``. The topic
        title wins when it names a more specific family (for example an
        algorithms topic inside a programming course).
    """
    topic = _normalize(topic_title)
    course = _normalize(course_title)
    topic_family = _classify(topic) if topic else None
    course_family = _classify(course) if course else None
    if topic_family and topic_family != "general":
        # Keep system design/algorithms/math overrides, but do not let a
        # generic word in a topic title override a stronger course identity.
        if course_family is None or course_family == topic_family:
            return topic_family
        if topic_family in {"algorithms", "mathematics", "system_design"}:
            return topic_family
    if course_family:
        return course_family
    return topic_family or "general"


def strategy_guidance(strategy: str) -> str:
    """Return the advisory teaching flow for a strategy name.

    Args:
        strategy: Strategy identifier; unknown values fall back to general.

    Returns:
        Prompt-ready guidance string.
    """
    return STRATEGY_GUIDANCE.get(strategy, STRATEGY_GUIDANCE["general"])


def strategy_label(strategy: str) -> str:
    """Return a human-readable strategy label for prompt headers."""
    return strategy.replace("_", " ")


def _normalize(value: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9+#]+", " ", value.casefold()).split())


def _classify(text: str) -> str | None:
    if not text:
        return None
    # System design outranks the generic "interview" keyword alone; only use
    # the explicit subject phrases in order.
    for family, keywords in _KEYWORDS:
        if any(keyword in text for keyword in keywords):
            return family
    return None
