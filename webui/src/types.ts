/* API payload types mirroring the FastAPI serializers in web/app.py. */

export type LearnerStatus = "not_started" | "started" | "complete";
export type ReadingStatus = "not_started" | "reading" | "read";

/** Honest, scope-aware learning stats shared by course list/detail/progress. */
export interface CourseLearningStats {
  question_count: number;
  questions_mastered: number;
  questions_seen: number;
  questions_missed: number;
  mastery_pct: number | null;
  /** Reading completion: topics marked read / total topics. */
  read_topics: number;
  mastered_topics: number;
  reading_pct: number;
  /** Unique attempted questions / total questions. */
  coverage_pct: number | null;
  /** Latest-correct / attempted questions; null when nothing was attempted. */
  accuracy_pct: number | null;
  weak_topic_count: number;
  /* Quiz scores are separated by session scope so partial quizzes never inflate. */
  full_quiz_best_score: number | null;
  full_quiz_latest_score: number | null;
  full_quiz_count: number;
  mixed_sample_best_score: number | null;
  mixed_sample_latest_score: number | null;
  mixed_sample_avg_score: number | null;
  mixed_sample_count: number;
  sessions_submitted: number;
  has_draft_session: boolean;
  /** Latest study activity (topic open or quiz session), ISO UTC or null. */
  last_studied_at: string | null;
  /** Last studied topic id/title, if any topic has been opened. */
  last_studied_topic_id: string | null;
  last_studied_topic_title: string | null;
  /** Questions not assigned to any topic and their answered/missed counts. */
  unassigned_questions: { total: number; answered: number; missed: number };
  /** Estimated reading minutes left across notes of incomplete topics. */
  remaining_read_minutes: number;
  /** Deprecated cross-scope alias retained for API compatibility; prefer full_quiz_*. */
  best_score: number | null;
}

export interface CourseSummary extends CourseLearningStats {
  id: string;
  title: string;
  visual_enabled: boolean;
  visual_timing: string;
  visual_height: number;
  source_count: number;
  topic_count: number;
  job_counts: Record<string, number>;
  status: LearnerStatus;
  completed_topics: number;
  favorite: boolean;
  pinned: boolean;
  folder: string | null;
  cover_color: string | null;
}

export interface Job {
  id: string;
  state: string;
  retry_count: number;
  error: string | null;
  claimed_at: string | null;
  next_attempt_at: string | null;
}

export interface SourceItem {
  id: string;
  course_id: string;
  kind: string;
  title: string;
  location: string;
  duration_s: number | null;
  page_count: number | null;
  page_start: number | null;
  page_end: number | null;
  file_url: string | null;
  job: Job | null;
}

export interface PlaylistBatchProgress {
  id: string;
  batch_size: number;
  total: number;
  registered: number;
  pending: number;
  running: number;
}

export interface NoteDiagram {
  kind: string;
  mermaid: string;
  caption: string;
}

export interface NoteExample {
  title: string;
  body: string;
}

/** Canonical instructional block kinds emitted by new note generation. */
export type NoteBlockType =
  | "paragraph"
  | "code"
  | "output"
  | "callout"
  | "table"
  | "example"
  | "visual"
  | "self_check";

/** Semantic visual tone for structured diagram nodes/messages. */
export type StructuredTone =
  | "normal"
  | "active"
  | "success"
  | "failure"
  | "warning"
  | "alternative"
  | "inactive";

/** One node in a structured flow/architecture diagram. */
export interface StructuredFlowNode {
  id: string;
  label: string;
  group?: string;
  description?: string;
  tone?: StructuredTone;
}

/** One directed edge between structured flow nodes. */
export interface StructuredFlowEdge {
  from: string;
  to: string;
  label?: string;
}

/** Optional named group for structured flow nodes. */
export interface StructuredFlowGroup {
  id: string;
  label: string;
}

/** One participant in a structured sequence diagram. */
export interface StructuredSequenceParticipant {
  id: string;
  label: string;
}

/** One ordered message between participants in a sequence diagram. */
export interface StructuredSequenceMessage {
  from: string;
  to: string;
  label: string;
  kind?: "request" | "response";
  tone?: StructuredTone;
}

/** One ordered state change in a structured step trace. */
export interface StructuredStepTraceEvent {
  label: string;
  state: string;
}

/** One server position (0-359 degrees clockwise) on a structured ring. */
export interface StructuredRingServer {
  id: string;
  label: string;
  position: number;
}

/** One key position and derived owner on a structured ring. */
export interface StructuredRingKey {
  id: string;
  label: string;
  position: number;
  owner: string;
}

/** Versioned structured visual diagram payload (flow, sequence, step_trace, or ring). */
export type StructuredDiagram =
  | {
      version: 1;
      kind: "flow";
      nodes: StructuredFlowNode[];
      edges: StructuredFlowEdge[];
      groups?: StructuredFlowGroup[];
    }
  | {
      version: 1;
      kind: "sequence";
      participants: StructuredSequenceParticipant[];
      messages: StructuredSequenceMessage[];
    }
  | {
      version: 1;
      kind: "step_trace";
      initial_state: string;
      events: StructuredStepTraceEvent[];
      resulting_state: string;
      outcome: string;
    }
  | {
      version: 1;
      kind: "ring";
      direction: "clockwise" | "counterclockwise";
      servers: StructuredRingServer[];
      keys: StructuredRingKey[];
      unavailable?: string;
    };

/** One ordered instructional block inside a note section (empty fields omitted). */
export interface NoteBlock {
  /** Stable block identifier within its section, surviving manual edits. */
  id?: string;
  type: NoteBlockType;
  text?: string;
  title?: string;
  variant?: string;
  language?: string;
  code?: string;
  headers?: string[];
  rows?: string[][];
  visual_html?: string;
  visual_caption?: string;
  /** Validated structured diagram; when present readers show it instead of visual_html. */
  diagram?: StructuredDiagram | null;
  question?: string;
  answer?: string;
}

export interface NoteSection {
  heading: string;
  body: string;
  /** Stable section identifier surviving heading edits/reordering. */
  id?: string;
  /** Exact outline subtopic this section covers (new per-subtopic notes). */
  subtopic?: string;
  /** Self-contained HTML/CSS visual rendered in a sandboxed iframe. */
  visual_html?: string;
  /** One-sentence caption under the section visual. */
  visual_caption?: string;
  /** Worked examples rendered inline between sections. */
  examples?: NoteExample[];
  /** Legacy Mermaid diagram fallback for older saved notes. */
  diagram?: NoteDiagram | null;
  /** Ordered content blocks for new notes; absent on legacy sections. */
  blocks?: NoteBlock[];
}

export interface Note {
  topic_id: string;
  summary: string;
  sections: NoteSection[];
  /** Legacy note-level examples fallback; new notes embed examples per section. */
  examples: NoteExample[];
  key_points: string[];
  /** Legacy note-level diagram fallback; new notes embed diagrams per section. */
  diagram: NoteDiagram | null;
  prompt_version: string;
  gaps?: Record<string, string[]>;
  timestamps?: Record<string, string>[];
  edited?: boolean;
}

export interface TopicSummary {
  id: string;
  title: string;
  summary: string;
  position: number;
  subtopics: number;
  has_note: boolean;
  status: LearnerStatus;
  reading_status: ReadingStatus;
  accuracy: number | null;
  coverage_pct: number | null;
  answered: number;
  total: number;
  mastered: number;
  missed: number;
  wrong_count: number;
  topic_quiz_best_score: number | null;
  topic_quiz_latest_score: number | null;
  topic_quiz_count: number;
  /** True when the learner explicitly marked this topic read by hand. */
  manually_completed: boolean;
  read: boolean;
  completed_at: string | null;
  first_viewed_at: string | null;
  last_viewed_at: string | null;
  last_practiced_at: string | null;
  weak: boolean;
}

export interface DuplicateTopicGroup {
  topic_ids: string[];
  titles: string[];
  reason: string;
  title_similarity: number;
  content_similarity: number;
  /** Deprecated alias for title_similarity retained for compatibility. */
  similarity?: number;
}

/** One side (source or target) of a topic merge preview. */
export interface MergeTopicSide {
  id: string;
  title: string;
  note_summary: string;
  note_section_count: number;
  personal_note: string;
  questions_count: number;
  bookmarks_count: number;
  highlights_count: number;
  views_count: number;
}

/** Preview of what merging source into target would combine. */
export interface MergePreview {
  source: MergeTopicSide;
  target: MergeTopicSide;
}

/** Choices controlling how conflicting content is resolved during a merge. */
export interface MergeTopicOptions {
  content_mode?: "combine" | "keep_source" | "keep_target";
  personal_notes_mode?: "preserve_both" | "keep_source" | "keep_target";
}

export interface GenerationInfo {
  prompt_version: string;
  notes_total: number;
  notes_current: number;
  notes_outdated: number;
  questions_total: number;
  questions_current: number;
  questions_outdated: number;
  sources_total: number;
  sources_processed: number;
  sources_failed: number;
  sources_outdated: number;
  /** Manually edited notes; every build keeps them. */
  manual_notes: number;
  needs_rebuild: boolean;
}

export interface BuildStep {
  key: string;
  label: string;
  done: number;
  total: number;
  percent: number;
  state: "pending" | "running" | "complete" | "failed";
  message: string;
}

export interface BuildProgress {
  course_id: string;
  course_title: string;
  model: string | null;
  mode: "build" | "regenerate";
  status: "running" | "complete" | "failed" | "cancelled";
  percent: number;
  indeterminate?: boolean;
  work_done?: number;
  work_total?: number;
  failed_items?: number;
  skipped_items?: number;
  message: string;
  error: string | null;
  steps: BuildStep[];
  started_at: string;
  updated_at: string;
  finished_at: string | null;
  cancel_requested: boolean;
  /** Elapsed seconds since start (live or terminal). */
  elapsed_seconds?: number;
  /** Rough remaining seconds based on current percent, or null when unknown. */
  eta_seconds?: number | null;
  /** Current build stage key while running (e.g. "notes"). */
  current_stage?: string | null;
}

export interface CourseDetail extends CourseLearningStats {
  course: { id: string; title: string };
  sources: SourceItem[];
  building: boolean;
  topic_count: number;
  status: LearnerStatus;
  completed_topics: number;
  generation: GenerationInfo;
  build_progress: BuildProgress | null;
  topics: TopicSummary[];
  duplicate_topics?: DuplicateTopicGroup[];
  visual_enabled: boolean;
  visual_timing: string;
  visual_height: number;
  playlist_batches: PlaylistBatchProgress[];
  favorite: boolean;
  pinned: boolean;
  folder: string | null;
  cover_color: string | null;
}

export interface PlaylistItem {
  index: number;
  video_id: string;
  title: string;
  duration_s: number | null;
  thumbnail_url?: string | null;
}

export interface SelectResult {
  added: number;
  queued?: number;
  batch_size?: number;
  batch_id?: string | null;
}

export interface Subtopic {
  text: string;
}

export interface Topic {
  id: string;
  course_id: string;
  title: string;
  summary: string;
  position: number;
  subtopics: Subtopic[];
}

export interface NotesPayload {
  course: { id: string; title: string };
  topics: Topic[];
  notes: Record<string, Note>;
  sources: SourceItem[];
}

export interface Question {
  id: string;
  course_id: string;
  topic_id: string | null;
  origin: string;
  type: string;
  prompt: string;
  options: string[];
  answer: string;
  explanation: string;
  difficulty: number;
  flagged?: boolean;
  edited?: boolean;
  /** Assessment metadata; optional for legacy rows. */
  category?: string;
  objective?: string;
  /** Stable objective id validated against the finished lesson. */
  objective_id?: string;
  section?: string;
  /** Stable section id validated against the finished lesson. */
  section_id?: string;
  accepted_answers?: string[];
  grading?: "exact" | "rubric";
  rubric?: string[];
  /** Per-option feedback keyed by exact option text. */
  option_feedback?: Record<string, string>;
}

export interface QuizTopic {
  id: string;
  title: string;
}

export interface TopicQuestionCounts {
  questions: number;
  unseen: number;
  missed: number;
}

export interface QuizPayload {
  course: { id: string; title: string };
  topics: QuizTopic[];
  topic_counts: Record<string, TopicQuestionCounts>;
  counts: { all: number; unseen: number; missed: number };
  questions: Question[];
  sources: SourceItem[];
}

export interface SessionItem {
  question: Question;
  options: string[];
}

export interface SessionPayload {
  session_id: string;
  seed: number;
  items: SessionItem[];
  draft_answers: Record<string, string>;
  submitted: boolean;
  /** Server-persisted absolute deadline for timed sessions, or null. */
  timer_expires_at?: string | null;
  /** Last visited question index restored with the draft. */
  current_index: number;
  /** Question ids flagged for later review in this session. */
  flags: string[];
}

export interface MistakesPayload {
  course: { id: string; title: string };
  count: number;
  questions: (Question & {
    topic_title: string;
    times_seen: number;
    wrong_count: number;
  })[];
}

export interface PersonalNotePayload {
  topic_id: string;
  content: string;
  updated_at: string | null;
}

export interface ResultItem {
  question: Question;
  chosen: string;
  correct: boolean;
}

export interface SessionResults {
  results: ResultItem[];
  submitted?: boolean;
  /** Topic ids that transitioned into full question mastery on this submit. */
  newly_mastered_topic_ids?: string[];
}

export interface TopicProgress {
  id: string;
  title: string;
  status: LearnerStatus;
  reading_status: ReadingStatus;
  accuracy: number | null;
  coverage_pct: number | null;
  answered: number;
  total: number;
  mastered: number;
  missed: number;
  wrong_count: number;
  topic_quiz_best_score: number | null;
  topic_quiz_latest_score: number | null;
  topic_quiz_count: number;
  topic_quiz_latest_correct: number | null;
  topic_quiz_latest_total: number | null;
  topic_quiz_best_correct: number | null;
  topic_quiz_best_total: number | null;
  manually_completed: boolean;
  read: boolean;
  completed_at: string | null;
  first_viewed_at: string | null;
  last_viewed_at: string | null;
  last_practiced_at: string | null;
  weak: boolean;
}

export type SessionScopeKind =
  | "full_course"
  | "mixed_sample"
  | "multi_topic"
  | "single_topic"
  | "missed"
  | "unseen"
  | "retry"
  | "due";

export interface SessionSummary {
  id: string;
  created_at: string;
  submitted_at: string | null;
  submitted: boolean;
  answered: number;
  total: number;
  score: number | null;
  has_draft: boolean;
  scope_kind: SessionScopeKind;
  scope_label: string;
  topic_ids: string[];
  mode: string;
  timer_expires_at?: string | null;
  last_interacted_at?: string | null;
}

export interface CourseProgress extends CourseLearningStats {
  course_id: string;
  status: LearnerStatus;
  completed_topics: number;
  topic_count: number;
  next_topic_id: string | null;
  topics: TopicProgress[];
  sessions: SessionSummary[];
}

export interface TopicReference {
  source_id: string;
  title: string;
  kind: string;
  ts: string | null;
  page: number | null;
  url: string | null;
}

export interface TopicReferenceItem {
  subtopic: string;
  refs: TopicReference[];
}

export interface TopicReferencesPayload {
  topic_id: string;
  items: TopicReferenceItem[];
}

export interface ModelCatalogItem {
  id: string;
  label: string;
  reasoning: boolean;
  efforts: string[];
  vision: boolean;
  free: boolean;
  context: number | null;
}

/** One optional tool from `GET /api/setup`. */
export interface SetupItem {
  key: string;
  label: string;
  needed_for: string;
  installed: boolean;
  fix: string;
}

export interface AsrModelStatus {
  provider: string;
  model_dir: string;
  installed: boolean;
  downloading: boolean;
  error: string | null;
  bytes_downloaded: number;
  total_bytes: number;
  percent: number;
  eta_seconds: number | null;
}

export interface SettingsStatus {
  key_configured: boolean;
  env_key: boolean;
  stored_model: string | null;
  env_model: string;
  thinking_mode: string;
  models: string[];
  model_catalog: ModelCatalogItem[];
  model_error: string;
  configured: boolean;
  /** Content-review mode: off, standard (combined), or thorough. */
  review_mode?: "off" | "standard" | "thorough";
  /** Optional reviewer model override; empty means the build model. */
  reviewer_model?: string | null;
  /** Reviewer reasoning effort override. */
  reviewer_thinking?: string;
}

/** One structured lesson target referenced by a logical review issue. */
export interface ReviewTarget {
  type: "block" | "question" | "summary" | "key_point";
  section_id?: string;
  id: string;
}

/** One logical issue produced by the AI content reviewer. */
export interface ReviewIssue {
  topic_id: string;
  topic_title: string;
  category: string;
  severity: "critical" | "major" | "minor" | "suggestion";
  problem: string;
  observed?: string;
  expected?: string;
  /** Stable logical issue identifier within its topic, when provided. */
  issue_id?: string;
  /** Structured targets affected by this logical issue. */
  targets?: ReviewTarget[];
  /** Legacy single-target block ref retained for older review reports. */
  section_id?: string;
  block_id?: string;
  question_id?: string;
  confidence?: string;
  suggested_action?: string;
  /** Optional pipeline annotation about repair or verification. */
  note?: string;
  /** True when targeted repair verification failed for this issue. */
  verification_failed?: boolean;
}

/** Persisted compact content-review report attached to one build run. */
export interface ReviewReport {
  mode: "off" | "standard" | "thorough";
  reviewer_model: string;
  reviewed_topics: number;
  skipped_manual_topics: number;
  issues_found: number;
  issues_corrected: number;
  unresolved_count: number;
  unresolved: ReviewIssue[];
  by_severity: Record<string, number>;
  by_category: Record<string, number>;
  review_calls: number;
  repair_calls: number;
  verification_calls: number;
  blocked_topics: string[];
}

/* Phase 3/4 payloads */

export interface BuildRun {
  id: string;
  course_id: string;
  mode: string;
  model: string | null;
  thinking_mode: string | null;
  status: "running" | "complete" | "failed" | "cancelled";
  message: string | null;
  error: string | null;
  steps: BuildStep[];
  usage: Record<
    string,
    { prompt_tokens: number; completion_tokens: number; total_tokens: number }
  >;
  topics_count: number | null;
  notes_count: number | null;
  questions_count: number | null;
  started_at: string;
  finished_at: string | null;
  /** Compact content-review report for runs with review enabled. */
  review?: ReviewReport | null;
}

export interface BuildHistoryPayload {
  runs: BuildRun[];
  total: number;
}

export interface UsageSummary {
  by_model: {
    model: string;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  }[];
  by_model_task: {
    model: string;
    task: string;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  }[];
  avg_build_seconds: number | null;
  runs_counted: number;
}

export interface SearchHit {
  entity_type: string;
  entity_id: string;
  course_id: string;
  topic_id: string | null;
  title: string;
  snippet: string;
  rank: number;
}

export interface SearchResponse {
  query: string;
  groups: {
    courses: SearchHit[];
    topics: SearchHit[];
    questions: SearchHit[];
    transcripts: SearchHit[];
  };
  results: SearchHit[];
}

export interface ReviewState {
  ease_factor: number;
  interval_days: number;
  repetitions: number;
  next_review_at: string | null;
  last_rating: number | null;
}

export interface Flashcard {
  id: string;
  front: string;
  back: string;
  topic_id: string | null;
  topic_title: string;
  source: string;
  state: ReviewState;
  /** Additive self-paced filter metadata; state.last_rating stays compatible. */
  last_rating?: number | null;
  times_reviewed?: number;
  due: boolean;
}

export interface FlashcardsPayload {
  course: { id: string; title: string };
  cards: Flashcard[];
  count: number;
  due_count: number;
}

export interface Highlight {
  id: string;
  course_id: string;
  topic_id: string;
  section_index: number;
  quote: string;
  color: string;
  created_at: string;
}

export interface StickyNote {
  id: string;
  course_id: string;
  topic_id: string;
  section_index: number;
  quote: string;
  note_text: string;
  created_at: string;
  updated_at: string;
}

export interface AskCitation {
  source_id: string;
  segment_id: string;
  title: string;
  ts: string | null;
  page: number | null;
  excerpt: string;
}

export interface ChatMessage {
  id: string;
  thread_id: string;
  role: "user" | "assistant";
  content: string;
  citations: AskCitation[];
  created_at: string;
}

export interface ChatThread {
  id: string;
  course_id: string;
  topic_id: string | null;
  title: string;
  created_at: string;
}

export interface AskResponse {
  course_id: string;
  thread_id: string;
  thread_title: string;
  answer: string;
  citations: AskCitation[];
  grounded: boolean;
  messages: ChatMessage[];
}

export interface CoverageSource {
  id: string;
  title: string;
  kind: string;
}

export interface CoverageSubtopic {
  text: string;
  covered_by: string[];
  missing: string[];
}

export interface CoveragePayload {
  course_id: string;
  topic_count: number;
  subtopic_count: number;
  supported_subtopic_count: number;
  unsupported_subtopic_count: number;
  topics: CoverageTopicSummary[];
}

/** Compact per-topic coverage row used in the course coverage overview. */
export interface CoverageTopicSummary {
  id: string;
  title: string;
  subtopic_count: number;
  source_count: number;
  question_count: number;
  uncited_count: number;
}

/** Detailed coverage for a single topic. */
export interface CoverageTopicDetail {
  course_id: string;
  topic: { id: string; title: string };
  sources: CoverageSource[];
  source_ids: string[];
  question_count: number;
  subtopics: CoverageSubtopic[];
}

/** Storage folder locations and sizes exposed by `GET /api/storage`. */
export interface StoragePaths {
  data_dir: string;
  db_path: string;
  llm_settings_path: string;
  logs_dir: string;
  models_dir: string;
}

export interface StorageBreakdown {
  database_bytes: number;
  media_bytes: number;
  models_bytes: number;
  artifacts_bytes: number;
  logs_bytes: number;
  total_bytes: number;
}

export interface StorageCourseUsage {
  course_id: string;
  title: string;
  bytes: number;
  media_bytes: number;
}

export interface StorageInfo {
  paths: StoragePaths;
  breakdown: StorageBreakdown;
  courses: StorageCourseUsage[];
}

export interface SavedPlaylist {
  id: string;
  course_id: string;
  url: string;
  title: string;
  last_checked_at: string | null;
  created_at: string;
}

export interface PlaylistSyncItem extends SavedPlaylist {
  new_items: PlaylistItem[];
  count: number;
  error?: string;
}

export interface PlaylistCheckPayload {
  course: { id: string; title: string };
  playlists: PlaylistSyncItem[];
  count: number;
}
