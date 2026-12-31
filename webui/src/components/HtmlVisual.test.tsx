/* Behavior tests for the sandboxed HTML/CSS note visual renderer. */

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { HtmlVisual, isUnsafeVisualHtml } from "./HtmlVisual";

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

describe("isUnsafeVisualHtml", () => {
  it("accepts compact self-contained HTML/CSS and rejects unsafe content", () => {
    expect(isUnsafeVisualHtml('<div class="flow">A -> B</div>')).toBe(false);
    expect(isUnsafeVisualHtml("<script>alert(1)</script>")).toBe(true);
    expect(isUnsafeVisualHtml('<div onclick="alert(1)">x</div>')).toBe(true);
    expect(isUnsafeVisualHtml('<img src="https://example.com/x.png">')).toBe(true);
    expect(isUnsafeVisualHtml('<div style="background:url(https://x)">x</div>')).toBe(true);
    expect(isUnsafeVisualHtml("")).toBe(true);
  });
});

describe("HtmlVisual", () => {
  it("renders valid HTML in a scriptless sandboxed iframe with caption", () => {
    render(
      <HtmlVisual
        html='<div class="flow">Scope -&gt; Closure</div>'
        caption="Closure capture visual"
      />,
    );
    const frame = screen.getByTitle("Closure capture visual");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame).toHaveAttribute("sandbox", "allow-same-origin");
    const srcDoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcDoc).toContain("Scope");
    expect(srcDoc).toContain("--diagram-ink");
    expect(srcDoc).toContain("--diagram-accent-ink");
    expect(srcDoc).toContain("--accent-contrast");
    expect(srcDoc).toContain(".diagram-node");
    expect(screen.getByText("Closure capture visual")).toBeInTheDocument();
    expect(screen.getByRole("figure")).toBeInTheDocument();
  });

  it("normalizes stored visuals and decodes escaped caption arrows in display", () => {
    render(
      <HtmlVisual
        html={
          "<style>.bad{background:#fee2e2}.shared{background:var(--accent,#2563eb);" +
          "color:var(--accent-ink,#fff)}</style>" +
          "<div class='bad'><span class='shared'>K0 \\u2192 S1</span></div>"
        }
        caption={"K0 \\u2192 S1 and K1 \\u2192 S2"}
      />,
    );
    const frame = screen.getByTitle("K0 → S1 and K1 → S2");
    const srcDoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcDoc).toContain("var(--diagram-failure-surface)");
    expect(srcDoc).toContain("var(--diagram-accent-ink)");
    expect(srcDoc).toContain("K0 → S1");
    expect(screen.getByText("K0 → S1 and K1 → S2")).toBeInTheDocument();
  });

  it("uses dark fallback diagram tokens when the active theme is dark", () => {
    document.documentElement.dataset.theme = "dark";
    render(<HtmlVisual html="<div class='box'>Dark</div>" caption="Dark visual" />);
    const frame = screen.getByTitle("Dark visual");
    const srcDoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcDoc).toContain("color-scheme: dark");
    expect(srcDoc).toContain("--diagram-surface: #1c1c1c;");
  });

  it("shows a caption or fallback text instead of an iframe for unsafe HTML", () => {
    const { container } = render(
      <HtmlVisual html="<script>alert(1)</script>" caption="Safe explanation caption" />,
    );
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByText("Safe explanation caption")).toBeInTheDocument();
  });

  it("renders a fallback explanation when unsafe HTML has no caption", () => {
    const { container } = render(<HtmlVisual html="<script>alert(1)</script>" />);
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByText("Visual unavailable.")).toBeInTheDocument();
  });
});
