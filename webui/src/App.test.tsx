/* App shell regression tests: the top header carries the focus-mode hook class
 * and stays compact at narrow (320px) widths without removing navigation
 * accessibility; startup applies stored appearance preferences and theme mode
 * follows OS changes while manual toggles persist an explicit Light/Dark
 * choice. BuildDock and the API are mocked; jsdom only. */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "./App";

vi.mock("./api", () => ({
  api: {
    refreshModels: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock("./components/BuildDock", () => ({
  BuildDock: () => null,
}));

/** Replace matchMedia with a controllable prefers-color-scheme: dark query. */
function mockColorScheme(initiallyDark: boolean) {
  let matches = initiallyDark;
  const listeners: Array<() => void> = [];
  const query = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === "change") listeners.push(listener);
    }),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } as unknown as MediaQueryList;
  vi.spyOn(window, "matchMedia").mockReturnValue(query);
  return {
    setDark(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

function renderApp() {
  // RouteEffects scrolls to top on navigation; jsdom logs an unimplemented
  // warning unless the method is stubbed.
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  return render(
    <MemoryRouter initialEntries={["/404"]}>
      <App />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.glass;
  delete document.documentElement.dataset.readerWidth;
});

describe("App header", () => {
  it("marks the header for focus mode and keeps the narrow header compact", () => {
    const { container } = renderApp();

    const header = container.querySelector("header.app-header");
    expect(header).not.toBeNull();
    expect(header).toHaveClass("glass");

    const row = header?.firstElementChild;
    expect(row).toHaveClass("px-3", "sm:px-6", "gap-1.5");

    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Library" })).toBeInTheDocument();
    const settings = screen.getByRole("link", { name: "Settings" });
    expect(settings).toBeInTheDocument();

    // The shortcut reference trigger stays beside Settings; inline shortcut
    // hints such as `Ctrl K` are intentionally absent from the header.
    const help = screen.getByRole("button", { name: "Keyboard shortcuts" });
    expect(help).toHaveClass("hidden", "sm:flex");
    expect(
      settings.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(header?.querySelector("kbd")).toBeNull();
    expect(screen.queryByText("Ctrl K")).not.toBeInTheDocument();
    const search = screen.getByRole("button", {
      name: "Search course content: notes, questions, transcripts, and courses",
    });
    expect(search).toHaveClass("w-8", "shrink-0");
    expect(search).toHaveAttribute("title", "Search course content");
    expect(
      screen.getByRole("button", { name: /Switch to (dark|light) mode/ }),
    ).toBeInTheDocument();
  });
});

describe("App appearance preferences", () => {
  it("applies stored theme and reading-width preferences and ignores legacy reduce-motion", () => {
    window.localStorage.setItem("cg-theme-mode", "light");
    window.localStorage.setItem("cg-reduce-motion", "true");
    window.localStorage.setItem("cg-reader-width", "wide");
    renderApp();

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.reduceMotion).toBeUndefined();
    expect(document.documentElement.dataset.readerWidth).toBe("wide");
    expect(
      screen.getByRole("button", { name: "Switch to dark mode" }),
    ).toBeInTheDocument();
  });

  it("makes the header toggle persist an explicit Light or Dark choice", () => {
    window.localStorage.setItem("cg-theme-mode", "light");
    renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem("cg-theme-mode")).toBe("dark");
    expect(window.localStorage.getItem("cg-theme")).toBe("dark");
    expect(
      screen.getByRole("button", { name: "Switch to light mode" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("cg-theme-mode")).toBe("light");
    expect(window.localStorage.getItem("cg-theme")).toBe("light");
  });

  it("applies stored Dark Glass mode and exits glass on manual toggle", () => {
    window.localStorage.setItem("cg-theme-mode", "dark-glass");
    renderApp();

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.glass).toBe("true");
    expect(
      screen.getByRole("button", { name: "Switch to light mode" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.glass).toBe("false");
    expect(window.localStorage.getItem("cg-theme-mode")).toBe("light");
  });

  it("follows OS color-scheme changes in System mode", () => {
    window.localStorage.setItem("cg-theme-mode", "system");
    const scheme = mockColorScheme(true);
    renderApp();

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByRole("button", { name: "Switch to light mode" })).toBeInTheDocument();

    act(() => scheme.setDark(false));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(screen.getByRole("button", { name: "Switch to dark mode" })).toBeInTheDocument();
  });

  it("keeps the reading-width dataset in sync and ignores legacy reduce-motion events", () => {
    renderApp();
    expect(document.documentElement.dataset.readerWidth).toBe("normal");

    act(() => {
      window.localStorage.setItem("cg-reduce-motion", "true");
      window.dispatchEvent(new Event("cg-reduce-motion-change"));
      window.localStorage.setItem("cg-reader-width", "wide");
      window.dispatchEvent(new Event("cg-reader-width-change"));
    });

    expect(document.documentElement.dataset.reduceMotion).toBeUndefined();
    expect(document.documentElement.dataset.readerWidth).toBe("wide");
  });
});
