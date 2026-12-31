/* Thin fetch client for the /api JSON endpoints (see web/routers/*.py). */

import type {
  AskResponse,
  AsrModelStatus,
  BuildHistoryPayload,
  BuildProgress,
  ChatThread,
  CourseDetail,
  CourseProgress,
  CourseSummary,
  DuplicateTopicGroup,
  MistakesPayload,
  PersonalNotePayload,
  CoveragePayload,
  CoverageTopicDetail,
  Flashcard,
  FlashcardsPayload,
  Highlight,
  MergePreview,
  MergeTopicOptions,
  Note,
  NotesPayload,
  PlaylistCheckPayload,
  PlaylistItem,
  Question,
  QuizPayload,
  ResultItem,
  SavedPlaylist,
  SearchResponse,
  SelectResult,
  SessionPayload,
  SessionResults,
  SettingsStatus,
  StickyNote,
  SourceItem,
  StorageInfo,
  TopicReferencesPayload,
  UsageSummary,
  SetupItem,
} from "./types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const detail =
      data && typeof data === "object" && "detail" in data
        ? (data as { detail: unknown }).detail
        : null;
    throw new Error(
      typeof detail === "string"
        ? detail
        : `Request failed (${response.status} ${response.statusText})`,
    );
  }
  return data as T;
}

function json<T>(path: string, body: unknown, method = "POST"): Promise<T> {
  return request<T>(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export interface SessionCreateOptions {
  count?: number;
  topicIds?: string[];
  mode?: "all" | "missed" | "unseen";
  questionIds?: string[];
  timerSeconds?: number;
  shuffleQuestions?: boolean;
  shuffleAnswers?: boolean;
}

/**
 * Refresh the gateway catalog at most once concurrently.
 *
 * App mount, Settings, and the Generate dialog all trigger this background
 * refresh; sharing the in-flight request avoids stacking duplicate gateway
 * fetches when the user navigates quickly.
 */
let refreshModelsInFlight: Promise<
  { added: number; removed: number } & SettingsStatus
> | null = null;

function refreshGatewayModels(): Promise<{ added: number; removed: number } & SettingsStatus> {
  if (!refreshModelsInFlight) {
    refreshModelsInFlight = json<{ added: number; removed: number } & SettingsStatus>(
      "/api/settings/models/refresh",
      {},
    ).finally(() => {
      refreshModelsInFlight = null;
    });
  }
  return refreshModelsInFlight;
}

export interface CourseUpdateInput {
  title?: string;
  favorite?: boolean;
  pinned?: boolean;
  folder?: string | null;
  cover_color?: string | null;
}

export interface DraftSaveOptions {
  current_index?: number;
  flags?: string[];
}

export interface HighlightInput {
  topic_id?: string;
  quote?: string;
  section_index?: number;
  color?: string;
}

export interface NoteUpdateInput {
  summary?: string;
  sections?: Note["sections"];
  examples?: Note["examples"];
  key_points?: string[];
  diagram?: Note["diagram"];
  gaps?: Record<string, string[]>;
  timestamps?: Record<string, string>[];
}

export interface TopicUpdateInput {
  title?: string;
  summary?: string;
}

export interface QuestionUpdateInput {
  prompt?: string;
  options?: string[];
  answer?: string;
  explanation?: string;
  difficulty?: number;
  flagged?: boolean;
  topic_id?: string | null;
}

/** Optional content-review configuration sent with settings or build requests. */
export interface ReviewSettingsInput {
  review_mode?: string;
  reviewer_model?: string;
  reviewer_thinking?: string;
}

/** Append only explicitly provided review fields so legacy callers keep old bodies. */
function reviewPayload(review?: ReviewSettingsInput): ReviewSettingsInput {
  if (!review) return {};
  return {
    ...(review.review_mode !== undefined ? { review_mode: review.review_mode } : {}),
    ...(review.reviewer_model !== undefined
      ? { reviewer_model: review.reviewer_model }
      : {}),
    ...(review.reviewer_thinking !== undefined
      ? { reviewer_thinking: review.reviewer_thinking }
      : {}),
  };
}

export interface RegeneratePreview {
  preview: true;
  topic: { id: string; title: string };
  current_note: Note | null;
  proposed_note: Note;
  current_questions: Question[];
  proposed_questions: Question[];
}

/** Availability metadata for the single stored previous topic version. */
export interface PreviousTopicVersionInfo {
  available: boolean;
  saved_at: string | null;
}

export const api = {
  /* Courses */
  listCourses: () =>
    request<{ courses: CourseSummary[]; default_visual_enabled: boolean }>("/api/courses"),
  createCourse: (title: string, visualEnabled?: boolean) =>
    json<{ id: string; title: string; visual_enabled: boolean }>("/api/courses", {
      title,
      visual_enabled: visualEnabled,
    }),
  getCourse: (id: string) => request<CourseDetail>(`/api/courses/${id}`),
  getDuplicateTopics: (courseId: string) =>
    request<{ groups: DuplicateTopicGroup[] }>(
      `/api/courses/${courseId}/duplicate-topics`,
    ),
  updateCourse: (courseId: string, body: CourseUpdateInput) =>
    json<{
      course: {
        id: string;
        title: string;
        favorite: boolean;
        pinned: boolean;
        folder: string | null;
        cover_color: string | null;
      };
    }>(`/api/courses/${courseId}`, body, "PATCH"),
  setTopicComplete: (courseId: string, topicId: string, completed: boolean) =>
    json<{ ok: boolean; topic_id: string; completed: boolean }>(
      `/api/courses/${courseId}/topics/${topicId}/complete`,
      { completed },
      "PUT",
    ),
  setTopicRead: (courseId: string, topicId: string, read: boolean) =>
    json<{ ok: boolean; topic_id: string; completed: boolean }>(
      `/api/courses/${courseId}/topics/${topicId}/read`,
      { completed: read },
      "PUT",
    ),
  getPersonalNote: (courseId: string, topicId: string) =>
    request<PersonalNotePayload>(`/api/courses/${courseId}/topics/${topicId}/personal-note`),
  savePersonalNote: (courseId: string, topicId: string, content: string) =>
    json<PersonalNotePayload>(
      `/api/courses/${courseId}/topics/${topicId}/personal-note`,
      { content },
      "PUT",
    ),
  // Opening a topic is recorded server-side so the topic and course show Started.
  markTopicViewed: (courseId: string, topicId: string) =>
    request<{ ok: boolean; topic_id: string }>(
      `/api/courses/${courseId}/topics/${topicId}/view`,
      { method: "POST" },
    ),
  deleteCourse: (courseId: string) =>
    request<{ ok: boolean }>(`/api/courses/${courseId}`, { method: "DELETE" }),
  importCourse: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ id: string; title: string }>("/api/courses/import", {
      method: "POST",
      body: form,
    });
  },
  exportJsonUrl: (courseId: string) => `/api/courses/${courseId}/export/json`,
  exportUrl: (
    courseId: string,
    format: "json" | "notes" | "quiz" | "html" | "docx" | "obsidian" | "anki",
    ankiFormat: "tsv" | "csv" = "tsv",
  ) =>
    `/api/courses/${courseId}/export/${format}${
      format === "anki" ? `?format=${ankiFormat}` : ""
    }`,
  setCourseVisual: (
    courseId: string,
    visualEnabled: boolean,
    visualTiming?: string,
    visualHeight?: number,
  ) =>
    json<{ visual_enabled: boolean; visual_timing: string; visual_height: number }>(
      `/api/courses/${courseId}/settings`,
      {
        visual_enabled: visualEnabled,
        ...(visualTiming !== undefined ? { visual_timing: visualTiming } : {}),
        ...(visualHeight !== undefined ? { visual_height: visualHeight } : {}),
      },
    ),
  addPictures: (courseId: string) =>
    json<{ queued: number }>(`/api/courses/${courseId}/visual`, {}),

  /* Adding content */
  addYouTube: (courseId: string, url: string) =>
    json<
      | { type: "single"; source: SourceItem }
      | { type: "playlist"; items: PlaylistItem[] }
    >(`/api/courses/${courseId}/youtube`, { url }),
  selectYouTube: (
    courseId: string,
    url: string,
    videoIds: string[],
    batchSize?: number,
  ) =>
    json<SelectResult>(`/api/courses/${courseId}/youtube/select`, {
      url,
      video_ids: videoIds,
      ...(batchSize !== undefined ? { batch_size: batchSize } : {}),
    }),
  uploadPdf: (courseId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ source: SourceItem }>(`/api/courses/${courseId}/pdf`, {
      method: "POST",
      body: form,
    });
  },
  uploadVideo: (courseId: string, file: File, captions?: File | null) => {
    const form = new FormData();
    form.append("file", file);
    if (captions) form.append("captions", captions);
    return request<{ source: SourceItem }>(`/api/courses/${courseId}/video`, {
      method: "POST",
      body: form,
    });
  },
  uploadAudio: (courseId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ source: SourceItem }>(`/api/courses/${courseId}/audio`, {
      method: "POST",
      body: form,
    });
  },
  uploadText: (courseId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ source: SourceItem }>(`/api/courses/${courseId}/text`, {
      method: "POST",
      body: form,
    });
  },
  addArticle: (courseId: string, url: string) =>
    json<{ source: SourceItem }>(`/api/courses/${courseId}/article`, { url }),
  retrySource: (courseId: string, sourceId: string) =>
    json<{ ok: boolean }>(`/api/courses/${courseId}/sources/${sourceId}/retry`, {}),
  retryDead: (courseId: string) =>
    json<{ retried: number }>(`/api/courses/${courseId}/sources/retry-dead`, {}),
  deleteSource: (courseId: string, sourceId: string) =>
    request<{ ok: boolean }>(`/api/courses/${courseId}/sources/${sourceId}`, {
      method: "DELETE",
    }),
  listPlaylists: (courseId: string) =>
    request<{ playlists: SavedPlaylist[] }>(`/api/courses/${courseId}/playlists`),
  checkPlaylists: (courseId: string) =>
    json<PlaylistCheckPayload>(`/api/courses/${courseId}/playlists/check`, {}),
  checkPlaylist: (courseId: string, playlistId: string) =>
    json<PlaylistCheckPayload["playlists"][number]>(
      `/api/courses/${courseId}/playlists/${playlistId}/check`,
      {},
    ),

  /* Build */
  startBuild: (
    courseId: string,
    model: string,
    thinking?: string,
    batchSize?: number,
    mode: "build" | "regenerate" = "build",
    review?: ReviewSettingsInput,
  ) =>
    json<{ started: boolean; building: boolean }>(`/api/courses/${courseId}/build`, {
      model,
      ...(thinking ? { thinking } : {}),
      ...(batchSize !== undefined ? { batch_size: batchSize } : {}),
      ...(mode !== "build" ? { mode } : {}),
      ...reviewPayload(review),
    }),
  buildStatus: (courseId: string) =>
    request<{ building: boolean; progress: BuildProgress | null }>(
      `/api/courses/${courseId}/build/status`,
    ),
  activeBuilds: () => request<{ builds: BuildProgress[] }>("/api/builds/active"),
  cancelBuild: (courseId: string) =>
    json<{ cancelling: boolean; building: boolean }>(
      `/api/courses/${courseId}/build/cancel`,
      {},
    ),
  buildHistory: (courseId: string, limit = 20, offset = 0) =>
    request<BuildHistoryPayload>(
      `/api/courses/${courseId}/builds?limit=${limit}&offset=${offset}`,
    ),
  usageSummary: () => request<UsageSummary>("/api/telemetry/usage"),

  /* Notes + quiz */
  getNotes: (courseId: string) => request<NotesPayload>(`/api/courses/${courseId}/notes`),
  getTopicReferences: (courseId: string, topicId: string) =>
    request<TopicReferencesPayload>(
      `/api/courses/${courseId}/topics/${topicId}/references`,
    ),
  getQuiz: (courseId: string) => request<QuizPayload>(`/api/courses/${courseId}/quiz`),
  getProgress: (courseId: string) =>
    request<CourseProgress>(`/api/courses/${courseId}/progress`),
  getMistakes: (courseId: string) =>
    request<MistakesPayload>(`/api/courses/${courseId}/mistakes`),
  extendQuiz: (courseId: string, focus: string, count = 3) =>
    json<{ added: number }>(`/api/courses/${courseId}/quiz/extension`, { focus, count }),
  gapfillQuiz: (courseId: string, count = 2) =>
    json<{ added: number }>(`/api/courses/${courseId}/quiz/gapfill`, { count }),

  /* Sessions */
  createSession: (courseId: string, options?: SessionCreateOptions) => {
    const body: Record<string, unknown> = {};
    if (options?.count !== undefined) body.count = options.count;
    if (options?.topicIds) body.topic_ids = options.topicIds;
    if (options?.mode && options.mode !== "all") body.mode = options.mode;
    if (options?.questionIds?.length) body.question_ids = options.questionIds;
    if (options?.timerSeconds) body.timer_seconds = options.timerSeconds;
    if (options?.shuffleQuestions !== undefined) {
      body.shuffle_questions = options.shuffleQuestions;
    }
    if (options?.shuffleAnswers !== undefined) {
      body.shuffle_answers = options.shuffleAnswers;
    }
    return json<{
      session_id: string;
      seed: number;
      question_ids: string[];
      timer_expires_at?: string | null;
    }>(`/api/courses/${courseId}/session`, body);
  },
  getSession: (sessionId: string) =>
    request<SessionPayload>(`/api/sessions/${sessionId}`),
  saveDraft: (
    sessionId: string,
    answers: Record<string, string>,
    options?: DraftSaveOptions,
  ) =>
    json<{ ok: boolean; locked?: boolean }>(`/api/sessions/${sessionId}/draft`, {
      answers,
      ...(options?.current_index !== undefined
        ? { current_index: options.current_index }
        : {}),
      ...(options?.flags !== undefined ? { flags: options.flags } : {}),
    }),
  reportQuestion: (questionId: string, reason = "") =>
    json<{ ok: boolean; flagged: boolean }>(`/api/questions/${questionId}/report`, {
      reason,
    }),
  submitResults: (sessionId: string, answers: Record<string, string>) =>
    json<{ results: ResultItem[]; newly_mastered_topic_ids?: string[] }>(
      `/api/sessions/${sessionId}/results`,
      { answers },
    ),
  getResults: (sessionId: string) =>
    request<SessionResults>(`/api/sessions/${sessionId}/results`),
  explain: (sessionId: string, questionId: string, style: string, answer: string) => {
    const params = new URLSearchParams({ style, answer });
    return request<{ text: string; style: string }>(
      `/api/sessions/${sessionId}/explain/${questionId}?${params.toString()}`,
    );
  },

  /* Flashcards (self-paced deck; SM-2 columns are legacy/internal) */
  getFlashcards: (courseId: string, topicId?: string) =>
    request<FlashcardsPayload>(
      `/api/courses/${courseId}/flashcards${
        topicId ? `?topic_id=${encodeURIComponent(topicId)}` : ""
      }`,
    ),
  rateFlashcard: (courseId: string, cardId: string, rating: 0 | 1 | 2 | 3) =>
    json<{ card_id: string; rating: number }>(
      `/api/courses/${courseId}/flashcards/rate`,
      { card_id: cardId, rating },
    ),
  createCustomFlashcard: (
    courseId: string,
    body: { front: string; back: string; topic_id?: string | null },
  ) =>
    json<{ card: Flashcard }>(`/api/courses/${courseId}/flashcards/custom`, body),

  /* Highlights + grounded chat */
  listHighlights: (courseId: string, topicId?: string) =>
    request<{ highlights: Highlight[] }>(
      `/api/courses/${courseId}/highlights${
        topicId ? `?topic_id=${encodeURIComponent(topicId)}` : ""
      }`,
    ),
  createHighlight: (
    courseId: string,
    body: HighlightInput & { topic_id: string; quote: string },
  ) =>
    json<{ highlight: Highlight }>(`/api/courses/${courseId}/highlights`, body),
  removeHighlight: (
    courseId: string,
    body: {
      topic_id: string;
      quote: string;
      section_index: number;
      highlight_ids?: string[];
    },
  ) =>
    json<{ removed: number }>(`/api/courses/${courseId}/highlights/remove`, body),
  updateHighlight: (highlightId: string, body: HighlightInput) =>
    json<{ highlight: Highlight }>(`/api/highlights/${highlightId}`, body, "PATCH"),
  deleteHighlight: (highlightId: string) =>
    request<{ ok: boolean }>(`/api/highlights/${highlightId}`, { method: "DELETE" }),
  listStickyNotes: (courseId: string, topicId?: string) =>
    request<{ sticky_notes: StickyNote[] }>(
      `/api/courses/${courseId}/sticky-notes${
        topicId ? `?topic_id=${encodeURIComponent(topicId)}` : ""
      }`,
    ),
  createStickyNote: (
    courseId: string,
    body: { topic_id: string; quote: string; note_text: string; section_index?: number },
  ) =>
    json<{ sticky_note: StickyNote }>(`/api/courses/${courseId}/sticky-notes`, body),
  updateStickyNote: (noteId: string, body: { note_text: string }) =>
    json<{ sticky_note: StickyNote }>(`/api/sticky-notes/${noteId}`, body, "PATCH"),
  deleteStickyNote: (noteId: string) =>
    request<{ ok: boolean }>(`/api/sticky-notes/${noteId}`, { method: "DELETE" }),
  askCourse: (
    courseId: string,
    body: { question: string; topic_id?: string; thread_id?: string },
  ) => json<AskResponse>(`/api/courses/${courseId}/ask`, body),
  getAskThreads: (courseId: string) =>
    request<{ threads: ChatThread[] }>(`/api/courses/${courseId}/ask/threads`),

  /* Coverage + curation */
  getCoverage: (courseId: string) =>
    request<CoveragePayload>(`/api/courses/${courseId}/coverage`),
  getCoverageTopic: (courseId: string, topicId: string) =>
    request<CoverageTopicDetail>(
      `/api/courses/${courseId}/coverage/topic/${topicId}`,
    ),
  updateTopic: (courseId: string, topicId: string, body: TopicUpdateInput) =>
    json<{ topic: { id: string; title: string; summary: string } }>(
      `/api/courses/${courseId}/topics/${topicId}`,
      body,
      "PATCH",
    ),
  reorderTopics: (courseId: string, topicIds: string[]) =>
    json<{ topics: { id: string; position: number }[] }>(
      `/api/courses/${courseId}/topics/reorder`,
      { topic_ids: topicIds },
    ),
  previewTopicMerge: (
    courseId: string,
    sourceTopicId: string,
    targetTopicId: string,
  ) =>
    json<MergePreview>(`/api/courses/${courseId}/topics/merge/preview`, {
      source_topic_id: sourceTopicId,
      target_topic_id: targetTopicId,
    }),
  mergeTopics: (
    courseId: string,
    sourceTopicId: string,
    targetTopicId: string,
    options?: MergeTopicOptions,
  ) =>
    json<{ topic_id: string; merge_id?: string }>(
      `/api/courses/${courseId}/topics/merge`,
      {
        source_topic_id: sourceTopicId,
        target_topic_id: targetTopicId,
        ...(options ?? {}),
      },
    ),
  undoTopicMerge: (courseId: string, mergeId: string) =>
    json<{ ok: boolean }>(
      `/api/courses/${courseId}/topics/merge/${mergeId}/undo`,
      {},
    ),
  deleteTopic: (courseId: string, topicId: string) =>
    request<{ ok: boolean }>(`/api/courses/${courseId}/topics/${topicId}`, {
      method: "DELETE",
    }),
  updateNote: (courseId: string, topicId: string, body: NoteUpdateInput) =>
    json<{ note: Note }>(
      `/api/courses/${courseId}/topics/${topicId}/note`,
      body,
      "PUT",
    ),
  updateQuestion: (questionId: string, body: QuestionUpdateInput) =>
    json<{ question: Question }>(`/api/questions/${questionId}`, body, "PATCH"),
  deleteQuestion: (questionId: string) =>
    request<{ ok: boolean }>(`/api/questions/${questionId}`, { method: "DELETE" }),
  regenerateTopic: (
    courseId: string,
    topicId: string,
    preview: boolean,
    instruction: string,
  ) =>
    json<RegeneratePreview | { note: Note; questions: Question[] }>(
      `/api/courses/${courseId}/topics/${topicId}/regenerate?preview=${preview}`,
      { instruction },
    ),
  acceptTopicRegeneration: (
    courseId: string,
    topicId: string,
    body: { note: Note; questions: Question[] },
  ) =>
    json<{ note: Note; questions: Question[]; previous_version: PreviousTopicVersionInfo }>(
      `/api/courses/${courseId}/topics/${topicId}/regenerate/accept`,
      body,
    ),
  getPreviousTopicVersion: (courseId: string, topicId: string) =>
    request<PreviousTopicVersionInfo>(
      `/api/courses/${courseId}/topics/${topicId}/regenerate/previous`,
    ),
  redoPreviousTopicVersion: (courseId: string, topicId: string) =>
    json<{
      note: Note | null;
      questions: Question[];
      previous_version: PreviousTopicVersionInfo;
    }>(`/api/courses/${courseId}/topics/${topicId}/regenerate/redo`, {}),

  /* Bookmarks */
  getBookmarks: (courseId: string) =>
    request<{ bookmarks: string[] }>(`/api/courses/${courseId}/bookmarks`),
  addBookmark: (courseId: string, topicId: string) =>
    request<{ topic_id: string; bookmarked: boolean }>(
      `/api/courses/${courseId}/bookmarks/${topicId}`,
      { method: "PUT" },
    ),
  removeBookmark: (courseId: string, topicId: string) =>
    request<{ topic_id: string; bookmarked: boolean }>(
      `/api/courses/${courseId}/bookmarks/${topicId}`,
      { method: "DELETE" },
    ),

  /* Global search */
  search: (q: string, opts?: { courseId?: string; types?: string[]; limit?: number }) => {
    const params = new URLSearchParams({ q });
    if (opts?.courseId) params.set("course_id", opts.courseId);
    if (opts?.types?.length) params.set("types", opts.types.join(","));
    if (opts?.limit) params.set("limit", String(opts.limit));
    return request<SearchResponse>(`/api/search?${params.toString()}`);
  },

  /* Storage */
  getStorage: () => request<StorageInfo>("/api/storage"),
  openStorageFolder: (
    target: "data" | "models" | "logs" | "course",
    courseId?: string,
  ) =>
    json<{ ok: boolean; path: string }>("/api/storage/open", {
      target,
      ...(courseId !== undefined ? { course_id: courseId } : {}),
    }),
  cleanupStorage: (
    target: "logs" | "media" | "artifacts",
    courseId?: string,
  ) =>
    json<{ freed_bytes: number }>("/api/storage/cleanup", {
      target,
      ...(courseId !== undefined ? { course_id: courseId } : {}),
    }),

  /* Settings */
  getSettings: () => request<SettingsStatus>("/api/settings"),
  refreshModels: () => refreshGatewayModels(),
  saveSettings: (
    apiKey: string,
    model: string,
    thinking?: string,
    review?: ReviewSettingsInput,
  ) =>
    json<SettingsStatus>("/api/settings", {
      api_key: apiKey,
      model,
      ...(thinking !== undefined ? { thinking } : {}),
      ...reviewPayload(review),
    }),
  // Persist only review fields so stored model/thinking defaults stay intact.
  saveReviewSettings: (review: {
    review_mode: string;
    reviewer_model: string;
    reviewer_thinking: string;
  }) =>
    json<SettingsStatus>("/api/settings", {
      api_key: "",
      review_mode: review.review_mode,
      reviewer_model: review.reviewer_model,
      reviewer_thinking: review.reviewer_thinking,
    }),
  setupItems: () => request<{ items: SetupItem[] }>("/api/setup"),
  asrModelStatus: () => request<AsrModelStatus>("/api/asr/model/status"),
  downloadAsrModel: () => json<AsrModelStatus>("/api/asr/model/download", {}),
};
