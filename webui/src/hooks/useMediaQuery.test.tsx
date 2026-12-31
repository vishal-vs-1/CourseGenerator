/* Mobile responsive helper tests: useMediaQuery reads the initial match,
 * updates on change events, and tolerates missing matchMedia. */

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useMediaQuery } from "./useMediaQuery";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useMediaQuery", () => {
  it("tracks media-query changes used to choose bottom-sheet motion", () => {
    let matches = true;
    const listeners: Array<() => void> = [];
    const media = {
      get matches() {
        return matches;
      },
      media: "(max-width: 639px)",
      onchange: null,
      addEventListener: vi.fn((type: string, listener: () => void) => {
        if (type === "change") listeners.push(listener);
      }),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList;
    const matchMedia = vi.spyOn(window, "matchMedia").mockReturnValue(media);

    const { result, unmount } = renderHook(() => useMediaQuery("(max-width: 639px)"));
    expect(matchMedia).toHaveBeenCalledWith("(max-width: 639px)");
    expect(result.current).toBe(true);

    act(() => {
      matches = false;
      for (const listener of listeners) listener();
    });
    expect(result.current).toBe(false);

    unmount();
    expect(media.removeEventListener).toHaveBeenCalled();
  });

  it("returns false when matchMedia is unavailable", () => {
    vi.stubGlobal("matchMedia", undefined);
    const { result } = renderHook(() => useMediaQuery("(max-width: 639px)"));
    expect(result.current).toBe(false);
  });
});
