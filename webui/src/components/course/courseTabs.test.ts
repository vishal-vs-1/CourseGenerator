/* Unit tests for the pure course-tab URL helpers. */

import { describe, expect, it } from "vitest";

import {
  COURSE_VIEWS,
  legacyTabTarget,
  parseCourseView,
  tabParamForView,
} from "./courseTabs";

describe("parseCourseView", () => {
  it("resolves the three canonical workspace views", () => {
    expect(COURSE_VIEWS).toEqual(["learn", "practice", "materials"]);
    for (const view of COURSE_VIEWS) {
      expect(parseCourseView(view)).toBe(view);
    }
  });

  it("maps legacy tabs onto Materials", () => {
    expect(parseCourseView("sources")).toBe("materials");
    expect(parseCourseView("settings")).toBe("materials");
    expect(parseCourseView("generate")).toBe("materials");
    expect(parseCourseView("more")).toBe("materials");
  });

  it("defaults missing or unknown tab params to learn", () => {
    expect(parseCourseView(null)).toBe("learn");
    expect(parseCourseView(undefined)).toBe("learn");
    expect(parseCourseView("")).toBe("learn");
    expect(parseCourseView("bogus")).toBe("learn");
  });
});

describe("legacyTabTarget", () => {
  it("returns canonical targets only for legacy aliases", () => {
    expect(legacyTabTarget("sources")).toBe("materials");
    expect(legacyTabTarget("settings")).toBe("materials");
    expect(legacyTabTarget("generate")).toBe("materials");
    expect(legacyTabTarget("more")).toBe("materials");
    expect(legacyTabTarget("learn")).toBeNull();
    expect(legacyTabTarget("materials")).toBeNull();
    expect(legacyTabTarget(null)).toBeNull();
  });
});

describe("tabParamForView", () => {
  it("omits ?tab when switching to learn from a normal or non-learn URL", () => {
    expect(tabParamForView("learn", null)).toBeNull();
    expect(tabParamForView("learn", "materials")).toBeNull();
    expect(tabParamForView("learn", "settings")).toBeNull();
  });

  it("preserves an explicit ?tab=learn when its tab is clicked again", () => {
    expect(tabParamForView("learn", "learn")).toBe("learn");
  });

  it("writes canonical tab params for every non-learn view", () => {
    expect(tabParamForView("materials", null)).toBe("materials");
    expect(tabParamForView("practice", "learn")).toBe("practice");
    expect(parseCourseView("generate")).toBe("materials");
    expect(parseCourseView("more")).toBe("materials");
  });
});
