/* Unit tests for the pure course-tab URL helpers. */

import { describe, expect, it } from "vitest";

import {
  COURSE_VIEWS,
  legacyTabTarget,
  parseCourseView,
  tabParamForView,
} from "./courseTabs";

describe("parseCourseView", () => {
  it("resolves all five canonical workspace views", () => {
    expect(COURSE_VIEWS).toEqual(["learn", "materials", "generate", "practice", "more"]);
    for (const view of COURSE_VIEWS) {
      expect(parseCourseView(view)).toBe(view);
    }
  });

  it("maps legacy ?tab=sources and ?tab=settings onto their new tabs", () => {
    expect(parseCourseView("sources")).toBe("materials");
    expect(parseCourseView("settings")).toBe("generate");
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
    expect(legacyTabTarget("settings")).toBe("generate");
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
    expect(tabParamForView("generate", "settings")).toBe("generate");
    expect(tabParamForView("practice", "learn")).toBe("practice");
    expect(tabParamForView("more", "learn")).toBe("more");
  });
});
