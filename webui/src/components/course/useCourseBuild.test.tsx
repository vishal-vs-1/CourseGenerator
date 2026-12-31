/* Behavior tests for useCourseBuild model-default handling.
 *
 * Ensures a stale saved global default (for example a removed free model) is
 * never pre-selected or offered in the fallback prompt, while a listed saved
 * default still drives builds explicitly. Uses a mocked api; no network. */

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { CourseDetail, SettingsStatus } from "../../types";
import { usableSavedModel, useCourseBuild } from "./useCourseBuild";
import type { UseCourseBuildArgs } from "./useCourseBuild";

vi.mock("../../api", () => ({
  api: {
    getSettings: vi.fn(),
    saveSettings: vi.fn(),
    saveReviewSettings: vi.fn(),
    startBuild: vi.fn(),
    cancelBuild: vi.fn(),
  },
}));

/** Build a settings payload with one saved model and the listed catalog. */
function makeSettings(
  storedModel: string | null,
  models: string[],
  review: Partial<
    Pick<SettingsStatus, "review_mode" | "reviewer_model" | "reviewer_thinking">
  > = {},
): SettingsStatus {
  return {
    key_configured: true,
    env_key: false,
    stored_model: storedModel,
    env_model: "",
    thinking_mode: "off",
    models,
    model_catalog: [],
    model_error: "",
    configured: Boolean(storedModel && models.includes(storedModel)),
    ...review,
  };
}

/** Mock local settings (and optionally review settings) for a hook test. */
function mockSettings(
  storedModel: string | null,
  models: string[],
  review: Partial<
    Pick<SettingsStatus, "review_mode" | "reviewer_model" | "reviewer_thinking">
  > = {},
) {
  const payload = makeSettings(storedModel, models, review);
  vi.mocked(api.getSettings).mockResolvedValue(payload);
  return payload;
}

/** Hook args with a no-op loader/notifier for build-action tests. */
function makeArgs(): UseCourseBuildArgs {
  return {
    courseId: "c1",
    detail: null,
    load: vi.fn().mockResolvedValue(undefined),
    setError: vi.fn(),
    notify: vi.fn(),
  };
}

beforeEach(() => {
  vi.mocked(api.startBuild).mockResolvedValue({ started: true, building: true });
  vi.mocked(api.saveReviewSettings).mockResolvedValue(
    makeSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]),
  );
});

describe("usableSavedModel", () => {
  it("keeps a listed default and rejects a stale one", () => {
    expect(usableSavedModel("muse-ember-1.1", ["muse-ember-1.1", "other"])).toBe(
      "muse-ember-1.1",
    );
    expect(usableSavedModel("muse-ember-1.1-free", ["muse-ember-1.1", "other"])).toBe("");
    expect(usableSavedModel("  ", ["model-a"])).toBe("");
    // Unknown catalog (empty list) keeps the configured value for later validation.
    expect(usableSavedModel("model-a", [])).toBe("model-a");
  });
});

describe("useCourseBuild saved default", () => {
  it("never offers a stale saved model when Build is clicked", async () => {
    mockSettings("muse-ember-1.1-free", ["muse-ember-1.1", "other"]);
    const args = makeArgs();
    const { result } = renderHook(() => useCourseBuild(args));

    await waitFor(() => {
      expect(result.current.buildModels).toEqual(["muse-ember-1.1", "other"]);
    });
    expect(result.current.buildModel).toBe("");
    expect(result.current.buildModelValid).toBe(false);

    act(() => result.current.onBuildClick("build"));

    expect(result.current.fallbackPrompt).toBeNull();
    expect(result.current.buildError).toMatch(/No usable model/i);
    expect(args.setError).toHaveBeenCalledWith(expect.stringMatching(/No usable model/i));
    expect(api.startBuild).not.toHaveBeenCalled();
  });

  it("pre-selects a listed saved default and sends it explicitly", async () => {
    mockSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]);
    const args = makeArgs();
    const { result } = renderHook(() => useCourseBuild(args));

    await waitFor(() => {
      expect(result.current.buildModel).toBe("muse-ember-1.1");
    });
    expect(result.current.buildModelValid).toBe(true);

    act(() => result.current.onBuildClick("build"));
    await waitFor(() => {
      expect(api.startBuild).toHaveBeenCalledWith(
        "c1",
        "muse-ember-1.1",
        "off",
        undefined,
        "build",
        { review_mode: "standard", reviewer_model: "", reviewer_thinking: "off" },
      );
    });
    expect(result.current.fallbackPrompt).toBeNull();
  });

  it("offers a listed saved default when a chosen model disappeared before submit", async () => {
    mockSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]);
    vi.mocked(api.startBuild).mockRejectedValueOnce(
      new Error("model other is not available on the gateway"),
    );
    const args = makeArgs();
    const { result } = renderHook(() => useCourseBuild(args));
    await waitFor(() => expect(result.current.buildModel).toBe("muse-ember-1.1"));

    act(() => result.current.onBuildModelChange("other"));
    act(() => result.current.onBuildClick("build"));

    await waitFor(() => {
      expect(result.current.fallbackPrompt).toMatchObject({
        failedModel: "other",
        defaultModel: "muse-ember-1.1",
        mode: "build",
      });
    });
  });

  it("loads saved defaults from local settings without triggering a catalog refresh", async () => {
    mockSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]);
    const { result } = renderHook(() => useCourseBuild(makeArgs()));

    await waitFor(() => {
      expect(result.current.buildModel).toBe("muse-ember-1.1");
    });
    expect(result.current.buildModelValid).toBe(true);
    expect(result.current.reviewMode).toBe("standard");
    expect(result.current.reviewerModel).toBe("");
    expect(result.current.reviewerThinking).toBe("off");
    expect(api.getSettings).toHaveBeenCalledTimes(1);
  });

  it("re-reads local settings after a failed build and clears a stale selection", async () => {
    mockSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]);
    const initial = makeArgs();
    const { result, rerender } = renderHook(
      (args: UseCourseBuildArgs) => useCourseBuild(args),
      { initialProps: initial },
    );
    await waitFor(() => {
      expect(result.current.buildModel).toBe("muse-ember-1.1");
    });
    act(() => result.current.onBuildModelChange("other"));
    expect(api.getSettings).toHaveBeenCalledTimes(1);

    // The backend synced the catalog when the build failed; the local settings
    // endpoint now omits the expired model. No gateway refresh call is made.
    mockSettings("muse-ember-1.1", ["muse-ember-1.1"]);
    rerender({
      ...initial,
      detail: {
        building: false,
        build_progress: {
          status: "failed",
          started_at: "2026-12-24T10:00:00Z",
          finished_at: "2026-12-24T10:00:05Z",
        },
      } as CourseDetail,
    });

    await waitFor(() => {
      expect(result.current.buildModels).toEqual(["muse-ember-1.1"]);
    });
    expect(result.current.buildModel).toBe("");
    expect(result.current.buildModelValid).toBe(false);
    expect(api.getSettings).toHaveBeenCalledTimes(2);
  });
});

describe("useCourseBuild content review", () => {
  it("loads review settings and sends them with builds", async () => {
    mockSettings("muse-ember-1.1", ["muse-ember-1.1", "other"], {
      review_mode: "thorough",
      reviewer_model: "other",
      reviewer_thinking: "high",
    });
    const { result } = renderHook(() => useCourseBuild(makeArgs()));

    await waitFor(() => {
      expect(result.current.buildModel).toBe("muse-ember-1.1");
    });
    expect(result.current.reviewMode).toBe("thorough");
    expect(result.current.reviewerModel).toBe("other");
    expect(result.current.reviewerThinking).toBe("high");

    act(() => result.current.onBuildClick("build"));
    await waitFor(() => {
      expect(api.startBuild).toHaveBeenCalledWith(
        "c1",
        "muse-ember-1.1",
        "off",
        undefined,
        "build",
        { review_mode: "thorough", reviewer_model: "other", reviewer_thinking: "high" },
      );
    });
  });

  it("saves review changes via saveReviewSettings and skips unchanged values", async () => {
    mockSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]);
    const args = makeArgs();
    const notify = vi.fn();
    args.notify = notify;
    const { result } = renderHook(() => useCourseBuild(args));
    await waitFor(() => {
      expect(result.current.buildModel).toBe("muse-ember-1.1");
    });

    act(() => result.current.setReviewMode("thorough"));
    expect(result.current.reviewMode).toBe("thorough");
    await waitFor(() => {
      expect(api.saveReviewSettings).toHaveBeenCalledWith({
        review_mode: "thorough",
        reviewer_model: "",
        reviewer_thinking: "off",
      });
    });

    act(() => result.current.setReviewMode("thorough"));
    expect(api.saveReviewSettings).toHaveBeenCalledTimes(1);

    act(() => result.current.setReviewerModel("other"));
    await waitFor(() => {
      expect(api.saveReviewSettings).toHaveBeenLastCalledWith({
        review_mode: "thorough",
        reviewer_model: "other",
        reviewer_thinking: "off",
      });
    });

    act(() => result.current.setReviewerThinking("high"));
    await waitFor(() => {
      expect(api.saveReviewSettings).toHaveBeenLastCalledWith({
        review_mode: "thorough",
        reviewer_model: "other",
        reviewer_thinking: "high",
      });
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("keeps local review state and notifies when saving fails", async () => {
    mockSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]);
    vi.mocked(api.saveReviewSettings).mockRejectedValueOnce(new Error("offline"));
    const args = makeArgs();
    const notify = vi.fn();
    args.notify = notify;
    const { result } = renderHook(() => useCourseBuild(args));
    await waitFor(() => {
      expect(result.current.buildModel).toBe("muse-ember-1.1");
    });

    act(() => result.current.setReviewerThinking("high"));
    expect(result.current.reviewerThinking).toBe("high");
    await waitFor(() => {
      expect(notify).toHaveBeenCalledWith(
        expect.stringMatching(/Could not save review settings: offline/),
        "error",
      );
    });

    act(() => result.current.onBuildClick("build"));
    await waitFor(() => {
      expect(api.startBuild).toHaveBeenCalledWith(
        "c1",
        "muse-ember-1.1",
        "off",
        undefined,
        "build",
        { review_mode: "standard", reviewer_model: "", reviewer_thinking: "high" },
      );
    });
  });

  it("passes the same review config on fallback build retries", async () => {
    mockSettings("muse-ember-1.1", ["muse-ember-1.1", "other"], {
      review_mode: "thorough",
      reviewer_model: "other",
      reviewer_thinking: "high",
    });
    vi.mocked(api.startBuild)
      .mockRejectedValueOnce(new Error("model other is not available on the gateway"))
      .mockResolvedValueOnce({ started: true, building: true });
    const args = makeArgs();
    const { result } = renderHook(() => useCourseBuild(args));
    await waitFor(() => {
      expect(result.current.buildModel).toBe("muse-ember-1.1");
    });

    act(() => result.current.onBuildModelChange("other"));
    act(() => result.current.onBuildClick("build"));
    await waitFor(() => {
      expect(result.current.fallbackPrompt).toMatchObject({ failedModel: "other" });
    });

    act(() => {
      void result.current.onTryDefaultModel();
    });
    await waitFor(() => {
      expect(api.startBuild).toHaveBeenLastCalledWith(
        "c1",
        "muse-ember-1.1",
        "off",
        undefined,
        "build",
        { review_mode: "thorough", reviewer_model: "other", reviewer_thinking: "high" },
      );
    });
  });

  it("saves review settings with Save as default and restores saved values with Use default", async () => {
    mockSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]);
    vi.mocked(api.saveReviewSettings).mockImplementation(
      () => new Promise<SettingsStatus>(() => undefined),
    );
    const args = makeArgs();
    const { result } = renderHook(() => useCourseBuild(args));
    await waitFor(() => {
      expect(result.current.buildModel).toBe("muse-ember-1.1");
    });

    act(() => result.current.setReviewMode("thorough"));
    act(() => result.current.setReviewerModel("other"));
    act(() => result.current.setReviewerThinking("high"));

    vi.mocked(api.saveSettings).mockResolvedValue(
      makeSettings("muse-ember-1.1", ["muse-ember-1.1", "other"], {
        review_mode: "thorough",
        reviewer_model: "other",
        reviewer_thinking: "high",
      }),
    );
    await act(async () => {
      await result.current.onSaveAsDefault();
    });
    expect(api.saveSettings).toHaveBeenCalledWith("", "muse-ember-1.1", "off", {
      review_mode: "thorough",
      reviewer_model: "other",
      reviewer_thinking: "high",
    });
    expect(result.current.savedReviewMode).toBe("thorough");
    expect(result.current.savedReviewerModel).toBe("other");
    expect(result.current.savedReviewerThinking).toBe("high");

    act(() => {
      result.current.setReviewMode("off");
      result.current.setReviewerModel("");
      result.current.setReviewerThinking("off");
    });
    expect(result.current.reviewMode).toBe("off");
    expect(result.current.reviewerModel).toBe("");
    expect(result.current.reviewerThinking).toBe("off");

    act(() => result.current.onUseDefault());
    expect(result.current.reviewMode).toBe("thorough");
    expect(result.current.reviewerModel).toBe("other");
    expect(result.current.reviewerThinking).toBe("high");
  });
});
