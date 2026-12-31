/* Pure deterministic layout helpers for structured diagrams.
 *
 * Responsibilities:
 * - Compute layered top-to-bottom node/edge/group geometry for flow diagrams
 *   without external layout dependencies, including cycle-safe back-edge
 *   routing and collision-avoiding edge label boxes.
 * - Compute participant/lifeline/message geometry for sequence diagrams.
 * - Provide ring label-collision offsets and compact marker text helpers.
 *
 * Boundaries:
 * - Pure functions over normalized diagram data; no React, DOM, SVG rendering,
 *   measurement APIs, or external layout packages. */

import type {
  StructuredFlowEdge,
  StructuredFlowNode,
  StructuredSequenceMessage,
  StructuredDiagram,
  StructuredTone,
} from "../types";

export type FlowDiagramData = Extract<StructuredDiagram, { kind: "flow" }>;
export type SequenceDiagramData = Extract<StructuredDiagram, { kind: "sequence" }>;

export interface LayoutPoint {
  x: number;
  y: number;
}

export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowLayoutNode extends LayoutRect {
  id: string;
  label: string;
  description?: string;
  group?: string;
  tone?: StructuredTone;
  labelLines: string[];
  descriptionLines: string[];
  labelX: number;
  labelY: number;
  descriptionY?: number;
  layer: number;
  indexInLayer: number;
}

export interface FlowLayoutGroup extends LayoutRect {
  id: string;
  label: string;
  nodeIds: string[];
  labelX: number;
  labelY: number;
}

export interface FlowLayoutEdge {
  from: string;
  to: string;
  label?: string;
  labelLines: string[];
  labelBox?: LayoutRect;
  points: LayoutPoint[];
  path: string;
  isBackEdge: boolean;
}

export interface FlowLayout {
  nodes: FlowLayoutNode[];
  edges: FlowLayoutEdge[];
  groups: FlowLayoutGroup[];
  layers: string[][];
  width: number;
  height: number;
  viewBox: string;
}

export const FLOW_NODE_MIN_WIDTH = 120;
export const FLOW_NODE_MAX_WIDTH = 220;
export const FLOW_LABEL_MAX_CHARS = 22;
export const FLOW_EDGE_LABEL_LINE_HEIGHT = 13;
export const FLOW_EDGE_LABEL_PAD_X = 6;
export const FLOW_EDGE_LABEL_PAD_Y = 3;
export const FLOW_NODE_LABEL_LINE_HEIGHT = 17;
export const FLOW_NODE_DESC_LINE_HEIGHT = 14;
export const FLOW_MIN_WIDTH = 560;

const NODE_CHAR_WIDTH = 8.2;
const NODE_DESC_CHAR_WIDTH = 6.2;
const NODE_PAD_X = 14;
const NODE_PAD_Y = 12;
const NODE_LABEL_LINE_HEIGHT = FLOW_NODE_LABEL_LINE_HEIGHT;
const NODE_DESC_LINE_HEIGHT = FLOW_NODE_DESC_LINE_HEIGHT;
const NODE_DESC_GAP = 4;
const NODE_COL_GAP = 44;
const LAYER_GAP = 76;
const CANVAS_PADDING = 24;
const GROUP_PAD_X = 14;
const GROUP_PAD_TOP = 26;
const GROUP_PAD_BOTTOM = 14;
const EDGE_STUB = 18;
const BACK_EDGE_CHANNEL = 28;
const BACK_EDGE_CHANNEL_STEP = 18;
const EDGE_LABEL_MAX_CHARS = 24;
const EDGE_LABEL_CHAR_WIDTH = 6.2;
const EDGE_LABEL_GAP = 6;

/** Clamp a numeric value to a closed range. */
function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

/** Round a coordinate for compact deterministic SVG path output. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Wrap text into lines no longer than `maxChars`, breaking long words.
 *
 * Args:
 *   text: Source text to wrap; whitespace runs are collapsed by word splitting.
 *   maxChars: Maximum characters per line (at least 1).
 *
 * Returns:
 *   Wrapped lines; empty input yields an empty array. Joining lines with a
 *   single space reconstructs all words (long words are split without loss).
 */
export function wrapText(text: string, maxChars: number): string[] {
  const limit = Math.max(1, Math.floor(maxChars));
  const words = String(text ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    let remaining = word;
    while (remaining.length > limit) {
      if (current) {
        lines.push(current);
        current = "";
      }
      lines.push(remaining.slice(0, limit));
      remaining = remaining.slice(limit);
    }
    if (!remaining) continue;
    if (!current) {
      current = remaining;
    } else if (current.length + 1 + remaining.length <= limit) {
      current += ` ${remaining}`;
    } else {
      lines.push(current);
      current = remaining;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Return true when two rectangles overlap (touching edges do not count). */
function rectsOverlap(left: LayoutRect, right: LayoutRect): boolean {
  return (
    left.x < right.x + right.width &&
    right.x < left.x + left.width &&
    left.y < right.y + right.height &&
    right.y < left.y + left.height
  );
}

/** Expand a rectangle on every side by a padding amount. */
function expandRect(rect: LayoutRect, padding: number): LayoutRect {
  return {
    x: rect.x - padding,
    y: rect.y - padding,
    width: rect.width + padding * 2,
    height: rect.height + padding * 2,
  };
}

/**
 * Classify DFS back edges so cycles can be layered as a DAG.
 *
 * Args:
 *   nodeIds: Node ids in deterministic input order.
 *   edges: Directed flow edges in input order.
 *
 * Returns:
 *   Set of edge indices that close a cycle during depth-first traversal.
 */
function findBackEdgeIndices(nodeIds: string[], edges: StructuredFlowEdge[]): Set<number> {
  const outgoing = new Map<string, Array<{ target: string; edgeIndex: number }>>();
  for (const id of nodeIds) outgoing.set(id, []);
  edges.forEach((edge, edgeIndex) => {
    const list = outgoing.get(edge.from);
    if (list) list.push({ target: edge.to, edgeIndex });
  });
  const state = new Map<string, 0 | 1 | 2>();
  for (const id of nodeIds) state.set(id, 0);
  const backEdges = new Set<number>();
  const visit = (nodeId: string): void => {
    state.set(nodeId, 1);
    for (const { target, edgeIndex } of outgoing.get(nodeId) ?? []) {
      const targetState = state.get(target) ?? 0;
      if (targetState === 1) {
        backEdges.add(edgeIndex);
      } else if (targetState === 0) {
        visit(target);
      }
    }
    state.set(nodeId, 2);
  };
  for (const id of nodeIds) {
    if ((state.get(id) ?? 0) === 0) visit(id);
  }
  return backEdges;
}

/**
 * Assign longest-path layers using only forward (non-back) edges.
 *
 * Args:
 *   nodeIds: Node ids in input order.
 *   edges: Flow edges.
 *   backEdges: Edge indices removed to break cycles.
 *
 * Returns:
 *   Map from node id to zero-based layer index.
 */
function assignLayers(
  nodeIds: string[],
  edges: StructuredFlowEdge[],
  backEdges: Set<number>,
): Map<string, number> {
  const layers = new Map<string, number>();
  for (const id of nodeIds) layers.set(id, 0);
  const forward = edges.filter((_edge, index) => !backEdges.has(index));
  // The forward edge set is acyclic, so at most nodeIds.length relaxations
  // converge; the bounded loop also guards against malformed cyclic callers.
  for (let pass = 0; pass < nodeIds.length; pass++) {
    let changed = false;
    for (const edge of forward) {
      const candidate = (layers.get(edge.from) ?? 0) + 1;
      if (candidate > (layers.get(edge.to) ?? 0)) {
        layers.set(edge.to, candidate);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return layers;
}

/** Measure a flow node's wrapped text and rounded card dimensions. */
function measureFlowNode(node: StructuredFlowNode): {
  labelLines: string[];
  descriptionLines: string[];
  width: number;
  height: number;
} {
  const labelLines = wrapText(node.label, FLOW_LABEL_MAX_CHARS);
  const longest = Math.max(1, ...labelLines.map((line) => line.length));
  const width = clamp(
    Math.ceil(longest * NODE_CHAR_WIDTH) + NODE_PAD_X * 2,
    FLOW_NODE_MIN_WIDTH,
    FLOW_NODE_MAX_WIDTH,
  );
  const descriptionWidth = Math.max(10, Math.floor((width - NODE_PAD_X * 2) / NODE_DESC_CHAR_WIDTH));
  const descriptionLines = node.description
    ? wrapText(node.description, descriptionWidth)
    : [];
  const labelHeight = labelLines.length * NODE_LABEL_LINE_HEIGHT;
  const descriptionHeight = descriptionLines.length
    ? NODE_DESC_GAP + descriptionLines.length * NODE_DESC_LINE_HEIGHT
    : 0;
  const height = NODE_PAD_Y * 2 + labelHeight + descriptionHeight;
  return { labelLines, descriptionLines, width, height };
}

/** Compute an orthogonal point list for one edge. */
function routeFlowEdge(
  from: FlowLayoutNode,
  to: FlowLayoutNode,
  mode: "forward" | "same_layer" | "back",
  channelX = 0,
): LayoutPoint[] {
  if (mode === "forward") {
    const sourceX = from.x + from.width / 2;
    const sourceY = from.y + from.height;
    const targetX = to.x + to.width / 2;
    const targetY = to.y;
    if (Math.abs(sourceX - targetX) < 0.5) {
      return [
        { x: sourceX, y: sourceY },
        { x: targetX, y: targetY },
      ];
    }
    const turnY = sourceY + EDGE_STUB;
    return [
      { x: sourceX, y: sourceY },
      { x: sourceX, y: turnY },
      { x: targetX, y: turnY },
      { x: targetX, y: targetY },
    ];
  }
  if (mode === "same_layer") {
    const sourceX = from.x + from.width / 2;
    const sourceY = from.y + from.height;
    const targetX = to.x + to.width / 2;
    const targetY = to.y + to.height;
    const dipY = Math.max(sourceY, targetY) + EDGE_STUB;
    return [
      { x: sourceX, y: sourceY },
      { x: sourceX, y: dipY },
      { x: targetX, y: dipY },
      { x: targetX, y: targetY },
    ];
  }
  const sourceX = from.x + from.width;
  const sourceY = from.y + from.height / 2;
  const targetX = to.x + to.width;
  const targetY = to.y + to.height / 2;
  return [
    { x: sourceX, y: sourceY },
    { x: channelX, y: sourceY },
    { x: channelX, y: targetY },
    { x: targetX, y: targetY },
  ];
}

/** Find the geometric midpoint and dominant orientation of an orthogonal route. */
function routeMidpoint(points: LayoutPoint[]): {
  point: LayoutPoint;
  orientation: "horizontal" | "vertical";
} {
  if (points.length === 0) return { point: { x: 0, y: 0 }, orientation: "horizontal" };
  const lengths: number[] = [];
  let total = 0;
  for (let index = 1; index < points.length; index++) {
    const length = Math.hypot(
      points[index].x - points[index - 1].x,
      points[index].y - points[index - 1].y,
    );
    lengths.push(length);
    total += length;
  }
  if (total === 0 || points.length === 1) {
    return { point: points[0], orientation: "horizontal" };
  }
  const half = total / 2;
  let traversed = 0;
  for (let index = 1; index < points.length; index++) {
    const length = lengths[index - 1];
    if (traversed + length >= half || index === points.length - 1) {
      const ratio = length === 0 ? 0 : (half - traversed) / length;
      const start = points[index - 1];
      const end = points[index];
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      return {
        point: { x: start.x + dx * ratio, y: start.y + dy * ratio },
        orientation: Math.abs(dx) >= Math.abs(dy) ? "horizontal" : "vertical",
      };
    }
    traversed += length;
  }
  return { point: points[points.length - 1], orientation: "horizontal" };
}

/** Place an edge label near its route midpoint, nudging off nodes/labels. */
function placeEdgeLabel(
  anchor: LayoutPoint,
  orientation: "horizontal" | "vertical",
  width: number,
  height: number,
  obstacles: LayoutRect[],
): LayoutRect {
  const expanded = obstacles.map((rect) => expandRect(rect, 4));
  const horizontalCandidates: Array<[number, number]> = [
    [0, -(EDGE_LABEL_GAP + height / 2)],
    [0, EDGE_LABEL_GAP + height / 2],
    [0, -(EDGE_LABEL_GAP + height / 2 + 16)],
    [0, EDGE_LABEL_GAP + height / 2 + 16],
    [0, -(EDGE_LABEL_GAP + height / 2 + 32)],
    [0, EDGE_LABEL_GAP + height / 2 + 32],
    [0, 0],
    [20, -(EDGE_LABEL_GAP + height / 2)],
    [-20, -(EDGE_LABEL_GAP + height / 2)],
  ];
  const verticalCandidates: Array<[number, number]> = [
    [EDGE_LABEL_GAP + width / 2, 0],
    [-(EDGE_LABEL_GAP + width / 2), 0],
    [EDGE_LABEL_GAP + width / 2 + 16, 0],
    [-(EDGE_LABEL_GAP + width / 2 + 16), 0],
    [EDGE_LABEL_GAP + width / 2 + 32, 0],
    [-(EDGE_LABEL_GAP + width / 2 + 32), 0],
    [0, 0],
    [EDGE_LABEL_GAP + width / 2, 18],
    [EDGE_LABEL_GAP + width / 2, -18],
  ];
  const candidates = orientation === "horizontal" ? horizontalCandidates : verticalCandidates;
  let fallback: LayoutRect | null = null;
  for (const [dx, dy] of candidates) {
    const rect: LayoutRect = {
      x: anchor.x + dx - width / 2,
      y: anchor.y + dy - height / 2,
      width,
      height,
    };
    if (!fallback) fallback = rect;
    if (!expanded.some((obstacle) => rectsOverlap(rect, obstacle))) return rect;
  }
  return fallback ?? { x: anchor.x, y: anchor.y, width, height };
}

/** Convert a point list into a compact SVG path string. */
function pointsToPath(points: LayoutPoint[]): string {
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${round2(point.x)} ${round2(point.y)}`)
    .join(" ");
}

/**
 * Lay out a flow diagram top-to-bottom with deterministic layered geometry.
 *
 * Args:
 *   diagram: Normalized flow diagram.
 *
 * Returns:
 *   Node, edge, and group geometry plus a padded viewBox. Coordinates are
 *   deterministic for the same input, cycles are routed as side back-edges,
 *   and all geometry is shifted into non-negative SVG space.
 */
export function layoutFlowDiagram(diagram: FlowDiagramData): FlowLayout {
  const nodeIds = diagram.nodes.map((node) => node.id);
  const nodeById = new Map(diagram.nodes.map((node) => [node.id, node]));
  const backEdges = findBackEdgeIndices(nodeIds, diagram.edges);
  const layerByNode = assignLayers(nodeIds, diagram.edges, backEdges);
  const maxLayer = Math.max(0, ...nodeIds.map((id) => layerByNode.get(id) ?? 0));
  const inputOrder = new Map(nodeIds.map((id, index) => [id, index]));
  const groupOrder = new Map((diagram.groups ?? []).map((group, index) => [group.id, index]));
  const ungroupedRank = diagram.groups?.length ?? 0;

  const layerBuckets: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of nodeIds) layerBuckets[layerByNode.get(id) ?? 0].push(id);
  for (const bucket of layerBuckets) {
    bucket.sort((left, right) => {
      const leftGroup = nodeById.get(left)?.group;
      const rightGroup = nodeById.get(right)?.group;
      const leftRank =
        leftGroup !== undefined && groupOrder.has(leftGroup)
          ? (groupOrder.get(leftGroup) ?? ungroupedRank)
          : ungroupedRank;
      const rightRank =
        rightGroup !== undefined && groupOrder.has(rightGroup)
          ? (groupOrder.get(rightGroup) ?? ungroupedRank)
          : ungroupedRank;
      if (leftRank !== rightRank) return leftRank - rightRank;
      return (inputOrder.get(left) ?? 0) - (inputOrder.get(right) ?? 0);
    });
  }

  const measured = new Map<string, ReturnType<typeof measureFlowNode>>();
  for (const node of diagram.nodes) measured.set(node.id, measureFlowNode(node));
  const rowWidths = layerBuckets.map((ids) => {
    const widths = ids.map((id) => measured.get(id)?.width ?? FLOW_NODE_MIN_WIDTH);
    return widths.reduce((sum, width) => sum + width, 0) + Math.max(0, ids.length - 1) * NODE_COL_GAP;
  });
  const rowHeights = layerBuckets.map((ids) =>
    Math.max(0, ...ids.map((id) => measured.get(id)?.height ?? 0)),
  );
  const maxRowWidth = Math.max(1, ...rowWidths);

  const layoutById = new Map<string, FlowLayoutNode>();
  let cursorY = 0;
  for (let layer = 0; layer < layerBuckets.length; layer++) {
    const ids = layerBuckets[layer];
    const rowHeight = rowHeights[layer] ?? 0;
    let cursorX = (maxRowWidth - (rowWidths[layer] ?? 0)) / 2;
    for (let indexInLayer = 0; indexInLayer < ids.length; indexInLayer++) {
      const id = ids[indexInLayer];
      const source = nodeById.get(id);
      const size = measured.get(id);
      if (!source || !size) continue;
      const x = cursorX;
      const y = cursorY + (rowHeight - size.height) / 2;
      const labelY = y + NODE_PAD_Y + 13;
      const descriptionY = size.descriptionLines.length
        ? y + NODE_PAD_Y + size.labelLines.length * NODE_LABEL_LINE_HEIGHT + NODE_DESC_GAP + 11
        : undefined;
      layoutById.set(id, {
        id,
        label: source.label,
        ...(source.description ? { description: source.description } : {}),
        ...(source.group ? { group: source.group } : {}),
        ...(source.tone ? { tone: source.tone } : {}),
        x,
        y,
        width: size.width,
        height: size.height,
        labelLines: size.labelLines,
        descriptionLines: size.descriptionLines,
        labelX: x + size.width / 2,
        labelY,
        ...(descriptionY !== undefined ? { descriptionY } : {}),
        layer,
        indexInLayer,
      });
      cursorX += size.width + NODE_COL_GAP;
    }
    cursorY += rowHeight + LAYER_GAP;
  }
  const nodes = nodeIds
    .map((id) => layoutById.get(id))
    .filter((node): node is FlowLayoutNode => node !== undefined);

  const groups: FlowLayoutGroup[] = [];
  for (const group of diagram.groups ?? []) {
    const members = nodes.filter((node) => node.group === group.id);
    if (members.length === 0) continue;
    const minX = Math.min(...members.map((node) => node.x));
    const minY = Math.min(...members.map((node) => node.y));
    const maxX = Math.max(...members.map((node) => node.x + node.width));
    const maxY = Math.max(...members.map((node) => node.y + node.height));
    const x = minX - GROUP_PAD_X;
    const y = minY - GROUP_PAD_TOP;
    groups.push({
      id: group.id,
      label: group.label,
      nodeIds: members.map((node) => node.id),
      x,
      y,
      width: maxX - minX + GROUP_PAD_X * 2,
      height: maxY - minY + GROUP_PAD_TOP + GROUP_PAD_BOTTOM,
      labelX: x + 10,
      labelY: y + 17,
    });
  }

  const maxNodeRight = Math.max(...nodes.map((node) => node.x + node.width), 0);
  const nodeRects: LayoutRect[] = nodes.map((node) => ({
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
  }));
  const placedLabels: LayoutRect[] = [];
  let backEdgeRank = 0;
  const rawEdges: Array<{
    from: string;
    to: string;
    label?: string;
    labelLines: string[];
    labelBox?: LayoutRect;
    points: LayoutPoint[];
    isBackEdge: boolean;
  }> = [];

  diagram.edges.forEach((edge, edgeIndex) => {
    const from = layoutById.get(edge.from);
    const to = layoutById.get(edge.to);
    if (!from || !to) return;
    const isBackEdge = backEdges.has(edgeIndex) || from.layer >= to.layer;
    let mode: "forward" | "same_layer" | "back";
    let channelX = 0;
    if (from.layer < to.layer) {
      mode = "forward";
    } else if (from.layer === to.layer) {
      mode = "same_layer";
    } else {
      mode = "back";
      channelX = maxNodeRight + BACK_EDGE_CHANNEL + backEdgeRank * BACK_EDGE_CHANNEL_STEP;
      backEdgeRank += 1;
    }
    const points = routeFlowEdge(from, to, mode, channelX);
    const labelLines = edge.label ? wrapText(edge.label, EDGE_LABEL_MAX_CHARS) : [];
    let labelBox: LayoutRect | undefined;
    if (edge.label && labelLines.length > 0) {
      const longest = Math.max(1, ...labelLines.map((line) => line.length));
      const width = longest * EDGE_LABEL_CHAR_WIDTH + FLOW_EDGE_LABEL_PAD_X * 2;
      const height = labelLines.length * FLOW_EDGE_LABEL_LINE_HEIGHT + FLOW_EDGE_LABEL_PAD_Y * 2;
      const midpoint = routeMidpoint(points);
      labelBox = placeEdgeLabel(
        midpoint.point,
        midpoint.orientation,
        width,
        height,
        [...nodeRects, ...placedLabels],
      );
      placedLabels.push(labelBox);
    }
    rawEdges.push({
      from: edge.from,
      to: edge.to,
      ...(edge.label ? { label: edge.label } : {}),
      labelLines,
      ...(labelBox ? { labelBox } : {}),
      points,
      isBackEdge,
    });
  });

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const includePoint = (point: LayoutPoint): void => {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  };
  const includeRect = (rect: LayoutRect): void => {
    includePoint({ x: rect.x, y: rect.y });
    includePoint({ x: rect.x + rect.width, y: rect.y + rect.height });
  };
  nodes.forEach(includeRect);
  groups.forEach(includeRect);
  for (const edge of rawEdges) {
    edge.points.forEach(includePoint);
    if (edge.labelBox) includeRect(edge.labelBox);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    minX = 0;
    minY = 0;
    maxX = 1;
    maxY = 1;
  }
  const contentWidth = Math.max(1, maxX - minX);
  const contentHeight = Math.max(1, maxY - minY);
  const totalWidth = Math.max(contentWidth + CANVAS_PADDING * 2, FLOW_MIN_WIDTH);
  const totalHeight = contentHeight + CANVAS_PADDING * 2;
  // Center narrow diagrams inside the minimum readable canvas width.
  const shiftX = (totalWidth - contentWidth) / 2 - minX;
  const shiftY = CANVAS_PADDING - minY;

  const shiftedNodes = nodes.map((node) => ({
    ...node,
    x: node.x + shiftX,
    y: node.y + shiftY,
    labelX: node.labelX + shiftX,
    labelY: node.labelY + shiftY,
    ...(node.descriptionY !== undefined ? { descriptionY: node.descriptionY + shiftY } : {}),
  }));
  const shiftedGroups = groups.map((group) => ({
    ...group,
    x: group.x + shiftX,
    y: group.y + shiftY,
    labelX: group.labelX + shiftX,
    labelY: group.labelY + shiftY,
  }));
  const shiftedEdges: FlowLayoutEdge[] = rawEdges.map((edge) => {
    const points = edge.points.map((point) => ({
      x: point.x + shiftX,
      y: point.y + shiftY,
    }));
    const labelBox = edge.labelBox
      ? {
          x: edge.labelBox.x + shiftX,
          y: edge.labelBox.y + shiftY,
          width: edge.labelBox.width,
          height: edge.labelBox.height,
        }
      : undefined;
    return {
      from: edge.from,
      to: edge.to,
      ...(edge.label ? { label: edge.label } : {}),
      labelLines: edge.labelLines,
      ...(labelBox ? { labelBox } : {}),
      points,
      path: pointsToPath(points),
      isBackEdge: edge.isBackEdge,
    };
  });

  const width = Math.ceil(totalWidth);
  const height = Math.ceil(totalHeight);
  return {
    nodes: shiftedNodes,
    edges: shiftedEdges,
    groups: shiftedGroups,
    layers: layerBuckets,
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
  };
}

/* --------------------------------------------------------------------------
 * Sequence diagram layout
 * ------------------------------------------------------------------------ */

export interface SequenceParticipantLayout extends LayoutRect {
  id: string;
  label: string;
  labelLines: string[];
  centerX: number;
  labelY: number;
}

export interface SequenceMessageLayout {
  index: number;
  from: string;
  to: string;
  label: string;
  kind: "request" | "response";
  tone?: StructuredTone;
  labelLines: string[];
  labelBox: LayoutRect;
  labelX: number;
  labelY: number;
  indexBadge: { cx: number; cy: number; r: number };
  x1: number;
  x2: number;
  arrowY: number;
  isSelf: boolean;
  path: string;
}

export interface SequenceLayout {
  participants: SequenceParticipantLayout[];
  messages: SequenceMessageLayout[];
  width: number;
  height: number;
  viewBox: string;
  lifelineTop: number;
  lifelineBottom: number;
}

export const SEQUENCE_PARTICIPANT_LINE_HEIGHT = 16;
export const SEQUENCE_MESSAGE_LABEL_LINE_HEIGHT = 14;
export const SEQUENCE_MIN_WIDTH = 560;

const SEQ_PADDING = 20;
const SEQ_PARTICIPANT_MAX_CHARS = 16;
const SEQ_PARTICIPANT_MIN_WIDTH = 104;
const SEQ_PARTICIPANT_MAX_WIDTH = 190;
const SEQ_PARTICIPANT_CHAR_WIDTH = 7.2;
const SEQ_PARTICIPANT_GAP = 44;
const SEQ_PARTICIPANT_PAD_Y = 10;
const SEQ_MESSAGE_LABEL_MAX_CHARS = 24;
const SEQ_MESSAGE_LABEL_CHAR_WIDTH = 6.2;
const SEQ_MESSAGE_LABEL_PAD_X = 6;
const SEQ_MESSAGE_LABEL_PAD_Y = 4;
const SEQ_MESSAGE_INDEX_RADIUS = 8;
const SEQ_SELF_LOOP_WIDTH = 34;
const SEQ_SELF_LOOP_HEIGHT = 22;

/** Build a sequence layout with participant boxes, lifelines, and message rows. */
export function layoutSequenceDiagram(diagram: SequenceDiagramData): SequenceLayout {
  const participantsRaw = diagram.participants.map((participant) => {
    const labelLines = wrapText(participant.label, SEQ_PARTICIPANT_MAX_CHARS);
    const longest = Math.max(1, ...labelLines.map((line) => line.length));
    const width = clamp(
      Math.ceil(longest * SEQ_PARTICIPANT_CHAR_WIDTH) + 24,
      SEQ_PARTICIPANT_MIN_WIDTH,
      SEQ_PARTICIPANT_MAX_WIDTH,
    );
    const height = Math.max(
      36,
      SEQ_PARTICIPANT_PAD_Y * 2 + labelLines.length * SEQUENCE_PARTICIPANT_LINE_HEIGHT,
    );
    return { participant, labelLines, width, height };
  });
  let cursorX = 0;
  const participants: SequenceParticipantLayout[] = participantsRaw.map(({ participant, labelLines, width, height }) => {
    const x = cursorX;
    const labelY = SEQ_PARTICIPANT_PAD_Y + 12;
    cursorX += width + SEQ_PARTICIPANT_GAP;
    return {
      id: participant.id,
      label: participant.label,
      labelLines,
      x,
      y: 0,
      width,
      height,
      centerX: x + width / 2,
      labelY,
    };
  });
  const participantById = new Map(participants.map((participant) => [participant.id, participant]));
  const headerHeight = Math.max(...participants.map((participant) => participant.height), 0);

  let rowCursor = headerHeight + 16;
  let maxBottom = headerHeight;
  const messagesRaw: Array<Omit<SequenceMessageLayout, "path">> = [];
  diagram.messages.forEach((message: StructuredSequenceMessage, index: number) => {
    const from = participantById.get(message.from);
    const to = participantById.get(message.to);
    if (!from || !to) return;
    const labelLines = wrapText(message.label, SEQ_MESSAGE_LABEL_MAX_CHARS);
    const longest = Math.max(1, ...labelLines.map((line) => line.length));
    const labelWidth = longest * SEQ_MESSAGE_LABEL_CHAR_WIDTH + SEQ_MESSAGE_LABEL_PAD_X * 2;
    const labelHeight = labelLines.length * SEQUENCE_MESSAGE_LABEL_LINE_HEIGHT + SEQ_MESSAGE_LABEL_PAD_Y * 2;
    const isSelf = from.id === to.id;
    const arrowY = rowCursor + labelHeight + 12;
    const centerX = isSelf ? from.centerX + SEQ_SELF_LOOP_WIDTH / 2 : (from.centerX + to.centerX) / 2;
    const labelBox: LayoutRect = {
      x: centerX - labelWidth / 2,
      y: arrowY - 12 - labelHeight,
      width: labelWidth,
      height: labelHeight,
    };
    const labelX = centerX;
    const labelY = labelBox.y + SEQ_MESSAGE_LABEL_PAD_Y + 11;
    const indexBadge = {
      cx: labelBox.x - SEQ_MESSAGE_INDEX_RADIUS - 4,
      cy: labelBox.y + labelBox.height / 2,
      r: SEQ_MESSAGE_INDEX_RADIUS,
    };
    const x1 = from.centerX;
    const x2 = isSelf ? from.centerX : to.centerX;
    maxBottom = Math.max(maxBottom, arrowY + (isSelf ? SEQ_SELF_LOOP_HEIGHT : 0));
    messagesRaw.push({
      index,
      from: message.from,
      to: message.to,
      label: message.label,
      kind: message.kind === "response" ? "response" : "request",
      ...(message.tone ? { tone: message.tone } : {}),
      labelLines,
      labelBox,
      labelX,
      labelY,
      indexBadge,
      x1,
      x2,
      arrowY,
      isSelf,
    });
    rowCursor = arrowY + (isSelf ? SEQ_SELF_LOOP_HEIGHT : 0) + 24;
  });
  const lifelineTop = headerHeight;
  const lifelineBottom = maxBottom + 26;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const includeRect = (rect: LayoutRect): void => {
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
  };
  participants.forEach(includeRect);
  for (const message of messagesRaw) {
    includeRect(message.labelBox);
    minX = Math.min(minX, message.indexBadge.cx - message.indexBadge.r);
    maxX = Math.max(maxX, message.indexBadge.cx + message.indexBadge.r);
    minX = Math.min(minX, message.x1, message.x2);
    maxX = Math.max(maxX, message.x1, message.x2);
    if (message.isSelf) maxX = Math.max(maxX, message.x1 + SEQ_SELF_LOOP_WIDTH);
    minY = Math.min(minY, message.arrowY);
    maxY = Math.max(
      maxY,
      message.arrowY + (message.isSelf ? SEQ_SELF_LOOP_HEIGHT : 0),
    );
  }
  maxY = Math.max(maxY, lifelineBottom);
  maxX = Math.max(maxX, ...participants.map((participant) => participant.x + participant.width));
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    minX = 0;
    minY = 0;
    maxX = 1;
    maxY = 1;
  }
  const contentWidth = Math.max(1, maxX - minX);
  const contentHeight = Math.max(1, maxY - minY);
  const totalWidth = Math.max(contentWidth + SEQ_PADDING * 2, SEQUENCE_MIN_WIDTH);
  const totalHeight = contentHeight + SEQ_PADDING * 2;
  const shiftX = (totalWidth - contentWidth) / 2 - minX;
  const shiftY = SEQ_PADDING - minY;

  const shiftedParticipants = participants.map((participant) => ({
    ...participant,
    x: participant.x + shiftX,
    y: participant.y + shiftY,
    centerX: participant.centerX + shiftX,
    labelY: participant.labelY + shiftY,
  }));
  const shiftedMessages: SequenceMessageLayout[] = messagesRaw.map((message) => {
    const x1 = message.x1 + shiftX;
    const x2 = message.x2 + shiftX;
    const arrowY = message.arrowY + shiftY;
    const path = message.isSelf
      ? `M ${round2(x1)} ${round2(arrowY)} L ${round2(x1 + SEQ_SELF_LOOP_WIDTH)} ${round2(arrowY)} ` +
        `L ${round2(x1 + SEQ_SELF_LOOP_WIDTH)} ${round2(arrowY + SEQ_SELF_LOOP_HEIGHT)} ` +
        `L ${round2(x1)} ${round2(arrowY + SEQ_SELF_LOOP_HEIGHT)}`
      : `M ${round2(x1)} ${round2(arrowY)} L ${round2(x2)} ${round2(arrowY)}`;
    return {
      ...message,
      labelBox: {
        ...message.labelBox,
        x: message.labelBox.x + shiftX,
        y: message.labelBox.y + shiftY,
      },
      labelX: message.labelX + shiftX,
      labelY: message.labelY + shiftY,
      indexBadge: {
        ...message.indexBadge,
        cx: message.indexBadge.cx + shiftX,
        cy: message.indexBadge.cy + shiftY,
      },
      x1,
      x2,
      arrowY,
      path,
    };
  });
  const width = Math.ceil(totalWidth);
  const height = Math.ceil(totalHeight);
  return {
    participants: shiftedParticipants,
    messages: shiftedMessages,
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    lifelineTop: lifelineTop + shiftY,
    lifelineBottom: lifelineBottom + shiftY,
  };
}

/* --------------------------------------------------------------------------
 * Ring helpers
 * ------------------------------------------------------------------------ */

export const RING_LABEL_OFFSET_STEP = 16;

export interface RingLabelOffset {
  position: number;
  offset: number;
  crowded: boolean;
}

/**
 * Choose compact on-ring marker text while keeping original labels/ids.
 *
 * Args:
 *   label: Original server/key label.
 *   id: Original server/key id.
 *   maxChars: Maximum comfortable marker characters before falling back.
 *
 * Returns:
 *   The full label when short, otherwise the original short id, otherwise a
 *   truncated label with an ellipsis. Never invents `S1`/`K1` numbering.
 */
export function ringMarkerText(label: string, id: string, maxChars = 8): string {
  const cleanLabel = String(label ?? "").trim();
  if (cleanLabel && cleanLabel.length <= maxChars) return cleanLabel;
  const cleanId = String(id ?? "").trim();
  if (cleanId && cleanId.length <= maxChars) return cleanId;
  if (!cleanLabel) return cleanId.slice(0, maxChars);
  return `${cleanLabel.slice(0, Math.max(1, maxChars - 1))}…`;
}

/**
 * Compute radial label offsets that keep nearby ring markers legible.
 *
 * Args:
 *   positions: Marker positions in degrees clockwise from 12 o'clock.
 *   threshold: Angular proximity (degrees) at which labels count as crowded.
 *
 * Returns:
 *   One entry per input position in input order; crowded clusters get
 *   alternating nonzero radial offsets, isolated markers keep offset 0.
 */
export function ringLabelOffsets(positions: number[], threshold = 12): RingLabelOffset[] {
  const count = positions.length;
  if (count === 0) return [];
  const normalized = positions.map((position) => ((position % 360) + 360) % 360);
  const sorted = normalized
    .map((position, index) => ({ position, index }))
    .sort((left, right) => left.position - right.position || left.index - right.index);
  const parent = sorted.map((_entry, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    let cursor = index;
    while (parent[cursor] !== root) {
      const next = parent[cursor];
      parent[cursor] = root;
      cursor = next;
    }
    return root;
  };
  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent[Math.max(leftRoot, rightRoot)] = Math.min(leftRoot, rightRoot);
  };
  for (let index = 0; index < count; index++) {
    const current = sorted[index].position;
    const nextIndex = (index + 1) % count;
    const next = sorted[nextIndex].position + (index + 1 === count ? 360 : 0);
    const gap = next - current;
    // A single marker must not cluster with itself across the 360-degree wrap.
    if (count > 1 && gap <= threshold) union(index, nextIndex);
  }
  const clusters = new Map<number, number[]>();
  for (let index = 0; index < count; index++) {
    const root = find(index);
    const list = clusters.get(root) ?? [];
    list.push(index);
    clusters.set(root, list);
  }
  const result: RingLabelOffset[] = normalized.map((position) => ({
    position,
    offset: 0,
    crowded: false,
  }));
  for (const members of clusters.values()) {
    if (members.length < 2) continue;
    members.sort((left, right) => sorted[left].index - sorted[right].index);
    members.forEach((sortedIndex, rank) => {
      const level = Math.floor(rank / 2) + 1;
      const offset = (rank % 2 === 0 ? 1 : -1) * RING_LABEL_OFFSET_STEP * level;
      const originalIndex = sorted[sortedIndex].index;
      result[originalIndex] = {
        position: normalized[originalIndex],
        offset,
        crowded: true,
      };
    });
  }
  return result;
}
