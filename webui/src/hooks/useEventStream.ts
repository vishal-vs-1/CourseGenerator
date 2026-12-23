/* Reusable Server-Sent Events hook backing live build, job, and playlist
 * updates. All hook instances in one browser tab share one EventSource
 *("/api/events") connection (one per tab instead of one per component), so
 * pages that mount both BuildDock and CoursePage never exhaust the browser's
 * per-origin HTTP connection limit. Each subscriber receives parsed frames,
 * ignores malformed payloads, can filter course-scoped events locally, and
 * gets connection status so callers can fall back to polling while offline.
 *
 * Boundaries: no UI or domain state; callers own event payload handling and
 * fallback polling. Browser EventSource handles transient reconnects, with a
 * bounded-backoff manual reconnect when the browser marks the stream CLOSED.
 */

import { useEffect, useRef, useState } from "react";

/** Connection status exposed to callers (SSE is healthy only when "connected"). */
export type EventStreamStatus = "connected" | "connecting" | "disconnected";

/** Map of SSE event names to data handlers; payloads are parsed JSON. */
export type EventHandlerMap = Record<string, (data: any) => void>;

export interface EventStreamOptions {
  /** Optional course filter applied client-side to course-scoped events. */
  courseId?: string;
  /** When false the subscriber is not registered and status is "disconnected". */
  enabled?: boolean;
}

// Known backend event names are always attached so handlers added after the
// first render (or omitted from the initial map) still receive frames.
const KNOWN_EVENTS = [
  "connected",
  "build.started",
  "build.progress",
  "build.finished",
  "build.failed",
  "build.cancelled",
  "job.updated",
  "playlist.batch",
] as const;

const INITIAL_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 15_000;

interface Subscriber {
  handlersRef: { current: EventHandlerMap };
  courseId?: string;
  onStatus: (status: EventStreamStatus) => void;
}

interface SharedConnection {
  source: EventSource | null;
  subscribers: Set<Subscriber>;
  listened: Set<string>;
  status: EventStreamStatus;
  reconnectTimer: number | null;
  reconnectAttempt: number;
  /** Stable frame listener shared by all event names on the EventSource. */
  onFrame: (event: Event) => void;
  onError: () => void;
}

// One shared stream per browser tab. All hook callers connect to the global
// `/api/events` endpoint and filter course-scoped payloads locally so the
// global BuildDock and a CoursePage share the exact same EventSource.
let shared: SharedConnection | null = null;

/** Notify every subscriber of a connection status transition. */
function publishStatus(connection: SharedConnection, status: EventStreamStatus): void {
  connection.status = status;
  for (const subscriber of connection.subscribers) {
    subscriber.onStatus(status);
  }
}

/** Close and detach the current EventSource without scheduling a reconnect. */
function closeSource(connection: SharedConnection): void {
  const current = connection.source;
  if (!current) return;
  connection.source = null;
  for (const name of connection.listened) {
    current.removeEventListener(name, connection.onFrame);
  }
  connection.listened.clear();
  current.onerror = null;
  current.close();
}

/** Attach listeners for every known event plus subscriber-defined names. */
function syncListeners(connection: SharedConnection): void {
  const current = connection.source;
  if (!current) return;
  const names = new Set<string>(KNOWN_EVENTS);
  for (const subscriber of connection.subscribers) {
    for (const name of Object.keys(subscriber.handlersRef.current)) {
      names.add(name);
    }
  }
  for (const name of names) {
    if (connection.listened.has(name)) continue;
    connection.listened.add(name);
    current.addEventListener(name, connection.onFrame);
  }
}

/** Route one parsed frame to matching subscribers, isolating handler errors. */
function dispatchFrame(connection: SharedConnection, name: string, payload: unknown): void {
  if (name === "connected") {
    connection.reconnectAttempt = 0;
    publishStatus(connection, "connected");
  }
  const courseId =
    payload && typeof payload === "object" && "course_id" in payload
      ? (payload as { course_id?: unknown }).course_id
      : null;
  for (const subscriber of connection.subscribers) {
    // build.* and playlist.batch carry a course_id; filter those locally so a
    // course page does not refetch on unrelated courses' events. Global
    // job.updated frames reach every subscriber.
    if (
      subscriber.courseId &&
      name !== "connected" &&
      name !== "job.updated" &&
      typeof courseId === "string" &&
      courseId !== subscriber.courseId
    ) {
      continue;
    }
    const handler = subscriber.handlersRef.current[name];
    if (typeof handler !== "function") continue;
    try {
      handler(payload);
    } catch (error) {
      // A failing consumer handler must not tear down the shared stream.
      console.error(`SSE handler for "${name}" failed`, error);
    }
  }
}

/** Schedule one bounded-backoff reconnect attempt. */
function scheduleReconnect(connection: SharedConnection): void {
  if (connection.reconnectTimer !== null || connection.subscribers.size === 0) return;
  const delay = Math.min(
    MAX_RECONNECT_DELAY_MS,
    INITIAL_RECONNECT_DELAY_MS * 2 ** connection.reconnectAttempt,
  );
  connection.reconnectAttempt += 1;
  connection.reconnectTimer = window.setTimeout(() => {
    connection.reconnectTimer = null;
    connectShared(connection);
  }, delay);
}

/** Open the shared EventSource when the first subscriber arrives. */
function connectShared(connection: SharedConnection): void {
  if (connection.subscribers.size === 0) return;
  if (connection.reconnectTimer !== null) {
    window.clearTimeout(connection.reconnectTimer);
    connection.reconnectTimer = null;
  }
  closeSource(connection);
  publishStatus(connection, "connecting");
  if (typeof EventSource === "undefined") {
    publishStatus(connection, "disconnected");
    return;
  }
  const current = new EventSource("/api/events");
  connection.source = current;
  connection.onFrame = (event: Event) => {
    const message = event as MessageEvent<string>;
    let payload: unknown;
    try {
      payload = JSON.parse(String(message.data ?? ""));
    } catch {
      return;
    }
    dispatchFrame(connection, message.type, payload);
  };
  connection.onError = () => {
    if (connection.source !== current) return;
    if (current.readyState === EventSource.CLOSED) {
      publishStatus(connection, "disconnected");
      closeSource(connection);
      scheduleReconnect(connection);
    } else {
      // The browser is auto-reconnecting: report connecting so callers resume
      // fallback polling until the next `connected` frame.
      publishStatus(connection, "connecting");
    }
  };
  current.onerror = connection.onError;
  syncListeners(connection);
}

/** Create the tab-wide connection record. */
function createShared(): SharedConnection {
  return {
    source: null,
    subscribers: new Set(),
    listened: new Set(),
    status: "disconnected",
    reconnectTimer: null,
    reconnectAttempt: 0,
    onFrame: () => undefined,
    onError: () => undefined,
  };
}

/** Register a subscriber, reusing or opening the shared EventSource. */
function subscribe(subscriber: Subscriber): void {
  if (!shared) shared = createShared();
  const connection = shared;
  connection.subscribers.add(subscriber);
  if (connection.source) {
    syncListeners(connection);
    subscriber.onStatus(connection.status);
    return;
  }
  connectShared(connection);
  subscriber.onStatus(connection.status);
}

/** Remove a subscriber; close the EventSource once no subscribers remain. */
function unsubscribe(subscriber: Subscriber): void {
  const connection = shared;
  if (!connection) return;
  connection.subscribers.delete(subscriber);
  if (connection.subscribers.size > 0) return;
  if (connection.reconnectTimer !== null) {
    window.clearTimeout(connection.reconnectTimer);
    connection.reconnectTimer = null;
  }
  closeSource(connection);
  connection.status = "disconnected";
  if (shared === connection) shared = null;
}

/**
 * Subscribe to `/api/events` and dispatch parsed payloads to named handlers.
 *
 * Args:
 *   events: Event-name to handler map. Handlers are read through a ref, so a
 *     fresh object literal on every render does not reconnect the stream.
 *   options: Optional course filter (client-side) and enabled flag.
 *
 * Returns:
 *   The current shared stream status: "connected" once the server's
 *   `connected` frame arrives, "connecting" once a connection attempt or
 *   browser retry is in flight, and "disconnected" while disabled or
 *   unsupported.
 */
export function useEventStream(
  events: EventHandlerMap,
  options: EventStreamOptions = {},
): { status: EventStreamStatus } {
  const { courseId, enabled = true } = options;
  const [status, setStatus] = useState<EventStreamStatus>(
    enabled ? "connecting" : "disconnected",
  );

  // Keep the newest handler map in a ref; inline objects change identity on
  // every render, so depending on the object itself would reconnect each time.
  const handlersRef = useRef(events);
  useEffect(() => {
    handlersRef.current = events;
  });

  // Stable key of the handler names: adding/removing a named listener syncs
  // the shared source's listeners, while ordinary renders do not.
  const handlerKey = Object.keys(events).sort().join("\u0000");

  useEffect(() => {
    if (!enabled) {
      setStatus("disconnected");
      return;
    }
    if (typeof EventSource === "undefined") {
      setStatus("disconnected");
      return;
    }
    let disposed = false;
    const subscriber: Subscriber = {
      handlersRef,
      courseId,
      onStatus: (next) => {
        if (!disposed) setStatus(next);
      },
    };
    subscribe(subscriber);
    return () => {
      disposed = true;
      unsubscribe(subscriber);
    };
  }, [enabled, courseId, handlerKey]);

  return { status };
}
