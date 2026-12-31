/* API client tests for the content-review fields added to settings and build
 * requests. Fetch is stubbed; no network is used. */

import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "./api";
import type { SettingsStatus } from "./types";

const SETTINGS: SettingsStatus = {
  key_configured: true,
  env_key: false,
  stored_model: "model-a",
  env_model: "",
  thinking_mode: "off",
  models: ["model-a"],
  model_catalog: [],
  model_error: "",
  configured: true,
  review_mode: "standard",
  reviewer_model: null,
  reviewer_thinking: "off",
};

/** Stub fetch with one OK JSON response and return the mock. */
function mockFetch(payload: unknown = SETTINGS) {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: "OK",
    text: async () => JSON.stringify(payload),
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Parse the URL and JSON body of one recorded fetch call. */
function recorded(fetchMock: ReturnType<typeof mockFetch>) {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return { path: call[0], body: JSON.parse(String(call[1].body)) as Record<string, unknown> };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("review settings API", () => {
  it("saveReviewSettings posts only review fields and a blank key", async () => {
    const fetchMock = mockFetch();
    const result = await api.saveReviewSettings({
      review_mode: "thorough",
      reviewer_model: "model-b",
      reviewer_thinking: "high",
    });
    expect(result).toEqual(SETTINGS);
    expect(recorded(fetchMock)).toEqual({
      path: "/api/settings",
      body: {
        api_key: "",
        review_mode: "thorough",
        reviewer_model: "model-b",
        reviewer_thinking: "high",
      },
    });
  });

  it("saveSettings keeps the legacy three-argument body and appends review fields when provided", async () => {
    const legacyFetch = mockFetch();
    await api.saveSettings("oc_sk_key", "model-a", "high");
    expect(recorded(legacyFetch).body).toEqual({
      api_key: "oc_sk_key",
      model: "model-a",
      thinking: "high",
    });

    const fetchMock = mockFetch();
    await api.saveSettings("", "model-a", "off", {
      review_mode: "off",
      reviewer_model: "",
      reviewer_thinking: "off",
    });
    expect(recorded(fetchMock)).toEqual({
      path: "/api/settings",
      body: {
        api_key: "",
        model: "model-a",
        thinking: "off",
        review_mode: "off",
        reviewer_model: "",
        reviewer_thinking: "off",
      },
    });
  });

  it("startBuild appends review config only when provided and preserves empty overrides", async () => {
    const legacyFetch = mockFetch({ started: true, building: true });
    await api.startBuild("c1", "model-a", "high");
    expect(recorded(legacyFetch)).toEqual({
      path: "/api/courses/c1/build",
      body: { model: "model-a", thinking: "high" },
    });

    const legacyModeFetch = mockFetch({ started: true, building: true });
    await api.startBuild("c1", "model-a", "off", 4, "regenerate");
    expect(recorded(legacyModeFetch)).toEqual({
      path: "/api/courses/c1/build",
      body: { model: "model-a", thinking: "off", batch_size: 4, mode: "regenerate" },
    });

    const reviewFetch = mockFetch({ started: true, building: true });
    await api.startBuild("c1", "model-a", "off", undefined, "build", {
      review_mode: "standard",
      reviewer_model: "",
      reviewer_thinking: "off",
    });
    expect(recorded(reviewFetch)).toEqual({
      path: "/api/courses/c1/build",
      body: {
        model: "model-a",
        thinking: "off",
        review_mode: "standard",
        reviewer_model: "",
        reviewer_thinking: "off",
      },
    });
  });
});
