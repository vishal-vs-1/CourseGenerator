/* Guards against colour variables that do not exist (they render as black). */

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MasteryRing } from "./motion";

describe("MasteryRing", () => {
  it("uses the two accent colours defined in index.css", () => {
    const { container } = render(<MasteryRing value={50} />);
    const stops = [...container.querySelectorAll("stop")];
    expect(stops.map((stop) => stop.getAttribute("stop-color"))).toEqual([
      "var(--accent)",
      "var(--accent-2)",
    ]);
  });
});
