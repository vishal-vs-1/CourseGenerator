# High-Level Design (HLD)

Status: living document. Update in the same change that alters architecture, data
flow, concurrency, storage, or external systems. Implementation detail lives in
[`LLD.md`](LLD.md); engineering rules live in [`AGENTS.md`](../AGENTS.md).

## 1. Purpose

A personal tool that assembles a **study course** from one or more sources and produces:

- **Notes** — deep, topic-segmented study notes (overview, explanation sections,
  worked examples, key takeaways) and optional Mermaid diagrams. Notes carry no
  timestamps, citations, or source references; the SPA renders them as GFM
  Markdown with LaTeX math (KaTeX), highlighted code, callouts, and lazy-loaded
  strict-mode Mermaid diagrams. Provenance lives in a collapsible per-topic
  "Where this topic came from" panel and a dockable source player.
- **Quiz** — a reusable bank of varied questions (mostly MCQ, some true/false
  and short answer) with explanations, plus extension and gap-fill generators
  surfaced in the Coverage panel, assembled on demand into randomized self-paced
  sessions with All / Missed (latest-attempt) / Unseen pools, a Weak topics
  quick-select, seeded question/option shuffling, Exam or Instant-feedback
  delivery, autosaved drafts, and scope-aware stats (full-course, mixed-sample,
  and single-topic quiz scores are never mixed). Quizzes carry no citations.
- **Personal study layer** — SQLite topic bookmarks, text highlights with
  personal notes, a grounded "Ask this course" chat drawer whose citations are
  verified against retrieved segments, deterministic flashcards derived from
  notes/questions with self-paced filters (All cards / Needs review / Unseen)
  and self-assessment ratings, and global full-text search (Ctrl+K). Manual
  curation (topic edits/reorder/merge/delete, hand-edited notes, question
  edits/flags, preview-then-accept single-topic regeneration) is preserved
  across incremental rebuilds. The learning model is self-paced: there is no
  daily due queue, study streak, forced SM-2 scheduling, or confidence rating in
  the primary UI (legacy SM-2 columns, `study_activity`, and explicit
  `/api/reviews/*` routes remain internal for compatibility; no destructive
  migrations).

Sources can be a YouTube video, a YouTube playlist (saved URLs can be re-checked
for newly added videos), a local video (with optional sidecar captions), a local
audio file, a Markdown/plain-text file, a public web article, or a **PDF book**
(optional page range, TOC chapter picker, and scanned-page OCR when Visual OCR
is enabled). Uploaded text/web articles join PDFs as page/section-based document
evidence for extraction, notes, and grounding. A course can mix all of them, and
more content can be added later. The same topic
often appears in several sources: the tool merges those topics, keeps what each
source covers, reports a cross-source coverage matrix, and fills what one source
misses with content from the others.

## 2. Goals and non-goals

Goals:

- Handle a 20+ video playlist as a resumable batch without exhausting memory.
- Let the user **choose which playlist videos** to ingest; never download all by
  default.
- Extend an existing course with new videos, audio, text/Markdown, web articles,
  or books at any time.
- Merge topics across sources and report per-source coverage gaps (matrix plus
  extension/gap-fill generators).
- Prefer cheap sources (captions, uploaded text, PDF text) before expensive ones
  (ASR, OCR, VLM); OCR scanned PDF pages only when the per-course Visual OCR
  switch is on.
- Keep topics grounded in source evidence internally; study notes and quizzes
  stay clean and reference-free for the learner, while grounded Q&A cites only
  retrieved course segments it can verify.
- Swap LLM providers without touching business logic (OpenCode gateway first).
- Reuse the quiz bank across self-paced sessions with seeded randomization of
  question and option order; practice pools All / Missed (latest attempt wrong)
  / Unseen, a Weak topics quick-select, Quick 10 / Standard 20 / All eligible
  lengths, Exam vs Instant feedback, and autosaved drafts.
- Track learner progress as Not started/Started/Complete: opening a topic marks
  that topic and its course Started, while a topic is complete only once every
  question was answered correctly on the latest attempt (100% mastery); the
  course is complete when every topic is complete. Course-wide
  mastery (`mastered / question_count`) is the scope-invariant headline; quiz
  scores are reported strictly by scope (full-course, mixed sample, single
  topic). There is no forced daily due queue, streak, or SM-2 submit flow;
  deterministic flashcards offer All cards / Needs review / Unseen filters and
  self-assessment ratings.
- Keep the study UI calm and above the fold: compact course library with
  honest course-wise stats, editorial depth in light/dark themes, consistent
  motion primitives with reduced-motion support, and no cross-course quiz
  averages.
- Keep generation freshness (prompt version, stale notes/questions/sources)
  visible only in Course Settings; learners see Started/Complete.
- Support full-course backup/restore as one JSON file for study content (v2
  includes bookmarks; `/1` still imports) plus pure multi-format exports:
  Markdown notes/quiz, printable HTML, Word `.docx`, Anki TSV/CSV, and Obsidian
  ZIP; PDF sources support page ranges and a TOC chapter picker.
- Explain any answer on demand in a simpler way, with an example.
- Keep long-running work visible and resumable: SSE live updates with fallback
  polling, persisted build history/token telemetry, global FTS5 search, and
  manual curation that survives rebuilds.
- Work offline in the browser UI: bundled fonts, KaTeX CSS, local reader
  preferences, and no CDN requests.

Non-goals:

- Hosted multi-user service.
- Redistribution of downloaded media or books.
- Running an OpenCode process inside the app (the gateway is plain HTTP).
- Perfect video understanding; the visual pass is best-effort fixed-interval OCR
  (plus scanned PDF page OCR) with no scene detection or VLM yet.

## 3. External systems and actors

| Actor/system | Interaction |
|---|---|
| User | React SPA served by the local FastAPI app: create course, add videos/playlists/audio/text/web articles/PDFs, select playlist items, build, read notes, take quizzes/flashcards, curate, ask the course, configure settings/OCR, export/backup |
| YouTube | Media, captions, metadata, playlist previews/sync checks fetched through yt-dlp |
| Web articles | Public http/https pages fetched with httpx behind a resolver-backed SSRF guard; readable text extracted into segments |
| PDF books | Local files read with PyMuPDF (text, page images for OCR, TOC outline) |
| OpenCode gateway | OpenAI-compatible LLM + embedding HTTP API (Go or pay-as-you-go key) |
| Local filesystem / SQLite | Course, sources, jobs, timeline, FTS index, quiz bank, build runs, annotations, bookmarks, cached artifacts |
| Browser/SSE | `GET /api/events` streams live build/job/playlist events; SPA falls back to polling when disconnected |

## 4. System context

```mermaid
flowchart LR
    U["User (React SPA)"] --> APP["course-generator"]
    APP -->|"yt-dlp"| YT["YouTube"]
    APP -->|"PyMuPDF"| PDF["PDF books"]
    APP -->|"httpx + SSRF guard"| WEB["Public web articles"]
    APP -->|"HTTP + API key"| GW["OpenCode gateway"]
    GW --> M["LLM / embedding models"]
    APP --> DB[("SQLite + FTS5 + data/ artifacts")]
    APP --> OUT["notes.md / quiz.md / HTML / DOCX / Anki / Obsidian / JSON v2"]
```

## 5. Pipeline overview

### 5.1 Per-source processing

```mermaid
flowchart TD
    IN["Input: YouTube video / playlist / local video / audio / text / web article / PDF"] --> SEL{"playlist?"}
    SEL -->|"yes"| PICK["enumerate + user selects videos<br/>never all by default"]
    SEL -->|"no"| SRC["register source + job"]
    PICK --> SRC
    SRC --> DB[("SQLite<br/>sources + jobs")]
    DB --> SUB["subtitle threads (up to 3)<br/>metadata + captions"]
    DB --> MEDIA["media threads (up to 2)<br/>download media when needed"]
    DB --> ML["ML worker threads (up to 2)<br/>ASR/OCR serialized by one lock"]
    SUB --> KIND{"source kind?"}
    MEDIA --> KIND
    ML --> KIND
    KIND -->|"video"| MED["yt-dlp: metadata + chapters<br/>single English caption track"]
    KIND -->|"pdf"| PDFX["PyMuPDF: page text<br/>scanned page OCR if enabled"]
    KIND -->|"audio"| AUD["local Parakeet ASR"]
    KIND -->|"text / article"| TXT["split text/Markdown into chunks<br/>article fetched via SSRF guard"]
    MED --> CAP{"usable captions?"}
    CAP -->|"yes"| VTT["parse + dedupe VTT"]
    CAP -->|"no"| ASR["local Parakeet ASR<br/>(sherpa-onnx)"]
    VTT --> SEG[("segments<br/>time or page ranges")]
    ASR --> SEG
    PDFX --> SEG
    AUD --> SEG
    TXT --> SEG
    MED -.->|"per-course visual pass"| VID["yt-dlp: low-res video<br/>ffmpeg fixed-interval JPEG frames"]
    VID --> OCR["Tesseract OCR, dedupe repeat text"]
    OCR --> SEG
    SEG --> READY["lesson text ready<br/>extraction happens at build time"]
```

The **segments** table is the single source of truth for evidence. Notes and quiz
never read raw media or PDFs, only normalized segments (time or page ranged).
Transcripts, OCR frames, PDF page text, and uploaded text/article chunks all land
there (`TRANSCRIPT`, `OCR`, `PDF_TEXT`, `TEXT`). Extraction joins document
segments (`PDF_TEXT` plus uploaded text/article `TEXT`) in page/section order as
book-like lessons and grounds them with page/section citations; media lessons use
`TRANSCRIPT`/`OCR` in time order with timestamp citations. The visual pass is optional per
course (`courses.visual_enabled`): with timing `during` it runs inline at the
`extracted` state; with `after` the pipeline skips OCR at that point and
`POST /api/courses/{id}/visual` queues an `ocr_pending` job that adds OCR
segments later. It samples one JPEG frame every 30 s with ffmpeg and runs
Tesseract on each, dropping empty and repeated slide text. There is no scene
detection, salience scoring, or VLM call yet. The same per-course switch also
enables scanned-PDF fallback: pages whose native text is under 20 characters are
rendered to PNG with PyMuPDF and OCR'd with the shared Tesseract engine under the
ML lock (`SegmentKind.OCR`, page locator); without the switch such PDFs fail with
an actionable recovery card that can turn Visual OCR on and retry. PDF uploads
can select an optional inclusive page range (or inspect the PDF outline and add
chapters separately) so only a book section is extracted. Topic-level source
references (video/audio title + timestamp link, PDF/text/article title + page or
section) are stored on subtopics and exposed in a collapsible "Where this topic
came from" panel and a dockable source player rather than cluttering the note
prose.

Extraction runs at build time, **one batch, one send**: the batch's lessons go
out together as numbered whole contents (`1. …`, `2. …`) with the course
subject as naming context, and the model returns the batch's **major canonical
curriculum topics** (typically 2-6, grouping related lessons under one topic
instead of mechanically emitting one topic per lesson). Each topic carries 1-3
major subtopics per lesson it draws from (hard cap 3 per lesson; a topic
spanning lessons keeps every distinct non-clashing subtopic, e.g. 3 + 3 = 6;
merges dedupe overlaps without a global cap), written as short noun phrases
rather than every transcript point; each subtopic echoes the lesson number it came from — no
timestamps, source ids, or titles in the prompt. Batches over 600k characters
split into consecutive combined calls (a single lesson over 300k characters splits
into sequential blocks), and a failed combined call falls back to per-lesson
calls. Topic boundaries and titles are model-decided for both media and books;
chapters, tables of contents, and fixed windows are context, never topic titles.
Optional keyless web reference lookups (`research/`) give the model canonical
subject terminology when it lacks the information: one cached lookup per subject
per builder (or a content-derived lookup when the course title is generic) plus
model-requested term lookups (`research_terms`, at most three, one follow-up
call). Reference notes only guide naming and never add taught content. The app
grounds every subtopic back to the source timestamp/page it came from by locating
its wording in the transcript or page text, so provenance never depends on
model-invented locators. Extraction markers carry the prompt version; a course
built with an older prompt is re-extracted from scratch (old topics, notes, and
questions cleared) on its next build.

### 5.2 Course assembly

```mermaid
flowchart TD
    VT["AI curriculum topics per batch<br/>canonical titles + 2-3 major subtopics per lesson"] --> MERGE["merge topics<br/>dedupe overlaps, keep all distinct"]
    MERGE --> OUT["course outline<br/>validated permutation or deterministic fallback"]
    OUT --> SUB["major subtopics + coverage metadata"]
    SUB --> NOTES["deep notes<br/>sections + worked examples"]
    SUB --> QUIZ["quiz bank<br/>course questions"]
    NOTES --> DB[("SQLite: topics, notes, questions, build_runs")]
    QUIZ --> DB
```

Merging is **incremental and subtopic-level**: batch 1 stores extracted topics
directly (no matching, no grouping, no regeneration — extracted topics ARE the
course topics, verbatim); every later batch extracts its lessons' topics and
merges them in — a new topic whose subject already exists is absorbed as new
subtopics of that course topic (existing subtopics keep their coverage, duplicates
merge), while a genuinely new subject becomes a new course topic. Touched topics
regenerate their notes and quiz from the combined old + new evidence (previous
notes/questions are handed to the model to revise and extend). Notes and quiz for
one build run concurrently; the whole build runs on a background thread (one build
per course, builds serialized across courses for SQLite single-writer politeness).
Each build gets its own `CourseBuilder` and LLM adapter plus a thread-local run
context, so per-build model/thinking overrides never leak into live requests
(`/explain`, `/ask`) and concurrent builder calls cannot clobber progress/cancel
callbacks; notes/quiz runtimes share that context so a failure in one sets a
local cancel event and stops the sibling at its next checkpoint. The build is
idempotent for untouched topics: they keep existing notes and questions unless
missing or prompt-version outdated. Manual curation is preserved: `notes.edited_at`
notes are excluded before note-generation LLM calls and skipped by generated
upserts unless explicitly overwritten, and
`questions.flagged`/`questions.edited_at` rows survive touched-topic deletion.
Each build run persists start/progress/finish metadata, token usage, and content
counts in `build_runs`; the course page offers preview-then-accept single-topic
regeneration (non-mutating preview) and a manual curation slide-over. Gap-fill and
extension generators are exposed in the Coverage panel alongside a cross-source
matrix of covered/single-source ideas. Build/job/playlist changes are broadcast
over SSE.

## 6. Components

| Component | Responsibility | Depends on |
|---|---|---|
| `domain/` | Pure models, enums, error taxonomy; no I/O | none |
| `ports/` | Formal protocols for `LLMPort` and `Researcher` | domain |
| `sources/` | yt-dlp, local video, PDF (text/TOC/page image), web-article SSRF fetch/extract, playlist sync helper adapters | yt-dlp, PyMuPDF, httpx |
| `selection/` | Playlist selection spec parser and selector classes | domain |
| `pipeline/` | Worker loop, dispatch, video/PDF/audio/text/article processors, transcript parsing, ASR, visual OCR | `ports/`, `storage/`, `sources/` |
| `courses/` | Extraction (`LessonExtractor`), topic merge, outline ordering, build orchestration, curation hooks, coverage matrix | `llm/`, `notes/`, `quiz/`, `storage/` |
| `notes/` | Deep-note generation, gap computation, Mermaid validation | `llm/`, `ports/`, `domain/` |
| `quiz/` | Question generation/validation/dedupe, seeded weighted sampling/shuffling, deterministic flashcards, retained legacy SM-2 scheduler | `llm/`, `ports/`, `domain/` |
| `research/` | Keyless fail-open web naming lookups; hybrid segment retrieval, grounded Ask answer + citation verification | `ports/`, httpx, `storage/` |
| `storage/` | SQLite migrations (`001`–`022`), split repositories (`storage/repos/`), playlist batches | sqlite3 |
| `llm/` | OpenCode gateway client, prompts (incl. `ask_course_messages`), schemas, runtime rebuild | httpx, pydantic |
| `render/` | Pure Markdown, printable HTML, minimal OOXML `.docx`, Anki CSV/TSV, Obsidian ZIP renderers | `domain/` |
| `web/` | FastAPI app composition (`deps`, serializers, builds, progress, media, events) + routers + built SPA | all services/adapters |
| `webui/` | Vite + React + Tailwind + Framer Motion SPA source (pages, dashboard/course/features/results/quiz components, shared motion primitives, hooks, bundled fonts, Vitest + Testing Library specs) built into `web/static/spa/` | browser fetch API, SSE |

Dependency direction: `domain` has no dependencies; `ports/` defines the LLM and
researcher protocols; adapters (`sources`, `storage`, `llm`, `research`) depend on
libraries; `courses/`, `notes/`, `quiz/`, `pipeline/`, and `web/` orchestrate
through `LLMPort`/`Researcher` and domain objects but currently type-hint concrete
repository classes from `storage/` directly. Formalizing repository/source ports
remains known drift rather than implemented architecture; the web layer is split
into focused modules/routers behind `AppContainer` (`web/deps.py`), and storage
repositories are split under `storage/repos/` with `storage/repositories.py` kept
as a compatibility re-export facade.

## 7. Data architecture

- **SQLite** (`data/course.db`, migrations `001`–`022`): courses (with visual
  switch/timing/height), sources (with prompt-versioned extraction markers,
  artifact records, optional PDF page range, kind including audio/web
  article/text), jobs, segments (transcript/OCR/PDF text/text), merged topics,
  subtopics (internal coverage/refs, used by references and coverage), deep notes
  (summary, sections, examples, diagram; internal gaps for gap-fill only;
  `edited_at` for manual edits), citation-free questions (legacy
  `source_ref_json` stays null; `flagged`/`edited_at` curation columns), question
  stats (totals + latest-attempt `last_correct` as the mastery source of truth,
  plus retained legacy SM-2 columns), quiz sessions (scope incl. legacy `due`
  mode, option permutations, `draft_answers_json`, submitted answers +
  `submitted_at`), explanations, retained legacy `study_activity` (daily
  review/correct counters, not written by normal quiz submit),
  `flashcard_stats` (per-card rating/repetition state), `highlights`,
  `chat_threads`/`chat_messages`, `bookmarks`, `source_playlists`, legacy
  playlist selections, playlist batches, gateway model catalog, `build_runs`
  (persisted build history + token usage/counts), `topic_views` (topic_id PK
  with `ON DELETE CASCADE`, first `viewed_at`; migration `022`, records opened
  topics for Started status without touching mastery), and the FTS5 virtual
  table `search_index` kept in sync by triggers over
  courses/topics/notes/questions/searchable segments. The V2 refinement added
  no destructive migration: migrations are `001`–`022`, `022_topic_views.sql`
  is additive only, and legacy tables/columns stay in place non-destructively.
  Course backup/import uses
  the study-content JSON dump (format `course-generator-dump/2`: course,
  sources+segments, topics, notes, questions/stats, sessions, playlist batches,
  and `bookmarks`; `/1` remains importable); operational tables such as
  `build_runs`, highlights/chat, review/flashcard state, `topic_views`,
  `source_playlists`, and manual curation markers are not in the dump. Additional exports render HTML,
  DOCX, Anki TSV/CSV, Obsidian ZIP, and Markdown.
- **Files** (`data/<source_id>/`): `captions.vtt`, `audio.m4a`, `video.mp4`
  (low-res, only for the visual pass/ASR reuse), `book.pdf` (uploaded copy).
  Uploaded videos, audio, and text files are staged content-addressed under
  `data/uploads/` before registration; no keyframe files are persisted. Web
  articles store extracted text segments only (no raw HTML file). Downloaded/
  uploaded files are served inline by
  `GET /api/courses/{id}/sources/{sid}/file` (supports HTTP Range/206 for
  in-app audio/video seeking) so Material's Open link, topic reference links,
  and the dockable source player can open/play the local file; sources without a
  local file fall back to the YouTube timestamp link or the original article URL.
  Deleting a source removes its rows/files but keeps merged topics, notes, and
  quiz questions; references pointing only at the removed source are dropped.
  Course titles are title-cased on create/import (first letter and after each
  space, e.g. `java` -> `Java`, `core java` -> `Core Java`).
- Artifacts are cacheable and can be regenerated; SQLite rows are the source of
  truth. Schema detail: see LLD §4.

## 8. Concurrency and resource model

```mermaid
flowchart LR
    DB[("SQLite job queue")] --> SP["subtitle worker threads<br/>states: pending<br/>auto-scaled to queued, cap 3, idle exit 10s"]
    DB --> MP["media worker threads<br/>states: media_pending<br/>auto-scaled to queued, cap 2, idle exit 10s"]
    DB --> ML["ML worker threads x2<br/>states: ingested, extracted,<br/>enriched, ocr_pending"]
    SP --> P["SourceProcessor<br/>Video / Pdf / Audio / Text / Article processors"]
    MP --> P
    ML --> P
    P --> DB
    P -. "ASR/OCR serialized" .-> L["shared ml_lock"]
    BUILD["Build threads (one per course;<br/>execution serialized; per-run builder + LLM)"] --> LLM["Gateway HTTP calls<br/>notes/quiz stages run concurrently"]
    BUILD --> RUNS[("build_runs")]
    P --> EV["EventBroker"]
    BUILD --> EV
    EV -->|"SSE frames"| SPA["Browser tabs (/api/events)"]
    FEEDER["playlist feeder"] --> EV
```

Invariants:

- At most `ml_threads` (default 2) ML worker threads exist; ASR, video-frame OCR,
  and PDF-page OCR inside them share one `threading.Lock`, so one heavy
  model/OCR operation runs at a time without a process pool. Memory is held
  in-process by the sherpa-onnx recognizer; there is no process-per-job GPU
  ownership.
- Subtitle and media pools scale threads to their queued job count, bounded by
  `subtitle_threads` (default 3) and `download_threads` (default 2); idle threads
  exit after 10 s and the supervisor respawns them when work arrives.
- The SQLite `jobs` table is the queue; there are no in-memory bounded queues.
  Claims are leased and fenced by `claimed_at` with a heartbeat renewal.
- Playlist batches register one chunk at a time from a feeder thread; auto-build
  may start a build on a completed chunk while the next chunk is ingested.
- Merge, notes, and quiz are LLM-bound. Notes and quiz stages for one build run
  in parallel (2 worker threads); batched quiz/notes fallback uses bounded
  concurrency (quiz per-topic fallback pool of 5; notes/quiz batch sizes 4/10).
  If either sibling raises, a shared per-run cancel event stops the other at its
  next checkpoint and frees the stage promptly. Batched builds (`build_in_batches`)
  report batch-scaled progress with `Batch i/N:` messages.
- Background builds own a dedicated `CourseBuilder` + `LLMPort` (`_new_llm`) and
  a thread-local progress/cancel context; live handlers keep using
  `runtime_llm` built from saved/default settings only. Builds remain globally
  serialized for SQLite write politeness, not override isolation.
- `BuildManager` starts/progress/finishes one persisted `build_runs` row per run
  (token usage from the per-run adapter, step snapshots, content counts) and
  publishes `build.started`/`build.progress`/`build.finished|failed|cancelled`
  to the in-memory `EventBroker`; workers publish `job.updated` and the playlist
  feeder publishes `playlist.batch`. The broker fans out to per-subscriber
  bounded drop-oldest queues so a stalled browser never blocks publisher threads
  or grows memory; SSE streams use a 15 s heartbeat comment and clean up
  subscribers on disconnect. Event state is in-memory only.
- A playlist is a persisted queue of batches/sources, never loaded whole into
  memory.

## 9. Reliability and resumability

- Every source is a job row with a persisted state (see LLD §5). Restarting the app
  resumes from the last completed state. Claims are fenced by token and renewed
  by a heartbeat during long stages, so a crashed or stale worker can neither
  wedge a job nor overwrite the live claim's progress. Orphaned claims from a
  previous process are released at startup.
- Failed jobs retry up to 3 times with backoff (base 5 s, capped 300 s), then move
  to `dead` and stay inspectable. Rate-limit (429/bot-check) failures get 12
  attempts with longer backoff (base 60 s, capped 600 s). All yt-dlp invocation
  starts share one pacing gate with per-request-kind cooldowns and a timedtext
  quota latch (LLD §1.2).
- Course assembly is idempotent for untouched topics: merged topics, notes, and
  questions are keyed by stable IDs, and a `build` rerun regenerates only
  extracted/touched/outdated topics; re-running with no new sources still may
  fill missing notes/questions and regenerate prompt-version-outdated notes.
- Playlist batches are persisted, so an interrupted playlist can resume its
  remaining chunks with the same selection.
- Practice sessions autosave in-progress answers (450 ms debounce) and recent
  draft sessions are resumable; submitted answers and results are persisted and
  survive refresh. Submission is idempotent: a second submit returns the stored
  grading without rewriting answers or double-counting mastery stats; legacy
  submitted rows (non-empty answers with NULL `submitted_at`) reject draft writes
  and redirect to results. Submission records latest-attempt mastery stats only
  (`question_stats`); it never auto-schedules SM-2 reviews or `study_activity`
  (explicit legacy `/api/reviews/*` routes remain separate). Export/import is a
  study-content JSON backup that
  restores sources/segments, topics, notes, questions/stats, sessions, playlist
  batches, and bookmarks to a new course, with cleanup on malformed
  input/partial failure.
- Build freshness and prompt-version staleness are computed on course detail but
  shown only in Course Settings alongside the Rebuild action; learner-facing
  progress is Started when a topic is opened or any question seen, completion
  is derived from latest-attempt mastery (100%: every question correct on the
  latest attempt), and quiz scores stay scope-aware (`full_quiz_*`,
  `mixed_sample_*`, per-topic `topic_quiz_*`;
  the deprecated `best_score` alias equals `full_quiz_best_score` and never
  crosses scopes).
- Course builds run on background threads and continue while the user navigates
  other pages. Live build progress (weighted stages extract/merge/outline/notes/
  quiz, percent, message, steps, and the effective model the build actually
  uses) is served through course detail, build status, and `/api/builds/active`;
  batched builds report scaled per-batch progress; diagram repair uses a focused
  `DiagramSchema` call instead of regenerating whole notes;
  a global BuildDock shows live progress, the build model, a cancel action, and
  completion/cancellation/failure on every screen (running cards collapse to a
  floating progress pill and expand back). Builds support cooperative
  cancellation at stage/checkpoint boundaries (`POST /build/cancel` -> status
  cancelled; existing content kept, extraction markers cleared when work
  started). Background build failures are captured with their error message
  instead of only logged. The HTTP build endpoint requires an explicit model
  (400 without one; no automatic fallback to the saved global default). The SPA
  starts a build immediately when the selected model is listed and sends that
  model explicitly (no confirmation step). If the selected model is missing,
  expired, or rejected as unavailable by the pre-build catalog refresh, a
  "Cannot find model" popup asks whether to try rebuilding with the default
  global model; choosing yes sends that default model explicitly, and if the
  default is also unavailable the error is shown with no further fallback.
  Before launching, the server refreshes the gateway catalog and validates the
  model, so one that expired between page load and click gets a clear 400 and
  nothing starts. If a model expires mid-build, the build fails cleanly with an
  actionable error (existing content kept, extraction markers cleared for
  retry) and the catalog refresh removes the expired model from the picker.
  The catalog also refreshes when the app opens and when Settings/Course
  settings open; a successful sync only reconciles the stored catalog
  (`gateway_models`) and never rewrites the saved default. When the saved
  default is absent from the catalog, Settings and Course Settings show "No
  model selected" rather than auto-substituting another model; the user picks
  a listed model explicitly (and may save a new default in Global Settings).
  Course Settings keeps a Use default reset that applies the saved default
  only when it is still listed. The Build panel is intentionally simple:
  model, thinking, Build (incremental extract/merge/fill missing or stale
  content), Regenerate (rewrite notes and quiz for all existing topics with the
  selected model/thinking, leaving sources, topics, and outline untouched), and
  Use default. There is no regenerate-from-scratch option in the UI; Regenerate
  never re-extracts.
- SSE (`GET /api/events`, optional `?course_id=` server-side filter) streams
  `connected`, `build.*`, `job.updated`, and `playlist.batch` frames with a 15 s
  heartbeat comment; the SPA's `useEventStream` shares one `EventSource` per
  browser tab across components, filters course events client-side, reconnects
  with bounded backoff, ignores malformed frames, and falls back to
  course-detail/active-build polling only while the stream is not connected
  (polling pauses while `document.hidden`). Event history is not replayed, so
  snapshots are always fetched fresh after reconnect.
- Build runs are persisted in `build_runs` at start/progress/finish with token
  usage by task, step snapshots, and resulting content counts; on app startup any
  stale `running` rows left by a previous process are marked `failed` ("Server
  restarted during build."). Course Settings shows build history and Global
  Settings → Usage aggregates tokens by model/task and average complete-build
  duration. Build history persistence failures log and never block a build.
- Scanned / image-only PDFs degrade safely: when the per-course Visual OCR switch
  is enabled, pages with fewer than 20 native characters are rendered and OCR'd
  under the shared ML lock (a per-page OCR/render failure degrades to no text);
  when disabled or OCR yields nothing, the job parks `dead` with a clear
  scanned-PDF message and the status strip offers "Enable Visual OCR & retry".
- Manual curation survives incremental rebuilds: edited notes (`edited_at`) are
  skipped before note-generation LLM calls via `NotesRepository.manual_topic_ids`
  (the skipped count is logged at INFO; no wasted model calls) and by
  generated note upserts unless explicitly overwritten, and edited/flagged
  questions are preserved when touched topics regenerate. Single-topic
  regeneration preview is non-mutating; accepting persists the proposal.
- Global search sanitizes arbitrary input into quoted FTS5 tokens before MATCH so
  punctuation/operators never raise SQLite errors; `SearchRepository.rebuild()`
  can restore the trigger-maintained index. SQLite bookmarks are idempotent and
  legacy localStorage bookmarks are merged once into SQLite; JSON backup format
  `/2` includes bookmarks while `/1` still imports.
- Playlist sync checks each saved playlist independently: one failing URL reports
  an inline error without hiding results from the others, and only videos not
  already sources are returned. PDF inspect and upload validate files/size and
  clean temporary files; web-article ingestion rejects local/private addresses
  before any request and on every redirect hop.
- Every gateway call goes live — no response cache, so what you see is always
  what the current model said.

## 10. Cost and memory model

- Captions and PDF text before ASR/OCR; ASR only when captions are missing or fail
  a quality gate. Uploaded audio always uses local ASR.
- Visual pass is optional, per-course, and budgeted to fixed-interval frames
  (default 30 s) plus Tesseract OCR first; scanned PDF pages use the same OCR
  engine under the same lock; there is no VLM stage yet.
- Topic merge uses cheap embeddings first; the LLM judges only borderline/near-title
  pairs plus one batch match-proposal call per merge.
- Web reference lookups are optional, keyless, fail-open, cached per subject (or
  content fallback) for one build, and capped at three model-requested terms in
  one follow-up; generic course titles fall back to content-derived terms, and
  the polled course payload stays lightweight by fetching notes separately.
- Deterministic features spend zero LLM calls: flashcards derive from existing
  notes/questions, coverage is pure assembly over stored subtopics/sources,
  search is local FTS5, and exports are pure renderers. Grounded Ask retrieves
  up to 6 local segments (FTS5 + LIKE fallback) and makes one LLM call only when
  segments are found. Single-topic regenerate preview makes one notes call and
  one quiz call and writes nothing until accepted.
- Per-task model overrides via `COURSE_MODEL_<TASK>`/`LLMSettings.task_models`;
  per-build model/thinking overrides apply to one build only.
- Peak memory is dominated by the local ASR/OCR process work, not data: one ML
  lock serializes ASR/OCR and media is streamed from disk; the SSE broker bounds
  each subscriber queue (100 events, drop-oldest); uploads stream to disk in
  1 MiB chunks under `max_upload_bytes`; web-article bodies cap at 2 MB / 200k
  extracted chars.

## 11. Security and privacy

- API keys come from the Settings page (stored in gitignored
  `data/llm_settings.json`) or the environment (`OPENCODE_API_KEY`, plus the
  `OPENCODE_GO_API_KEY`/`OC_API_KEY` fallbacks); keys are never committed or
  logged.
- Downloaded media, uploads, and PDFs stay under gitignored `data/`.
- Cross-site state-changing requests are rejected by the web middleware
  (`Sec-Fetch-Site`/`Origin` host check); access logs record paths only (no
  query strings or bodies).
- Web-article ingestion accepts only public http/https URLs without credentials:
  localhost/`.local`, private/loopback/link-local/reserved/multicast/unspecified
  IP literals, and hostnames resolving to them are rejected before any request
  (including every redirect hop, max 3 redirects) via a resolver-backed SSRF
  guard; HTML extraction is dependency-free and skips script/style/svg/template
  content.
- Notes render as Markdown without raw HTML (`rehype-raw` disabled); URLs are
  restricted to http/https/mailto plus in-page anchors, external links use
  `target="_blank" rel="noreferrer noopener"`, and Mermaid renders with
  `securityLevel: "strict"` from SVG sanitized by Mermaid (lazy-loaded chunk).
- Source file serving resolves paths only inside `data_dir`; `FileResponse`
  supports Range/206 for local audio/video playback. Uploads validate file
  extensions and stream under `max_upload_bytes`.
- Grounded Ask supplies only retrieved course segments to the model and verifies
  every returned citation against those exact segments, dropping hallucinated or
  unsupplied ids; no-segment questions skip the LLM and return an honest
  ungrounded answer. Highlights/chat/bookmarks live in local SQLite.
- Global search escapes user tokens into quoted FTS5 phrases before `MATCH`, so
  arbitrary punctuation cannot inject FTS syntax or SQL.
- Model privacy varies (some train on data); model choice is configurable.
- Personal use only: respect YouTube's terms, book licenses, and the rights of the
  content owners.

## 12. Extensibility (SOLID mapping)

- Add a source kind → register another processor in `SourceProcessor`
  (`VideoProcessor` accepts a `MediaProvider`; `PdfProcessor` accepts a `PdfReader`
  with optional page rendering; `AudioProcessor` accepts a transcriber;
  `ArticleProcessor` accepts a fetcher; `TextProcessor` is self-contained) and add
  the matching `SourceKind`/media helpers/routes.
- Add a selection strategy → add a class with `select(items)` in
  `selection/strategies.py` (the web UI currently uses checkboxes; CLI selection
  strategies are library/test-facing).
- Add an LLM provider → implement `LLMPort` (`complete`, `embed`); wire it in
  `web/app.py`/`web/deps.py` or tests.
- Add a web research provider → implement `Researcher`.
- Add an output format → add a pure renderer over domain objects in `render/`
  (`markdown`, `html`, `docx`, `anki`, `obsidian`) and an export route.
- Add a live event → publish to `EventBroker` and add the event name to the SPA
  `useEventStream` known-event list/handler map.
- Add a stage/repository concern → add a router in `web/routers/`, a repository
  module under `storage/repos/` (re-export from the facade if compatibility
  matters), or a focused helper in `web/{progress,serializers,media,builds}`.
- Add a shared motion primitive → add it to `webui/src/components/motion.tsx`
  (reduced-motion aware; portal-mounted overlays for fixed dialogs/drawers so
  route transitions never clip them) and reuse it instead of ad-hoc animations.
- Add frontend behavior coverage → add a Vitest + React Testing Library spec
  under `webui/src/**/*.test.ts(x)` (`npm test` in `webui/`; jsdom, no backend or
  network) for pure helpers and critical UI invariants.
- Add a practice pool/filter → extend `_create_session` mode filtering and
  `scope_json` classification (`web/progress.py::classify_session_scope`) plus
  the SPA quiz helpers instead of scattering scope checks across components.
- Merge/outline behavior is versioned in `llm/prompts.py` + `llm/schemas.py`;
  changing it bumps `PROMPT_VERSION`, which triggers regeneration/reset. New
  prompt helpers whose outputs/contracts do not change existing stages (for
  example `diagram_repair_messages`, `ask_course_messages`) are added without
  bumping the version.

## 13. Key decisions

| # | Decision | Why | Alternatives considered |
|---|---|---|---|
| 1 | Python | ML ecosystem (yt-dlp, sherpa-onnx, OCR, PyMuPDF) is Python-native | Rust (orchestration only) |
| 2 | yt-dlp | Personal tool; simplest ingestion | Official API (no media/captions) |
| 3 | SQLite | Single-user, transactional, zero ops | JSON files, Postgres |
| 4 | Stage-level thread pools | Bounded memory/concurrency while keeping the pipeline fed; no process-pool complexity on Windows | Fully parallel videos (OOM), process-per-job ML |
| 5 | OpenCode gateway over HTTP | One key works in any harness; no process management | Embedding the OpenCode SDK |
| 6 | Mermaid diagrams rendered inline in the SPA (lazy-loaded, strict security, themed, zoom lightbox) and kept in Markdown exports | Notes illustrate flows without leaving the reader or trusting raw HTML; strict mode and SVG sanitization block script injection | PlantUML, Graphviz, raw Mermaid text with external links |
| 7 | Quiz `origin` tagging without citations; varied prompt types/difficulty | Preserves source-vs-extension labeling without noisy source chips; prompt asks mostly MCQ plus true/false/short and difficulty 1-3 | Mixing origins; mandatory citations on every question |
| 8 | PDF via PyMuPDF, whole-book LLM topic extraction; TOC/page-range picker; scanned near-empty pages OCR when Visual OCR is enabled | Same AI-decided boundaries as video; optional chapter ranges; scanned books work when the learner opts into OCR instead of failing forever | OCR every page by default, TOC-only boundaries, permanent scan failure |
| 9 | Topic merge = embeddings + LLM judge; gaps from subtopic coverage | Cheap candidate matching, precise "what is missing" | Fuzzy title matching, manual merge |
| 10 | Playlist selection is explicit (ask), never all by default | Avoids downloading unwanted videos; saved playlist URLs can be re-checked later for new additions | Ingest everything |
| 11 | Many-to-many source-topic ↔ course-topic links (internal provenance) | A book chapter can span several video topics | Strict one-to-one (forces splits) |
| 12 | Key/model entered in the web UI, stored under gitignored `data/` | No Windows env setup; model can change without a restart | Environment-variable-only key |
| 13 | SPA-only frontend; deletions, persisted session answers, curation, exports | One UI to maintain (no Jinja drift); mistakes removable; refresh-safe results | Server-rendered pages, browser-only result state |
| 14 | One batch, one send; no source-topic layer | The batch's lessons go out as numbered whole contents; the model returns batch topics with per-subtopic lesson numbers; app grounds provenance by text search | Per-lesson extraction calls, numbered-chunk extraction with model-returned ranges |
| 15 | Curriculum-grade topics with 2-3 major subtopics per lesson; merged topics keep every distinct subtopic | Each lesson contributes its big ideas while non-clashing subtopics from other lessons merge in rather than being truncated by a global cap | One topic per lesson, claim-per-subtopic, global 3-subtopic cap, mechanical chunk windows |
| 16 | Optional keyless web reference for naming; deep notes require sections + worked examples | Models miss newer/niche terminology and used to echo thin subtitle points; reference lookups only guide naming while notes must explain in depth with examples | Hardcoded model knowledge only, thin bullet-list notes, paid search API dependency |
| 17 | Prompt-versioned extraction markers trigger full rebuild | Changing extraction/notes prompts must replace stale legacy output instead of leaving old topics beside new ones | Manual course deletion, keeping stale topics forever |
| 18 | Local Parakeet TDT 0.6B v2 via sherpa-onnx (single FP32 export) | No API quota, accurate English, explicit one-time download with byte-progress/ETA | faster-whisper variants, cloud ASR quota |
| 19 | Tesseract OCR over fixed-interval frames and scanned PDF pages | Simple, dependency-light, bounded work under one ML lock; scanned books recover when per-course visual is enabled; no VLM budget yet | PySceneDetect + VLM frame captions, mandatory all-page OCR |
| 20 | Learner status = Not started/Started/Complete; opening a topic marks that topic and course Started; topic complete only at 100% latest-attempt mastery (every question answered correctly on the latest attempt); course complete when all topics complete | Simple, understandable completion rule driven by quizzes while opening notes counts as starting; avoids exposing generation internals to learners | Generated/Up-to-date badges, manual read completion, single-session score |
| 21 | Self-paced practice: Quick 10 default with All / Missed (currently missed on latest attempt) / Unseen pools, a Weak topics quick-select, topic search/checklist, Exam vs Instant feedback, remembered selection, and resumable recent sessions; no Due mode, confidence tags, or SM-2 rating prompts in the primary UI | Prevents accidental question-bank marathons, focuses on currently missed/unseen material, supports repeat practice and honest self-testing without fake daily urgency | Asking only question count over the whole bank, hidden extension/gap-fill tools, forced SM-2/confidence prompts |
| 22 | Generation freshness lives only in Course Settings; readers see learner progress | Keeps learner UI clean while preserving build diagnostics (prompt version, stale counts, rebuild) | Showing build/pipeline state throughout the study UI |
| 23 | Study-content JSON backup (v2 includes bookmarks; `/1` compatible) plus multi-format exports: Markdown notes/quiz, printable HTML, minimal OOXML Word `.docx`, Anki TSV/CSV, Obsidian vault ZIP | Preserves study content across machines while offering offline study tools and print/PDF output without server dependencies; operational/telemetry tables stay out of backups | Markdown-only exports, no backup, heavy PDF/docx libraries |
| 24 | Source management under Course Settings → Material: YouTube/playlist, PDF, video plus additional audio/text/article tabs; optional PDF page range; subtopic references in collapsible panel/source player | Keeps primary navigation learning-focused while preserving provenance and selective ingestion of any local/public material | Separate Sources tab with raw 80-row list, citations inline in notes |
| 25 | Background builds with live progress snapshots (stages, percent, sent model) + global BuildDock across routes; immediate build click with model-not-found popup offering the default global model retry; pre-build catalog refresh + mid-build expiry recovery; cooperative cancel; failures surfaced | Users can keep studying/navigating while notes+quiz regenerate, see real progress and which model is running/ran, survive a model expiring before or during a build with a one-click default retry and clear error if that also fails, cancel when needed, and cannot miss background failures | Blocking build screen/modal, indefinite spinner, server-only error logs, no cancel, ambiguous model reporting, silent launches, stale model starting or stranding a build, extra confirmation click on the happy path |
| 26 | Refresh gateway model catalog on app open + Settings/Course settings open; saved default is never rewritten; absent saved model shows "No model selected"; default global model fallback only via explicit popup confirmation; build API rejects missing model | Removed/renamed models (e.g. `muse-ember-1.1-free` -> `muse-ember-1.1`) never silently substitute or linger as active; user chooses whether to try the default and sees an error if it is also unavailable | Static startup-only catalog, stale saved id shown as active model, automatic fallback/rewrite, manual refresh-only |
| 27 | Simple Build panel: Build (incremental) + Regenerate (rewrite notes/quiz for existing topics with chosen model/thinking) + Use default; no regenerate-from-scratch option | Changing the model on an already-built course regenerates only notes and quiz without expensive re-extraction or destructive reset, and the UI stays minimal | From-scratch rebuild button, full re-extraction on every model change, extra confirmation/options in the Build row |
| 28 | Source files open locally in a new browser tab (`sources/{sid}/file`, Range-capable) from Material/references/player (with `#t=`/`#page=` fragments); deletion keeps notes/quiz and drops dead refs; course titles title-cased | Users can verify/play the actual downloaded source offline, remove mistaken sources without losing generated study content, and see consistently capitalized course names | YouTube-only redirects, raw deleted source ids in references, destructive source deletion, lowercase stored titles |
| 29 | Per-run builder + LLM adapters and thread-local progress/cancel context; sibling stage cancellation; idempotent session submission; default tests isolated from host env keys and live sockets; saves clear explanation cache only on key/model change | Builds cannot leak overrides into live requests or double-count mastery on retries; failed sibling stages stop promptly; settings saves preserve caches when identity is unchanged; default test suite runs offline in seconds | Shared override dicts and mutable builder callbacks, double-counted stats, network-dependent default tests, blanket explanation cache wipes |
| 30 | Bundled offline fonts (Inter, JetBrains Mono, Newsreader) + KaTeX CSS; NoteProse via react-markdown + remark-gfm + remark-math + rehype-katex + curated highlight.js; no raw HTML; reader prefs in `cg-reader-prefs` | Typography and math work offline with no CDN; safe links; readable GFM notes; learner-controlled size/font/measure | CDN fonts, hand-rolled regex markdown, raw HTML rendering |
| 31 | Three-column editorial Learn reader (curriculum rail / paper reader / scroll-spy TOC rail), Smart Quick Setup landing, status strip + recovery cards, focus mode and keyboard shortcuts, Results topic slide-over, decomposed under `components/course/` with hooks | New courses start with an obvious add-and-build path; readers get distraction-free navigation and context; failures explain fixes instead of raw errors; CoursePage stays orchestration-only | Empty Learn tab onboarding, settings-first error digging, monolithic CoursePage |
| 32 | Tabbed Settings (Gateway & Models / Speech-to-Text / Defaults & Data / Usage) with sliding-pill tabs, searchable capability-badged ModelCombobox, ASR byte-progress/ETA bar, 5-step BuildStepper, lucide icons + non-shifting toasts, Dashboard redesign with compact header, above-fold geometric course cards, conditional active-build strip and continue row, overflow course menu, and course-wise stats (no due/streak/stats strip) | Settings workflows are grouped and legible; model choices show capabilities; long downloads/builds show real progress; feedback never shifts layout; the library fits above the fold with honest per-course numbers | Raw selects, plain text download status, glyph icons, banner-in-flow toasts, dashboard banners/stat grids pushing cards below the fold |
| 33 | Web layer split into `app.py` composition + `deps`/`serializers`/`builds`/`progress`/`media`/`events` + per-concern routers; repositories split under `storage/repos/` re-exported by facade; extraction moved to `courses/extraction.py` | Each module has one reason to change; tests keep existing `app.state` contracts; behavior unchanged | Monolithic `app.py`/`repositories.py`/`build.py` |
| 34 | SSE `GET /api/events` via in-memory bounded `EventBroker` (builds/jobs/playlist); `useEventStream` shares one EventSource per browser tab with client-side course filtering, automatic reconnect; BuildDock/CoursePage fall back to polling only while disconnected and pause when hidden | Live updates without continuous idle polling, blocking build threads, or per-component connection exhaustion; bounded memory; still works if SSE/EventSource is unavailable | Fixed 1.5–2 s polling everywhere, unbounded event queues, persisted event log, one EventSource per hook |
| 35 | Persisted `build_runs` history + `GET /api/courses/{id}/builds` + `GET /api/telemetry/usage` + stale running cleanup on startup + BuildHistoryPanel/Usage tab | Build history and token telemetry survive restart; crashed runs do not look active; users can inspect cost and durations | In-memory-only progress snapshots, no token visibility |
| 36 | SQLite FTS5 `search_index` virtual table kept in sync by triggers + sanitized quoted tokens + grouped `GET /api/search` + Ctrl+K CommandPalette | Cross-course ranked search over notes/questions/transcripts without FTS syntax errors or extra services | LIKE-only search per page, external search engine |
| 37 | Self-paced learning model: quiz submission updates latest-attempt mastery only (`question_stats.last_correct`/`times_seen`/`correct`/`wrong`) and never auto-schedules SM-2 or `study_activity`; legacy SM-2 scheduler/columns, `study_activity`, and explicit `/api/reviews/*` routes stay internal for compatibility with fixed due semantics (`next_review_at IS NOT NULL AND <= now`, so unseen questions are never due); deterministic flashcards derive from notes/questions with self-assessment ratings | Keeps mastery driven by real latest-attempt answers, removes fake daily due/streak pressure while preserving existing databases and legacy routes; flashcards reuse existing content with no extra LLM cost | Destructive schema drops/rewrites, daily due queue and streak, forced rating prompts, LLM-generated cards, fixed intervals |
| 38 | Highlights + personal notes (`highlights`), grounded Ask with FTS5+LIKE retrieval over real segments, citation verification dropping hallucinated ids, persisted `chat_threads`/`chat_messages`, `AskCourseSchema` + `ask_course_messages` | Answers stay grounded in the learner's actual sources and history persists locally; no uncited hallucinations shown as sources | Uncapped LLM chat, trusting model-cited ids, client-only annotations |
| 39 | Coverage matrix endpoint/panel surfacing extension/gap-fill generators; curation routes/panel for topic edit/reorder/merge/delete, manual notes, question edit/flag/delete; single-topic preview-then-accept regeneration; edited notes and flagged/edited questions preserved across rebuilds | Learners can fix AI output without it being wiped by the next incremental build, and coverage gaps become actionable study tools | API-only gap-fill, destructive rebuilds, blind single-topic regeneration |
| 40 | Scanned PDF OCR fallback gated by per-course `visual_enabled`, rendering `<20`-char pages to PNG and OCR'ing under the shared ML lock, storing `SegmentKind.OCR` with page locators | Recovers image-only books without forcing OCR cost on text books; remains optional and serialized with ASR/video OCR | Always-OCR PDFs, no OCR support, separate OCR process pool |
| 41 | Source kinds `audio`, `text_file`, `web_article` with dedicated processors/upload routes; web articles validated via static URL checks plus resolver-backed SSRF guard and dependency-free HTML extraction; TEXT segments join PDFs as page-based document evidence in extraction/notes/grounding | One pipeline covers local audio, Markdown/text notes, and public articles end-to-end; SSRF prevents local/private network access | Separate ingestion apps, trusting arbitrary URLs, headless browser dependency |
| 42 | PDF inspect endpoint (page count + TOC outline, no storage) + `PdfTocPicker` multi-chapter upload + dockable `SourcePlayer` (video/audio seek, PDF iframe `#page=`, YouTube no-cookie embed, article/text fallback) + Range/206 file serving | Learners pick exact chapters before uploading and verify citations in-app without leaving the reader; local media seeking needs Range support | TOC-only ingestion, external-only PDF viewing, no in-app player |
| 43 | Saved `source_playlists` per course with `playlist_sync` checks reporting only unregistered videos per playlist (per-playlist error isolation) | Playlists can be monitored for newly added lessons without re-downloading or losing selection context | One-time playlist import only, re-enumerating whole course |
| 44 | Pure renderers for HTML, minimal OOXML DOCX, Anki TSV/CSV, Obsidian ZIP and Markdown; dump format `/2` adds bookmarks while `/1` remains importable | Exports need no heavy dependencies and backups stay lossless; old backups continue to restore | Single Markdown-only export, opaque binary backup format |
| 45 | Scope-aware progress/stats: sessions classified by `classify_session_scope` into retry / missed / unseen / legacy due / single_topic / multi_topic / full_course / mixed_sample; `full_quiz_*` counts full-bank all-topic sessions only, `mixed_sample_*` stays separate, per-topic `topic_quiz_*` comes from single-topic sessions only, and deprecated `best_score` aliases `full_quiz_best_score`; selecting every topic normalizes to no topic filter | A 3-question topic quiz or 2-question retry can never masquerade as the course's best quiz; cards, headers, and progress stay mathematically honest without a DB migration | Cross-scope max score, schema migration for scope flags, mixing quick quizzes with full-course scores |
| 46 | Self-paced flashcards + scoped entry: reader and course links pass `?topic=<id>`; default All cards with Needs review (`last_rating` 0/1) and Unseen (`last_rating` null, repetitions fallback) filters, personal Again/Hard/Good/Easy self-assessment, spring 3D flip and directional card transitions; API adds `last_rating`/`times_reviewed` while retaining legacy `due`/`due_count` flags ignored by the UI | Flashcards become a calm on-demand study tool scoped to the active topic instead of a synthetic due queue | Due-only default, LLM-generated cards, removing legacy payload fields |
| 47 | Shared Framer Motion design system: `<MotionConfig reducedMotion="user">`, `components/motion.tsx` primitives (PageTransition, StaggerGrid/StaggerItem, SlideOver, AnimatedModal, CountUp, MasteryRing, SlidingPill, SlidingUnderline), `layoutId` indicators across nav/tabs/selectors, portal overlays, elevated surfaces/sheen/ambient glows/SVG noise/shimmer, 12 course palettes × 10 patterns, header search trigger dispatching `cg:open-command`, collapsible BuildDock pill, pause-aware toast countdown | Cohesive, tactile desktop-grade feel without gimmicks; transforms on route wrappers never clip fixed overlays; reduced-motion users get instant final states; the command palette is discoverable | Per-component ad-hoc animations, non-portaled modals, ignoring reduced motion, flat single-tone covers |
| 48 | Frontend behavior tests with Vitest + React Testing Library + jsdom (`npm test`: 4 files, 54 tests for Dashboard, FlashcardsPage, quizLogic, useCourseReader) alongside offline `pytest` (444 passed, 2 deselected) and `npm run build` (tsc + Vite) | Guards self-paced/declutter/stats/flashcards invariants without a backend or network and keeps the SPA type-checked | Zero frontend tests, browser-only manual QA, server-backed tests in the default frontend suite |
| 49 | Open-topic tracking: migration `022_topic_views.sql` (`topic_views`, FK cascade to topics), `TopicRepository.mark_viewed`/`viewed_topic_ids`, `POST /api/courses/{id}/topics/{topic_id}/view`, and `useCourseReader` posts a topic's first view once then reloads detail; topic/course become Started on open, while completion stays quiz-driven at 100% latest-attempt mastery and weak topics remain `< 90%` practice suggestions | Opening notes counts as starting without pretending questions were answered; completion is unambiguous (all questions correct on the latest attempt) and quiz stats stay untouched | Marking viewed on GET (side effects in read paths), counting opens as mastery, 90% completion threshold | 

## 14. Open questions

- Extracting diagrams/images from PDFs with a VLM, or text/OCR-only for now?
- Tuning the auto-link and LLM-judge thresholds on real courses?
- Is a local VLM worth it for frame captions, or OCR text is sufficient?
- Should curation/regeneration capture an audit history of accepted revisions?
- Should generated flashcards be exportable as a dedicated Anki deck format in
  addition to the question/note rows currently emitted by the Anki export?
- When may the retained legacy SM-2 columns, `study_activity`, `/api/reviews/*`
  routes, and backend `mode:"due"` be removed in a future migration?
- Should Vitest coverage expand beyond Dashboard, FlashcardsPage, and quizLogic
  (for example motion primitives, CoursePage, or SessionPage)?
