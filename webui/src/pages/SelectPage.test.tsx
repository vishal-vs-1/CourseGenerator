/* Component tests for SelectPage playlist handoff and duration summaries.
 *
 * Responsibilities:
 * - Verify total playlist duration (sum of known duration_s formatted h/m),
 *   selected-vs-available counts, per-item clock durations, range/filter
 *   controls, selection submission via `api.selectYouTube`, and the
 *   route-state + `?url=` handoff paths used by the create-course modal.
 *
 * Boundaries:
 * - `../api` is mocked; MemoryRouter renders a course probe route. No network
 *   requests or backend calls happen.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type { CourseDetail, PlaylistItem } from "../types";
import SelectPage from "./SelectPage";

vi.mock("../api", () => ({
  api: {
    getCourse: vi.fn(),
    selectYouTube: vi.fn(),
  },
}));

const PLAYLIST_URL = "https://www.youtube.com/playlist?list=PL42";

// 9 + 60 + 14 + 1 minutes = 84 minutes = "1h 24m" total.
const ITEMS: PlaylistItem[] = [
  { index: 0, video_id: "v1", title: "Opening lesson", duration_s: 540, thumbnail_url: null },
  { index: 1, video_id: "v2", title: "Deep dive", duration_s: 3600, thumbnail_url: null },
  { index: 2, video_id: "v3", title: "Wrap up", duration_s: 840, thumbnail_url: null },
  { index: 3, video_id: "v4", title: "Quick tip", duration_s: 60, thumbnail_url: null },
];

/** Destination probe exposing the SelectPage submit notice. */
function CourseProbe() {
  const location = useLocation();
  const state = (location.state as { notice?: string } | null) ?? null;
  return <p>Course page: {state?.notice ?? ""}</p>;
}

/** Render SelectPage at a route entry with a course destination probe. */
function renderSelect(entry: string | { pathname: string; state?: unknown }) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/courses/:courseId/select" element={<SelectPage />} />
        <Route path="/courses/:courseId" element={<CourseProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(api.getCourse).mockResolvedValue({ sources: [] } as unknown as CourseDetail);
  vi.mocked(api.selectYouTube).mockResolvedValue({ added: 2 });
});

describe("SelectPage", () => {
  it("shows total playlist duration, per-item durations, and selected vs available totals", async () => {
    renderSelect({
      pathname: "/courses/c1/select",
      state: { items: ITEMS, url: PLAYLIST_URL, selectedIds: ["v2"] },
    });

    expect(await screen.findByRole("heading", { name: "Select videos" })).toBeInTheDocument();
    expect(screen.getByText(/4 videos found · 1h 24m total/)).toBeInTheDocument();
    // Known per-item durations stay visible (m:ss / h:mm:ss).
    expect(screen.getByText("9:00")).toBeInTheDocument();
    expect(screen.getByText("1:00:00")).toBeInTheDocument();
    expect(screen.getByText("14:00")).toBeInTheDocument();
    expect(screen.getByText("1:00")).toBeInTheDocument();

    const summary = screen.getByText(/of 4 selected/);
    expect(summary).toHaveTextContent("1 of 4 selected · 1h of 1h 24m");

    fireEvent.click(screen.getByRole("checkbox", { name: "Opening lesson" }));
    expect(screen.getByText(/of 4 selected/)).toHaveTextContent(
      "2 of 4 selected · 1h 9m of 1h 24m",
    );

    fireEvent.click(screen.getByRole("button", { name: "Add selected videos" }));
    await waitFor(() =>
      expect(api.selectYouTube).toHaveBeenCalledWith("c1", PLAYLIST_URL, ["v2", "v1"]),
    );
    expect(await screen.findByText(/Course page: Added 2 video\(s\)\./)).toBeInTheDocument();
  });

  it("keeps range selection and shorts/long filters while counting selected minutes", async () => {
    renderSelect({
      pathname: "/courses/c1/select",
      state: { items: ITEMS, url: PLAYLIST_URL },
    });
    await screen.findByRole("heading", { name: "Select videos" });
    expect(screen.getByText(/of 4 selected/)).toHaveTextContent("0 of 4 selected · 1h 24m total");

    fireEvent.change(screen.getByLabelText("Select playlist range"), {
      target: { value: "1-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Select range" }));
    expect(await screen.findByText("Added 2 videos.")).toBeInTheDocument();
    expect(screen.getByText(/of 4 selected/)).toHaveTextContent(
      "2 of 4 selected · 1h 9m of 1h 24m",
    );

    fireEvent.click(screen.getByRole("button", { name: /Hide Shorts/ }));
    expect(screen.queryByText("Quick tip")).not.toBeInTheDocument();
    expect(screen.getByText("Deep dive")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Long lessons/ }));
    expect(screen.queryByText("Opening lesson")).not.toBeInTheDocument();
    expect(screen.getByText("Deep dive")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add selected videos" }));
    await waitFor(() =>
      expect(api.selectYouTube).toHaveBeenCalledWith("c1", PLAYLIST_URL, ["v1", "v2"]),
    );
    expect(await screen.findByText(/Course page: Added 2 video\(s\)\./)).toBeInTheDocument();
  });

  it("accepts a ?url= handoff when a cached snapshot matches that playlist", async () => {
    window.sessionStorage.setItem(
      "cg-select:c1",
      JSON.stringify({ items: ITEMS, url: PLAYLIST_URL, selectedIds: ["v1", "v2"] }),
    );
    renderSelect(`/courses/c1/select?url=${encodeURIComponent(PLAYLIST_URL)}`);

    expect(await screen.findByText("Opening lesson")).toBeInTheDocument();
    expect(screen.getByText(/4 videos found · 1h 24m total/)).toBeInTheDocument();
    expect(screen.getByText(/of 4 selected/)).toHaveTextContent(
      "2 of 4 selected · 1h 9m of 1h 24m",
    );
  });

  it("ignores a cached snapshot that belongs to a different playlist URL", async () => {
    window.sessionStorage.setItem(
      "cg-select:c1",
      JSON.stringify({ items: ITEMS, url: PLAYLIST_URL, selectedIds: [] }),
    );
    const otherUrl = "https://www.youtube.com/playlist?list=PL999";
    renderSelect(`/courses/c1/select?url=${encodeURIComponent(otherUrl)}`);

    expect(await screen.findByText("No playlist loaded")).toBeInTheDocument();
    expect(screen.queryByText("Opening lesson")).not.toBeInTheDocument();
  });
});
