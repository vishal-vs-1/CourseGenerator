/* App shell regression tests: the top header carries the focus-mode hook class
 * and stays compact at narrow (320px) widths without removing navigation
 * accessibility. BuildDock and the API are mocked; jsdom only. */

import { render, screen } from "@testing-library/react";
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("App header", () => {
  it("marks the header for focus mode and keeps the narrow header compact", () => {
    // RouteEffects scrolls to top on navigation; jsdom logs an unimplemented
    // warning unless the method is stubbed.
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    const { container } = render(
      <MemoryRouter initialEntries={["/404"]}>
        <App />
      </MemoryRouter>,
    );

    const header = container.querySelector("header.app-header");
    expect(header).not.toBeNull();
    expect(header).toHaveClass("glass");

    const row = header?.firstElementChild;
    expect(row).toHaveClass("px-3", "sm:px-6", "gap-1.5");

    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Library" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toBeInTheDocument();

    // The keyboard-shortcut help trigger is hidden below `sm` so the compact
    // header row fits 320px; search and theme controls stay reachable.
    const help = screen.getByRole("button", { name: "Keyboard shortcuts" });
    expect(help).toHaveClass("hidden", "sm:flex");
    expect(
      screen.getByRole("button", {
        name: "Search courses, notes, questions, and transcripts",
      }),
    ).toHaveClass("w-8", "shrink-0");
    expect(
      screen.getByRole("button", { name: /Switch to (dark|light) mode/ }),
    ).toBeInTheDocument();
  });
});
