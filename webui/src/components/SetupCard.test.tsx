/* The optional tools card names what is missing and how to install it. */

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type { SetupItem } from "../types";
import { SetupCard } from "./SetupCard";

function item(over: Partial<SetupItem>): SetupItem {
  return {
    key: "ffmpeg",
    label: "FFmpeg",
    needed_for: "Audio files",
    installed: false,
    fix: "brew install ffmpeg",
    ...over,
  };
}

describe("SetupCard", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows the install command only for missing tools", async () => {
    vi.spyOn(api, "setupItems").mockResolvedValue({
      items: [
        item({}),
        item({ key: "pdf", label: "PyMuPDF", installed: true, fix: "pip install pdf" }),
      ],
    });
    render(<SetupCard />);

    expect(await screen.findByText("brew install ffmpeg")).toBeInTheDocument();
    expect(screen.queryByText("pip install pdf")).not.toBeInTheDocument();
    expect(screen.getByText("Not installed")).toBeInTheDocument();
  });

  it("says so when nothing is missing", async () => {
    vi.spyOn(api, "setupItems").mockResolvedValue({ items: [item({ installed: true })] });
    render(<SetupCard />);

    expect(await screen.findByText("Everything is installed.")).toBeInTheDocument();
  });

  it("does not break the page when the check fails", async () => {
    vi.spyOn(api, "setupItems").mockRejectedValue(new Error("offline"));
    render(<SetupCard />);

    expect(await screen.findByText("Could not check the optional tools.")).toBeInTheDocument();
  });
});
