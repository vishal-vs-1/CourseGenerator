/**
 * Serialized draft-save queue for the practice session runner.
 *
 * Responsibilities:
 * - Coalesce rapid edits into the latest draft snapshot and save snapshots one
 *   request at a time so an older response can never overwrite newer answers.
 * - Save choice/flag/navigation edits immediately while debouncing typed short
 *   answers (default 200 ms).
 * - Surface saving/saved/error status, keep the latest unsaved snapshot for an
 *   explicit Retry, and flush pending work on exit, page hide, or submit.
 * - On dispose (unmount), fire one last save for unsaved work without calling
 *   status callbacks on an unmounted component.
 *
 * Boundaries: pure orchestration around an injected async `save` function; it
 * never imports the API client or React.
 */

/** User-visible state of the draft autosave loop. */
export type DraftSaveStatus = "idle" | "saving" | "saved" | "error";

/** Complete draft payload persisted for one session. */
export interface DraftSnapshot {
  answers: Record<string, string>;
  currentIndex: number;
  flags: string[];
}

/** Dependencies and callbacks used by `DraftSaveQueue`. */
export interface DraftSaveQueueOptions {
  /** Persist one snapshot; reject to signal a failed save. */
  save: (snapshot: DraftSnapshot) => Promise<unknown>;
  /** Called with status transitions; omitted in pure unit tests. */
  onStatus?: (status: DraftSaveStatus, error: string | null) => void;
  /** Debounce for text edits; defaults to 200 ms. */
  debounceMs?: number;
}

/** Copy a snapshot so caller mutations cannot alter an in-flight save. */
function cloneSnapshot(snapshot: DraftSnapshot): DraftSnapshot {
  return {
    answers: { ...snapshot.answers },
    currentIndex: snapshot.currentIndex,
    flags: [...snapshot.flags],
  };
}

/**
 * Single-flight draft saver with debounce, retry, and flush support.
 */
export class DraftSaveQueue {
  private readonly save: DraftSaveQueueOptions["save"];
  private readonly onStatus: DraftSaveQueueOptions["onStatus"];
  private readonly debounceMs: number;
  private latest: DraftSnapshot | null = null;
  private latestVersion = 0;
  private savedVersion = 0;
  private inFlight = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private waiters: Array<() => void> = [];

  /**
   * Create a queue around one save function.
   *
   * Args:
   *   options: Save callback, optional status callback, and debounce delay.
   */
  constructor(options: DraftSaveQueueOptions) {
    this.save = options.save;
    this.onStatus = options.onStatus;
    this.debounceMs = Math.max(0, options.debounceMs ?? 200);
  }

  /**
   * Record the latest snapshot and schedule or immediately start a save.
   *
   * Args:
   *   snapshot: Latest complete draft state.
   *   options: Pass `{ immediate: true }` for choice, flag, navigation, or
   *     clear actions; omit it to debounce short-answer typing.
   */
  update(snapshot: DraftSnapshot, options: { immediate?: boolean } = {}): void {
    if (this.stopped) return;
    this.latest = cloneSnapshot(snapshot);
    this.latestVersion += 1;
    this.clearTimer();
    if (options.immediate) {
      void this.pump();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.pump();
    }, this.debounceMs);
  }

  /** Retry the latest unsaved snapshot after a visible save failure. */
  retry(): void {
    if (this.stopped) return;
    this.clearTimer();
    void this.pump();
  }

  /**
   * Immediately persist the latest snapshot and resolve once the queue drains.
   *
   * Resolves after the save attempt finishes (even on failure) so submission
   * can proceed without blocking on draft persistence.
   *
   * Returns:
   *   Promise resolved when no save is in flight and no pending retry remains.
   */
  flush(): Promise<void> {
    this.clearTimer();
    if (!this.latest || this.latestVersion <= this.savedVersion) {
      if (!this.inFlight) {
        this.resolveWaiters();
        return Promise.resolve();
      }
      return new Promise((resolve) => this.waiters.push(resolve));
    }
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      void this.pump();
    });
  }

  /**
   * Stop accepting edits and fire a final save for unsaved work.
   *
   * Used by the page unmount cleanup; status callbacks are suppressed once
   * stopped so React state is never updated after unmount.
   */
  dispose(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimer();
    if (this.latest && this.latestVersion > this.savedVersion) {
      void this.pump();
    } else if (!this.inFlight) {
      this.resolveWaiters();
    }
  }

  /** Cancel any debounce timer. */
  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Notify listeners only while the queue is still owned by a mounted view. */
  private notify(status: DraftSaveStatus, error: string | null): void {
    if (!this.stopped) this.onStatus?.(status, error);
  }

  /** Resolve every flush() promise waiting for the queue to drain. */
  private resolveWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  /**
   * Save the latest snapshot if nothing is in flight.
   *
   * Versions guard against stale responses: after a successful save we only
   * report "saved" when no newer edit arrived mid-flight; otherwise the newer
   * snapshot is serialized next.
   */
  private async pump(): Promise<void> {
    if (this.inFlight) return;
    if (!this.latest || this.latestVersion <= this.savedVersion) {
      this.resolveWaiters();
      return;
    }
    this.clearTimer();
    const snapshot = cloneSnapshot(this.latest);
    const version = this.latestVersion;
    this.inFlight = true;
    this.notify("saving", null);
    try {
      await this.save(snapshot);
    } catch (error) {
      this.inFlight = false;
      const message = error instanceof Error ? error.message : String(error);
      this.notify("error", message);
      // Do not hammer a failing endpoint; Retry or the next edit tries again.
      this.resolveWaiters();
      return;
    }
    this.inFlight = false;
    this.savedVersion = Math.max(this.savedVersion, version);
    if (this.latestVersion > this.savedVersion) {
      // Newer edits arrived while this save was in flight: keep serializing.
      void this.pump();
      return;
    }
    this.notify("saved", null);
    this.resolveWaiters();
  }
}
