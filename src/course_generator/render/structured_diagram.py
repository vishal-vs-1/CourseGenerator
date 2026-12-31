"""Safe static HTML/SVG renderer for validated structured diagrams.

Responsibilities:
- Render flow, sequence, step-trace, and ring specs as deterministic, script-free
  inline HTML/SVG with escaped user text.
- Use the shared diagram tokens and semantic tone classes from
  ``render/diagram.py`` so standalone exports stay theme-aware.
- Keep the accessible plain-text label in sync with
  ``notes/structured_diagram.py``.

Boundaries: pure string rendering from validated schema data; no I/O, storage,
network, or client-side script. The SPA mirrors these shapes in
``webui/src/components/StructuredDiagram.tsx``.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections import deque
from dataclasses import dataclass
from html import escape

from ..notes.structured_diagram import (
    FlowEdgeSchema,
    FlowNodeSchema,
    SequenceMessageSchema,
    StructuredDiagramSchema,
    normalize_structured_diagram,
    structured_diagram_plain_text,
)

# Flow layout constants tuned for compact, readable architecture diagrams.
_FLOW_MARGIN = 28.0
_FLOW_COL_GAP = 116.0
_FLOW_ROW_GAP = 38.0
_FLOW_LABEL_CHARS = 28
_FLOW_DESC_CHARS = 36
_FLOW_EDGE_LABEL_CHARS = 22

# Sequence layout constants.
_SEQ_COL_WIDTH = 156.0
_SEQ_COL_GAP = 24.0
_SEQ_MARGIN = 20.0
_SEQ_LABEL_CHARS = 18

# Ring layout constants (viewBox is 700x700 centered at 350,350).
_RING_VIEW = 700.0
_RING_CENTER = 350.0
_RING_SERVER_RADIUS = 152.0
_RING_KEY_RADIUS = 98.0
_RING_SERVER_LABEL_RADIUS = 178.0

_FAILURE_OUTCOME_RE = re.compile(
    r"\b(?:reject\w*|fail\w*|denied|deny|block\w*|error\w*|refus\w*|forbidden|"
    r"invalid|not\s+allowed|cannot|unable|prevent\w*|429)\b",
    re.IGNORECASE,
)
_SUCCESS_OUTCOME_RE = re.compile(
    r"\b(?:allow\w*|pass\w*|success\w*|succeed\w*|accept\w*|granted|permit\w*|valid|ok)\b",
    re.IGNORECASE,
)


def _esc(value: object) -> str:
    """Escape text/attribute content for static HTML/SVG."""
    return escape(str(value), quote=True)


def _fmt(value: float) -> str:
    """Format an SVG coordinate compactly with one decimal place."""
    text = f"{value:.1f}"
    if text.endswith(".0"):
        text = text[:-2]
    return "0" if text == "-0" else text


def _text_width(text: str, font_size: float, *, bold: bool = False) -> float:
    """Estimate rendered text width for deterministic layout sizing."""
    factor = 0.62 if bold else 0.56
    return len(text) * font_size * factor


def _wrap_text(text: str, max_chars: int, *, max_lines: int | None = None) -> list[str]:
    """Wrap text at word boundaries, splitting long words deterministically.

    Args:
        text: Input label/description.
        max_chars: Maximum characters per line.
        max_lines: Optional cap; overflow is replaced with a trailing ellipsis.

    Returns:
        Wrapped lines (possibly empty for blank input).
    """
    limit = max(4, max_chars)
    words = text.split()
    if not words:
        return []
    lines: list[str] = []
    current = ""
    for word in words:
        while len(word) > limit:
            if current:
                lines.append(current)
                current = ""
            lines.append(word[:limit])
            word = word[limit:]
        if not word:
            continue
        candidate = f"{current} {word}".strip() if current else word
        if len(candidate) <= limit:
            current = candidate
        else:
            if current:
                lines.append(current)
            current = word
    if current:
        lines.append(current)
    if max_lines is not None and len(lines) > max_lines:
        kept = lines[:max_lines]
        last = kept[-1]
        if len(last) >= limit:
            last = last[: limit - 1]
        kept[-1] = last.rstrip() + "…"
        lines = kept
    return lines


def _render_multiline_text(
    lines: list[str],
    x: float,
    first_baseline: float,
    css_class: str,
    *,
    anchor: str = "middle",
    line_height: float = 16.0,
    extra_attrs: str = "",
) -> str:
    """Render one SVG text element with one tspan per line.

    Args:
        lines: Pre-wrapped text lines.
        x: Shared x coordinate for each line.
        first_baseline: Baseline y of the first line.
        css_class: Class attribute value.
        anchor: SVG text-anchor value.
        line_height: Vertical advance between lines.
        extra_attrs: Optional pre-escaped extra attributes.

    Returns:
        SVG text markup (empty when lines is empty).
    """
    if not lines:
        return ""
    attrs = (
        f'class="{css_class}" x="{_fmt(x)}" y="{_fmt(first_baseline)}" '
        f'text-anchor="{anchor}"{extra_attrs}'
    )
    if len(lines) == 1:
        return f"<text {attrs}>{escape(lines[0])}</text>"
    tspans = "".join(
        f'<tspan x="{_fmt(x)}" y="{_fmt(first_baseline + index * line_height)}">'
        f"{escape(line)}</tspan>"
        for index, line in enumerate(lines)
    )
    return f"<text {attrs}>{tspans}</text>"


def _diagram_prefix(kind: str, schema: StructuredDiagramSchema) -> str:
    """Build a deterministic, document-unique SVG id prefix from diagram data."""
    payload = json.dumps(schema.normalized(), sort_keys=True, ensure_ascii=True)
    digest = hashlib.sha1(payload.encode("utf-8")).hexdigest()[:8]
    return f"sd-{kind}-{digest}"


def _marker_id(prefix: str, tone: str) -> str:
    """Return the arrow marker id for one semantic tone."""
    if not tone or tone == "normal":
        return f"{prefix}-arrow"
    return f"{prefix}-arrow-{tone}"


def _marker_defs(prefix: str, tones: tuple[str, ...] = ()) -> str:
    """Render arrow marker definitions for the default and used tones."""
    tone_names = ["", *sorted({tone for tone in tones if tone and tone != "normal"})]
    markers = []
    for tone in tone_names:
        marker_id = _marker_id(prefix, tone)
        head_class = "structured-arrow-head" + (f" tone-{tone}" if tone else "")
        markers.append(
            f'<marker id="{_esc(marker_id)}" viewBox="0 0 10 10" refX="9" refY="5" '
            'markerWidth="7" markerHeight="7" orient="auto">'
            f'<path class="{head_class}" d="M0,0 L10,5 L0,10 Z"/></marker>'
        )
    return f"<defs>{''.join(markers)}</defs>"


def _port_offsets(count: int, span: float, spacing: float = 10.0) -> list[float]:
    """Spread multiple edge connection ports across one node side."""
    if count <= 1:
        return [0.0]
    usable = max(span - 20.0, 0.0)
    step = min(spacing, usable / (count - 1)) if usable > 0 else 0.0
    total = step * (count - 1)
    return [-total / 2.0 + index * step for index in range(count)]


# ---------------------------------------------------------------------------
# Flow / architecture diagram
# ---------------------------------------------------------------------------


@dataclass
class _FlowPlacement:
    """Computed geometry and wrapped labels for one flow node."""

    x: float
    y: float
    width: float
    height: float
    label_lines: list[str]
    desc_lines: list[str]


@dataclass
class _GroupBox:
    """Computed group box geometry and wrapped label."""

    label_lines: list[str]
    x: float
    y: float
    width: float
    height: float


@dataclass
class _EdgeLabel:
    """Computed edge label geometry."""

    lines: list[str]
    x: float
    y: float


@dataclass
class _FlowEdgeRoute:
    """Computed path and optional label placement for one flow edge."""

    index: int
    source: str
    target: str
    path: str
    label: _EdgeLabel | None


def _flow_layers(node_ids: list[str], edges: list[FlowEdgeSchema]) -> dict[str, int]:
    """Assign longest-path layers, ignoring DFS back edges to break cycles."""
    outgoing: dict[str, list[str]] = {node_id: [] for node_id in node_ids}
    for edge in edges:
        outgoing[edge.source].append(edge.target)
    state: dict[str, int] = {}
    back_edges: set[tuple[str, str]] = set()

    def visit(node_id: str) -> None:
        """Depth-first traversal collecting back edges."""
        state[node_id] = 1
        for target in outgoing[node_id]:
            target_state = state.get(target, 0)
            if target_state == 1:
                back_edges.add((node_id, target))
            elif target_state == 0:
                visit(target)
        state[node_id] = 2

    for node_id in node_ids:
        if state.get(node_id, 0) == 0:
            visit(node_id)

    dag: dict[str, list[str]] = {node_id: [] for node_id in node_ids}
    indegree = {node_id: 0 for node_id in node_ids}
    for edge in edges:
        if (edge.source, edge.target) in back_edges:
            continue
        dag[edge.source].append(edge.target)
        indegree[edge.target] += 1
    layer = {node_id: 0 for node_id in node_ids}
    queue = deque(node_id for node_id in node_ids if indegree[node_id] == 0)
    while queue:
        current = queue.popleft()
        for target in dag[current]:
            if layer[target] < layer[current] + 1:
                layer[target] = layer[current] + 1
            indegree[target] -= 1
            if indegree[target] == 0:
                queue.append(target)
    return layer


def _flow_node_size(
    node: FlowNodeSchema,
) -> tuple[float, float, list[str], list[str]]:
    """Compute node dimensions and wrapped label/description lines."""
    label_lines = _wrap_text(node.label, _FLOW_LABEL_CHARS)
    desc_lines = _wrap_text(node.description, _FLOW_DESC_CHARS) if node.description else []
    label_width = max((_text_width(line, 13.0, bold=True) for line in label_lines), default=0.0)
    desc_width = max((_text_width(line, 12.0) for line in desc_lines), default=0.0)
    width = max(116.0, min(260.0, max(label_width, desc_width) + 28.0))
    height = 20.0 + len(label_lines) * 16.0
    if desc_lines:
        height += 4.0 + len(desc_lines) * 14.0
    return width, height, label_lines, desc_lines


def _edge_label_size(lines: list[str]) -> tuple[float, float]:
    """Compute edge label background rectangle dimensions."""
    width = max((_text_width(line, 12.0) for line in lines), default=0.0) + 12.0
    height = len(lines) * 14.0 + 6.0
    return max(28.0, width), height


def _edge_label_svg(label: _EdgeLabel) -> str:
    """Render an edge label with an opaque rounded background rectangle."""
    width, height = _edge_label_size(label.lines)
    rect = (
        f'<rect class="structured-edge-label-bg" x="{_fmt(label.x - width / 2.0)}" '
        f'y="{_fmt(label.y - height / 2.0)}" width="{_fmt(width)}" '
        f'height="{_fmt(height)}" rx="5"/>'
    )
    first_baseline = label.y - height / 2.0 + 14.0
    text = _render_multiline_text(
        label.lines,
        label.x,
        first_baseline,
        "structured-edge-label",
        line_height=14.0,
    )
    return rect + text


def _flow_html(schema: StructuredDiagramSchema, accessible: str) -> str:
    """Render a flow/architecture diagram as one connected inline SVG."""
    node_ids = [node.id for node in schema.nodes]
    layer = _flow_layers(node_ids, list(schema.edges))

    sizes = {node.id: _flow_node_size(node) for node in schema.nodes}
    group_order = {group.id: index for index, group in enumerate(schema.groups)}
    input_order = {node.id: index for index, node in enumerate(schema.nodes)}
    layer_nodes: dict[int, list[FlowNodeSchema]] = {}
    for node in schema.nodes:
        layer_nodes.setdefault(layer[node.id], []).append(node)
    for items in layer_nodes.values():
        items.sort(
            key=lambda item: (
                group_order.get(item.group, len(group_order)),
                input_order[item.id],
            )
        )

    node_x: dict[str, float] = {}
    cursor_x = _FLOW_MARGIN
    for layer_index in sorted(layer_nodes):
        items = layer_nodes[layer_index]
        column_width = max(sizes[node.id][0] for node in items)
        for node in items:
            width = sizes[node.id][0]
            node_x[node.id] = cursor_x + (column_width - width) / 2.0
        cursor_x += column_width + _FLOW_COL_GAP

    layer_heights = {
        layer_index: sum(sizes[node.id][1] for node in items) + _FLOW_ROW_GAP * (len(items) - 1)
        for layer_index, items in layer_nodes.items()
    }
    max_layer_height = max(layer_heights.values())
    group_label_extra = max(
        (max(0, len(_wrap_text(group.label, 36)) - 1) * 14.0 for group in schema.groups),
        default=0.0,
    )
    top_margin = 56.0 + group_label_extra
    placements: dict[str, _FlowPlacement] = {}
    for layer_index in sorted(layer_nodes):
        items = layer_nodes[layer_index]
        y = top_margin + (max_layer_height - layer_heights[layer_index]) / 2.0
        for node in items:
            width, height, label_lines, desc_lines = sizes[node.id]
            placements[node.id] = _FlowPlacement(
                x=node_x[node.id],
                y=y,
                width=width,
                height=height,
                label_lines=label_lines,
                desc_lines=desc_lines,
            )
            y += height + _FLOW_ROW_GAP

    group_boxes: list[_GroupBox] = []
    for group in schema.groups:
        members = [placements[node.id] for node in schema.nodes if node.group == group.id]
        if not members:
            continue
        label_lines = _wrap_text(group.label, 36)
        header = 10.0 + len(label_lines) * 14.0 + 2.0
        left = min(member.x for member in members) - 14.0
        right = max(member.x + member.width for member in members) + 14.0
        top = min(member.y for member in members) - header - 8.0
        bottom = max(member.y + member.height for member in members) + 14.0
        group_boxes.append(
            _GroupBox(
                label_lines=label_lines,
                x=left,
                y=top,
                width=right - left,
                height=bottom - top,
            )
        )

    edges = list(schema.edges)
    forward_edges = [
        index for index, edge in enumerate(edges) if layer[edge.target] > layer[edge.source]
    ]
    backward_edges = [
        index for index, edge in enumerate(edges) if layer[edge.target] < layer[edge.source]
    ]
    same_layer_edges = [
        index for index, edge in enumerate(edges) if layer[edge.target] == layer[edge.source]
    ]

    start_offsets: dict[int, float] = {}
    end_offsets: dict[int, float] = {}
    out_groups: dict[str, list[int]] = {}
    in_groups: dict[str, list[int]] = {}
    for index in forward_edges:
        out_groups.setdefault(edges[index].source, []).append(index)
        in_groups.setdefault(edges[index].target, []).append(index)
    for source_id, indices in out_groups.items():
        offsets = _port_offsets(len(indices), placements[source_id].height)
        for index, offset in zip(indices, offsets, strict=True):
            start_offsets[index] = offset
    for target_id, indices in in_groups.items():
        offsets = _port_offsets(len(indices), placements[target_id].height)
        for index, offset in zip(indices, offsets, strict=True):
            end_offsets[index] = offset

    back_start: dict[int, float] = {}
    back_end: dict[int, float] = {}
    back_out: dict[str, list[int]] = {}
    back_in: dict[str, list[int]] = {}
    for index in backward_edges:
        back_out.setdefault(edges[index].source, []).append(index)
        back_in.setdefault(edges[index].target, []).append(index)
    for source_id, indices in back_out.items():
        offsets = _port_offsets(len(indices), placements[source_id].width)
        for index, offset in zip(indices, offsets, strict=True):
            back_start[index] = offset
    for target_id, indices in back_in.items():
        offsets = _port_offsets(len(indices), placements[target_id].width)
        for index, offset in zip(indices, offsets, strict=True):
            back_end[index] = offset

    same_start: dict[int, float] = {}
    same_end: dict[int, float] = {}
    same_out: dict[str, list[int]] = {}
    same_in: dict[str, list[int]] = {}
    for index in same_layer_edges:
        same_out.setdefault(edges[index].source, []).append(index)
        same_in.setdefault(edges[index].target, []).append(index)
    for source_id, indices in same_out.items():
        offsets = _port_offsets(len(indices), placements[source_id].height)
        for index, offset in zip(indices, offsets, strict=True):
            same_start[index] = offset
    for target_id, indices in same_in.items():
        offsets = _port_offsets(len(indices), placements[target_id].height)
        for index, offset in zip(indices, offsets, strict=True):
            same_end[index] = offset

    max_node_bottom = max(item.y + item.height for item in placements.values())
    canvas_right = max(
        [item.x + item.width for item in placements.values()]
        + [box.x + box.width for box in group_boxes]
        + [0.0]
    )
    canvas_bottom = max(
        [item.y + item.height for item in placements.values()]
        + [box.y + box.height for box in group_boxes]
        + [0.0]
    )

    routes: list[_FlowEdgeRoute] = []
    back_index = 0
    same_index = 0
    pair_seen: dict[tuple[str, str], int] = {}
    for index, edge in enumerate(edges):
        source = placements[edge.source]
        target = placements[edge.target]
        lines = _wrap_text(edge.label, _FLOW_EDGE_LABEL_CHARS) if edge.label else []
        label_width, label_height = _edge_label_size(lines)
        pair = (edge.source, edge.target)
        pair_index = pair_seen.get(pair, 0)
        pair_seen[pair] = pair_index + 1
        label: _EdgeLabel | None = None
        if layer[edge.target] > layer[edge.source]:
            start_x = source.x + source.width
            start_y = source.y + source.height / 2.0 + start_offsets.get(index, 0.0)
            end_x = target.x
            end_y = target.y + target.height / 2.0 + end_offsets.get(index, 0.0)
            mid_x = (start_x + end_x) / 2.0
            path = (
                f"M {_fmt(start_x)} {_fmt(start_y)} C {_fmt(mid_x)} {_fmt(start_y)}, "
                f"{_fmt(mid_x)} {_fmt(end_y)}, {_fmt(end_x)} {_fmt(end_y)}"
            )
            if lines:
                center_y = (start_y + end_y) / 2.0 - 9.0 - label_height / 2.0
                center_y -= pair_index * (label_height + 3.0)
                center_y = max(center_y, 12.0 + label_height / 2.0)
                label = _EdgeLabel(lines=lines, x=mid_x, y=center_y)
                canvas_right = max(canvas_right, mid_x + label_width / 2.0 + 10.0)
                canvas_bottom = max(canvas_bottom, center_y + label_height / 2.0 + 10.0)
        elif layer[edge.target] < layer[edge.source]:
            curve_y = max_node_bottom + 36.0 + back_index * 18.0
            start_x = source.x + source.width / 2.0 + back_start.get(index, 0.0)
            start_y = source.y + source.height
            end_x = target.x + target.width / 2.0 + back_end.get(index, 0.0)
            end_y = target.y + target.height
            path = (
                f"M {_fmt(start_x)} {_fmt(start_y)} C {_fmt(start_x)} {_fmt(curve_y)}, "
                f"{_fmt(end_x)} {_fmt(curve_y)}, {_fmt(end_x)} {_fmt(end_y)}"
            )
            mid_curve_y = 0.125 * (start_y + end_y) + 0.75 * curve_y
            canvas_bottom = max(canvas_bottom, curve_y + 14.0)
            if lines:
                center_x = (start_x + end_x) / 2.0
                center_y = mid_curve_y + 9.0 + label_height / 2.0
                label = _EdgeLabel(lines=lines, x=center_x, y=center_y)
                canvas_right = max(canvas_right, center_x + label_width / 2.0 + 10.0)
                canvas_bottom = max(canvas_bottom, center_y + label_height / 2.0 + 10.0)
            back_index += 1
        else:
            start_x = source.x + source.width
            start_y = source.y + source.height / 2.0 + same_start.get(index, 0.0)
            end_x = target.x + target.width
            end_y = target.y + target.height / 2.0 + same_end.get(index, 0.0)
            bulge_x = (
                max(source.x + source.width, target.x + target.width) + 36.0 + same_index * 22.0
            )
            path = (
                f"M {_fmt(start_x)} {_fmt(start_y)} C {_fmt(bulge_x)} {_fmt(start_y)}, "
                f"{_fmt(bulge_x)} {_fmt(end_y)}, {_fmt(end_x)} {_fmt(end_y)}"
            )
            if lines:
                center_x = bulge_x + 8.0 + label_width / 2.0
                center_y = (start_y + end_y) / 2.0
                label = _EdgeLabel(lines=lines, x=center_x, y=center_y)
                canvas_right = max(canvas_right, center_x + label_width / 2.0 + 10.0)
                canvas_bottom = max(canvas_bottom, center_y + label_height / 2.0 + 10.0)
            same_index += 1
        routes.append(
            _FlowEdgeRoute(
                index=index,
                source=edge.source,
                target=edge.target,
                path=path,
                label=label,
            )
        )

    width = max(canvas_right + 16.0, 240.0)
    height = max(canvas_bottom + 16.0, 120.0)
    prefix = _diagram_prefix("flow", schema)
    marker_id = _marker_id(prefix, "")

    group_parts = []
    for box in group_boxes:
        group_parts.append('<g class="structured-group">')
        group_parts.append(
            f'<rect class="structured-group-box" x="{_fmt(box.x)}" y="{_fmt(box.y)}" '
            f'width="{_fmt(box.width)}" height="{_fmt(box.height)}" rx="12"/>'
        )
        group_parts.append(
            _render_multiline_text(
                box.label_lines,
                box.x + 12.0,
                box.y + 18.0,
                "structured-group-label",
                anchor="start",
                line_height=14.0,
            )
        )
        group_parts.append("</g>")
    groups_svg = "".join(group_parts)

    edge_parts = []
    label_parts = []
    for route in routes:
        edge_parts.append(
            f'<path class="structured-edge" d="{route.path}" fill="none" '
            f'marker-end="url(#{_esc(marker_id)})" data-from="{_esc(route.source)}" '
            f'data-to="{_esc(route.target)}"/>'
        )
        if route.label is not None:
            label_parts.append(_edge_label_svg(route.label))
    edges_svg = "".join(edge_parts)
    labels_svg = "".join(label_parts)

    node_parts = []
    for node in schema.nodes:
        placement = placements[node.id]
        tone_class = f" tone-{node.tone}" if node.tone and node.tone != "normal" else ""
        center_x = placement.x + placement.width / 2.0
        node_parts.append(f'<g class="structured-node{tone_class}" data-node-id="{_esc(node.id)}">')
        node_parts.append(
            f'<rect class="structured-node-box" x="{_fmt(placement.x)}" '
            f'y="{_fmt(placement.y)}" width="{_fmt(placement.width)}" '
            f'height="{_fmt(placement.height)}" rx="11"/>'
        )
        node_parts.append(
            _render_multiline_text(
                placement.label_lines,
                center_x,
                placement.y + 22.0,
                "structured-node-label",
                line_height=16.0,
            )
        )
        if placement.desc_lines:
            node_parts.append(
                _render_multiline_text(
                    placement.desc_lines,
                    center_x,
                    placement.y + 25.0 + 16.0 * len(placement.label_lines),
                    "structured-node-description",
                    line_height=14.0,
                )
            )
        node_parts.append("</g>")
    nodes_svg = "".join(node_parts)

    svg = (
        f'<svg class="structured-flow-svg" viewBox="0 0 {_fmt(width)} {_fmt(height)}" '
        f'role="img" aria-label="{_esc(accessible)}" '
        'xmlns="http://www.w3.org/2000/svg">'
        f"<title>{escape(accessible)}</title>"
        f"{_marker_defs(prefix)}"
        f"{groups_svg}{edges_svg}{labels_svg}{nodes_svg}</svg>"
    )
    return (
        f'<div class="structured-diagram-visual structured-flow" role="img" '
        f'aria-label="{_esc(accessible)}">{svg}</div>'
    )


# ---------------------------------------------------------------------------
# Sequence diagram
# ---------------------------------------------------------------------------


@dataclass
class _SequenceRow:
    """Computed geometry for one sequence message row."""

    order: int
    message: SequenceMessageSchema
    lines: list[str]
    x1: float
    x2: float
    mid_x: float
    label_top: float
    label_height: float
    arrow_y: float


def _sequence_html(schema: StructuredDiagramSchema, accessible: str) -> str:
    """Render a sequence diagram as an inline SVG with lifelines and arrows."""
    participants = schema.participants
    centers: dict[str, float] = {}
    for index, participant in enumerate(participants):
        centers[participant.id] = (
            _SEQ_MARGIN + index * (_SEQ_COL_WIDTH + _SEQ_COL_GAP) + _SEQ_COL_WIDTH / 2.0
        )
    total_width = (
        _SEQ_MARGIN * 2.0
        + len(participants) * _SEQ_COL_WIDTH
        + (len(participants) - 1) * _SEQ_COL_GAP
    )
    participant_lines = {
        participant.id: _wrap_text(participant.label, _SEQ_LABEL_CHARS)
        for participant in participants
    }
    header_height = max(
        44.0,
        max(len(lines) for lines in participant_lines.values()) * 16.0 + 20.0,
    )
    header_top = 16.0
    header_bottom = header_top + header_height

    cursor = header_bottom + 16.0
    rows: list[_SequenceRow] = []
    tones: set[str] = set()
    for order, message in enumerate(schema.messages, start=1):
        x1 = centers[message.source]
        x2 = centers[message.target]
        span = abs(x2 - x1)
        max_chars = max(12, min(32, int(span / 7.4)))
        lines = _wrap_text(message.label, max_chars)
        label_height = len(lines) * 14.0 + 4.0
        label_top = cursor
        arrow_y = cursor + label_height + 14.0
        rows.append(
            _SequenceRow(
                order=order,
                message=message,
                lines=lines,
                x1=x1,
                x2=x2,
                mid_x=(x1 + x2) / 2.0,
                label_top=label_top,
                label_height=label_height,
                arrow_y=arrow_y,
            )
        )
        if message.tone and message.tone != "normal":
            tones.add(message.tone)
        cursor = arrow_y + 22.0
    bottom = (rows[-1].arrow_y + 18.0) if rows else header_bottom + 24.0
    height = bottom + 20.0
    prefix = _diagram_prefix("sequence", schema)

    lifeline_parts = [
        f'<line class="structured-lifeline" x1="{_fmt(centers[participant.id])}" '
        f'y1="{_fmt(header_bottom)}" x2="{_fmt(centers[participant.id])}" '
        f'y2="{_fmt(bottom)}" stroke-dasharray="5 5"/>'
        for participant in participants
    ]

    message_parts: list[str] = []
    for row in rows:
        message = row.message
        tone = message.tone if message.tone and message.tone != "normal" else ""
        is_response = message.kind == "response"
        group_class = "structured-message"
        if tone:
            group_class += f" tone-{tone}"
        if is_response:
            group_class += " is-response"
        line_class = "structured-message-arrow" + (" is-response" if is_response else "")
        marker_id = _marker_id(prefix, tone)
        sign = 1.0 if row.x2 >= row.x1 else -1.0
        start_x = row.x1 + sign * 4.0
        end_x = row.x2 - sign * 7.0
        dash_attr = ' stroke-dasharray="6 4"' if is_response else ""
        label_width = max((_text_width(line, 12.0) for line in row.lines), default=0.0) + 12.0
        badge_x = row.x1 + sign * 18.0
        message_parts.append(
            f'<g class="{group_class}" data-order="{row.order}" '
            f'data-from="{_esc(message.source)}" data-to="{_esc(message.target)}">'
        )
        message_parts.append(
            f'<line class="{line_class}" x1="{_fmt(start_x)}" y1="{_fmt(row.arrow_y)}" '
            f'x2="{_fmt(end_x)}" y2="{_fmt(row.arrow_y)}"{dash_attr} '
            f'marker-end="url(#{_esc(marker_id)})"/>'
        )
        message_parts.append(
            f'<rect class="structured-message-label-bg" '
            f'x="{_fmt(row.mid_x - label_width / 2.0)}" y="{_fmt(row.label_top)}" '
            f'width="{_fmt(label_width)}" height="{_fmt(row.label_height)}" rx="5"/>'
        )
        message_parts.append(
            _render_multiline_text(
                row.lines,
                row.mid_x,
                row.label_top + 13.0,
                "structured-message-label",
                line_height=14.0,
            )
        )
        message_parts.append(
            f'<circle class="structured-message-badge" cx="{_fmt(badge_x)}" '
            f'cy="{_fmt(row.arrow_y)}" r="9"/>'
        )
        message_parts.append(
            f'<text class="structured-message-order" x="{_fmt(badge_x)}" '
            f'y="{_fmt(row.arrow_y + 4.0)}" text-anchor="middle">{row.order}</text>'
        )
        message_parts.append("</g>")
    messages_svg = "".join(message_parts)

    participant_parts: list[str] = []
    for participant in participants:
        center_x = centers[participant.id]
        left = center_x - _SEQ_COL_WIDTH / 2.0
        lines = participant_lines[participant.id]
        first_baseline = header_top + (header_height - len(lines) * 16.0) / 2.0 + 12.0
        participant_parts.append(
            f'<g class="structured-participant" '
            f'data-participant-id="{_esc(participant.id)}">'
            f"<title>{escape(participant.label)}</title>"
            f'<rect class="structured-participant-box" x="{_fmt(left)}" '
            f'y="{_fmt(header_top)}" width="{_fmt(_SEQ_COL_WIDTH)}" '
            f'height="{_fmt(header_height)}" rx="10"/>'
        )
        participant_parts.append(
            _render_multiline_text(
                lines,
                center_x,
                first_baseline,
                "structured-participant-label",
                line_height=16.0,
            )
        )
        participant_parts.append("</g>")
    participants_svg = "".join(participant_parts)

    svg = (
        f'<svg class="structured-sequence-svg" viewBox="0 0 {_fmt(total_width)} '
        f'{_fmt(height)}" role="img" aria-label="{_esc(accessible)}" '
        'xmlns="http://www.w3.org/2000/svg">'
        f"<title>{escape(accessible)}</title>"
        f"{_marker_defs(prefix, tuple(tones))}"
        f"{''.join(lifeline_parts)}{messages_svg}{participants_svg}</svg>"
    )
    return (
        f'<div class="structured-diagram-visual structured-sequence" role="img" '
        f'aria-label="{_esc(accessible)}">{svg}</div>'
    )


# ---------------------------------------------------------------------------
# Step trace
# ---------------------------------------------------------------------------


def _trace_metric(text: str) -> int | None:
    """Return the first integer in a state label when present."""
    match = re.search(r"\d+", text)
    return int(match.group(0)) if match else None


def _meter_html(value: int | None, maximum: int | None) -> str:
    """Render a compact dot meter when the numeric state scale is small."""
    if value is None or maximum is None or not 1 <= maximum <= 12:
        return ""
    filled = max(0, min(value, maximum))
    dots = "".join(
        f'<span class="structured-meter-dot{" is-filled" if index < filled else ""}"></span>'
        for index in range(maximum)
    )
    return f'<span class="structured-meter" aria-hidden="true">{dots}</span>'


def _outcome_tone(outcome: str) -> str:
    """Infer a success/failure tone from outcome wording."""
    if _FAILURE_OUTCOME_RE.search(outcome):
        return "failure"
    if _SUCCESS_OUTCOME_RE.search(outcome):
        return "success"
    return ""


def _delta_html(previous: int | None, current: int | None) -> str:
    """Render a state-change indicator from two parsed metrics."""
    if previous is None or current is None:
        return '<span class="structured-delta is-same">→</span>'
    delta = current - previous
    if delta > 0:
        css_class, arrow, text = "is-up", "↑", f"+{delta}"
    elif delta < 0:
        css_class, arrow, text = "is-down", "↓", str(delta)
    else:
        css_class, arrow, text = "is-same", "→", "0"
    return (
        f'<span class="structured-delta {css_class}">{arrow} {text}</span> '
        f'<span class="structured-delta-values">{previous} → {current}</span>'
    )


def _step_trace_html(schema: StructuredDiagramSchema, accessible: str) -> str:
    """Render a step trace as a timeline table with meters and outcome badge."""
    state_texts = [schema.initial_state, *(event.state for event in schema.events)]
    metrics = [_trace_metric(text) for text in state_texts]
    known = [value for value in metrics if value is not None]
    maximum = max(known) if known else None

    initial_meter = _meter_html(metrics[0], maximum)
    rows: list[str] = []
    for index, event in enumerate(schema.events):
        current_metric = metrics[index + 1]
        previous_metric = metrics[index]
        current_meter = _meter_html(current_metric, maximum)
        rows.append(
            '<tr class="structured-event-row">'
            f'<td class="structured-event-index">{index + 1}</td>'
            f'<td class="structured-event-label">{escape(event.label)}</td>'
            f'<td class="structured-event-state">{escape(event.state)}'
            f"{current_meter}</td>"
            f'<td class="structured-delta-cell">'
            f"{_delta_html(previous_metric, current_metric)}</td>"
            "</tr>"
        )
    table = (
        '<table class="structured-trace-table">'
        "<thead><tr>"
        '<th scope="col">#</th><th scope="col">Event</th>'
        '<th scope="col">State after</th><th scope="col">Change</th>'
        "</tr></thead>"
        f"<tbody>{''.join(rows)}</tbody></table>"
    )
    final_meter = _meter_html(metrics[-1], maximum)
    tone = _outcome_tone(schema.outcome)
    tone_class = f" tone-{tone}" if tone else ""
    badge = ""
    if tone == "success":
        badge = ' <span class="structured-outcome-badge tone-success">Success</span>'
    elif tone == "failure":
        badge = ' <span class="structured-outcome-badge tone-failure">Failure</span>'
    return (
        f'<div class="structured-diagram-visual structured-trace" role="img" '
        f'aria-label="{_esc(accessible)}">'
        '<p class="structured-state structured-initial-state">'
        f"<strong>Initial state:</strong> {escape(schema.initial_state)}"
        f"{initial_meter}</p>"
        f"{table}"
        '<p class="structured-state structured-final-state">'
        f"<strong>Final state:</strong> {escape(schema.resulting_state)}"
        f"{final_meter}</p>"
        f'<p class="structured-outcome{tone_class}">'
        f"<strong>Outcome:</strong> {escape(schema.outcome)}{badge}</p>"
        "</div>"
    )


# ---------------------------------------------------------------------------
# Hash ring
# ---------------------------------------------------------------------------


def _polar(angle: float, radius: float, center: float = _RING_CENTER) -> tuple[float, float]:
    """Compute an SVG point for a clockwise angle from 12 o'clock."""
    radians = math.radians(angle)
    return (
        round(center + radius * math.sin(radians), 2),
        round(center - radius * math.cos(radians), 2),
    )


def _near_levels(positions: list[int], *, threshold: float) -> list[int]:
    """Assign radial label offset levels for angularly close positions."""
    levels: list[int] = []
    for index, position in enumerate(positions):
        level = 0
        for previous_index in range(index):
            diff = abs(position - positions[previous_index])
            diff = min(diff, 360 - diff)
            if diff <= threshold:
                level = max(level, levels[previous_index] + 1)
        levels.append(level)
    return levels


def _previous_owner(schema: StructuredDiagramSchema, position: int) -> str:
    """Return the owner before failure, including a now-unavailable server."""
    servers = list(schema.servers)
    if schema.direction == "clockwise":
        candidates = sorted(
            (server for server in servers if server.position >= position),
            key=lambda server: server.position,
        )
        if candidates:
            return candidates[0].id
        return min(servers, key=lambda server: server.position).id
    candidates = sorted(
        (server for server in servers if server.position <= position),
        key=lambda server: server.position,
        reverse=True,
    )
    if candidates:
        return candidates[0].id
    return max(servers, key=lambda server: server.position).id


def _ring_marker_defs(prefix: str) -> str:
    """Render owner-link and direction-arrow marker definitions for a ring."""
    return (
        "<defs>"
        f'<marker id="{_esc(prefix)}-arrow" viewBox="0 0 10 10" refX="9" refY="5" '
        'markerWidth="7" markerHeight="7" orient="auto">'
        '<path class="structured-arrow-head" d="M0,0 L10,5 L0,10 Z"/></marker>'
        f'<marker id="{_esc(prefix)}-dir-arrow" viewBox="0 0 10 10" refX="9" '
        'refY="5" markerWidth="7" markerHeight="7" orient="auto">'
        '<path class="structured-ring-direction-head" d="M0,0 L10,5 L0,10 Z"/></marker>'
        "</defs>"
    )


def _ring_html(schema: StructuredDiagramSchema, accessible: str) -> str:
    """Render a hash ring with direction, owner link, and failure annotations."""
    prefix = _diagram_prefix("ring", schema)
    server_labels = {server.id: server.label for server in schema.servers}
    unavailable_id = schema.unavailable
    server_levels = _near_levels([server.position for server in schema.servers], threshold=18.0)
    key_levels = _near_levels([key.position for key in schema.keys], threshold=16.0)
    owner_id = schema.keys[0].owner
    owner_server = next(server for server in schema.servers if server.id == owner_id)

    parts: list[str] = [
        f'<svg class="structured-ring" viewBox="0 0 {_fmt(_RING_VIEW)} '
        f'{_fmt(_RING_VIEW)}" role="img" aria-label="{_esc(accessible)}" '
        f'data-direction="{schema.direction}" '
        'xmlns="http://www.w3.org/2000/svg">',
        f"<title>{escape(accessible)}</title>",
        _ring_marker_defs(prefix),
        f'<circle class="structured-ring-track" cx="{_fmt(_RING_CENTER)}" '
        f'cy="{_fmt(_RING_CENTER)}" r="{_fmt(_RING_SERVER_RADIUS)}"/>',
        f'<circle class="structured-ring-inner" cx="{_fmt(_RING_CENTER)}" '
        f'cy="{_fmt(_RING_CENTER)}" r="{_fmt(_RING_KEY_RADIUS)}"/>',
    ]

    # Direction arcs: two curved arrows around the ring in the configured direction.
    direction_radius = 126.0
    for start_angle in (20.0, 200.0):
        if schema.direction == "clockwise":
            angle_a, angle_b, sweep = start_angle, start_angle + 44.0, 1
        else:
            angle_a, angle_b, sweep = start_angle + 44.0, start_angle, 0
        x1, y1 = _polar(angle_a, direction_radius)
        x2, y2 = _polar(angle_b, direction_radius)
        arc_path = (
            f"M {_fmt(x1)} {_fmt(y1)} A {_fmt(direction_radius)} "
            f"{_fmt(direction_radius)} 0 0 {sweep} {_fmt(x2)} {_fmt(y2)}"
        )
        parts.append(
            f'<path class="structured-ring-direction-arc" d="{arc_path}" fill="none" '
            f'marker-end="url(#{_esc(prefix)}-dir-arrow)"/>'
        )

    # Highlight the ownership link for the first key to its owner.
    first_key = schema.keys[0]
    start_x, start_y = _polar(first_key.position, _RING_KEY_RADIUS + 12.0)
    end_x, end_y = _polar(owner_server.position, _RING_SERVER_RADIUS - 22.0)
    if schema.direction == "clockwise":
        span = (owner_server.position - first_key.position) % 360
        sign = 1.0
    else:
        span = (first_key.position - owner_server.position) % 360
        sign = -1.0
    if span == 0:
        control_x = (start_x + end_x) / 2.0
        control_y = (start_y + end_y) / 2.0
    else:
        mid_angle = (first_key.position + sign * span / 2.0) % 360
        control_x, control_y = _polar(mid_angle, _RING_SERVER_RADIUS + 10.0)
    owner_path = (
        f"M {_fmt(start_x)} {_fmt(start_y)} Q {_fmt(control_x)} {_fmt(control_y)}, "
        f"{_fmt(end_x)} {_fmt(end_y)}"
    )
    parts.append(
        f'<path class="structured-ring-owner-link" d="{owner_path}" fill="none" '
        f'marker-end="url(#{_esc(prefix)}-arrow)" data-key-id="{_esc(first_key.id)}" '
        f'data-owner="{_esc(owner_id)}"/>'
    )
    owner_label_lines = _wrap_text(f"{first_key.label} → {owner_server.label}", 16, max_lines=3)
    owner_label_x = 0.25 * start_x + 0.5 * control_x + 0.25 * end_x
    owner_label_y = 0.25 * start_y + 0.5 * control_y + 0.25 * end_y

    # Keys.
    moved_by_id: dict[str, tuple[str, str, str]] = {}
    if unavailable_id:
        for key in schema.keys:
            previous_id = _previous_owner(schema, key.position)
            if previous_id != key.owner:
                previous_label = server_labels.get(previous_id, previous_id)
                new_label = server_labels.get(key.owner, key.owner)
                moved_by_id[key.id] = (previous_id, previous_label, new_label)

    key_parts: list[str] = []
    for index, key in enumerate(schema.keys, start=1):
        x, y = _polar(key.position, _RING_KEY_RADIUS)
        level = min(key_levels[index - 1], 3)
        label_radius = max(26.0, _RING_KEY_RADIUS - 30.0 - level * 15.0)
        label_x, label_y = _polar(key.position, label_radius)
        classes = "structured-ring-key"
        moved = moved_by_id.get(key.id)
        if moved is not None:
            classes += " is-moved"
        owner_label = server_labels.get(key.owner, key.owner)
        attrs = (
            f' data-key-id="{_esc(key.id)}" data-owner="{_esc(key.owner)}"'
            f' data-position="{key.position}"'
        )
        if moved is not None:
            attrs += f' data-previous-owner="{_esc(moved[0])}"'
        if moved is not None:
            title = f"{key.label} at {key.position}°: was {moved[1]} -> now {moved[2]}"
        else:
            title = f"{key.label} at {key.position}° owned by {owner_label}"
        key_parts.append(f'<g class="{classes}"{attrs}>')
        key_parts.append(f"<title>{escape(title)}</title>")
        key_parts.append(
            f'<circle class="structured-ring-key-circle" cx="{_fmt(x)}" cy="{_fmt(y)}" r="11"/>'
        )
        key_parts.append(
            f'<text class="structured-ring-key-marker" x="{_fmt(x)}" '
            f'y="{_fmt(y + 4.0)}" text-anchor="middle">K{index}</text>'
        )
        label_lines = _wrap_text(key.label, 12, max_lines=3)
        first_baseline = label_y - (len(label_lines) - 1) * 7.0 + 4.0
        key_parts.append(
            _render_multiline_text(
                label_lines,
                label_x,
                first_baseline,
                "structured-ring-key-label",
                line_height=14.0,
                extra_attrs=f' data-label-offset="{level}"',
            )
        )
        key_parts.append("</g>")
    keys_svg = "".join(key_parts)

    # Servers.
    server_parts: list[str] = []
    for index, server in enumerate(schema.servers, start=1):
        x, y = _polar(server.position, _RING_SERVER_RADIUS)
        level = min(server_levels[index - 1], 3)
        label_radius = _RING_SERVER_LABEL_RADIUS + level * 18.0
        label_x, label_y = _polar(server.position, label_radius)
        unavailable = server.id == unavailable_id
        classes = "structured-ring-server"
        if unavailable:
            classes += " is-unavailable"
        if server.id == owner_id:
            classes += " is-owner-highlight"
        attrs = f' data-server-id="{_esc(server.id)}" data-position="{server.position}"'
        if server.id == owner_id:
            attrs += ' data-highlighted="true"'
        server_parts.append(f'<g class="{classes}"{attrs}>')
        server_parts.append(f"<title>{escape(server.label)}</title>")
        dash_attr = ' stroke-dasharray="4 3"' if unavailable else ""
        server_parts.append(
            f'<circle class="structured-ring-server-circle" cx="{_fmt(x)}" '
            f'cy="{_fmt(y)}" r="20"{dash_attr}/>'
        )
        server_parts.append(
            f'<text class="structured-ring-server-marker" x="{_fmt(x)}" '
            f'y="{_fmt(y + 4.0)}" text-anchor="middle">S{index}</text>'
        )
        if unavailable:
            server_parts.append(
                f'<line class="structured-ring-unavailable-slash" '
                f'x1="{_fmt(x - 12.0)}" y1="{_fmt(y - 12.0)}" '
                f'x2="{_fmt(x + 12.0)}" y2="{_fmt(y + 12.0)}"/>'
            )
        label_lines = _wrap_text(server.label, 13, max_lines=3)
        anchor = (
            "start"
            if label_x > _RING_CENTER + 12.0
            else "end"
            if label_x < _RING_CENTER - 12.0
            else "middle"
        )
        first_baseline = label_y - (len(label_lines) - 1) * 7.0 + 4.0
        server_parts.append(
            _render_multiline_text(
                label_lines,
                label_x,
                first_baseline,
                "structured-ring-server-label",
                anchor=anchor,
                line_height=14.0,
                extra_attrs=f' data-label-offset="{level}"',
            )
        )
        if unavailable:
            tag_y = first_baseline + (len(label_lines) - 1) * 14.0 + 14.0
            server_parts.append(
                f'<text class="structured-ring-unavailable-label" '
                f'x="{_fmt(label_x)}" y="{_fmt(tag_y)}" '
                f'text-anchor="{anchor}">unavailable</text>'
            )
        server_parts.append("</g>")
    servers_svg = "".join(server_parts)

    owner_label_svg = _render_multiline_text(
        owner_label_lines,
        owner_label_x,
        owner_label_y - (len(owner_label_lines) - 1) * 7.0 + 4.0,
        "structured-ring-owner-label",
        line_height=14.0,
        extra_attrs=f' data-owner="{_esc(owner_id)}"',
    )
    direction_svg = (
        f'<text class="structured-ring-direction" x="{_fmt(_RING_CENTER)}" '
        f'y="{_fmt(_RING_CENTER + 4.0)}" text-anchor="middle">'
        f"{schema.direction}</text>"
    )
    svg = f"{''.join(parts)}{keys_svg}{servers_svg}{owner_label_svg}{direction_svg}</svg>"

    legend_servers = "".join(
        f"<li>S{index}: {escape(server.label)}"
        + (" (unavailable)" if server.id == unavailable_id else "")
        + f" at {server.position}°</li>"
        for index, server in enumerate(schema.servers, start=1)
    )
    legend_key_items: list[str] = []
    change_bits: list[str] = []
    for index, key in enumerate(schema.keys, start=1):
        owner_label = server_labels.get(key.owner, key.owner)
        moved = moved_by_id.get(key.id)
        suffix = ""
        if moved is not None:
            suffix = f" (was {escape(moved[1])} -> now {escape(moved[2])})"
            change_bits.append(
                f"{escape(key.label)}: was {escape(moved[1])} -> now {escape(moved[2])}"
            )
        legend_key_items.append(
            f"<li>K{index}: {escape(key.label)} at {key.position}° → owned by "
            f"{escape(owner_label)}{suffix}</li>"
        )
    change_html = (
        '<p class="structured-ring-change"><strong>Ownership change:</strong> '
        + "; ".join(change_bits)
        + "</p>"
        if change_bits
        else ""
    )
    return (
        '<div class="structured-diagram-visual structured-ring-wrap">'
        f"{svg}"
        '<div class="structured-ring-legend">'
        f"<p><strong>Servers</strong></p><ul>{legend_servers}</ul>"
        f"<p><strong>Keys ({schema.direction} owner)</strong></p>"
        f"<ul>{''.join(legend_key_items)}</ul>{change_html}</div></div>"
    )


def render_structured_diagram(raw: object) -> str:
    """Validate and render one structured diagram as safe static HTML.

    Args:
        raw: Structured diagram dict.

    Returns:
        HTML fragment (escaped labels, shared diagram CSS classes) or an empty
        string when the payload is invalid.
    """
    normalized = normalize_structured_diagram(raw)
    if normalized is None:
        return ""
    schema = StructuredDiagramSchema.model_validate(normalized)
    accessible = structured_diagram_plain_text(schema)
    if schema.kind == "flow":
        return _flow_html(schema, accessible)
    if schema.kind == "sequence":
        return _sequence_html(schema, accessible)
    if schema.kind == "step_trace":
        return _step_trace_html(schema, accessible)
    return _ring_html(schema, accessible)
