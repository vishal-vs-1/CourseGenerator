/* Behavior tests for useCourseBuild model-default handling.
 *
 * Ensures a stale saved global default (for example a removed free model) is
 * never pre-selected or offered in the fallback prompt, while a listed saved
 * default still drives builds explicitly. Uses a mocked api; no network. */

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { SettingsStatus } from "../../types";
import { usableSavedModel, useCourseBuild } from "./useCourseBuild";
import type { UseCourseBuildArgs } from "./useCourseBuild";

vi.mock("../../api", () => ({
  api: {
    getFreshSettings: vi.fn(),
    startBuild: vi.fn(),
    cancelBuild: vi.fn(),
  },
}));

/** Build a settings payload with one saved model and the listed catalog. */
function makeSettings(storedModel: string | null, models: string[]): SettingsStatus {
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
  };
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
    vi.mocked(api.getFreshSettings).mockResolvedValue(
      makeSettings("muse-ember-1.1-free", ["muse-ember-1.1", "other"]),
    );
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
    vi.mocked(api.getFreshSettings).mockResolvedValue(
      makeSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]),
    );
    const args = makeArgs();
    const { result } = renderHook(() => useCourseBuild(args));

    await waitFor(() => {
      expect(result.current.buildModel).toBe("muse-ember-1.1");
    });
    expect(result.current.buildModelValid).toBe(true);

    act(() => result.current.onBuildClick("build"));
    await waitFor(() => {
      expect(api.startBuild).toHaveBeenCalledWith("c1", "muse-ember-1.1", "off", undefined, "build");
    });
    expect(result.current.fallbackPrompt).toBeNull();
  });

  it("offers a listed saved default when a chosen model disappeared before submit", async () => {
    vi.mocked(api.getFreshSettings).mockResolvedValue(
      makeSettings("muse-ember-1.1", ["muse-ember-1.1", "other"]),
    );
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
});
