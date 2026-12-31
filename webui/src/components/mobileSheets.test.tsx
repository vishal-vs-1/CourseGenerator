/* Mobile adaptation tests: modals become bottom sheets below `sm`, and
 * slide-over drawers switch to bottom-sheet placement/vertical motion when
 * the small-screen media query matches. */

import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AskDrawer } from "./features/AskDrawer";
import { AnimatedModal } from "./motion";

function mockMobile(mobile: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: mobile && /max-width: (639|767)px/.test(query),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      }) as unknown as MediaQueryList,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("mobile bottom sheets", () => {
  it("turns AnimatedModal into a full-width bottom sheet below sm", () => {
    render(
      <AnimatedModal open onClose={vi.fn()} ariaLabel="Sheet dialog">
        <div className="p-4">Content</div>
      </AnimatedModal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Sheet dialog" });
    expect(dialog).toHaveClass(
      "max-sm:!w-[100%]",
      "max-sm:!max-h-[85dvh]",
      "max-sm:!rounded-t-2xl",
      "w-fit",
    );
    expect(dialog.parentElement).toHaveClass("items-end", "sm:items-center");
  });

  it("opens AskDrawer as a bottom sheet with vertical motion on small screens", async () => {
    mockMobile(true);
    render(<AskDrawer courseId="c1" open onClose={vi.fn()} />);

    const dialog = await screen.findByRole("dialog", { name: "Ask this course" });
    expect(dialog).toHaveClass("max-h-[85dvh]", "rounded-t-2xl", "w-full");
    expect(dialog).not.toHaveClass("h-full");
    expect(dialog.parentElement).toHaveClass("items-end");
    await waitFor(() => expect(dialog.style.transform).toMatch(/translateY|none|matrix/));
  });

  it("keeps the side drawer layout on larger screens", async () => {
    mockMobile(false);
    render(<AskDrawer courseId="c1" open onClose={vi.fn()} />);

    const dialog = await screen.findByRole("dialog", { name: "Ask this course" });
    expect(dialog).toHaveClass("h-full", "max-w-md");
    expect(dialog).not.toHaveClass("rounded-t-2xl");
    expect(dialog.parentElement).toHaveClass("justify-end");
  });

});
