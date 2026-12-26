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
    expect(screen.getByText("Missing")).toBeInTheDocument();
  });

  it("says so when nothing is missing", async () => {
    vi.spyOn(api, "setupItems").mockResolvedValue({ items: [item({ installed: true })] });
    render(<SetupCard />);

    expect(await screen.findByText("All installed")).toBeInTheDocument();
  });

  it("does not break the page when the check fails", async () => {
    vi.spyOn(api, "setupItems").mockRejectedValue(new Error("offline"));
    render(<SetupCard />);

    expect(await screen.findByText("Could not check the optional tools.")).toBeInTheDocument();
  });

  it("renders missing tools as an expanded warning without details when embedded", async () => {
    vi.spyOn(api, "setupItems").mockResolvedValue({ items: [item({})] });
    const { container } = render(<SetupCard embedded />);

    expect(await screen.findByText("1 optional tool is missing.")).toBeInTheDocument();
    expect(screen.getByText("brew install ffmpeg")).toBeInTheDocument();
    expect(container.querySelector("details")).toBeNull();
  });

  it("keeps a healthy embedded list behind one collapsed All installed details", async () => {
    vi.spyOn(api, "setupItems").mockResolvedValue({
      items: [item({ installed: true }), item({ key: "pdf", label: "PyMuPDF", installed: true })],
    });
    const { container } = render(<SetupCard embedded />);

    const summary = await screen.findByText("All installed");
    const details = summary.closest("details") as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(container.querySelectorAll("details")).toHaveLength(1);
  });
});
