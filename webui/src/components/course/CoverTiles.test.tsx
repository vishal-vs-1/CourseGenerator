/* Flat course icon tiles use the muted palette mid fill with a solid white
 * glyph so every preset/fallback stays AA in both themes. */

import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EmptyCourseState } from "./EmptyCourseState";
import { QuickSetup } from "./QuickSetup";

const PALETTE = { from: "#55657f", mid: "#62748f", to: "#7083a0" };

describe("course cover icon tiles", () => {
  it("renders a flat muted fill with a solid white glyph in EmptyCourseState", () => {
    const { container } = render(
      <EmptyCourseState
        building={false}
        sourceCount={1}
        palette={PALETTE}
        onOpenSettings={vi.fn()}
      />,
    );
    const tile = container.querySelector(".text-white");
    expect(tile).not.toBeNull();
    expect(tile).toHaveClass("text-white");
    expect(tile).not.toHaveClass("text-accent-contrast");
    expect(tile).toHaveStyle({ backgroundColor: PALETTE.mid });
  });

  it("falls back to the palette start colour when mid is omitted", () => {
    const { container } = render(
      <EmptyCourseState
        building
        sourceCount={0}
        palette={{ from: PALETTE.from, to: PALETTE.to }}
        onOpenSettings={vi.fn()}
      />,
    );
    const tile = container.querySelector(".text-white");
    expect(tile).not.toBeNull();
    expect(tile).toHaveStyle({ backgroundColor: PALETTE.from });
  });

  it("renders a flat muted fill with a solid white glyph in QuickSetup", () => {
    const { container } = render(
      <QuickSetup
        courseTitle="Java"
        palette={PALETTE}
        busy={false}
        buildBusy={false}
        onAddOnly={async () => "added"}
        onBuild={async () => undefined}
        onOpenSettings={vi.fn()}
      />,
    );
    const tile = container.querySelector(".text-white");
    expect(tile).not.toBeNull();
    expect(tile).toHaveClass("text-white");
    expect(tile).not.toHaveClass("text-accent-contrast");
    expect(tile).toHaveStyle({ backgroundColor: PALETTE.mid });
  });
});
