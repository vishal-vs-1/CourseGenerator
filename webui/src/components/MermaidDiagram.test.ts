/* Unit tests for MermaidDiagram's pure SVG download helpers. */

import { afterEach, describe, expect, it, vi } from "vitest";

import { downloadSvgFile, svgFilename } from "./MermaidDiagram";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("svgFilename", () => {
  it("slugifies captions into diagram-<slug>.svg", () => {
    expect(svgFilename("Krebs Cycle & ATP!")).toBe("diagram-krebs-cycle-atp.svg");
    expect(svgFilename("  Hello   World  ")).toBe("diagram-hello-world.svg");
  });

  it("falls back to diagram.svg for missing or unusable captions", () => {
    expect(svgFilename()).toBe("diagram.svg");
    expect(svgFilename("")).toBe("diagram.svg");
    expect(svgFilename("!!!")).toBe("diagram.svg");
  });

  it("bounds long captions to 60 slug characters", () => {
    const filename = svgFilename("a".repeat(120));
    expect(filename).toBe(`diagram-${"a".repeat(60)}.svg`);
  });
});

describe("downloadSvgFile", () => {
  it("creates a Blob URL, clicks an anchor with the filename, and revokes the URL", () => {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const createObjectURL = vi.fn((_blob: Blob) => "blob:diagram");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectURL,
    });
    const clicks: Array<{ href: string; download: string }> = [];
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicks.push({ href: this.href, download: this.download });
      });
    vi.useFakeTimers();

    try {
      downloadSvgFile("<svg xmlns='http://www.w3.org/2000/svg'></svg>", "diagram-test.svg");

      expect(createObjectURL).toHaveBeenCalledTimes(1);
      const blob = createObjectURL.mock.calls[0][0];
      expect(blob.type).toBe("image/svg+xml;charset=utf-8");
      expect(clicks).toHaveLength(1);
      expect(clicks[0].download).toBe("diagram-test.svg");
      expect(clicks[0].href).toContain("blob:diagram");
      expect(clickSpy).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:diagram");
    } finally {
      vi.useRealTimers();
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        value: originalCreate,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        value: originalRevoke,
      });
    }
  });
});
