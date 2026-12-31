/* Mobile web-app contract checks for static shell/CSS guarantees that are
 * easy to regress: viewport-fit=cover, safe-area helpers, coarse-pointer
 * visibility support, and 16px mobile form controls (no iOS focus zoom). */

import { describe, expect, it } from "vitest";

import css from "./index.css?raw";
import html from "../index.html?raw";

describe("mobile shell contract", () => {
  it("opts into viewport-fit=cover for safe-area insets", () => {
    expect(html).toMatch(/name="viewport"/);
    expect(html).toContain("viewport-fit=cover");
  });

  it("defines safe-area helpers and keeps mobile inputs at 16px", () => {
    expect(css).toContain(".pb-safe");
    expect(css).toContain("env(safe-area-inset-bottom)");
    expect(css).toMatch(/@media \(max-width: 639px\)/);
    expect(css).toContain("font-size: 16px !important");
  });
});
