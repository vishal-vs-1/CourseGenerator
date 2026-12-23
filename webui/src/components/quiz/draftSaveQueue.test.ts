/**
 * Unit tests for the serialized draft-save queue used by SessionPage.
 *
 * Covers immediate vs debounced saves, single-flight serialization with
 * coalesced edits, stale-response protection, error retention + Retry, flush,
 * and dispose behavior. Uses fake timers and deferred promises only; no
 * network or React rendering.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { DraftSaveQueue } from "./draftSaveQueue";
import type { DraftSaveStatus, DraftSnapshot } from "./draftSaveQueue";

/** Build a complete draft snapshot with defaults for unrelated fields. */
function snap(answers: Record<string, string>, overrides: Partial<DraftSnapshot> = {}) {
  return { answers, currentIndex: 0, flags: [], ...overrides };
}

/** Create a promise whose resolution/rejection is controlled by the test. */
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Flush queued microtasks so awaited save callbacks settle. */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("DraftSaveQueue", () => {
  it("saves immediate updates right away and reports saving then saved", async () => {
    const statuses: DraftSaveStatus[] = [];
    const save = vi.fn().mockResolvedValue({ ok: true });
    const queue = new DraftSaveQueue({
      save,
      onStatus: (status) => statuses.push(status),
    });

    queue.update(snap({ q1: "A" }, { currentIndex: 2, flags: ["q1"] }), {
      immediate: true,
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      answers: { q1: "A" },
      currentIndex: 2,
      flags: ["q1"],
    });
    await flushMicrotasks();
    expect(statuses).toEqual(["saving", "saved"]);
  });

  it("debounces text updates until the 200ms window elapses", async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue({ ok: true });
    const queue = new DraftSaveQueue({ save, debounceMs: 200 });

    queue.update(snap({ q1: "B" }));
    queue.update(snap({ q1: "Bi" }));
    queue.update(snap({ q1: "Bin" }));
    expect(save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(199);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].answers).toEqual({ q1: "Bin" });
  });

  it("serializes saves and coalesces edits made while a save is in flight", async () => {
    const first = deferred();
    const second = deferred();
    const statuses: DraftSaveStatus[] = [];
    const save = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const queue = new DraftSaveQueue({
      save,
      onStatus: (status) => statuses.push(status),
    });

    queue.update(snap({ q1: "A" }), { immediate: true });
    // A newer edit arrives while the first request is still pending.
    queue.update(snap({ q1: "AB" }, { currentIndex: 1 }), { immediate: true });
    expect(save).toHaveBeenCalledTimes(1);

    first.resolve();
    await flushMicrotasks();
    // Old response must not mark the newer draft saved; the latest snapshot
    // is serialized only after the first request finishes.
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toEqual({
      answers: { q1: "AB" },
      currentIndex: 1,
      flags: [],
    });
    expect(statuses).not.toContain("saved");

    second.resolve();
    await flushMicrotasks();
    expect(statuses).toEqual(["saving", "saving", "saved"]);
  });

  it("keeps the latest draft after a failure and saves newer edits on the next attempt", async () => {
    const statuses: Array<[DraftSaveStatus, string | null]> = [];
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true });
    const queue = new DraftSaveQueue({
      save,
      onStatus: (status, error) => statuses.push([status, error]),
    });

    queue.update(snap({ q1: "A" }), { immediate: true });
    await flushMicrotasks();
    expect(statuses[statuses.length - 1]).toEqual(["error", "offline"]);

    // A newer edit is retained as latest and Retry persists that snapshot.
    queue.update(snap({ q1: "A2", q2: "B" }), { immediate: true });
    await flushMicrotasks();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].answers).toEqual({ q1: "A2", q2: "B" });
    // Second attempt succeeded immediately via the queued edit, proving errors
    // do not discard state.
    expect(statuses[statuses.length - 1]).toEqual(["saved", null]);
  });

  it("retries the latest failed snapshot on explicit Retry", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true });
    const statuses: DraftSaveStatus[] = [];
    const queue = new DraftSaveQueue({
      save,
      onStatus: (status) => statuses.push(status),
    });
    queue.update(snap({ q1: "A" }), { immediate: true });
    await flushMicrotasks();
    expect(statuses).toEqual(["saving", "error"]);

    queue.retry();
    await flushMicrotasks();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].answers).toEqual({ q1: "A" });
    expect(statuses[statuses.length - 1]).toBe("saved");
  });

  it("flushes debounced work immediately and resolves after in-flight saves drain", async () => {
    vi.useFakeTimers();
    const first = deferred();
    const second = deferred();
    const save = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const queue = new DraftSaveQueue({ save, debounceMs: 5000 });

    queue.update(snap({ q1: "typed" }));
    expect(save).not.toHaveBeenCalled();
    const flushed = queue.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].answers).toEqual({ q1: "typed" });

    // A newer edit during the flush save is also persisted before it resolves.
    queue.update(snap({ q1: "typed more" }), { immediate: true });
    let done = false;
    void flushed.then(() => {
      done = true;
    });
    first.resolve();
    await flushMicrotasks();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].answers).toEqual({ q1: "typed more" });
    expect(done).toBe(false);
    second.resolve();
    await flushMicrotasks();
    expect(done).toBe(true);
  });

  it("dispose fires a final save for unsaved work and suppresses later status updates", async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue({ ok: true });
    const statuses: DraftSaveStatus[] = [];
    const queue = new DraftSaveQueue({
      save,
      debounceMs: 200,
      onStatus: (status) => statuses.push(status),
    });
    queue.update(snap({ q1: "A" }));
    queue.dispose();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].answers).toEqual({ q1: "A" });
    await flushMicrotasks();
    expect(statuses).toEqual([]);
  });
});
