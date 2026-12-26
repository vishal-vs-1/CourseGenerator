/* Unit tests for the pure course-creation draft helpers.
 *
 * Responsibilities:
 * - Lock down title suggestions, YouTube/website duplicate canonicalization,
 *   PDF page-range + draft validation, file classification, and preference
 *   persistence (`cg-create-prefs`) without React or network access.
 *
 * Boundaries:
 * - Only `addStagedMaterial` touches the mocked `api` module; every other test
 *   exercises pure logic and injectable Storage.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import {
  CREATE_PREFS_KEY,
  addStagedMaterial,
  canonicalWebsiteKey,
  canonicalYouTubeKey,
  classifyFile,
  duplicateOf,
  emptyStagedMaterial,
  failureSummary,
  isCaptionFile,
  loadCreatePrefs,
  materialDetails,
  materialLabel,
  parsePageRange,
  parseYouTubeUrl,
  pastedTextLabel,
  resolveInitialPrefs,
  saveCreatePrefs,
  suggestCourseTitle,
  suggestTitleFromFile,
  suggestTitleFromUrl,
  validateDraft,
  validateMaterial,
  type StagedMaterial,
} from "./draft";

vi.mock("../../api", () => ({
  api: {
    addYouTube: vi.fn(),
    uploadPdf: vi.fn(),
    uploadVideo: vi.fn(),
    addArticle: vi.fn(),
    uploadAudio: vi.fn(),
    uploadText: vi.fn(),
  },
}));

/** Build a fake browser File with deterministic metadata. */
function makeFile(name: string, type = "", size = 5, lastModified = 1000): File {
  const content = new Uint8Array(size);
  return new File([content], name, { type, lastModified });
}

/** Build a staged material draft with overrides. */
function makeItem(overrides: Partial<StagedMaterial> = {}): StagedMaterial {
  return { ...emptyStagedMaterial(overrides.type ?? "pdf"), ...overrides };
}

/** Build a minimal SourceItem-shaped payload for mocked API responses. */
function sourcePayload(title: string) {
  return {
    source: {
      id: "s1",
      course_id: "c1",
      kind: "youtube_video",
      title,
      location: "",
      duration_s: null,
      page_count: null,
      page_start: null,
      page_end: null,
      file_url: null,
      job: null,
    },
  };
}

beforeEach(() => {
  vi.mocked(api.addYouTube).mockResolvedValue({
    type: "single",
    source: sourcePayload("Video").source,
  });
  vi.mocked(api.uploadPdf).mockResolvedValue(sourcePayload("PDF"));
  vi.mocked(api.uploadVideo).mockResolvedValue(sourcePayload("Video"));
  vi.mocked(api.addArticle).mockResolvedValue(sourcePayload("Article"));
  vi.mocked(api.uploadAudio).mockResolvedValue(sourcePayload("Audio"));
  vi.mocked(api.uploadText).mockResolvedValue(sourcePayload("Text"));
});

describe("title suggestions", () => {
  it("derives readable titles from file names", () => {
    expect(suggestTitleFromFile("operating_systems_lecture_01_1080p.pdf")).toBe(
      "Operating Systems Lecture 01",
    );
    expect(suggestTitleFromFile("rust-ownership.md")).toBe("Rust Ownership");
    expect(suggestTitleFromFile("C++ primer.pdf")).toBe("C++ Primer");
    expect(suggestTitleFromFile(".pdf")).toBe("");
  });

  it("derives titles from YouTube video/playlist URLs", () => {
    expect(suggestTitleFromUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "YouTube video dQw4w9WgXcQ",
    );
    expect(suggestTitleFromUrl("https://youtu.be/abc123XYZ00?t=12")).toBe(
      "YouTube video abc123XYZ00",
    );
    expect(suggestTitleFromUrl("https://www.youtube.com/shorts/shortId1")).toBe(
      "YouTube video shortId1",
    );
    expect(
      suggestTitleFromUrl("https://www.youtube.com/playlist?list=PL1234567890"),
    ).toBe("YouTube playlist");
  });

  it("derives titles from website slugs and falls back to the domain", () => {
    expect(suggestTitleFromUrl("https://example.com/blog/rust-ownership?utm_source=x")).toBe(
      "Rust Ownership",
    );
    expect(suggestTitleFromUrl("https://example.com/guides/index.html")).toBe("Guides");
    expect(suggestTitleFromUrl("https://www.example.com/")).toBe("Example");
    expect(suggestTitleFromUrl("https://doc.rust-lang.org/")).toBe("Rust Lang");
    expect(suggestTitleFromUrl("https://example.co.uk/")).toBe("Example");
    expect(suggestTitleFromUrl("not a url")).toBe("");
    expect(suggestTitleFromUrl("javascript:alert(1)")).toBe("");
  });

  it("suggests from the first usable staged material", () => {
    const urlItem = makeItem({ type: "youtube", url: "https://youtu.be/abc123XYZ00" });
    const pdfItem = makeItem({ type: "pdf", file: makeFile("linear_algebra.pdf", "application/pdf") });
    expect(suggestCourseTitle([urlItem, pdfItem])).toBe("YouTube video abc123XYZ00");
    expect(suggestCourseTitle([makeItem({ type: "website", url: "https://example.com" })])).toBe(
      "Example",
    );
    expect(suggestCourseTitle([makeItem({ type: "website", url: "" })])).toBe("");
    expect(suggestCourseTitle([pdfItem])).toBe("Linear Algebra");
    expect(suggestCourseTitle([])).toBe("");
  });
});

describe("file classification", () => {
  it("classifies pdf, video, audio, text, and caption files", () => {
    expect(classifyFile(makeFile("book.pdf", "application/pdf"))).toBe("pdf");
    expect(classifyFile(makeFile("clip.mp4"))).toBe("video");
    expect(classifyFile(makeFile("talk.webm", "video/webm"))).toBe("video");
    expect(classifyFile(makeFile("audio.mp3"))).toBe("audio");
    expect(classifyFile(makeFile("notes.md"))).toBe("text");
    expect(classifyFile(makeFile("notes.txt", "text/plain"))).toBe("text");
    expect(classifyFile(makeFile("slides.pptx"))).toBeNull();
    const captions = makeFile("captions.vtt", "text/vtt");
    expect(isCaptionFile(captions)).toBe(true);
    expect(classifyFile(captions)).toBeNull();
    expect(isCaptionFile(makeFile("captions.srt"))).toBe(true);
  });
});

describe("YouTube parsing and duplicate detection", () => {
  it("parses watch, short, embed, live, and playlist links", () => {
    expect(parseYouTubeUrl("https://www.youtube.com/watch?v=abc123XYZ00")).toEqual({
      kind: "video",
      id: "abc123XYZ00",
    });
    expect(parseYouTubeUrl("https://youtu.be/abc123XYZ00")).toEqual({
      kind: "video",
      id: "abc123XYZ00",
    });
    expect(parseYouTubeUrl("https://www.youtube.com/shorts/abc123XYZ00")).toEqual({
      kind: "video",
      id: "abc123XYZ00",
    });
    expect(parseYouTubeUrl("https://www.youtube.com/live/abc123XYZ00")).toEqual({
      kind: "video",
      id: "abc123XYZ00",
    });
    expect(parseYouTubeUrl("https://www.youtube.com/playlist?list=PL42")).toEqual({
      kind: "playlist",
      id: "PL42",
    });
    expect(parseYouTubeUrl("https://www.youtube.com/watch?list=PL42")).toEqual({
      kind: "playlist",
      id: "PL42",
    });
    expect(parseYouTubeUrl("https://example.com/watch?v=abc")).toBeNull();
  });

  it("canonicalizes cosmetic YouTube variations to the same key", () => {
    const watch = canonicalYouTubeKey("https://www.youtube.com/watch?v=abc123XYZ00&t=30s");
    const short = canonicalYouTubeKey("https://youtu.be/abc123XYZ00?si=sharetracking");
    const shorts = canonicalYouTubeKey("https://m.youtube.com/shorts/abc123XYZ00");
    expect(watch).toBe("video:abc123XYZ00");
    expect(short).toBe(watch);
    expect(shorts).toBe(watch);
    expect(canonicalYouTubeKey("https://www.youtube.com/playlist?list=PL42&si=x")).toBe(
      "playlist:PL42",
    );
  });

  it("canonicalizes website URLs and finds duplicates in the queue", () => {
    expect(canonicalWebsiteKey("https://www.Example.com/Blog/Post/?b=2&a=1#top")).toBe(
      "url:example.com/Blog/Post?a=1&b=2",
    );
    expect(canonicalWebsiteKey("https://example.com/Blog/Post?a=1&b=2")).toBe(
      "url:example.com/Blog/Post?a=1&b=2",
    );
    const first = makeItem({
      type: "youtube",
      url: "https://www.youtube.com/watch?v=abc123XYZ00",
    });
    const equivalent = makeItem({ type: "youtube", url: "https://youtu.be/abc123XYZ00" });
    const different = makeItem({ type: "youtube", url: "https://youtu.be/zzz999ZZZ99" });
    expect(duplicateOf([first], equivalent)?.id).toBe(first.id);
    expect(duplicateOf([first], different)).toBeNull();
    // A queue item never duplicates itself.
    expect(duplicateOf([first], first)).toBeNull();

    const web = makeItem({ type: "website", url: "https://example.com/article" });
    const webVariant = makeItem({ type: "website", url: "https://www.example.com/article/" });
    expect(duplicateOf([web], webVariant)?.id).toBe(web.id);

    const pdfFile = makeFile("book.pdf", "application/pdf", 10, 555);
    const pdf = makeItem({ type: "pdf", file: pdfFile });
    const copy = makeItem({ type: "pdf", file: makeFile("book.pdf", "application/pdf", 10, 555) });
    const other = makeItem({ type: "pdf", file: makeFile("book.pdf", "application/pdf", 11, 555) });
    expect(duplicateOf([pdf], copy)?.id).toBe(pdf.id);
    expect(duplicateOf([pdf], other)).toBeNull();
  });
});

describe("validation", () => {
  it("validates URL materials", () => {
    expect(validateMaterial(makeItem({ type: "youtube", url: "" }))).toBe("Enter a YouTube URL.");
    expect(validateMaterial(makeItem({ type: "youtube", url: "not a url" }))).toMatch(
      /valid YouTube URL/,
    );
    expect(
      validateMaterial(makeItem({ type: "youtube", url: "https://example.com/watch?v=x" })),
    ).toMatch(/not a YouTube URL/);
    expect(
      validateMaterial(makeItem({ type: "youtube", url: "https://youtu.be/abc123XYZ00" })),
    ).toBeNull();

    expect(validateMaterial(makeItem({ type: "website", url: "" }))).toBe(
      "Enter a website URL.",
    );
    expect(validateMaterial(makeItem({ type: "website", url: "ftp://example.com" }))).toMatch(
      /valid website URL/,
    );
    expect(
      validateMaterial(makeItem({ type: "website", url: "https://example.com/article" })),
    ).toBeNull();
  });

  it("validates PDF files and optional page ranges", () => {
    expect(validateMaterial(makeItem({ type: "pdf", file: null }))).toBe("Choose a PDF file.");
    expect(validateMaterial(makeItem({ type: "pdf", file: makeFile("a.txt", "text/plain") }))).toBe(
      "Choose a PDF file (.pdf).",
    );
    const pdf = makeItem({ type: "pdf", file: makeFile("book.pdf", "application/pdf") });
    expect(validateMaterial(pdf)).toBeNull();
    expect(validateMaterial({ ...pdf, pageStart: "1.5" })).toBe(
      "Start page must be a whole number.",
    );
    expect(validateMaterial({ ...pdf, pageStart: "0" })).toBe("Start page must be at least 1.");
    expect(validateMaterial({ ...pdf, pageEnd: "abc" })).toBe("End page must be a whole number.");
    expect(validateMaterial({ ...pdf, pageStart: "9", pageEnd: "3" })).toBe(
      "Start page must be on or before end page.",
    );
    expect(validateMaterial({ ...pdf, pageStart: "3", pageEnd: "3" })).toBeNull();
    expect(validateMaterial({ ...pdf, pageStart: "", pageEnd: "4" })).toBeNull();
  });

  it("parses page ranges and returns inline errors", () => {
    expect(parsePageRange("", "")).toEqual({ ok: true, start: null, end: null });
    expect(parsePageRange("2", "5")).toEqual({ ok: true, start: 2, end: 5 });
    expect(parsePageRange("", "7")).toEqual({ ok: true, start: null, end: 7 });
    expect(parsePageRange("4", "")).toEqual({ ok: true, start: 4, end: null });
    expect(parsePageRange("5", "2")).toEqual({
      ok: false,
      error: "Start page must be on or before end page.",
    });
    expect(parsePageRange("-1", "")).toEqual({ ok: false, error: "Start page must be at least 1." });
  });

  it("validates video/captions, audio, text, and duplicates", () => {
    const video = makeItem({ type: "video", file: makeFile("lesson.mp4", "video/mp4") });
    expect(validateMaterial(makeItem({ type: "video", file: null }))).toBe(
      "Choose a video file.",
    );
    expect(
      validateMaterial(makeItem({ type: "video", file: makeFile("lesson.txt", "text/plain") })),
    ).toMatch(/Unsupported video format/);
    expect(validateMaterial({ ...video, captions: makeFile("caps.txt", "text/plain") })).toBe(
      "Captions must be a .vtt or .srt file.",
    );
    expect(validateMaterial({ ...video, captions: makeFile("caps.vtt", "text/vtt") })).toBeNull();

    expect(validateMaterial(makeItem({ type: "audio", file: null }))).toBe(
      "Choose an audio file.",
    );
    expect(
      validateMaterial(makeItem({ type: "audio", file: makeFile("talk.mp3", "audio/mpeg") })),
    ).toBeNull();
    expect(
      validateMaterial(makeItem({ type: "audio", file: makeFile("talk.doc", "application/msword") })),
    ).toMatch(/Unsupported audio format/);

    expect(validateMaterial(makeItem({ type: "text", file: null }))).toBe(
      "Choose a Markdown or text file.",
    );
    expect(
      validateMaterial(makeItem({ type: "text", file: null, text: "   \n  " })),
    ).toBe("Choose a Markdown or text file.");
    expect(
      validateMaterial(makeItem({ type: "text", file: makeFile("notes.md", "text/markdown") })),
    ).toBeNull();
    expect(
      validateMaterial(makeItem({ type: "text", file: null, text: "# Pasted notes" })),
    ).toBeNull();
    expect(
      validateMaterial(makeItem({ type: "text", file: makeFile("notes.exe", "application/octet-stream") })),
    ).toMatch(/Unsupported text format/);

    const pasted = makeItem({ type: "text", file: null, text: "# Pasted notes\nBody" });
    const pastedDuplicate = makeItem({
      type: "text",
      file: null,
      text: "  # Pasted notes\r\nBody  ",
    });
    expect(duplicateOf([pasted], pastedDuplicate)?.id).toBe(pasted.id);
    expect(
      duplicateOf([pasted], makeItem({ type: "text", file: null, text: "# Different notes" })),
    ).toBeNull();
    expect(validateMaterial(pastedDuplicate, [pasted])).toBe(
      "“Pasted notes” is already in your materials.",
    );

    const first = makeItem({ type: "youtube", url: "https://youtu.be/abc123XYZ00" });
    const duplicate = makeItem({ type: "youtube", url: "https://www.youtube.com/watch?v=abc123XYZ00" });
    expect(validateMaterial(duplicate, [first])).toBe(
      "That YouTube URL is already in your materials.",
    );
    const site = makeItem({ type: "website", url: "https://example.com/a" });
    expect(
      validateMaterial(makeItem({ type: "website", url: "https://www.example.com/a/" }), [site]),
    ).toBe("That website URL is already in your materials.");
    const pdf = makeItem({ type: "pdf", file: makeFile("book.pdf", "application/pdf") });
    expect(validateMaterial(makeItem({ type: "pdf", file: makeFile("book.pdf", "application/pdf") }), [pdf])).toBe(
      "“book.pdf” is already in your materials.",
    );
  });

  it("validates the whole draft with per-item errors and a first-error summary", () => {
    const first = makeItem({ type: "youtube", url: "https://youtu.be/abc123XYZ00" });
    const duplicate = makeItem({ type: "youtube", url: "https://www.youtube.com/watch?v=abc123XYZ00" });
    const result = validateDraft("  ", [first, duplicate]);
    expect(result.ok).toBe(false);
    expect(result.titleError).toBe("Enter a course name.");
    expect(result.itemErrors[duplicate.id]).toBe(
      "That YouTube URL is already in your materials.",
    );
    expect(result.itemErrors[first.id]).toBeUndefined();
    expect(result.summary).toBe("Enter a course name.");

    const itemOnly = validateDraft("Course", [first, duplicate]);
    expect(itemOnly.ok).toBe(false);
    expect(itemOnly.summary).toBe("That YouTube URL is already in your materials.");

    const ok = validateDraft("Course", [first]);
    expect(ok).toEqual({ ok: true, titleError: null, itemErrors: {}, summary: null });
  });
});

describe("preferences", () => {
  it("saves and loads the remembered prefs under cg-create-prefs", () => {
    expect(loadCreatePrefs()).toBeNull();
    saveCreatePrefs({
      visualEnabled: true,
      visualTiming: "during",
      visualHeight: 720,
      lastSourceType: "pdf",
    });
    expect(JSON.parse(window.localStorage.getItem(CREATE_PREFS_KEY) ?? "{}")).toEqual({
      visualEnabled: true,
      visualTiming: "during",
      visualHeight: 720,
      lastSourceType: "pdf",
    });
    expect(loadCreatePrefs()).toEqual({
      visualEnabled: true,
      visualTiming: "during",
      visualHeight: 720,
      lastSourceType: "pdf",
    });
  });

  it("drops malformed stored fields and falls back cleanly", () => {
    window.localStorage.setItem(CREATE_PREFS_KEY, "{not json");
    expect(loadCreatePrefs()).toBeNull();
    window.localStorage.setItem(
      CREATE_PREFS_KEY,
      JSON.stringify({
        visualEnabled: "yes",
        visualTiming: "during",
        visualHeight: 999,
        lastSourceType: "bogus",
      }),
    );
    expect(loadCreatePrefs()).toEqual({ visualTiming: "during" });
    window.localStorage.setItem(CREATE_PREFS_KEY, JSON.stringify({ visualHeight: "x" }));
    expect(loadCreatePrefs()).toBeNull();
  });

  it("resolves initial prefs with stored choices overriding defaultVisualEnabled", () => {
    expect(resolveInitialPrefs(null, true)).toEqual({
      visualEnabled: true,
      visualTiming: "after",
      visualHeight: 480,
      lastSourceType: "youtube",
    });
    expect(resolveInitialPrefs(null, undefined)).toEqual({
      visualEnabled: false,
      visualTiming: "after",
      visualHeight: 480,
      lastSourceType: "youtube",
    });
    expect(
      resolveInitialPrefs(
        { visualEnabled: false, visualTiming: "during", visualHeight: 1080, lastSourceType: "video" },
        true,
      ),
    ).toEqual({
      visualEnabled: false,
      visualTiming: "during",
      visualHeight: 1080,
      lastSourceType: "video",
    });
  });
});

describe("queue labels and summaries", () => {
  it("formats labels and details for every material type", () => {
    const pdf = makeItem({
      type: "pdf",
      file: makeFile("book.pdf", "application/pdf", 2048),
      pageStart: "3",
      pageEnd: "9",
    });
    expect(materialLabel(pdf)).toBe("book.pdf");
    expect(materialDetails(pdf)).toBe("2.0 KB · pages 3–9");
    expect(materialDetails({ ...pdf, pageStart: "3", pageEnd: "" })).toBe("2.0 KB · from page 3");
    expect(materialDetails({ ...pdf, pageStart: "", pageEnd: "" })).toBe("2.0 KB · whole book");

    const video = makeItem({
      type: "video",
      file: makeFile("lesson.mp4", "video/mp4", 4096),
      captions: makeFile("lesson.vtt", "text/vtt"),
    });
    expect(materialDetails(video)).toBe("4.0 KB · captions lesson.vtt");
    expect(materialDetails({ ...video, captions: null })).toBe("4.0 KB · no captions");

    const playlist = makeItem({ type: "youtube", url: "https://www.youtube.com/playlist?list=PL42" });
    expect(materialLabel(playlist)).toBe("https://www.youtube.com/playlist?list=PL42");
    expect(materialDetails(playlist)).toBe("Playlist PL42 · choose videos next");
    expect(
      materialDetails(makeItem({ type: "youtube", url: "https://youtu.be/abc123XYZ00" })),
    ).toBe("Video abc123XYZ00");
    expect(
      materialDetails(makeItem({ type: "website", url: "https://www.example.com/blog/post" })),
    ).toBe("example.com");

    const pasted = makeItem({ type: "text", file: null, text: "# Rust Notes\nOwnership rules" });
    expect(pastedTextLabel("# Rust Notes\nOwnership rules")).toBe("Rust Notes");
    expect(materialLabel(pasted)).toBe("Rust Notes");
    expect(materialDetails(pasted)).toBe("Pasted text · 28 characters");
    expect(materialLabel(makeItem({ type: "text", file: null, text: "" }))).toBe(
      "Text / Markdown file",
    );
  });

  it("summarizes failures with the first error and remaining count", () => {
    expect(failureSummary([])).toBe("");
    expect(failureSummary([{ label: "A", message: "blocked" }])).toBe(
      "1 material could not be added: A — blocked",
    );
    expect(
      failureSummary([
        { label: "A", message: "blocked" },
        { label: "B", message: "duplicate" },
      ]),
    ).toBe("2 materials could not be added: A — blocked (+1 more)");
  });
});

describe("addStagedMaterial", () => {
  it("dispatches each material type to its API method", async () => {
    const pdfFile = makeFile("book.pdf", "application/pdf");
    await expect(
      addStagedMaterial("c1", {
        ...makeItem({ type: "pdf", file: pdfFile }),
        pageStart: "2",
        pageEnd: "8",
      }),
    ).resolves.toEqual({ kind: "added", title: "PDF" });
    expect(api.uploadPdf).toHaveBeenCalledWith("c1", pdfFile, 2, 8);

    const videoFile = makeFile("lesson.mp4", "video/mp4");
    const captions = makeFile("lesson.srt");
    await expect(
      addStagedMaterial("c1", makeItem({ type: "video", file: videoFile, captions })),
    ).resolves.toEqual({ kind: "added", title: "Video" });
    expect(api.uploadVideo).toHaveBeenCalledWith("c1", videoFile, captions);

    await expect(
      addStagedMaterial("c1", makeItem({ type: "website", url: " https://example.com/a " })),
    ).resolves.toEqual({ kind: "added", title: "Article" });
    expect(api.addArticle).toHaveBeenCalledWith("c1", "https://example.com/a");

    const audioFile = makeFile("talk.mp3", "audio/mpeg");
    await expect(
      addStagedMaterial("c1", makeItem({ type: "audio", file: audioFile })),
    ).resolves.toEqual({ kind: "added", title: "Audio" });
    expect(api.uploadAudio).toHaveBeenCalledWith("c1", audioFile);

    const textFile = makeFile("notes.md", "text/markdown");
    await expect(
      addStagedMaterial("c1", makeItem({ type: "text", file: textFile })),
    ).resolves.toEqual({ kind: "added", title: "Text" });
    expect(api.uploadText).toHaveBeenCalledWith("c1", textFile);

    vi.mocked(api.uploadText).mockClear();
    await expect(
      addStagedMaterial(
        "c1",
        makeItem({ type: "text", file: null, text: "# Pasted notes\nLine two" }),
      ),
    ).resolves.toEqual({ kind: "added", title: "Text" });
    expect(api.uploadText).toHaveBeenCalledTimes(1);
    const uploaded = vi.mocked(api.uploadText).mock.calls[0][1];
    expect(uploaded).toBeInstanceOf(File);
    expect(uploaded.name).toBe("pasted-text.md");
    expect(uploaded.type).toBe("text/markdown");
    expect(uploaded.size).toBeGreaterThan(0);
  });

  it("returns a playlist handoff payload for playlist YouTube URLs", async () => {
    const items = [
      { index: 0, video_id: "v1", title: "One", duration_s: 60, thumbnail_url: null },
      { index: 1, video_id: "v2", title: "Two", duration_s: 120, thumbnail_url: null },
    ];
    vi.mocked(api.addYouTube).mockResolvedValueOnce({ type: "playlist", items });
    const url = "https://www.youtube.com/playlist?list=PL42";
    await expect(
      addStagedMaterial("c1", makeItem({ type: "youtube", url })),
    ).resolves.toEqual({ kind: "playlist", items, url });
    expect(api.addYouTube).toHaveBeenCalledWith("c1", url);
  });

  it("throws for missing files before calling the API", async () => {
    await expect(
      addStagedMaterial("c1", makeItem({ type: "pdf", file: null })),
    ).rejects.toThrow("Choose a PDF file.");
    expect(api.uploadPdf).not.toHaveBeenCalled();
    await expect(
      addStagedMaterial("c1", makeItem({ type: "text", file: null, text: "   " })),
    ).rejects.toThrow("Choose a Markdown or text file.");
    expect(api.uploadText).not.toHaveBeenCalled();
  });
});
