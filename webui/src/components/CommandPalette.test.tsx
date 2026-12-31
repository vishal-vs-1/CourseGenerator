/* Command palette behavior checks: opens with Ctrl+K without inline shortcut
 * hint chrome. Uses a mocked `api` module and MemoryRouter; no network. */

import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { api } from "../api";
import CommandPalette from "./CommandPalette";

vi.mock("../api", () => ({
  api: {
    search: vi.fn(),
  },
}));

describe("CommandPalette", () => {
  it("opens without inline keyboard hint chrome", () => {
    vi.mocked(api.search).mockResolvedValue({
      query: "",
      groups: { courses: [], topics: [], questions: [], transcripts: [] },
      results: [],
    });
    render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>,
    );

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });

    const dialog = screen.getByRole("dialog", { name: "Command palette" });
    expect(dialog).toBeInTheDocument();
    expect(dialog.querySelectorAll("kbd")).toHaveLength(0);
    expect(screen.queryByText("Navigate")).not.toBeInTheDocument();
    expect(screen.queryByText("Toggle")).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /New course/ })).toBeInTheDocument();
  });
});
