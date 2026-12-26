import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";

// Promote unexpected React rendering warnings (invalid DOM nesting, bad props,
// duplicate keys) to test failures instead of letting them scroll past.
const reactWarnings: string[] = [];
let consoleErrorSpy: ReturnType<typeof vi.spyOn> | null = null;
beforeEach(() => {
  reactWarnings.length = 0;
  const original = console.error.bind(console);
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    const message = args.map((arg) => String(arg)).join(" ");
    if (
      /Warning:|validateDOMNesting|In HTML,|cannot appear as a descendant|Each child in a list/.test(
        message,
      )
    ) {
      reactWarnings.push(message);
    }
    original(...args);
  });
});

// Unmount rendered trees and reset browser storage between tests so jsdom
// state never leaks from one spec to the next.
afterEach(() => {
  cleanup();
  consoleErrorSpy?.mockRestore();
  consoleErrorSpy = null;
  expect(reactWarnings, reactWarnings.join("\n\n")).toEqual([]);
  try {
    window.localStorage.clear();
    window.sessionStorage.clear();
  } catch {
    /* ignore blocked storage in jsdom */
  }
});

// jsdom lacks a few browser APIs used by components and Framer Motion.
if (!window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

if (!window.HTMLElement.prototype.scrollIntoView) {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
}

if (!window.scrollTo) {
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
}

if (typeof globalThis.IntersectionObserver === "undefined") {
  class MockIntersectionObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
    takeRecords = vi.fn(() => []);
    root = null;
    rootMargin = "";
    thresholds = [];
  }
  Object.defineProperty(globalThis, "IntersectionObserver", {
    writable: true,
    value: MockIntersectionObserver,
  });
}

if (typeof globalThis.ResizeObserver === "undefined") {
  class MockResizeObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  Object.defineProperty(globalThis, "ResizeObserver", {
    writable: true,
    value: MockResizeObserver,
  });
}
