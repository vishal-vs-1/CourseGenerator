/* Tests for NoteProse code-block collapse/expand and expandable tables.
 *
 * Also verifies highlight.js output, full-code copying while collapsed, and
 * sanitizeHref safety so the pre-existing prose guarantees stay covered. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CODE_COLLAPSE_LINE_LIMIT,
  collapseCodeLines,
  NoteProse,
  sanitizeHref,
} from "./NoteProse";

describe("collapseCodeLines", () => {
  it("leaves short code blocks untouched and non-collapsible", () => {
    const code = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");
    const view = collapseCodeLines(code, true);
    expect(CODE_COLLAPSE_LINE_LIMIT).toBe(12);
    expect(view).toEqual({
      visibleCode: code,
      totalLines: 12,
      hiddenLines: 0,
      collapsible: false,
    });
  });

  it("slices long blocks to the limit while collapsed and restores them when expanded", () => {
    const code = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join("\n");
    const collapsed = collapseCodeLines(code, true);
    expect(collapsed.collapsible).toBe(true);
    expect(collapsed.totalLines).toBe(15);
    expect(collapsed.hiddenLines).toBe(3);
    expect(collapsed.visibleCode.split("\n")).toHaveLength(12);
    expect(collapsed.visibleCode).not.toContain("line 13");

    const expanded = collapseCodeLines(code, false);
    expect(expanded.visibleCode).toBe(code);
    expect(expanded.hiddenLines).toBe(0);
  });
});

describe("NoteProse code blocks", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  it("renders language label and highlight.js tokens for short code", () => {
    const { container } = render(
      <NoteProse text={"```ts\nconst answer = 42;\n```"} />,
    );
    expect(screen.getByText("ts")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
    const code = container.querySelector("code.hljs");
    expect(code).not.toBeNull();
    expect(code?.innerHTML).toContain("hljs-keyword");
    expect(code?.textContent).toContain("const answer = 42;");
  });

  it("collapses long code blocks and expands/collapses with Show more/Show less", () => {
    const lines = Array.from({ length: 15 }, (_, i) => `const value${i + 1} = ${i + 1};`);
    const { container } = render(
      <NoteProse text={`\`\`\`ts\n${lines.join("\n")}\n\`\`\``} />,
    );

    expect(screen.getByText("ts")).toBeInTheDocument();
    expect(container.querySelector("code.hljs")?.textContent).toContain("const value1 = 1;");
    expect(container.querySelector("code.hljs")?.textContent).toContain("const value12 = 12;");
    expect(container.querySelector("code.hljs")?.textContent).not.toContain("const value13 = 13;");
    expect(screen.getByText("15 lines")).toBeInTheDocument();

    const showMore = screen.getByRole("button", { name: "Show more" });
    expect(showMore).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("3 more lines")).toBeInTheDocument();

    fireEvent.click(showMore);
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(container.querySelector("code.hljs")?.textContent).toContain("const value15 = 15;");
    expect(screen.queryByText("3 more lines")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.getByRole("button", { name: "Show more" })).toBeInTheDocument();
    expect(container.querySelector("code.hljs")?.textContent).not.toContain("const value13 = 13;");
  });

  it("copies the full code even while the block is collapsed", async () => {
    const lines = Array.from({ length: 14 }, (_, i) => `line${i + 1}();`);
    const fullCode = lines.join("\n");
    render(<NoteProse text={`\`\`\`js\n${fullCode}\n\`\`\``} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(fullCode),
    );
    expect(await screen.findByRole("button", { name: "Copied ✓" })).toBeInTheDocument();
  });
});

describe("NoteProse tables", () => {
  const TABLE_MARKDOWN = [
    "| Concept | Formula |",
    "| --- | --- |",
    "| Force | F = ma |",
    "| Energy | E = mc^2 |",
  ].join("\n");

  it("renders tables inside a horizontal scroll wrapper with an Expand button", () => {
    const { container } = render(<NoteProse text={TABLE_MARKDOWN} />);
    const wrapper = container.querySelector(".note-table-wrap");
    expect(wrapper).not.toBeNull();
    expect(within(wrapper as HTMLElement).getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("Force")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand table" })).toBeInTheDocument();
  });

  it("opens a modal table on Expand and closes it with Escape or Close", () => {
    render(<NoteProse text={TABLE_MARKDOWN} />);

    fireEvent.click(screen.getByRole("button", { name: "Expand table" }));
    const dialog = screen.getByRole("dialog", { name: "Table" });
    expect(within(dialog).getByRole("table")).toBeInTheDocument();
    expect(within(dialog).getByText("Force")).toBeInTheDocument();
    expect(within(dialog).getByText("Energy")).toBeInTheDocument();
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Table" })).not.toBeInTheDocument();
    expect(document.body.style.overflow).not.toBe("hidden");

    fireEvent.click(screen.getByRole("button", { name: "Expand table" }));
    const close = screen.getByRole("button", { name: "Close expanded table" });
    expect(close).toHaveAttribute("title", "Close");
    fireEvent.click(close);
    expect(screen.queryByRole("dialog", { name: "Table" })).not.toBeInTheDocument();
  });

  it("keeps existing href sanitization guarantees", () => {
    expect(sanitizeHref("https://example.com/a")).toBe("https://example.com/a");
    expect(sanitizeHref("mailto:me@example.com")).toBe("mailto:me@example.com");
    expect(sanitizeHref("#note-section-1")).toBe("#note-section-1");
    expect(sanitizeHref("javascript:alert(1)")).toBeNull();
    expect(sanitizeHref("data:text/html,x")).toBeNull();
  });
});
