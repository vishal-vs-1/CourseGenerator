/* Validated structured diagram renderer for note visual blocks.
 *
 * Responsibilities:
 * - Render normalized flow, sequence, step_trace, and ring diagrams with
 *   escaped SVG/text content, shared diagram tokens, semantic tone classes,
 *   keyboard-accessible ring key selection, and responsive horizontal scroll.
 * - Mirror the server-side accessible plain-text equivalent.
 *
 * Boundaries:
 * - Accepts only normalized `StructuredDiagram` data (see
 *   `structuredDiagramModel.ts`); legacy HTML/Mermaid visuals stay in their own
 *   components. No untrusted HTML is injected. */

import { useId, useState, type KeyboardEvent } from "react";

import { decodeVisualCaption } from "./diagramVisual";
import {
  FLOW_EDGE_LABEL_LINE_HEIGHT,
  FLOW_EDGE_LABEL_PAD_Y,
  FLOW_NODE_DESC_LINE_HEIGHT,
  FLOW_NODE_LABEL_LINE_HEIGHT,
  SEQUENCE_MESSAGE_LABEL_LINE_HEIGHT,
  SEQUENCE_PARTICIPANT_LINE_HEIGHT,
  layoutFlowDiagram,
  layoutSequenceDiagram,
  ringLabelOffsets,
  ringMarkerText,
  type FlowDiagramData,
  type FlowLayoutNode,
  type SequenceDiagramData,
} from "./structuredDiagramLayout";
import { ringOwner, ringPoint, structuredDiagramPlainText } from "./structuredDiagramModel";
import {
  inferOutcomeTone,
  parseStateMetric,
  stateDelta,
  traceCapacity,
  traceDotMeter,
  type StateMetric,
} from "./structuredDiagramTrace";
import type {
  StructuredDiagram as StructuredDiagramData,
  StructuredTone,
} from "../types";

type StepTraceData = Extract<StructuredDiagramData, { kind: "step_trace" }>;
type RingData = Extract<StructuredDiagramData, { kind: "ring" }>;

const SEQUENCE_TONES: StructuredTone[] = [
  "normal",
  "active",
  "success",
  "failure",
  "warning",
  "alternative",
  "inactive",
];

const RING_CENTER = 190;
const RING_SIZE = 380;
const RING_SERVER_RADIUS = 118;
const RING_KEY_RADIUS = 70;
const RING_DIRECTION_RADIUS = 96;
const RING_OWNERSHIP_RADIUS = 84;
const RING_SERVER_MARKER_RADIUS = 24;
const RING_KEY_MARKER_RADIUS = 22;

/** Join truthy class names without duplicate whitespace. */
function joinClasses(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** Return the semantic tone class; normal tone intentionally has no class. */
function toneClass(tone?: StructuredTone): string {
  return tone && tone !== "normal" ? `tone-${tone}` : "";
}

/** Generate a DOM-safe unique marker id base for this diagram instance. */
function useMarkerId(prefix: string): string {
  const rawId = useId();
  const safeId = rawId.replace(/[^A-Za-z0-9_-]/g, "");
  return `${prefix}-${safeId}`;
}

/** Render wrapped SVG text lines as separately positioned tspans. */
function SvgLines({
  lines,
  x,
  y,
  lineHeight,
  className,
}: {
  lines: string[];
  x: number;
  y: number;
  lineHeight: number;
  className?: string;
}) {
  return (
    <text className={className} textAnchor="middle">
      {lines.map((line, index) => (
        <tspan key={index} x={x} y={y + index * lineHeight}>
          {line}
          {index < lines.length - 1 ? " " : ""}
        </tspan>
      ))}
    </text>
  );
}

/** One flow node card with wrapped label and optional description. */
function FlowNodeView({ node }: { node: FlowLayoutNode }) {
  return (
    <g
      className={joinClasses("structured-flow-node", toneClass(node.tone))}
      data-node-id={node.id}
    >
      <title>{node.description ? `${node.label} — ${node.description}` : node.label}</title>
      <rect
        className="structured-flow-node-box"
        x={node.x}
        y={node.y}
        width={node.width}
        height={node.height}
        rx={10}
      />
      <SvgLines
        lines={node.labelLines}
        x={node.labelX}
        y={node.labelY}
        lineHeight={FLOW_NODE_LABEL_LINE_HEIGHT}
        className="structured-node-label"
      />
      {node.descriptionLines.length > 0 && node.descriptionY !== undefined ? (
        <SvgLines
          lines={node.descriptionLines}
          x={node.labelX}
          y={node.descriptionY}
          lineHeight={FLOW_NODE_DESC_LINE_HEIGHT}
          className="structured-node-detail"
        />
      ) : null}
    </g>
  );
}

/** Render a layered flow/architecture diagram as connected inline SVG. */
function FlowDiagram({ diagram }: { diagram: FlowDiagramData }) {
  const accessible = structuredDiagramPlainText(diagram);
  const layout = layoutFlowDiagram(diagram);
  const markerId = useMarkerId("structured-flow-arrow");
  return (
    <div className="structured-diagram-visual structured-flow">
      <div className="structured-diagram-scroll">
        <svg
          className="structured-flow-svg"
          viewBox={layout.viewBox}
          role="img"
          aria-label={accessible}
          style={{ maxWidth: layout.width }}
        >
          <title>{accessible}</title>
          <defs>
            <marker
              id={markerId}
              markerWidth="10"
              markerHeight="8"
              refX="9"
              refY="4"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M 0 0 L 10 4 L 0 8 z" className="structured-arrow-marker" />
            </marker>
          </defs>
          {layout.groups.map((group) => (
            <g key={group.id} className="structured-group">
              <rect
                className="structured-group-box"
                x={group.x}
                y={group.y}
                width={group.width}
                height={group.height}
                rx={10}
              />
              <text
                className="structured-group-label"
                x={group.labelX}
                y={group.labelY}
              >
                {group.label}
              </text>
            </g>
          ))}
          {layout.edges.map((edge, index) => (
            <g
              key={`${edge.from}-${edge.to}-${index}`}
              className={joinClasses("structured-edge", edge.isBackEdge && "is-back-edge")}
              data-from={edge.from}
              data-to={edge.to}
            >
              <path
                className="structured-edge-line"
                d={edge.path}
                fill="none"
                markerEnd={`url(#${markerId})`}
              />
              {edge.label && edge.labelBox ? (
                <g className="structured-edge-label">
                  <rect
                    className="structured-edge-label-bg"
                    x={edge.labelBox.x}
                    y={edge.labelBox.y}
                    width={edge.labelBox.width}
                    height={edge.labelBox.height}
                    rx={6}
                  />
                  <SvgLines
                    lines={edge.labelLines}
                    x={edge.labelBox.x + edge.labelBox.width / 2}
                    y={edge.labelBox.y + FLOW_EDGE_LABEL_PAD_Y + 10}
                    lineHeight={FLOW_EDGE_LABEL_LINE_HEIGHT}
                    className="structured-edge-label-text"
                  />
                </g>
              ) : null}
            </g>
          ))}
          {layout.nodes.map((node) => (
            <FlowNodeView key={node.id} node={node} />
          ))}
        </svg>
      </div>
    </div>
  );
}

/** Render a sequence diagram with participant boxes, lifelines, and arrows. */
function SequenceDiagram({ diagram }: { diagram: SequenceDiagramData }) {
  const accessible = structuredDiagramPlainText(diagram);
  const layout = layoutSequenceDiagram(diagram);
  const markerBase = useMarkerId("structured-sequence-arrow");
  const markerIdFor = (tone?: StructuredTone): string =>
    `${markerBase}-${tone && tone !== "normal" ? tone : "normal"}`;
  return (
    <div className="structured-diagram-visual structured-sequence">
      <div className="structured-diagram-scroll">
        <svg
          className="structured-sequence-svg"
          viewBox={layout.viewBox}
          role="img"
          aria-label={accessible}
          style={{ maxWidth: layout.width }}
        >
          <title>{accessible}</title>
          <defs>
            {SEQUENCE_TONES.map((tone) => (
              <marker
                key={tone}
                id={markerIdFor(tone)}
                markerWidth="10"
                markerHeight="8"
                refX="9"
                refY="4"
                orient="auto"
                markerUnits="strokeWidth"
              >
                <path
                  d="M 0 0 L 10 4 L 0 8 z"
                  className={joinClasses(
                    "structured-arrow-marker",
                    tone !== "normal" && `tone-${tone}`,
                  )}
                />
              </marker>
            ))}
          </defs>
          {layout.participants.map((participant) => (
            <g key={participant.id} className="structured-sequence-participant">
              <title>{participant.label}</title>
              <rect
                className="structured-participant-box"
                x={participant.x}
                y={participant.y}
                width={participant.width}
                height={participant.height}
                rx={8}
              />
              <line
                className="structured-lifeline"
                x1={participant.centerX}
                y1={participant.y + participant.height}
                x2={participant.centerX}
                y2={layout.lifelineBottom}
                strokeDasharray="4 4"
              />
              <SvgLines
                lines={participant.labelLines}
                x={participant.centerX}
                y={participant.labelY}
                lineHeight={SEQUENCE_PARTICIPANT_LINE_HEIGHT}
                className="structured-participant-label"
              />
            </g>
          ))}
          {layout.messages.map((message) => {
            const dash = message.kind === "response" ? "6 4" : undefined;
            return (
              <g
                key={message.index}
                className={joinClasses(
                  "structured-message",
                  message.kind === "response" && "is-response",
                  toneClass(message.tone),
                )}
                data-from={message.from}
                data-to={message.to}
              >
                <title>{`${message.index + 1}. ${message.label}`}</title>
                {message.isSelf ? (
                  <path
                    className="structured-message-line"
                    d={message.path}
                    fill="none"
                    markerEnd={`url(#${markerIdFor(message.tone)})`}
                    strokeDasharray={dash}
                  />
                ) : (
                  <line
                    className="structured-message-line"
                    x1={message.x1}
                    y1={message.arrowY}
                    x2={message.x2}
                    y2={message.arrowY}
                    markerEnd={`url(#${markerIdFor(message.tone)})`}
                    strokeDasharray={dash}
                  />
                )}
                <g className="structured-message-label">
                  <rect
                    className="structured-message-label-bg"
                    x={message.labelBox.x}
                    y={message.labelBox.y}
                    width={message.labelBox.width}
                    height={message.labelBox.height}
                    rx={6}
                  />
                  <SvgLines
                    lines={message.labelLines}
                    x={message.labelX}
                    y={message.labelY}
                    lineHeight={SEQUENCE_MESSAGE_LABEL_LINE_HEIGHT}
                    className="structured-message-label-text"
                  />
                </g>
                <g className="structured-message-index">
                  <circle
                    className="structured-message-index-bg"
                    cx={message.indexBadge.cx}
                    cy={message.indexBadge.cy}
                    r={message.indexBadge.r}
                  />
                  <text
                    className="structured-message-index-text"
                    x={message.indexBadge.cx}
                    y={message.indexBadge.cy + 3.5}
                    textAnchor="middle"
                  >
                    {message.index + 1}
                  </text>
                </g>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

/** Render a dot meter for one parsed trace state value. */
function StateMeter({ metric, capacity }: { metric: StateMetric | null; capacity: number }) {
  if (!metric) return null;
  const meter = traceDotMeter(metric.value, capacity);
  return (
    <span
      className="structured-meter"
      data-filled={meter.filled}
      data-total={meter.total}
      aria-hidden="true"
    >
      {Array.from({ length: meter.total }, (_unused, index) => (
        <span
          key={index}
          className={joinClasses("structured-meter-dot", index < meter.filled && "is-filled")}
        />
      ))}
    </span>
  );
}

/** Render initial/final state cards, a timeline of events, and the outcome. */
function StepTraceDiagram({ diagram }: { diagram: StepTraceData }) {
  const accessible = structuredDiagramPlainText(diagram);
  const initialMetric = parseStateMetric(diagram.initial_state);
  const eventMetrics = diagram.events.map((event) => parseStateMetric(event.state));
  const finalMetric = parseStateMetric(diagram.resulting_state);
  const capacity = traceCapacity([initialMetric, ...eventMetrics, finalMetric]);
  const outcomeTone = inferOutcomeTone(diagram.outcome);
  const transitions = diagram.events.map((event, index) => {
    const previousState = index === 0 ? diagram.initial_state : diagram.events[index - 1].state;
    const previousMetric = index === 0 ? initialMetric : eventMetrics[index - 1];
    const metric = eventMetrics[index];
    return {
      event,
      previousState,
      metric,
      delta: stateDelta(previousMetric, metric),
    };
  });
  return (
    <div
      className="structured-diagram-visual structured-trace"
      role="img"
      aria-label={accessible}
    >
      <div className="structured-diagram-scroll">
        <div className="structured-trace-flow">
          <div className="structured-trace-card structured-state-card">
            <strong className="structured-state-label">Initial state:</strong>
            <span className="structured-state-value">{diagram.initial_state}</span>
            <StateMeter metric={initialMetric} capacity={capacity} />
          </div>
          <ol className="structured-events structured-trace-events">
            {transitions.map(({ event, previousState, metric, delta }, index) => (
              <li key={`${event.label}-${index}`} className="structured-trace-event">
                <span className="structured-event-step" aria-hidden="true">
                  {index + 1}
                </span>
                <div className="structured-event-card">
                  <div className="structured-event-head">
                    <span className="structured-event-label">{event.label}</span>
                    {delta ? (
                      <span
                        className={joinClasses("structured-delta", `is-${delta.direction}`)}
                        data-direction={delta.direction}
                      >
                        <span className="structured-delta-arrow" aria-hidden="true">
                          {delta.direction === "up" ? "▲" : delta.direction === "down" ? "▼" : "→"}
                        </span>
                        {delta.direction !== "same" ? (
                          <span className="structured-delta-value">
                            {delta.direction === "up" ? `+${delta.amount}` : `-${delta.amount}`}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </div>
                  <div className="structured-event-transition">
                    <span className="structured-event-prev">{previousState}</span>
                    <span className="structured-event-arrow" aria-hidden="true">
                      →
                    </span>
                    <span className="structured-event-state">{event.state}</span>
                  </div>
                  <StateMeter metric={metric} capacity={capacity} />
                </div>
              </li>
            ))}
          </ol>
          <div className="structured-trace-card structured-state-card">
            <strong className="structured-state-label">Final state:</strong>
            <span className="structured-state-value">{diagram.resulting_state}</span>
            <StateMeter metric={finalMetric} capacity={capacity} />
          </div>
          <p
            className={joinClasses(
              "structured-outcome",
              "structured-outcome-badge",
              toneClass(outcomeTone),
            )}
          >
            <strong>Outcome:</strong>{" "}
            <span className="structured-outcome-text">{diagram.outcome}</span>
          </p>
        </div>
      </div>
    </div>
  );
}

/** Build an SVG arc path following the ring direction between two angles. */
function ringDirectionArcPath(
  startAngle: number,
  span: number,
  direction: "clockwise" | "counterclockwise",
  radius: number,
): string {
  const start = direction === "clockwise" ? startAngle : startAngle + span;
  const end = direction === "clockwise" ? startAngle + span : startAngle;
  const from = ringPoint(start, radius, RING_CENTER);
  const to = ringPoint(end, radius, RING_CENTER);
  const sweep = direction === "clockwise" ? 1 : 0;
  return `M ${from.x} ${from.y} A ${radius} ${radius} 0 0 ${sweep} ${to.x} ${to.y}`;
}

/** Build the ownership path from a selected key to its owner server. */
function ringOwnershipPath(
  keyPosition: number,
  ownerPosition: number,
  direction: "clockwise" | "counterclockwise",
): string {
  const keyPoint = ringPoint(keyPosition, RING_KEY_RADIUS, RING_CENTER);
  const ownerPoint = ringPoint(ownerPosition, RING_SERVER_RADIUS, RING_CENTER);
  const arcStart = ringPoint(keyPosition, RING_OWNERSHIP_RADIUS, RING_CENTER);
  const arcEnd = ringPoint(ownerPosition, RING_OWNERSHIP_RADIUS, RING_CENTER);
  const clockwise = direction === "clockwise";
  const delta = clockwise
    ? (ownerPosition - keyPosition + 360) % 360
    : (keyPosition - ownerPosition + 360) % 360;
  if (delta === 0) {
    return `M ${keyPoint.x} ${keyPoint.y} L ${ownerPoint.x} ${ownerPoint.y}`;
  }
  const largeArc = delta > 180 ? 1 : 0;
  const sweep = clockwise ? 1 : 0;
  return (
    `M ${keyPoint.x} ${keyPoint.y} L ${arcStart.x} ${arcStart.y} ` +
    `A ${RING_OWNERSHIP_RADIUS} ${RING_OWNERSHIP_RADIUS} 0 ${largeArc} ${sweep} ${arcEnd.x} ${arcEnd.y} ` +
    `L ${ownerPoint.x} ${ownerPoint.y}`
  );
}

/** Render an interactive hash ring with original labels and full legend. */
function RingDiagram({ diagram }: { diagram: RingData }) {
  const accessible = structuredDiagramPlainText(diagram);
  const [selectedKeyId, setSelectedKeyId] = useState(() => diagram.keys[0]?.id ?? "");
  const selectedKey = diagram.keys.find((key) => key.id === selectedKeyId) ?? diagram.keys[0];
  const selectedOwnerId = selectedKey?.owner ?? "";
  const unavailable = diagram.unavailable ?? "";
  const direction = diagram.direction;
  const serverLabels = new Map(diagram.servers.map((server) => [server.id, server.label]));
  const serverOffsets = ringLabelOffsets(diagram.servers.map((server) => server.position));
  const keyOffsets = ringLabelOffsets(diagram.keys.map((key) => key.position));
  const markerBase = useMarkerId("structured-ring-arrow");
  const directionMarkerId = `${markerBase}-direction`;
  const ownershipMarkerId = `${markerBase}-owner`;
  const directionArcs = [30, 210].map((start) =>
    ringDirectionArcPath(start, 34, direction, RING_DIRECTION_RADIUS),
  );
  const ownerServer = diagram.servers.find((server) => server.id === selectedOwnerId);
  const ownershipPath =
    selectedKey && ownerServer
      ? ringOwnershipPath(selectedKey.position, ownerServer.position, direction)
      : null;
  const selectKey = (keyId: string): void => setSelectedKeyId(keyId);
  return (
    <div className="structured-diagram-visual structured-ring-wrap">
      <div className="structured-diagram-scroll structured-ring-scroll">
        <svg
          className="structured-ring"
          viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
          role="img"
          aria-label={accessible}
        >
          <title>{accessible}</title>
          <defs>
            <marker
              id={directionMarkerId}
              markerWidth="10"
              markerHeight="8"
              refX="9"
              refY="4"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M 0 0 L 10 4 L 0 8 z" className="structured-arrow-marker is-muted" />
            </marker>
            <marker
              id={ownershipMarkerId}
              markerWidth="10"
              markerHeight="8"
              refX="9"
              refY="4"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M 0 0 L 10 4 L 0 8 z" className="structured-arrow-marker" />
            </marker>
          </defs>
          <circle
            className="structured-ring-track"
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_SERVER_RADIUS}
          />
          <circle
            className="structured-ring-inner"
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_KEY_RADIUS}
          />
          {directionArcs.map((path, index) => (
            <path
              key={index}
              className="structured-ring-direction-arrow"
              d={path}
              fill="none"
              markerEnd={`url(#${directionMarkerId})`}
              data-direction={direction}
            />
          ))}
          {ownershipPath ? (
            <path
              className="structured-ring-ownership"
              d={ownershipPath}
              fill="none"
              markerEnd={`url(#${ownershipMarkerId})`}
            />
          ) : null}
          {diagram.servers.map((server, index) => {
            const point = ringPoint(server.position, RING_SERVER_RADIUS, RING_CENTER);
            const offsetInfo = serverOffsets[index] ?? { offset: 0, crowded: false };
            const labelPoint = ringPoint(
              server.position,
              RING_SERVER_RADIUS + offsetInfo.offset,
              RING_CENTER,
            );
            const annotationPoint = ringPoint(
              server.position,
              RING_SERVER_RADIUS + 34,
              RING_CENTER,
            );
            const isUnavailable = server.id === unavailable;
            const isOwner = server.id === selectedOwnerId;
            return (
              <g
                key={server.id}
                className={joinClasses(
                  "structured-ring-server",
                  isUnavailable && "is-unavailable",
                  isOwner && "is-owner",
                  offsetInfo.offset !== 0 && "is-offset",
                )}
                data-server-id={server.id}
              >
                <title>{`${server.label}${isUnavailable ? " (unavailable)" : ""}`}</title>
                {offsetInfo.offset !== 0 ? (
                  <line
                    className="structured-ring-label-leader"
                    x1={point.x}
                    y1={point.y}
                    x2={labelPoint.x}
                    y2={labelPoint.y}
                  />
                ) : null}
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={RING_SERVER_MARKER_RADIUS}
                  strokeDasharray={isUnavailable ? "4 3" : undefined}
                />
                <text x={labelPoint.x} y={labelPoint.y + 4} textAnchor="middle">
                  {ringMarkerText(server.label, server.id)}
                </text>
                {isUnavailable ? (
                  <>
                    <line
                      className="structured-ring-unavailable-slash"
                      x1={point.x - 14}
                      y1={point.y + 14}
                      x2={point.x + 14}
                      y2={point.y - 14}
                    />
                    <text
                      className="structured-ring-unavailable-label"
                      x={annotationPoint.x}
                      y={annotationPoint.y + 3}
                      textAnchor="middle"
                    >
                      unavailable
                    </text>
                  </>
                ) : null}
              </g>
            );
          })}
          {diagram.keys.map((key, index) => {
            const point = ringPoint(key.position, RING_KEY_RADIUS, RING_CENTER);
            const offsetInfo = keyOffsets[index] ?? { offset: 0, crowded: false };
            const labelPoint = ringPoint(
              key.position,
              RING_KEY_RADIUS + offsetInfo.offset,
              RING_CENTER,
            );
            const isSelected = key.id === selectedKey?.id;
            const ownerLabel = serverLabels.get(key.owner) ?? key.owner;
            const accessibleName = `${key.label} at ${key.position}°, owned by ${ownerLabel}`;
            return (
              <g
                key={key.id}
                className={joinClasses(
                  "structured-ring-key",
                  isSelected && "is-selected",
                  offsetInfo.offset !== 0 && "is-offset",
                )}
                data-key-id={key.id}
                role="button"
                tabIndex={0}
                aria-label={accessibleName}
                aria-pressed={isSelected}
                onClick={() => selectKey(key.id)}
                onKeyDown={(event: KeyboardEvent<SVGGElement>) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    selectKey(key.id);
                  }
                }}
              >
                <title>{accessibleName}</title>
                {offsetInfo.offset !== 0 ? (
                  <line
                    className="structured-ring-label-leader"
                    x1={point.x}
                    y1={point.y}
                    x2={labelPoint.x}
                    y2={labelPoint.y}
                  />
                ) : null}
                <circle cx={point.x} cy={point.y} r={RING_KEY_MARKER_RADIUS} />
                <text x={labelPoint.x} y={labelPoint.y + 4} textAnchor="middle">
                  {ringMarkerText(key.label, key.id)}
                </text>
              </g>
            );
          })}
          <text
            className="structured-ring-direction"
            x={RING_CENTER}
            y={RING_CENTER + 4}
            textAnchor="middle"
          >
            {direction}
          </text>
        </svg>
      </div>
      <div className="structured-ring-legend">
        <p>
          <strong>Servers</strong>
        </p>
        <ul className="structured-ring-server-list">
          {diagram.servers.map((server) => (
            <li
              key={server.id}
              className={joinClasses(
                server.id === unavailable && "is-unavailable",
                server.id === selectedOwnerId && "is-owner",
              )}
            >
              {`${server.id}: ${server.label} at ${server.position}°`}
              {server.id === unavailable ? " (unavailable)" : ""}
            </li>
          ))}
        </ul>
        <p>
          <strong>Keys ({direction} owner)</strong>
        </p>
        <ul className="structured-ring-key-list">
          {diagram.keys.map((key) => {
            const ownerLabel = serverLabels.get(key.owner) ?? key.owner;
            const allUpOwner = ringOwner(diagram.servers, key.position, direction);
            const previousLabel = allUpOwner ? (serverLabels.get(allUpOwner) ?? allUpOwner) : "";
            const changed = allUpOwner !== null && allUpOwner !== key.owner;
            return (
              <li
                key={key.id}
                className={joinClasses(key.id === selectedKey?.id && "is-selected")}
                data-legend-key-id={key.id}
              >
                {`${key.id}: ${key.label} at ${key.position}° → owned by ${ownerLabel}`}
                {changed ? (
                  <span className="structured-ring-owner-change">
                    {` (was ${previousLabel} → now ${ownerLabel})`}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
        <p className="structured-ring-direction-legend">{`Direction: ${direction}`}</p>
      </div>
    </div>
  );
}

export interface StructuredDiagramProps {
  diagram: StructuredDiagramData;
  caption?: string;
}

/**
 * Render one validated structured diagram with optional caption.
 *
 * Args:
 *   diagram: Normalized structured diagram payload.
 *   caption: Optional one-sentence caption shown below the diagram.
 *
 * Returns:
 *   A figure with the responsive diagram and caption.
 */
export function StructuredDiagram({ diagram, caption }: StructuredDiagramProps) {
  const captionText = caption ? decodeVisualCaption(caption.trim()) : "";
  return (
    <figure className="note-visual structured-diagram border-line bg-surface overflow-hidden rounded-xl border">
      <div className="p-4">
        {diagram.kind === "flow" ? (
          <FlowDiagram diagram={diagram} />
        ) : diagram.kind === "sequence" ? (
          <SequenceDiagram diagram={diagram} />
        ) : diagram.kind === "step_trace" ? (
          <StepTraceDiagram diagram={diagram} />
        ) : (
          <RingDiagram diagram={diagram} />
        )}
      </div>
      {captionText ? (
        <figcaption className="text-muted border-line border-t px-4 py-2 text-xs leading-relaxed">
          {captionText}
        </figcaption>
      ) : null}
    </figure>
  );
}
