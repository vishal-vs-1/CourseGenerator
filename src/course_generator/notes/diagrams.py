"""Mermaid validation for generated diagrams.

Model-produced Mermaid is untrusted text that gets spliced into Markdown and
rendered in the browser, so it is checked before storage: it must not break
out of its code fence, must declare a known diagram type, must keep brackets
balanced, and must stay within the node budget that keeps diagrams readable.
This is a structural check, not a full Mermaid parse (no mermaid-cli in the
runtime); anything structural failure drops the diagram rather than rendering
broken or unsafe markup.
"""

from __future__ import annotations

import re

# Diagram types we know how to fence safely; anything else is rejected.
_KNOWN_TYPES = (
    "flowchart",
    "graph",
    "sequenceDiagram",
    "classDiagram",
    "stateDiagram-v2",
    "stateDiagram",
    "erDiagram",
    "gantt",
    "pie",
    "mindmap",
    "timeline",
)
# Node definitions look like ``A[label]``, ``B(text)`` or ``C{decision}``.
_NODE_DEF = re.compile(r"(?:^|[\n;])\s*([A-Za-z_][\w]*)\s*(?:\[|\{|\(|-->)")
MAX_NODES = 15
MAX_LINES = 60


def validate_mermaid(mermaid: str) -> str | None:
    """Return a human-readable error, or None when the diagram is acceptable.

    Args:
        mermaid: The diagram source produced by the model.

    Returns:
        None when valid; otherwise a short reason suitable for feeding back
        into a repair prompt.
    """
    if not mermaid.strip():
        return "diagram is empty"
    if "```" in mermaid:
        return "diagram contains a code fence, which would break the Markdown"
    lines = [line for line in mermaid.splitlines() if line.strip()]
    if len(lines) > MAX_LINES:
        return f"diagram has {len(lines)} lines; the limit is {MAX_LINES}"
    first = lines[0].strip()
    if not any(first.startswith(kind) for kind in _KNOWN_TYPES):
        return f"diagram must start with a known type such as 'flowchart LR'; got {first[:40]!r}"
    depth = {"[": 0, "{": 0, "(": 0}
    closing = {"]": "[", "}": "{", ")": "("}
    for char in mermaid:
        if char in depth:
            depth[char] += 1
        elif char in closing:
            depth[closing[char]] -= 1
            if depth[closing[char]] < 0:
                return "diagram has unbalanced brackets"
    if any(value != 0 for value in depth.values()):
        return "diagram has unbalanced brackets"
    nodes = {match.group(1) for match in _NODE_DEF.finditer(mermaid)}
    # Edge-only mentions (A --> B) also introduce nodes; the regex above only
    # catches bracketed definitions, so also count bare edge endpoints.
    for match in re.finditer(r"([A-Za-z_][\w]*)\s*(?:-->|---|\.\.>)", mermaid):
        nodes.add(match.group(1))
    if len(nodes) > MAX_NODES:
        return f"diagram has about {len(nodes)} nodes; the limit is {MAX_NODES}"
    return None
