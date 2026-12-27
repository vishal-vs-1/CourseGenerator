# High-Level Design (HLD)

Status: living document. Update in the same change that alters architecture, data
flow, concurrency, storage, or external systems. Implementation detail lives in
[`LLD.md`](LLD.md); component values, tokens, and motion choices live in
[`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md); engineering rules live in
[`AGENTS.md`](../AGENTS.md).

## 1. Purpose

A personal tool that assembles a **study course** from one or more sources and produces:

- **Notes & reader** — deep, topic-segmented study notes (overview, explanation
  sections, worked examples, key takeaways) and optional Mermaid diagrams. Notes
  carry no timestamps, citations, or source references; the SPA renders them as
  GFM Markdown with LaTeX math (KaTeX), highlighted code (long blocks collapsed
  past 12 lines), callouts, and lazy-loaded strict-mode Mermaid diagrams (zoom,
  native fullscreen, reset, SVG download). The calm reading layout puts lesson
  prose near the top with a compact toolbar (Bookmark, Ask, text appearance,
  More), an "N min read" estimate, visible **Test yourself** / **Flashcards**
  actions and the previous topic quiz result (**Retry test** / **Practice
  again**) near the heading, and a bottom **Previous** / **Mark as read** /
  **Test yourself** / **Next** row. Zero-question topics offer **Generate
  questions**; long lessons show a sticky liquid-glass quick-action bar (50%
  more transparent than cards) in the Dark Glass appearance mode where the
  selected course cover color flows very lightly like water inside the bar
  following pointer movement and fades on leave, hidden when the footer is
  visible. In Dark Glass mode the reading paper is transparent glass too and
  words near the pointer in the main note text light up with a soft glow.
  Headings carry permalink anchors, the Aa menu includes
  Normal/Wide reading width, and marking read is optimistic with an animated
  check, rollback on failure, and toggle back to unread. Secondary tools (in-note search, focus mode,
  personal notes, highlights, sources & references, generate more questions)
  live in More or collapsed sections. Reading position is stored as a section
  id + relative offset with a whole-document ratio fallback; provenance lives
  in the collapsible **Sources & references** section and a
  side-by-side/bottom-docked source player. Text selection offers five-color
  highlights with notes, Explain/Simplify via grounded Ask, Ask handoff, custom
  flashcard, and Copy.
- **Quiz & Practice** — a reusable bank of varied questions (mostly MCQ, some
  true/false and short answer) with explanations, plus extension and gap-fill
  generators in the Coverage dialog. One unified **Practice** tab hosts an
  active draft resume row, a two-column desktop builder (All / Mistakes /
  Unseen / Weak topics pools, 10 / 20 / 30 / 50 / All / Custom blank-safe
  counts, collapsed searchable topic checkboxes including an **Unassigned**
  pseudo-topic, Select all vs Select shown, Shuffle questions / Shuffle answers
  (both default on), Instant feedback and Timed test options with info
  tooltips, and a full-width **Start quiz · N** button showing the effective
  count), then collapsed Progress, separate Unfinished attempts, submitted
  Recent attempts, Missed questions, and embedded Flashcards. Sessions freeze
  immutable question snapshots at creation (display and grading survive later
  question edits/deletes), keep seeded question/option shuffling, autosaved
  drafts with navigator position and flags, a collapsible question navigator
  for any length, clear-answer and report actions in an overflow menu, and a
  pre-submit summary. The server enforces timer deadlines: drafts lock after
  expiry (`{ok, locked}`) and a late submit grades the persisted draft; first
  submit is atomic/idempotent so concurrent submits count stats once. Submitted
  sessions store an immutable results snapshot and GET results replays persisted
  first-submit mastery transitions; review responses repeat the session's
  question sequence and shuffled option order so answers stay in place; results
  show Correct/Incorrect/Skipped, incorrect/skipped-first review with
  explanations expanded on demand (and the
  review toggle hidden when all are correct), `why_wrong` omitted for correct
  answers, a typed-answer diff only for wrong short answers, Retry incorrect &
  skipped, and a restrained inline notice only for topics that genuinely entered
  full question mastery on that submit (shown once per session; no confetti or
  manual-completion trigger). Scope-aware stats (full-course, mixed-sample, and
  single-topic quiz scores are never mixed). Quizzes carry no citations.
- **Personal study layer** — SQLite topic bookmarks, text highlights with
  personal notes (five-color palette), per-topic private personal notes, a
  grounded "Ask this course" chat drawer whose citations are verified against
  retrieved segments, deterministic flashcards derived from notes/questions with
  self-paced filters (All cards / Needs review / Unseen), selection-created
  custom flashcards, self-assessment ratings, and global full-text search
  (Ctrl+K). Manual curation (topic edits/reorder/merge/delete, hand-edited notes,
  question edits/flags/reports/delete, prompt-guided preview-then-accept
  single-topic regeneration with a one-level previous-version Redo swap) is
  preserved across incremental rebuilds. Topic merges run in
  one atomic transaction with a read-only preview endpoint, explicit
  `content_mode` (`combine` / `keep_source` / `keep_target`) and
  `personal_notes_mode` (`preserve_both` / `keep_source` / `keep_target`),
  preserve/combine notes, personal notes, history, custom flashcards, and chat
  threads, and store a pre-merge snapshot so the merge can be undone. Deleting
  or replacing questions preserves sessions (drafts and submitted history) and
  reports `affected_sessions`; the curation UI warns accordingly. The learning
  model is
  self-paced: there is no daily due queue, study streak, forced SM-2 scheduling,
  or confidence rating in the primary UI (legacy SM-2 columns,
  `study_activity`, and explicit `/api/reviews/*` routes remain internal for
  compatibility; no destructive migrations).
- **Course library & workspace** — a compact **Library** dashboard with a
  **Continue learning** minimal one-slide slider (rendered in liquid glass in
  Dark Glass mode, tinted by the active slide's selected course cover color;
  prev/next/dots, LRU move-to-front order with most recently opened target
  first, explicit **Resume reading** / **Resume quiz** action per slide), primary tabs
  All courses / In progress / Completed / Archived plus Processing/Failed only
  when relevant, folders, always-visible local library search, sort, Grid/List
  views, and Backup import in the Library actions menu. Cards show Ready to
  start, last studied topic/time, unfinished-quiz indicator, and reading
  progress without duplicate percentages on dark transparent liquid-glass card
  surfaces in Dark Glass mode, where each course's selected cover color forms a
  very light water-like flow inside the card following pointer movement (no
  idle tint; Light/Dark/System keep the original solid cards). Course identity
  uses distinct muted flat palettes and cover presets everywhere. A simple **New course** dialog asks for a name and
  material (URL auto-detection, file drop detection, local previews, explicit
  text-paste option, visible Extract slide text switch above collapsed advanced
  OCR options, Add another material) and shows the material list only after
  adding. The
  course workspace has three everyday tabs — **Learn / Practice / Materials** —
  with the course overflow menu holding Edit course, Generation settings, Edit
  content, Coverage, Build history, Export, Backup, Archive, and Refresh.
  **Materials** places **+ Add material** at the top (same picker as creation),
  paginates sources 25 per page, adds search/status filters, checkboxes for bulk
  delete, row overflow menus, quiet ready check icons, Retry only on failed
  sources, and a compact duplicate-topic notice opening the review/preview/
  confirm/undo **TopicMergeDialog**; the **Generate** dialog holds Model, Thinking, Extract
  slide text, explicit Generate, and Advanced options with Regenerate (opens an
  overwrite/preserve confirmation dialog), Save as default, and Use default.
  Source processing stays separate from AI generation (source readiness strip
  and recovery cards); one global BuildDock and the dialog's BuildCard show
  generation progress, and failures surface only when attention is needed.

Sources can be a YouTube video, a YouTube playlist (saved URLs can be re-checked
for newly added videos), a local video (with optional sidecar captions), a local
audio file, a Markdown/plain-text file (file or pasted text), a public web
article, or a **PDF book**
(optional page range, TOC chapter picker, and scanned-page OCR when **Extract
slide text** — internally `visual_enabled` — is enabled). Uploaded text/web
articles join PDFs as page/section-based document evidence for extraction,
notes, and grounding. A course can mix all of them, and more content can be
added later. The same topic often appears in several sources: the tool merges
those topics, keeps what each source covers, reports a compact cross-source
coverage summary with an on-demand per-topic detail matrix, flags likely
duplicate-topic clusters on demand (Unicode and C/C++/C# aware title/content
similarity, 3+ matching topics grouped together) for review/merge, and fills
what one source misses with content from the others.
New courses can add several materials in one simple creation dialog (with
duplicate detection and playlist handoff to the selection screen); adding an
existing YouTube video or selecting an existing video id is rejected instead of
creating a duplicate source.

## 2. Goals and non-goals

Goals:

- Handle a 20+ video playlist as a resumable batch without exhausting memory.
- Let the user **choose which playlist videos** to ingest; never download all by
  default.
- Extend an existing course with new videos, audio, text/Markdown, web articles,
  or books at any time from the top of Materials.
- Merge topics across sources and report per-source coverage gaps (compact
  summary, selected-topic detail, optional windowed matrix, plus
  extension/gap-fill generators).
- Prefer cheap sources (captions, uploaded text, PDF text) before expensive ones
  (ASR, OCR, VLM); OCR scanned PDF pages only when the per-course Extract slide
  text (`visual_enabled`) switch is on.
- Keep topics grounded in source evidence internally; study notes and quizzes
  stay clean and reference-free for the learner, while grounded Q&A cites only
  retrieved course segments it can verify.
- Use OpenCode Zen as the only supported LLM provider today; calls go through an
  HTTP adapter behind `LLMPort` so adding providers later stays an adapter
  change rather than business-logic edits.
- Reuse the quiz bank across self-paced sessions with seeded randomization of
  question and option order (shuffle flags default true); practice pools All /
  Mistakes (latest attempt wrong) / Unseen / Weak topics, 10 / 20 / 30 / 50 /
  All / Custom blank-safe lengths, an Unassigned pseudo-topic, Instant feedback
  and Timed test options with info tooltips, server-persisted 1 minute/question
  timer deadline enforced on drafts and late submits, and autosaved drafts.
- Track four independent learner measures: **Reading** (topics marked read /
  total), **Coverage** (unique attempted questions / total), **Accuracy**
  (cumulative correct attempts / total submitted attempts), and **Mastery**
  (currently mastered / total). Opening a topic records first/last-viewed
  timestamps and a `reading` state without marking the course in progress; a
  topic is read only through manual **Mark as read** (legacy `/complete` alias),
  which never grants quiz mastery. A topic is weak only with at least one
  currently missed question and attempt accuracy below the configurable
  `COURSE_WEAK_TOPIC_THRESHOLD` (default 90). Course complete means every topic
  is read; course started means some reading completion or answered question.
  Quiz scores are reported strictly by scope (full-course, mixed sample,
  single-topic, multi-topic, retry, missed, unseen), with per-topic latest/best
  correct/total counts. Cards show Reading progress, Ready to start (pinned
  just above the action row so it aligns across cards), last studied topic/time,
  and unfinished-quiz state only, on dark transparent liquid-glass surfaces in
  Dark Glass mode where each course's selected cover color flows very lightly
  like water inside the card following the pointer (original solid in other
  themes); detailed reading/coverage/
  accuracy/mastery, unassigned-question counts, and remaining reading minutes
  for unread notes live in the course and Practice details. There is no forced
  daily due queue, streak, or SM-2 submit flow;
  deterministic flashcards plus selection-created custom cards are embedded in
  Practice and offer All cards / Needs review / Unseen filters with topic-scoped
  counts and self-assessment ratings.
- Keep library organization and reader ergonomics strong: favorites, pins,
  archive, folders, distinct muted flat course identity, Grid/List views,
  processing/failed signals only when attention is needed, a minimal LRU
  Continue learning slider, always-visible local library search, in-note search in
  More, section-anchored reading-position restore, permalink headings, Normal/
  Wide reading width, a sticky long-lesson action bar, distinct topic status
  icons with an optional question-count badge, collapsed personal notes/
  highlights/sources, and bottom Previous / Mark as read / Test yourself / Next
  controls; only the Learn view updates reading recency, and the single Sources
  & references disclosure lazy-loads references when opened.
- Keep quiz history trustworthy: draft navigator state and flags persist per
  session, submitted results are frozen in a snapshot, and reporting a question
  flags it for review and records the report.
- Keep the study UI calm and above the fold: cool slate light palette and a
  warm charcoal dark palette (`#121212`, `#1c1c1c`, `#252525`, `#2b2b2b`,
  `#363636` surfaces; `#f4f2ee`, `#b8b5af`, `#969696` inks; warm amber
  `#f4ba65` primary with dark `#121212` button text; `#67d6a0` success,
  `#f08080` error, `#92b7f5` sky, `#b6a0f5` violet), distinct course identity
  palettes/cover presets, Inter for app chrome/titles, Newsreader reserved for
  reading lesson titles, AA-contrast mid stops and solid white glyphs, semantic
  and danger tokens, shared reusable controls (`SettingRow`, `CheckboxRow`,
  `InfoHint`, `MetricProgress`, `CollapsibleSection`, animated `Select`),
  purposeful motion (button press, menus and selects unfolding from their
  measured trigger edge upward/downward on open and collapsing on close,
  progress
  fill, animated disclosures, check pop, course-card hover; dropdown chevrons
  stay downward open or closed) with OS and in-app reduced-motion support,
  static `PageTransition` (no
  whole-page navigation animation), AnimatedModal focus trap/restore with
  shrink-wrapped dialog surface matching the form width, viewport-aware menu
  placement that flips card menus upward near the viewport edge with the first
  open already animating from the measured edge,
  coarse-pointer touch targets, compact 320px header/tab wrapping, no
  document-level horizontal scrolling, and no cross-course quiz averages.
  Appearance preferences (System/Light/Dark/Dark Glass theme mode, reading
  size/typeface/width, reduce motion) apply at app startup and persist locally;
  Dark Glass switches transparent glass surfaces on for all panels via a single
  DOM attribute while other modes keep the original appearance.
- Keep generation freshness and diagnostics in the Materials Generate dialog,
  overflow dialogs (Coverage, Build history), and Settings; learners see simple
  Reading states in the reader and Practice details, and Settings explains local
  storage versus external OpenCode Zen calls without a misleading global footer.
- Support full-course backup/restore as one JSON file for study content (v2
  includes bookmarks and additive session results snapshots, immutable question
  snapshots, exact `created_at`/`submitted_at`/`last_interacted_at` timestamps,
  current_index, flags, frozen scope/bank size, timer deadline, and persisted
  newly-mastered ids; `/1` still imports, preserving legacy retry `question_ids`
  and `__unassigned__` scope) plus pure multi-format exports: Markdown notes/
  quiz, printable HTML, Word `.docx`, Anki TSV/CSV, and Obsidian ZIP; PDF
  sources support page ranges and a TOC chapter picker.
- Explain any answer on demand in a simpler way, with an example.
- Keep long-running work visible and resumable: SSE live updates with fallback
  polling while disconnected; a global BuildDock shows detailed BuildStepper
  progress, while the Generate dialog collapses to a minimal Working…/Cancel
  state once a build starts; work-unit build
  progress (monotonic, capped at 99% until complete, indeterminate when any
  stage total is unknown, current-stage sampled ETA reset when a stage
  resumes, tracked failed/skipped item counts, local elapsed from `started_at`,
  short ETA wording, completion tick), persisted build history/token telemetry
  (backend-only; no Usage UI), global FTS5 search, and manual curation that
  survives rebuilds.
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
| OpenCode Zen | OpenAI-compatible LLM + embedding HTTP API authenticated with an OpenCode Zen API key (the only supported provider right now) |
| Local filesystem / SQLite | Course, sources, jobs, timeline, FTS index, quiz bank, build runs, annotations, bookmarks, cached artifacts |
| Browser/SSE | `GET /api/events` streams live build/job/playlist events; SPA falls back to polling when disconnected |

## 4. System context

```mermaid
flowchart LR
    U["User (React SPA)"] --> APP["course-generator"]
    APP -->|"yt-dlp"| YT["YouTube"]
    APP -->|"PyMuPDF"| PDF["PDF books"]
    APP -->|"httpx + SSRF guard"| WEB["Public web articles"]
    APP -->|"HTTP + API key"| GW["OpenCode Zen"]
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
Notes and quizzes receive full topic context: complete transcripts/OCR for
media and the full ~50-page extraction chunk for book/text topics (no 6000-char
truncation), with batches split by a 240k-char context budget when needed.
Transcripts, OCR frames, PDF page text, and uploaded text/article chunks all land
there (`TRANSCRIPT`, `OCR`, `PDF_TEXT`, `TEXT`). Extraction joins document
segments (`PDF_TEXT` plus uploaded text/article `TEXT`) in page/section order as
book-like lessons and grounds them with page/section citations; media lessons use
`TRANSCRIPT`/`OCR` in time order with timestamp citations. The visual pass is optional per
course (`courses.visual_enabled`): with timing `during` it runs inline at the
`extracted` state; with `after` the pipeline skips OCR at that point and
`POST /api/courses/{id}/visual` queues an `ocr_pending` job per video that adds OCR
segments later. It samples one JPEG frame every 30 s with ffmpeg and runs
Tesseract on each, dropping empty and repeated slide text. There is no scene
detection, salience scoring, or VLM call yet. The same per-course switch also
enables scanned-PDF fallback: pages whose native text is under 20 characters are
rendered to PNG with PyMuPDF and OCR'd with the shared Tesseract engine under the
ML lock (`SegmentKind.OCR`, page locator); without the switch such PDFs fail with
an actionable recovery card that can turn Extract slide text on and retry. PDF uploads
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
split into consecutive combined calls; books are chunked into ~50-page / ~80k-
character (~20k-token) blocks extracted as separate calls (so a 680-page book
produces many topic calls, not one), and a single lesson/paragraph/media over
300k characters falls back to word/character-bounded blocks. Failed combined
calls fall back to per-lesson calls. Topic boundaries and titles are
model-decided for both media and books;
chapters, tables of contents, and fixed windows are context, never topic titles.
Optional keyless web reference lookups (`research/`) give the model canonical
subject terminology when it lacks the information: one cached lookup per subject
per builder (or a content-derived lookup when the course title is generic) plus
model-requested term lookups (`research_terms`, at most three, one follow-up
call). Reference notes only guide naming and never add taught content. The app
grounds every subtopic back to the source timestamp/page it came from by locating
its wording in the transcript or page text, so provenance never depends on
model-invented locators. A rejected key/model stops extraction at the first call,
and a build whose lessons all fail to extract ends as failed, never as a complete
build with zero topics. Extraction markers carry the prompt version for
diagnostics only: a build after an app update keeps every topic and rewrites notes
from the older prompt, so personal notes, highlights, and progress are never lost.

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

Merging is **incremental and subtopic-level**: batch 1 groups extracted topics
by exact normalized title and merges same-title groups through the merge prompt
regenerating title/summary/subtopics from all old + new subtopics (distinct
subtopics are kept; same normalized subtopic names merge coverage/refs; unique
topics still store directly with zero model calls); every later batch extracts
its lessons' topics and merges them in — a new topic whose subject already
exists is absorbed as new subtopics of that course topic (existing subtopics
keep their coverage, duplicates merge), while a genuinely new subject becomes a
new course topic. Touched topics regenerate their notes and quiz from the
combined old + new evidence (previous notes/questions are handed to the model
to revise and extend). Extraction chunks, note batches, and quiz batches are
blocking HTTP calls and run concurrently up to 50 workers per stage; results are
applied in original sequence order (a fast later chunk/batch is buffered until
earlier ones commit) so topics, notes, questions, progress, and fallbacks remain
deterministic. Notes and quiz for one build run concurrently; the whole build
runs on a background thread (one build per course, builds serialized across
courses for SQLite single-writer politeness). Each build gets its own
`CourseBuilder` and LLM adapter plus a thread-local run context, so per-build
model/thinking overrides never leak into live requests (`/explain`, `/ask`) and
concurrent builder calls cannot clobber progress/cancel callbacks; notes/quiz
runtimes share that context so a failure in one sets a local cancel event and
stops the sibling at its next checkpoint. The build is
idempotent for untouched topics: they keep existing notes and questions unless
missing or prompt-version outdated. Manual curation is preserved: `notes.edited_at`
notes are excluded before note-generation LLM calls and skipped by generated
upserts unless explicitly overwritten, and
`questions.flagged`/`questions.edited_at` rows survive touched-topic deletion.
Each build run persists start/progress/finish metadata, token usage, and content
counts in `build_runs`; the course overflow menu opens the Edit content curation
slide-over (including preview-then-accept single-topic regeneration) and the
Coverage dialog. Coverage shows a compact summary (topic/subtopic/supported/
unsupported counts, unsupported-topic filter, per-topic rows) and fetches the
detailed subtopic-by-source matrix on demand for one topic (windowed to 8
source columns inside a contained horizontal scroll), with collapsed gap-fill
and extension generators. `courses/duplicates.py` flags likely duplicate topics
on demand from Unicode-aware normalized titles (preserving `C`/`C++`/`C#`) and
actual lesson/note content, with title/content similarity reasons and
conservative cluster scores; `GET /api/courses/{id}/duplicate-topics` returns
clusters of two or more topics (3+ grouped). The Materials tab shows a compact
duplicate notice opening `TopicMergeDialog` (review, preview, content/personal-
note modes, confirm, undo); merges are atomic and snapshot-backed. Build/job/
playlist changes are broadcast over SSE.

## 6. Components

| Component | Responsibility | Depends on |
|---|---|---|
| `domain/` | Pure models, enums, error taxonomy; no I/O | none |
| `ports/` | Formal protocols for `LLMPort` and `Researcher` | domain |
| `sources/` | yt-dlp, local video, PDF (text/TOC/page image), web-article SSRF fetch/extract, playlist sync helper adapters | yt-dlp, PyMuPDF, httpx |
| `selection/` | Playlist selection spec parser and selector classes | domain |
| `pipeline/` | Worker loop, dispatch, video/PDF/audio/text/article processors, transcript parsing, ASR, visual OCR | `ports/`, `storage/`, `sources/` |
| `courses/` | Extraction (`LessonExtractor`), topic merge, outline ordering, build orchestration, curation hooks, coverage summary/detail read models, pure duplicate-topic detection (`duplicates.py`) | `llm/`, `notes/`, `quiz/`, `storage/` |
| `notes/` | Deep-note generation, gap computation, Mermaid validation | `llm/`, `ports/`, `domain/` |
| `quiz/` | Question generation/validation/dedupe, seeded weighted sampling/shuffling, deterministic flashcards, retained legacy SM-2 scheduler | `llm/`, `ports/`, `domain/` |
| `research/` | Keyless fail-open web naming lookups; hybrid segment retrieval, grounded Ask answer + citation verification | `ports/`, httpx, `storage/` |
| `storage/` | SQLite migrations (`001`–`029`), split repositories (`storage/repos/`), playlist batches | sqlite3 |
| `llm/` | OpenCode Zen HTTP client (sole supported provider), prompts (incl. `ask_course_messages`), schemas, runtime rebuild | httpx, pydantic |
| `render/` | Pure Markdown, printable HTML, minimal OOXML `.docx`, Anki CSV/TSV, Obsidian ZIP renderers | `domain/` |
| `web/` | FastAPI app composition (`deps`, serializers, builds, progress, media, events) + routers (incl. storage inspection/open/cleanup) + built SPA | all services/adapters |
| `webui/` | Vite + React + Tailwind + Framer Motion SPA source (Library dashboard with minimal LRU Continue learning slider, simple creation/add-material modals, three-tab course workspace Learn/Practice/Materials with overflow dialogs and TopicMergeDialog, reader with visible topic tests/width/permalink/sticky actions, unified Practice builder/timer/results/flashcards, single-screen Settings with Appearance/AI/Speech/Storage/System, shared UI/motion primitives, hooks, bundled fonts, Vitest + Testing Library specs) built into `web/static/spa/` | browser fetch API, SSE |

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

- **SQLite** (`data/course.db`, migrations `001`–`029`): courses (with visual
  switch/timing/height plus library metadata `favorite`, `pinned`,
  `archived_at`, `folder`, `cover_color` from migration `023`), sources (with
  prompt-versioned extraction markers, artifact records, optional PDF page
  range, kind including audio/web article/text), jobs, segments
  (transcript/OCR/PDF text/text), merged topics, subtopics (internal
  coverage/refs, used by references and coverage), deep notes (summary,
  sections, examples, diagram; internal gaps for gap-fill only; `edited_at` for
  manual edits), citation-free questions (legacy `source_ref_json` stays null;
  `flagged`/`edited_at` curation columns), question stats (totals + latest-attempt
  `last_correct` as the mastery source of truth, plus retained legacy SM-2
  columns), quiz sessions (scope incl. legacy `due` mode, option permutations,
  `draft_answers_json`, submitted answers + `submitted_at`, migration `023`
  `results_json` immutable grading snapshot, `current_index`, and `flags_json`,
  plus migration `026` frozen `scope_kind`/`scope_label`/`question_bank_size` and
  server-side `timer_expires_at`, migration `027` `newly_mastered_topic_ids_json`
  persisted from the first submit so `GET .../results` can replay genuine mastery
  transitions, and migration `028` `question_snapshots_json` immutable question
  payloads captured at creation plus `last_interacted_at`; legacy rows keep NULL
  and fall back to the live bank/`[]`), `topic_merge_snapshots` (migration `029`
  pre-merge JSON snapshots for atomic undo), `topic_previous_versions`
  (migration `030` single last-version note+question snapshot per topic for
  Redo), explanations, retained legacy
  `study_activity` (daily review/correct counters, not written by normal quiz
  submit), `flashcard_stats` (per-card rating/repetition state), `highlights`,
  `chat_threads`/`chat_messages`, `bookmarks`, `source_playlists`, legacy
  playlist selections, playlist batches, gateway model catalog, `build_runs`
  (persisted build history + token usage/counts), `topic_views` (topic_id PK
  with `ON DELETE CASCADE`, first `viewed_at` + migration `026`
  `last_viewed_at`, records opened topics and reading recency without touching
  mastery), `topic_completions` (manual reading completion, no mastery change),
  `topic_personal_notes` (one private note per topic), `question_reports`
  (reason + flagged question), `custom_flashcards` (selection-created cards per
  course/topic), the FTS5 virtual table `search_index` kept in sync by triggers
  over courses/topics/notes/questions/searchable segments, and its rowid map
  `search_index_lookup` (`doc_rowid` PK, indexed `(entity_type, entity_id)`;
  migration `024`) so update/delete triggers target O(log n) rowids instead of
  scanning the whole FTS table per deleted row. Without that map, deleting a
  course/source with many segments was O(n²) and could take minutes while tiny
  courses still paid for every indexed segment in the database. Migrations
  remain additive and non-destructive: `022_topic_views.sql`,
  `023_learning_experience.sql`, `024_search_lookup.sql`,
  `025_topic_pending_work.sql` (topics still waiting for notes or quiz),
  `026_progress_history_timer.sql` (last-viewed timestamp, frozen session scope
  classification/bank size, timer deadline),
  `027_session_newly_mastered.sql` (persisted first-submit mastery transitions),
  `028_session_snapshots_interaction.sql` (`question_snapshots_json`,
  `last_interacted_at`), `029_topic_merge_snapshots.sql`
  (`topic_merge_snapshots`), and `030_topic_previous_versions.sql`
  (`topic_previous_versions`) add columns/tables/triggers only,
  and legacy tables/columns stay in place.
  Deleting a course explicitly deletes its course-scoped `quiz_sessions` (they
  carry the course id in `scope_json` rather than a FK) alongside cascading
  rows. Submitted and active sessions retain their immutable question/result
  snapshots when questions are edited/deleted or topics regenerate; deletion/
  regeneration never deletes sessions and reports `affected_sessions`. Course
  backup/import uses the study-content JSON dump (format
  `course-generator-dump/2`: course, sources+segments, topics, notes,
  questions/stats including `last_correct`/`last_seen_at`, sessions with frozen
  `results`, immutable `question_snapshots`/`question_snapshots_json`, exact
  `created_at`/`submitted_at`/`last_interacted_at`, persisted
  `newly_mastered_topic_ids`, `current_index`/`flags`, frozen scope
  classification/bank size and `timer_expires_at`, playlist batches,
  `bookmarks`, and a `learner` section with
  highlights, personal notes, completions, views including `last_viewed_at`,
  custom flashcards, flashcard ratings, edit/flag marks, saved playlists, and
  library settings; `/1` and files without `learner` remain importable). `build_runs`, Ask chats, `question_reports`, and uploaded files are
  not in the dump, and playlist batches are not restored. Additional exports render HTML, DOCX, Anki TSV/CSV, Obsidian ZIP,
  and Markdown.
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
    BUILD["Build threads (one per course;<br/>execution serialized; per-run builder + LLM)"] --> LLM["Gateway HTTP calls<br/>chunks/notes/quiz parallel (cap 50,<br/>ordered commits); notes+quiz overlap"]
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
- Playlist batches register one chunk at a time from a feeder thread. Ingestion
  never starts an AI build automatically: even when a batch completes, the
  learner must choose a model in the Materials Generate dialog (or press an
  explicit Generate action) before any LLM work begins.
  `BuildManager.start_build` requires a non-empty explicit model (validated
  against the persisted gateway catalog) and rejects blank or unlisted requests
  instead of falling back to the saved default.
- Merge, notes, and quiz are LLM-bound. Notes and quiz stages for one build run
  in parallel (2 worker threads); extraction chunks, note batches, and quiz
  batches/fallback calls use blocking HTTP calls on bounded worker pools
  (`MAX_PARALLEL_HTTP_CALLS=50` per stage) with indexed, order-preserving
  commits (notes/quiz batch sizes 4/10). If either sibling raises, a shared
  per-run cancel event stops the other at its next checkpoint and frees the
  stage promptly. Batched builds (`build_in_batches`) report batch-scaled
  progress with `Batch i/N:` messages.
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
- Practice sessions autosave in-progress answers plus navigator state
  (`current_index`, `flags`) through a serialized save queue: choices, flags,
  and navigation save immediately, typed short answers debounce 200 ms, and
  pending work flushes on unmount, Exit, pagehide, visibility hidden, and submit;
  save failures show "Draft not saved" + Retry without dropping local answers.
  Recent draft sessions are resumable and submitted results survive refresh.
  Sessions capture immutable question snapshots at creation (migration `028`),
  so display and grading stay stable after question edits/deletes; legacy rows
  without snapshots fall back to the live bank. Submission is atomic and
  idempotent: one transaction claims the first submit, grades against snapshots,
  updates mastery stats once, and stores answers/results/timestamps; concurrent
  or later submits return the stored snapshot without rewriting answers or
  double-counting stats. The first submit also persists genuine
  `newly_mastered_topic_ids` (migration `027`), which `GET .../results` replays
  (empty for legacy rows); resubmission responses never repeat them and manual
  reading completion never contributes. Editing/deleting a question or
  regenerating a topic preserves all sessions (drafts and submitted history) and
  returns `affected_sessions`; course reset likewise keeps submitted history.
  Submission records latest-attempt mastery stats only (`question_stats`); it
  never auto-schedules SM-2 reviews or `study_activity` (explicit legacy
  `/api/reviews/*` routes remain separate). Timed sessions store a server-computed
  absolute `timer_expires_at` at creation (from the optional `timer_seconds`
  body field) and return it from session fetch; the server enforces it: draft
  saves after expiry return `{ok: true, locked: true}` without changing stored
  state, and a late submit grades the persisted draft (ignoring late body
  answers). The SPA derives remaining time from the current clock on a 500 ms
  tick (background throttling cannot stretch the clock), locks inputs at expiry,
  auto-submits once, and preserves the expired state with a visible **Submit
  now** retry until submission succeeds. The SPA still writes a legacy
  `cg-session-timer:<sessionId>` seconds marker for timed sessions, but the
  server deadline is primary; the marker is only an absolute-deadline fallback
  for old sessions without one and is cleared on submit. Export/import is a
  study-content JSON backup that restores sources/segments, topics, notes,
  questions/stats (including `last_correct`/`last_seen_at`), sessions (including
  frozen result snapshots, immutable question snapshots remapped to new ids,
  exact `created_at`/`submitted_at`/`last_interacted_at`, frozen scope
  classification/bank size, timer deadline, persisted newly-mastered ids,
  `current_index`, and `flags`; legacy retry `question_ids` and
  `__unassigned__` scope are preserved/remapped), bookmarks, and the learner's
  own data (`learner_backup.py`, including first/last view timestamps) to a new
  course, with cleanup on malformed input/partial failure.
- Build freshness and prompt-version staleness are computed on course detail and
  shown in the Materials Generate dialog (freshness summary, manual-note count)
  with Build history/Coverage/Export/Backup in the course overflow dialogs.
  Learner progress keeps four independent measures: **Reading** (read topics /
  total, via `PUT .../topics/{id}/read` and legacy `/complete`, both toggling
  `topic_completions`), **Coverage** (unique attempted questions / total),
  **Accuracy** (cumulative correct attempts / total submitted attempts), and
  **Mastery** (currently mastered / total). Opening a topic records
  first/last-viewed timestamps (`reading` state) but never marks the course
  in-progress or touches mastery; a topic's legacy `status` is `complete` only
  when marked read and `started` only when questions were attempted. The course
  is `complete` when every topic is read and `started` when any topic is read or
  attempted. Per-topic `weak` requires at least one currently missed question
  and attempted accuracy below `COURSE_WEAK_TOPIC_THRESHOLD` (default 90); missed
  questions expose actual `wrong_count` (not total attempts). Session scoring is
  ordered by submission timestamp (falling back to creation time), so an older
  draft submitted later becomes latest; sessions created from migration `026`
  onward freeze their `scope_kind`/`scope_label`/`question_bank_size` at creation
  so later bank changes cannot reclassify history, and persisted single/multi-topic
  scopes keep their historical topic ids even after those topics are deleted or
  merged (scoring is guarded when no topic survives). Course totals include all
  bank questions, including unassigned ones. Quiz scores stay scope-aware
  (`full_quiz_*`, `mixed_sample_*`, per-topic `topic_quiz_*`; the deprecated
  `best_score` alias equals `full_quiz_best_score` and never crosses scopes).
  `last_studied_at` uses topic views/completions plus submitted/interaction
  stamps (`last_interacted_at`, never an abandoned session's creation alone);
  `last_studied_topic_id`/`last_studied_topic_title` identify the latest viewed/
  completed topic; `unassigned_questions` reports `{total, answered, missed}`;
  per-topic quiz stats include latest/best `correct`/`total`; meaningful
  unfinished drafts (answers, flags, navigation, or timer) stay resumable beyond
  the submitted history cap. `remaining_read_minutes` sums
  `max(1, ceil(words/200))` over unread topics with notes. Only genuine
  before/after full-mastery transitions return `newly_mastered_topic_ids` on
  session submit and persist them; manual reading completion and resubmissions
  never trigger celebration. Merging topics runs atomically with a pre-merge
  snapshot (migration `029`) and undo, supports content/personal-note modes,
  preserves/combines notes, personal notes, history, custom flashcards, and chat
  threads, and repoints custom flashcards to the target topic.
- Course builds run on background threads and continue while the user navigates
  other pages. Live build progress uses actual completed work units per stage
  (extract/merge/outline/notes/quiz, each reporting `done`/`total`, with batched
  builds reporting scaled units): overall percent is `work_done / work_total` once
  every planned stage has reported a positive total, stays monotonic within a run
  via a floor, is capped at 99% until a confirmed `complete` (only `complete`
  reports 100%), and shows `indeterminate` while any planned stage total is
  unknown (percent then stays at the floor instead of extrapolating). Failed and
  cancelled snapshots keep their last floor and mark active sibling stages
  failed/cancelled instead of running. ETA is computed only for the current stage
  from sampled throughput history (at least two observations with positive
  elapsed progress), uses samples that reset when a stage resumes after another
  stage ran, and is null otherwise. Snapshots include `work_done`/`work_total`,
  `current_stage`, `elapsed_seconds`, `eta_seconds`, message, steps, and the
  effective model; `failed_items`/`skipped_items` are real cumulative unique item
  counts tracked for failed lesson extraction, per-topic note failures, and
  skipped manually edited notes, and rendered only when positive in the stepper
  and dock. Cancel publishes the cancelling snapshot over SSE immediately.
  Batched builds report scaled progress; diagram repair uses a focused
  `DiagramSchema` call instead of regenerating whole notes.
  Source processing is presented separately from AI generation (a
  source-processing readiness strip and recovery cards, with failed source
  titles/errors and Retry failed, plus per-source Retry in Materials).
  There is one AI-generation indicator: the global BuildDock (running cards
  collapse to a floating pill and expand back; shows indeterminate state, local
  elapsed from `started_at`, current-stage ETA in short wording, model, cancel,
  failed/skipped counts, and completion/cancellation/failure with an animated
  completion tick and View details link on every screen). The
  Generate dialog shows only a minimal Working… + Cancel state while building
  (setup fields, visual options, notes summary, and detailed stepper are
  hidden), while
  CourseHeader renders no running status and shows a single reading progress
  bar + topic count, and CourseStatusStrip renders only
  source readiness/recovery (no duplicate running strip); Dashboard's legacy
  ActiveBuildsStrip is unmounted, and Dashboard reuses the same SSE build events
  for course signals and polls `/api/builds/active` only while disconnected.
  Builds
  support cooperative cancellation at stage/checkpoint boundaries
  (`POST /build/cancel` -> status cancelled; existing content kept, and
  the next build resumes from the topics that are still unfinished). Background build failures are captured with
  their error message instead of only logged. The HTTP build endpoint requires an
  explicit model (400 without one; no automatic fallback to the saved global
  default). The SPA starts a build immediately when the selected model is listed
  and sends that model explicitly (no confirmation step). If the selected model
  is missing, expired, or rejected as unavailable by the pre-build catalog
  refresh, a "Cannot find model" popup asks whether to try rebuilding with the
  default global model; choosing yes sends that default model explicitly, and if
  the default is also unavailable the error is shown with no further fallback.
  Before launching, the server refreshes the gateway catalog and validates the
  model, so one that expired between page load and click gets a clear 400 and
  nothing starts. If a model expires mid-build, the build fails cleanly with an
  actionable error (existing content kept; the next build resumes). Because the
  SPA no longer auto-refreshes the catalog on page/dialog open, an expired model
  stays visible in the picker until the next app startup or an explicit Refresh
  in Settings; the server still rejects it on the next start attempt.
  The catalog refreshes at app startup, when Settings are saved with a key
  (backend reconciliation), and when the learner clicks the explicit Refresh
  button in Settings; opening Settings or the course Generate dialog
  never triggers a gateway request and renders immediately from locally
  persisted `/api/settings`. A successful sync only reconciles the stored
  catalog (`gateway_models`) and never rewrites the saved default. When the
  saved default
  is absent from the catalog, Settings and the Generate dialog show "No model
  selected", `/api/settings` reports `configured: false`, and that stale default
  is never even offered by the model-missing fallback prompt; the user picks a
  listed model explicitly (and may save a new default in Settings). The Generate
  dialog keeps a Use default reset that applies the saved default only when it is
  still listed. The Generate dialog is intentionally simple: model, thinking,
  Generate (incremental extract/merge/fill missing or stale content), and
  Advanced options (Regenerate opens a confirmation dialog explaining the
  overwrite/preserve behavior — rewrite generated notes and unanswered questions
  for existing topics with the selected model/thinking, leaving sources, topics,
  and outline untouched, and keeping edited notes plus answered, edited, or
  flagged questions — plus Save as default and Use default). There is no regenerate-from-scratch option in the
  UI; Regenerate never re-extracts. While a build writes
  notes, the course page refreshes notes on a throttled ~2 s loop (notes errors
  surface with Retry instead of pretending notes are empty).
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
  restarted during build."). The course Build history dialog shows persisted runs;
  backend token tracking (`GET /api/telemetry/usage`) is retained for diagnostics
  and build history, while the user-facing Usage section was removed from
  Settings. Build history persistence failures log and never block a build.
- Scanned / image-only PDFs degrade safely: when the per-course Extract slide
  text (`visual_enabled`) switch is enabled, pages with fewer than 20 native
  characters are rendered and OCR'd under the shared ML lock (a per-page
  OCR/render failure degrades to no text); when disabled or OCR yields nothing,
  the job parks `dead` with a clear scanned-PDF message and the status strip
  offers an enable-slide-text-and-retry action.
- Manual curation survives incremental rebuilds: edited notes (`edited_at`) are
  skipped before note-generation LLM calls via `NotesRepository.manual_topic_ids`
  (the skipped count is logged at INFO and reported as skipped items; no wasted
  model calls) and by generated note upserts unless explicitly overwritten, and
  edited/flagged/answered questions are preserved when touched topics regenerate.
  Merging topics is atomic with a read-only preview, content/personal-note
  modes, a pre-merge snapshot, and undo; it preserves/combines notes, personal
  notes, history, custom flashcards, and chat threads. Single-topic regeneration
  preview requires a non-blank learner rewrite instruction describing how the
  note should read (e.g. more examples) and is non-mutating; accepting persists
  the proposal and snapshots the previous
  topic note+questions as the single stored previous version, which Redo swaps
  back with the current version. Quiz history is
  immutable: question edit/delete and note+question replacement preserve all
  sessions (drafts and submitted history) from immutable snapshots and report
  `affected_sessions`. Reporting a question records a `question_reports` row and
  flags the question. Course deletion explicitly removes course-scoped quiz
  sessions.
- Global search sanitizes arbitrary input into quoted FTS5 tokens before MATCH so
  punctuation/operators never raise SQLite errors; `SearchRepository.rebuild()`
  can restore the trigger-maintained index. SQLite bookmarks are idempotent and
  legacy localStorage bookmarks are merged once into SQLite; JSON backup format
  `/2` includes bookmarks while `/1` still imports.
- Playlist sync checks each saved playlist independently: one failing URL reports
  an inline error without hiding results from the others, and only videos not
  already sources are returned. Adding a YouTube URL whose normalized URL or video
  id is already a course source (watch/youtu.be/shorts forms) is rejected with a
  400, and playlist selection rejects any already-registered video id. PDF inspect
  and upload validate files/size and clean temporary files; web-article ingestion
  rejects local/private addresses before any request and on every redirect hop.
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
  notes/questions, coverage summary is cheap pure assembly over stored
  subtopics/sources with per-topic detail computed on demand, duplicate-topic
  detection runs only on the on-demand endpoint, search is local FTS5, and
  exports are pure renderers. Grounded Ask retrieves
  up to 6 local segments (FTS5 + LIKE fallback) and makes one LLM call only when
  segments are found. Single-topic regenerate preview (requiring a non-blank
  rewrite instruction) makes one notes call and one quiz call and writes nothing
  until accepted; Redo swaps only the stored previous topic version.
- Per-task model overrides via `COURSE_MODEL_<TASK>`/`LLMSettings.task_models`;
  per-build model/thinking overrides apply to one build only.
- Peak memory is dominated by the local ASR/OCR process work, not data: one ML
  lock serializes ASR/OCR and media is streamed from disk; the SSE broker bounds
  each subscriber queue (100 events, drop-oldest); uploads stream to disk in
  1 MiB chunks under `max_upload_bytes`; web-article bodies cap at 2 MB / 200k
  extracted chars.

## 11. Security and privacy

- OpenCode Zen API keys (the only supported AI provider currently) come from the
  Settings page (stored in gitignored `data/llm_settings.json`) or the
  environment (`OPENCODE_API_KEY`, plus the `OPENCODE_GO_API_KEY`/`OC_API_KEY`
  fallbacks); keys are never committed or logged.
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
- Storage inspection/cleanup (`GET /api/storage`, `POST /api/storage/open`,
  `POST /api/storage/cleanup`) resolves absolute paths inside the configured
  data directory, validates open targets (`data`/`logs`/`models`/`course`), and
  confines cleanup to regenerable files (logs, media, generated artifacts) under
  the data/logs roots without following symlinks or touching the SQLite database
  and sidecars, stored LLM settings, ASR models, or database-backed learner data;
  shared upload blobs referenced by another course are preserved.
- Grounded Ask supplies only retrieved course segments to the model and verifies
  every returned citation against those exact segments, dropping hallucinated or
  unsupplied ids; no-segment questions skip the LLM and return an honest
  ungrounded answer. Highlights, personal notes, chat threads, bookmarks, library
  metadata, question reports, and custom flashcards live in local SQLite.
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
| 5 | OpenCode Zen over HTTP (only supported provider today) | One OpenCode Zen API key works without bundling provider SDKs or managing a process; direct provider keys are not supported | Embedding provider SDKs, direct OpenAI/Anthropic/OpenRouter integrations |
| 6 | Mermaid diagrams rendered inline in the SPA (lazy-loaded, strict security, themed, zoom lightbox) and kept in Markdown exports | Notes illustrate flows without leaving the reader or trusting raw HTML; strict mode and SVG sanitization block script injection | PlantUML, Graphviz, raw Mermaid text with external links |
| 7 | Quiz `origin` tagging without citations; varied prompt types/difficulty | Preserves source-vs-extension labeling without noisy source chips; prompt asks mostly MCQ plus true/false/short and difficulty 1-3 | Mixing origins; mandatory citations on every question |
| 8 | PDF via PyMuPDF, whole-book LLM topic extraction; TOC/page-range picker; scanned near-empty pages OCR when Extract slide text (`visual_enabled`) is enabled | Same AI-decided boundaries as video; optional chapter ranges; scanned books work when the learner opts into OCR instead of failing forever | OCR every page by default, TOC-only boundaries, permanent scan failure |
| 9 | Topic merge = embeddings + LLM judge; gaps from subtopic coverage | Cheap candidate matching, precise "what is missing" | Fuzzy title matching, manual merge |
| 10 | Playlist selection is explicit (ask), never all by default | Avoids downloading unwanted videos; saved playlist URLs can be re-checked later for new additions | Ingest everything |
| 11 | Many-to-many source-topic ↔ course-topic links (internal provenance) | A book chapter can span several video topics | Strict one-to-one (forces splits) |
| 12 | Key/model entered in the web UI, stored under gitignored `data/` | No Windows env setup; model can change without a restart | Environment-variable-only key |
| 13 | SPA-only frontend; deletions, persisted session answers, curation, exports | One UI to maintain (no Jinja drift); mistakes removable; refresh-safe results | Server-rendered pages, browser-only result state |
| 14 | One batch, one send; no source-topic layer | The batch's lessons go out as numbered whole contents; the model returns batch topics with per-subtopic lesson numbers; app grounds provenance by text search | Per-lesson extraction calls, numbered-chunk extraction with model-returned ranges |
| 15 | Curriculum-grade topics with 2-3 major subtopics per lesson; merged topics keep every distinct subtopic | Each lesson contributes its big ideas while non-clashing subtopics from other lessons merge in rather than being truncated by a global cap | One topic per lesson, claim-per-subtopic, global 3-subtopic cap, mechanical chunk windows |
| 16 | Optional keyless web reference for naming; deep notes require sections + worked examples | Models miss newer/niche terminology and used to echo thin subtitle points; reference lookups only guide naming while notes must explain in depth with examples | Hardcoded model knowledge only, thin bullet-list notes, paid search API dependency |
| 17 | A new prompt version refreshes notes but never deletes topics | Learner data (personal notes, highlights, completions, quiz history) hangs off topics and must survive app updates | Full re-extraction that wiped the course |
| 18 | Local Parakeet TDT 0.6B v2 via sherpa-onnx (single FP32 export) | No API quota, accurate English, explicit one-time download with byte-progress/ETA | faster-whisper variants, cloud ASR quota |
| 19 | Tesseract OCR over fixed-interval frames and scanned PDF pages | Simple, dependency-light, bounded work under one ML lock; scanned books recover when per-course visual is enabled; no VLM budget yet | PySceneDetect + VLM frame captions, mandatory all-page OCR |
| 20 | Four independent measures: Reading (topics marked read / total), Coverage (unique attempted / total), Accuracy (cumulative correct attempts / total submitted attempts), Mastery (currently mastered / total); opening a topic records first/last viewed and reading state without starting the course; manual Mark as read never grants mastery; course complete when all topics are read; weak topic requires a currently missed question and attempt accuracy below `COURSE_WEAK_TOPIC_THRESHOLD` (default 90); `last_studied_topic_id`/`title` and `unassigned_questions` exposed | Separate reading from testing, make accuracy reflect all attempts honestly, keep unfinished reading visible in the library, and avoid misleading completion badges | Single blended completion status, marking viewed as started, accuracy divided by all questions, 90% completion threshold |
| 21 | Self-paced practice unified in one Practice tab: All/Mistakes/Unseen/Weak topics pools, 10/20/30/50/All/Custom blank-safe counts, two-column desktop builder, collapsed searchable topic checkboxes incl. Unassigned pseudo-topic with Select all vs Select shown, Shuffle questions/answers (default true), Instant feedback and Timed test info tooltips, full-width Start quiz · N showing effective count, active draft resume first, separate unfinished attempts, submitted recent attempts, collapsed progress/missed questions, embedded flashcards, navigator/flags, immutable question snapshots, atomic idempotent submit, server timer lock/late-submit draft grading, and immutable results snapshots; no Due mode, confidence tags, or SM-2 prompts | Keeps practice one obvious flow, prevents question-bank marathons, focuses weak/missed material, preserves sessions across bank edits, and makes timed sessions honest across refresh/background throttling | Quick 10/Standard 20 branding, Exam vs Instant segmented control, forced SM-2/confidence prompts, mutable regraded history |
| 22 | Generation freshness and build diagnostics live in the Materials Generate/overflow dialogs and Settings; learners see Reading and compact Practice details, not build/pipeline noise | Keeps the study UI calm while preserving prompt version, stale counts, manual-note count, and rebuild diagnostics | Showing build/pipeline state throughout the study UI |
| 23 | Study-content JSON backup (v2 includes bookmarks plus session results snapshots, immutable question snapshots, exact created/submitted/interacted timestamps, current_index/flags/frozen scope/timer/newly-mastered ids; `/1` compatible and legacy retry `question_ids`/`__unassigned__` preserved) plus multi-format exports: Markdown notes/quiz, printable HTML, minimal OOXML Word `.docx`, Anki TSV/CSV, Obsidian vault ZIP | Preserves study content and practice history across machines while offering offline study tools and print/PDF output without server dependencies; operational/telemetry tables and chat/report rows stay out of backups | Markdown-only exports, no backup, heavy PDF/docx libraries |
| 24 | Source management at the top of Materials: Add material opens the shared creation picker modal; paginated 25-row source list with search/status filters, checkboxes for bulk delete, row overflow menus, Retry only on failed sources, hidden progress once all ready, and source type icons; playlist sync collapsed; creation dialog keeps materials list hidden until populated and advanced OCR under Advanced options | Keeps adding material immediately reachable without scrolling long lists, preserves provenance/selective ingestion, and removes queue terminology from the main flow | Add-material forms below an 80-row list, two simultaneous search fields, raw 80-row list, citations inline in notes |
| 25 | Background builds with work-unit live progress snapshots (`done`/`total` per stage; overall percent = `work_done/work_total` once all planned stage totals are known, monotonic floor, capped at 99 until `complete`, 100 only complete, `indeterminate` while any stage total is unknown; current-stage sampled ETA reset when a stage resumes; tracked unique failed/skipped items; cancel snapshot pushed over SSE; terminal failed/cancelled sibling stages) + one global BuildDock and the Generate dialog's detailed BuildCard as the single AI-generation indicator; shared SSE with disconnected-only fallback polling; model-not-found popup retry; pre-build catalog refresh + mid-build expiry recovery; cooperative cancel; failures surfaced | Users can keep studying while notes+quiz generate, see real progress and tracked failures/skips, know which model ran, survive model expiry, cancel promptly, and never see duplicate or mismatched build indicators across screens | Fixed stage-weight percentages, extrapolated ETA, placeholder zero counts, duplicate header/strip/dock indicators, blocking build screen, indefinite spinner, server-only errors |
| 26 | Refresh gateway model catalog at app startup, via explicit Settings Refresh, and when Settings are saved with a key (backend reconciliation); opening Settings or the Materials Generate dialog reads locally persisted settings without network; saved default is never rewritten; absent saved model shows "No model selected" and `configured: false`, and stale unlisted defaults are never offered as a fallback; default global model fallback only via explicit popup confirmation when the default is still listed; build API rejects missing/unlisted model | Removed/renamed models never silently substitute or linger as active; user chooses whether to try the default and sees an error if it is also unavailable, while page loads never wait on the gateway | Static startup-only catalog, refreshing on every page open, stale saved id shown as active model, automatic fallback/rewrite, automatic network refresh on dialog open |
| 27 | Compact Generate dialog: Model, Thinking, Generate (incremental), Extract slide text checkbox with advanced timing/quality, Advanced options (Regenerate, Save as default, Use default) with exact overwrite/preserve wording; Regenerate opens a confirmation dialog explaining what is overwritten/preserved; no regenerate-from-scratch option | Changing the model on an already-built course regenerates only notes and quiz without expensive re-extraction or destructive reset, while the dialog stays minimal and destructive regeneration is confirmed | From-scratch rebuild button, full re-extraction on every model change, extra confirmation/options in the main row |
| 28 | Source files open locally in a new browser tab (`sources/{sid}/file`, Range-capable) from Material/references/player (with `#t=`/`#page=` fragments); deletion keeps notes/quiz and drops dead refs; course titles title-cased | Users can verify/play the actual downloaded source offline, remove mistaken sources without losing generated study content, and see consistently capitalized course names | YouTube-only redirects, raw deleted source ids in references, destructive source deletion, lowercase stored titles |
| 29 | Per-run builder + LLM adapters and thread-local progress/cancel context; sibling stage cancellation; idempotent session submission; default tests isolated from host env keys and live sockets; saves clear explanation cache only on key/model change | Builds cannot leak overrides into live requests or double-count mastery on retries; failed sibling stages stop promptly; settings saves preserve caches when identity is unchanged; default test suite runs offline in seconds | Shared override dicts and mutable builder callbacks, double-counted stats, network-dependent default tests, blanket explanation cache wipes |
| 30 | Bundled offline fonts (Inter, JetBrains Mono, Newsreader) + KaTeX CSS; NoteProse via react-markdown + remark-gfm + remark-math + rehype-katex + curated highlight.js; no raw HTML; reader prefs in `cg-reader-prefs` | Typography and math work offline with no CDN; safe links; readable GFM notes; learner-controlled size/font/measure | CDN fonts, hand-rolled regex markdown, raw HTML rendering |
| 31 | Three-tab course workspace (Learn / Practice / Materials) with legacy `?tab=` aliases mapping into surviving tabs, course overflow menu (Edit course, Generation settings, Edit content, Coverage, Build history, Export, Backup, Archive, Refresh), simplified Learn reader with section-anchored restore and Mark as read, contextual dialogs in `CourseDialogs.tsx`, `AddMaterialModal`, and decomposed `components/course/` hooks | New courses start with an obvious add-and-build path; readers get distraction-free prose and one clear reading action; generation/coverage/history no longer crowd permanent tabs; CoursePage stays orchestration-only | Five permanent tabs, header action clutter, monolithic CoursePage |
| 32 | Single-screen Settings with Appearance (Theme System/Light/Dark/Dark Glass, reading size/typeface/width, reduce motion), AI configuration (single form with key status/Change, searchable ModelCombobox + manual Refresh preserving pending unsaved edits, Thinking, Save disabled until dirty), Speech recognition, Storage (real runtime paths with copy/open, size breakdown, per-course usage, Manage storage cleanup confirmations), and System (Dependencies with missing tools prominent and healthy list behind `All installed`, Diagnostics details); Usage UI removed while backend token tracking remains for diagnostics/build history; accurate OpenCode Zen external-processing note; InfoHint click/tap/focus pin behavior; ASR byte-progress/ETA; BuildStepper; lucide icons + non-shifting toasts; Library with compact header, minimal LRU Continue learning slider, primary tabs All courses/In progress/Completed/Archived plus attention-only Processing/Failed, always-visible search, folder chips, Grid/List, distinct muted flat identity; no global footer | Settings workflows are calm and legible; model choices show capabilities; storage is inspectable and safely manageable; downloads/builds show real progress; the library stays above the fold with honest Reading progress only | Tabbed settings rabbit hole, raw selects, duplicate saved-model rows, always-expanded healthy dependency lists, eager usage loads, banner-in-flow toasts, decorative covers, misleading local-only footer |
| 33 | Web layer split into `app.py` composition + `deps`/`serializers`/`builds`/`progress`/`media`/`events` + per-concern routers; repositories split under `storage/repos/` re-exported by facade; extraction moved to `courses/extraction.py` | Each module has one reason to change; tests keep existing `app.state` contracts; behavior unchanged | Monolithic `app.py`/`repositories.py`/`build.py` |
| 34 | SSE `GET /api/events` via in-memory bounded `EventBroker` (builds/jobs/playlist); `useEventStream` shares one EventSource per browser tab with client-side course filtering, automatic reconnect; BuildDock/CoursePage/Dashboard fall back to polling only while disconnected and pause when hidden | Live updates without continuous idle polling, blocking build threads, or per-component connection exhaustion; Dashboard build state agrees with the dock | Fixed polling everywhere, unbounded event queues, persisted event log, one EventSource per hook |
| 35 | Persisted `build_runs` history + `GET /api/courses/{id}/builds` + `GET /api/telemetry/usage` (backend-only; no Usage UI) + stale running cleanup on startup + BuildHistoryPanel | Build history and token telemetry survive restart; crashed runs do not look active; diagnostics/build history retain token data without cluttering Settings | In-memory-only progress snapshots, no token visibility, user-facing Usage tab |
| 36 | SQLite FTS5 `search_index` virtual table kept in sync by triggers through the indexed `search_index_lookup` rowid map (migration `024`) + sanitized quoted tokens + grouped `GET /api/search` + Ctrl+K CommandPalette | Cross-course ranked search over notes/questions/transcripts without FTS syntax errors or extra services | LIKE-only search per page, external search engine |
| 37 | Self-paced learning model: quiz submission updates latest-attempt mastery only (`question_stats.last_correct`/`times_seen`/`correct`/`wrong`) and never auto-schedules SM-2 or `study_activity`; legacy SM-2 scheduler/columns, `study_activity`, and explicit `/api/reviews/*` routes stay internal for compatibility with fixed due semantics (`next_review_at IS NOT NULL AND <= now`, so unseen questions are never due); deterministic flashcards derive from notes/questions with self-assessment ratings | Keeps mastery driven by real latest-attempt answers, removes fake daily due/streak pressure while preserving existing databases and legacy routes; flashcards reuse existing content with no extra LLM cost | Destructive schema drops/rewrites, daily due queue and streak, forced rating prompts, LLM-generated cards, fixed intervals |
| 38 | Highlights + personal notes (`highlights`), grounded Ask with FTS5+LIKE retrieval over real segments, citation verification dropping hallucinated ids, persisted `chat_threads`/`chat_messages`, `AskCourseSchema` + `ask_course_messages` | Answers stay grounded in the learner's actual sources and history persists locally; no uncited hallucinations shown as sources | Uncapped LLM chat, trusting model-cited ids, client-only annotations |
| 39 | Coverage matrix endpoint/panel surfacing extension/gap-fill generators; curation routes/panel for topic edit/reorder/merge/delete, manual notes, question edit/flag/delete; single-topic preview-then-accept regeneration; edited notes and flagged/edited/answered questions preserved across rebuilds; topic merge preserves learner history | Learners can fix AI output without it being wiped by the next incremental build, and coverage gaps become actionable study tools | API-only gap-fill, destructive rebuilds, blind single-topic regeneration |
| 40 | Scanned PDF OCR fallback gated by per-course `visual_enabled`, rendering `<20`-char pages to PNG and OCR'ing under the shared ML lock, storing `SegmentKind.OCR` with page locators | Recovers image-only books without forcing OCR cost on text books; remains optional and serialized with ASR/video OCR | Always-OCR PDFs, no OCR support, separate OCR process pool |
| 41 | Source kinds `audio`, `text_file`, `web_article` with dedicated processors/upload routes; web articles validated via static URL checks plus resolver-backed SSRF guard and dependency-free HTML extraction; TEXT segments join PDFs as page-based document evidence in extraction/notes/grounding | One pipeline covers local audio, Markdown/text notes, and public articles end-to-end; SSRF prevents local/private network access | Separate ingestion apps, trusting arbitrary URLs, headless browser dependency |
| 42 | PDF inspect endpoint (page count + TOC outline, no storage) + `PdfTocPicker` multi-chapter upload + dockable `SourcePlayer` (video/audio seek, PDF iframe `#page=`, YouTube no-cookie embed, article/text fallback) + Range/206 file serving | Learners pick exact chapters before uploading and verify citations in-app without leaving the reader; local media seeking needs Range support | TOC-only ingestion, external-only PDF viewing, no in-app player |
| 43 | Saved `source_playlists` per course with `playlist_sync` checks reporting only unregistered videos per playlist (per-playlist error isolation) | Playlists can be monitored for newly added lessons without re-downloading or losing selection context | One-time playlist import only, re-enumerating whole course |
| 44 | Pure renderers for HTML, minimal OOXML DOCX, Anki TSV/CSV, Obsidian ZIP and Markdown; dump format `/2` adds bookmarks and learner data while `/1` remains importable | Exports need no heavy dependencies and backups keep the learner's data; old backups continue to restore | Single Markdown-only export, opaque binary backup format |
| 45 | Scope-aware progress/stats: sessions carry frozen `scope_kind`/`scope_label`/`question_bank_size` from migration 026 (legacy rows classify live from `scope_json`); rules retry / missed / unseen / legacy due / single_topic / multi_topic / full_course / mixed_sample; persisted single/multi-topic scopes keep historical topic ids through topic delete/merge (scoring skips missing buckets safely); `full_quiz_*` counts full-bank all-topic sessions only, `mixed_sample_*` stays separate, per-topic `topic_quiz_*` comes from single-topic sessions only with latest/best `correct`/`total`, deprecated `best_score` aliases `full_quiz_best_score`; explicit topic scopes are preserved (all-topic normalization only when no unassigned questions exist; `__unassigned__` pseudo-topic selects unassigned questions); submitted rows ordered by submission timestamp so latest is truly latest; course coverage/accuracy totals cover every bank question including unassigned ones; accuracy is cumulative correct attempts / total submitted attempts | Historical scope never drifts when the bank or topics change and a 3-question topic quiz or 2-question retry can never masquerade as the course best; older drafts submitted later report as latest; totals stay consistent with mastery counts; unassigned questions stay selectable without leaking into topic scopes | Cross-scope max score, live classification of old rows, mixing quick quizzes with full-course scores, per-topic-only totals dropping unassigned questions, normalizing explicit scopes away |
| 46 | Self-paced flashcards + scoped entry: reader and course links pass `?topic=<id>`; default All cards with Needs review (`last_rating` 0/1) and Unseen (`last_rating` null, repetitions fallback) filters, personal Again/Hard/Good/Easy self-assessment, spring 3D flip and directional card transitions; API adds `last_rating`/`times_reviewed` while retaining legacy `due`/`due_count` flags ignored by the UI | Flashcards become a calm on-demand study tool scoped to the active topic instead of a synthetic due queue | Due-only default, LLM-generated cards, removing legacy payload fields |
| 47 | Shared Framer Motion motion system (`<MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>`, `components/motion.tsx` primitives with reduced-motion guards, static `PageTransition` with no whole-page navigation animation, `AnimatedModal` portal with focus capture/restore + Tab trap + panelTransition zero-duration under reduced motion, `layoutId` nav/tab pills, `CountUp`, collapsible BuildDock pill, pause-aware toast countdown) plus purposeful CSS motion (button press, menus, progress fill, details, check pop, course-card hover) and OS + in-app reduced-motion (`cg-reduce-motion`/`html[data-reduce-motion]`); cool slate light palette and warm charcoal/amber dark palette (`#121212`/`#1c1c1c`/`#252525`/`#2b2b2b`/`#363636` surfaces, `#f4f2ee`/`#b8b5af`/`#969696` inks, `#f4ba65` accent with `#121212` button text, `#67d6a0`/`#f08080`/`#92b7f5`/`#b6a0f5` semantics), distinct course identity palettes/cover presets, reader width `cg-reader-width`/`html[data-reader-width]`, theme mode `cg-theme-mode` System/Light/Dark/Dark Glass applied at startup, `.btn-danger`/`.btn-danger-ghost`/`.touch-target`/`.focus-ring`/`.tooltip`, neutral skeleton shimmer, coarse-pointer 40px targets, header HelpButton (hidden below sm) + `?` ShortcutHelp, compact 320px header/tab wrapping, reader-focus-mode hides app header + CourseHeader, and search trigger dispatching `cg:open-command` | Cohesive calm study feel without decorative gradients/patterns, conflicting warm/cool styles, or mismatched course colors across library/course; reduced motion, keyboard, and touch users get clear affordances; 320px viewports do not overflow | Per-component ad-hoc animations, non-portaled modals without focus trap, ignoring reduced motion, patterned gradient covers, low-contrast palette, whole-page route animations |
| 48 | Frontend behavior tests with Vitest + React Testing Library + jsdom (`npm test`, covering dashboard/creation/course workspace/reader/features/quiz/session/results/pages/helpers) alongside offline `pytest`, `ruff check`/`format --check`, `mypy src`, and `npm run build` (tsc + Vite) | Guards self-paced/library/reader/quiz-history invariants without a backend or network and keeps the SPA type-checked and typed | Zero frontend tests, browser-only manual QA, server-backed tests in the default frontend suite |
| 49 | Learner progress + personal layer: migrations `022_topic_views.sql`, `023_learning_experience.sql`, `026_progress_history_timer.sql` (`last_viewed_at`), `027_session_newly_mastered.sql`, and `028_session_snapshots_interaction.sql` (`question_snapshots_json`, `last_interacted_at`); `POST .../topics/{id}/view` upserts first viewed + updates last viewed, `PUT .../topics/{id}/read` and legacy `/complete` toggle manual reading completion, `GET/PUT .../topics/{id}/personal-note` stores up to 100k chars; topic progress exposes `reading_status` (not_started/reading/read), `coverage_pct`, `accuracy` (cumulative attempts), `wrong_count`, `weak`, `completed_at`, `first_viewed_at`, `last_viewed_at`, `last_practiced_at`, plus `topic_quiz_latest/best_correct/total`; `last_studied_at` uses topic views/completions plus submitted/interaction stamps, `last_studied_topic_id`/`title` identify the latest topic, `unassigned_questions` reports `{total, answered, missed}`, and `remaining_read_minutes` covers unread notes; topic merge is atomic/snapshot-backed with content/personal-note modes and undo; GET results replays persisted first-submit mastery transitions | Reading completion stays distinct from quiz mastery, revisiting a topic refreshes last-studied honestly, missed questions show actual wrong-answer counts, merging topics keeps learner history safely, and private notes stay separate from generated notes | Marking viewed as started/mastery, first-view-only timestamps, accuracy divided by all questions, showing attempt counts as misses, losing history on merge, destructive merges |
| 50 | Library organization: additive `courses.favorite`/`pinned`/`archived_at`/`folder`/`cover_color` plus `PATCH /api/courses/{id}` (title case-normalized, folder trimmed/cleared, cover color validated `^[a-z0-9_-]{1,24}$`, archive timestamp); compact Library with primary tabs All courses/In progress/Completed/Archived, attention-only Processing/Failed, always-visible search, folder chips, sort, Grid/List persisted in `cg-library-view`, distinct muted flat identity palettes/cover presets, minimal LRU Continue learning liquid-glass slider (Resume reading/Resume quiz, tinted by active slide cover color), cards showing Ready to start/last studied/unfinished quiz/reading progress without duplicate percentages on dark transparent liquid-glass surfaces in Dark Glass mode with a very light water-like pointer-driven color flow tinted by selected `cover_color`, processing/failed signals, and explicit course-scoped quiz-session cleanup on delete | Learners can organize a growing library with less chrome; archived courses stay out of active tabs/Continue while remaining restorable; consistent identity colors across surfaces; resumable reading and multiple unfinished quizzes are one click away | Flat unorganized grid, always-visible empty tabs/duplicate search fields, decorative covers, leaving orphan quiz history, single ambiguous Continue row |
| 51 | Simple CreateCourseModal + `creation/draft.ts` + `MaterialComposer`: course name + one material picker (URL auto-detection, file drop detection, title suggestions, duplicate validation, local previews, page ranges, captions, explicit paste-text textarea uploaded as Markdown), visible Extract slide text checkbox above collapsed Advanced options (OCR timing/height inside), Add another material button, material list only after adding, Create submit includes pending composer input, sequential adds with per-item progress/error summary, YouTube playlist handoff; shared `AddMaterialModal` reuses the same picker from Materials (clears pending input after staging so retries never duplicate it; blocks close/Escape/backdrop while busy; keeps failed items only); SelectPage shows total/selected durations | New courses need only a name, URL and Create for the typical flow; mixed sources and pasted text still work with previews and validation, and adding material to an existing course works from the top of Materials | Multi-step queue with Add to queue/Add another/Create, visible empty queue/tables, advanced options always expanded, one-source-at-a-time forms |
| 52 | Simplified reader: compact Bookmark/Ask/text appearance/More toolbar, lesson heading with visible Test yourself/Flashcards actions, previous topic quiz result (Retry test/Practice again), Generate questions for zero-question topics, permalink heading anchors, Normal/Wide reading width, lesson prose and "N min read" near the top, More menu (Esc/outside close) for in-note search/focus mode/personal notes/highlights/single lazy `Sources & references` disclosure/generate more questions, right-rail scroll-spy TOC only (no duplicate inline NoteBody TOC), collapsed secondary panels, bottom Previous + Mark as read + Test yourself + Next, sticky long-lesson liquid-glass quick-action bar (Dark Glass mode only; 50% more transparent than cards, very light water-like pointer color flow using selected cover tint) hidden when footer is visible, optimistic animated mark-read with rollback, anchored reading position (`sectionId` + section offset including examples/key-takeaways, above-first-section/ratio fallback in `cg-scroll:<courseId>`), cleanup flushes the captured topic snapshot and restore waits for notes, selection toolbar (`SelectionPopover`: 5-color highlight + note, Explain/Simplify, Ask, custom flashcard, Copy), code collapse past 12 lines, scrollable tables with Expand modal, Mermaid zoom/fullscreen/reset/SVG, SourcePlayer side/bottom dock, collapsible topic groups above 12, focus mode exiting on tab change | Learners reach lesson content immediately, start topic quizzes without hunting menus, position survives content/font changes, secondary tools stay available without competing with reading, and returning to Learn refreshes recency | Three dense columns, always-visible toolbars/evidence, inline duplicate TOC, unbounded code/tables, hidden topic tests |
| 53 | Trustworthy practice history/navigation: migrations `023` results snapshots + navigator/flags, `026` frozen session scope/bank size + server `timer_expires_at`, `027` persisted first-submit `newly_mastered_topic_ids`, `028` immutable question snapshots + `last_interacted_at`; first submit is atomic/idempotent (concurrent submits count stats once), freezes snapshot/mastery stats/persisted ids, later submits return empty ids and GET results replays stored ids (legacy rows []); server locks drafts after timer expiry (`{ok, locked}`) and late submits grade the persisted draft; edit/delete/regenerate preserve all sessions and report `affected_sessions`; SessionPage uses serialized `DraftSaveQueue`, one position indicator + separate answered count/progress bar, collapsible mobile/navigator sidebar, controlled clear/report overflow, submit summary, absolute-deadline timer with legacy marker fallback and input lock after expiry; ResultsPage shows animated CountUp score, Correct/Incorrect/Skipped, incorrect/skipped-first review, explanations on demand, omits `why_wrong` for correct and shows ShortAnswerDiff only for wrong short answers, hides review toggle when all correct, Retry incorrect & skipped, collapsed topic performance, restrained inline new-mastery notice shown once per session (backfilled from GET when cache lacks it, no confetti), and `/mistakes` exposes actual `wrong_count` | Practice history never silently changes, retries aren't regraded against current questions, timer cannot be paused by background throttling, concurrent submits cannot double-count stats, results focus on what to review, and manually completed reading never claims mastery | Regrading history against current questions, client-decremented timer, confetti/manual-completion celebrations, times_seen shown as missed count, `why_wrong` offered for correct answers, deleting active drafts |
| 54 | Materials & generation UX: three-tab workspace (`courseTabs.ts`; legacy `?tab=sources`/`settings`/`generate`/`more` -> materials), Materials top actions Add material + Generate, paginated/filterable source list (page clamp, one controlled row menu with Esc/outside close, sources heading, quiet ready check icons) with bulk delete and row menus, collapsed Playlist sync, compact duplicate notice opening TopicMergeDialog (review/preview/content+personal-note modes/confirm/undo), Generate dialog with compact BuildCard/VisualCard, Regenerate confirmation modal, live notes refresh throttled ~2s with error/Retry, source-processing vs AI-generation separation, failed source titles/errors with targeted retry, duplicate YouTube rejection | Users can add material immediately, manage long source lists without huge scroll, tell source processing from AI generation, recover only failed sources, confirm destructive regeneration, review/undo safe merges, and avoid duplicate YouTube sources | Five-tab workspace, add-material forms below sources, raw 80-row lists, multiple open row menus, opaque build spinner, one-click irreversible merges |
| 55 | Selection-created custom flashcards: `custom_flashcards` rows added from note selections (`POST /api/courses/{id}/flashcards/custom` returns `{card}`) appended to the deterministic deck as `custom:<id>` with `source: "custom"` and topic title fallback `"General"`; they rate through the same `flashcard_stats` path and appear in the embedded Practice Flashcards area | Learners can capture a card while reading and review it in the same self-paced loop and topic filters | Separate custom-deck UI, LLM-generated cards, separate review state table |
| 56 | Eager-loading/payload trim: CoursePage no longer fetches the full quiz payload for topic counts (counts come from course/progress topics); notes load lazily for the Learn view with error/retry; Progress/Recent attempts/Missed questions load on demand or stay collapsed; coverage renders only selected-topic rows and optional 8-column source window inside contained horizontal scroll | Large courses stay responsive and entering management/practice views no longer pays for unused notes, question-bank payloads, or a 100k-element matrix | Budgeted matrix eager render, loading every payload on page open |
| 57 | Duplicate-topic detection v2: pure `courses/duplicates.py::find_duplicate_topics` uses Unicode-aware case-folded tokens preserving `C`/`C++`/`C#`, compares titles plus actual lesson/note content, reports title/content similarity reasons, groups 3+ connected topics into one cluster with conservative minimum-edge group scores, and is served on demand by `GET /api/courses/{id}/duplicate-topics` (removed from polled course detail); Materials shows a compact notice opening TopicMergeDialog with preview, content/personal-note modes, confirm, and undo | Repeated topic clusters can be inspected and fixed without guessing or destructive regeneration, unrelated topics sharing generic vocabulary are not flagged, and course-detail polling stays lightweight | Relying on merge prompt alone, pairwise-only noise, silent auto-merge, deleting duplicates, eager duplicate work on every poll |
| 58 | Build progress v2: `BuildManager` records per-stage completed/total work units and sampled throughput; overall percent is `work_done/work_total` once all planned stage totals are known, monotonic via floor, capped at 99 until `complete` (100 only complete); any unknown stage total while running sets `indeterminate`; ETA is null until two positive samples and computed only for the current stage with samples reset when a stage resumes; snapshots include `work_done`/`work_total`, `failed_items`/`skipped_items` with real unique counts for failed extraction lessons, failed per-topic notes, and skipped manual notes; failed/cancelled sibling stages stop showing running; cancel publishes SSE; Dashboard shares SSE build events and polls only while disconnected | Progress reflects actual work, cannot jump backwards or claim 100% early, avoids fabricated ETA, surfaces tracked failures/skips honestly, and shows one consistent state across dock/course/dashboard | Fixed 30/15/5/25/25 stage weights, ETA from total percent/elapsed, placeholder zero counts, separate dashboard polling |
| 59 | Unified Practice tab replaces standalone quiz/flashcard pages (`/courses/:id/quiz` and `/flashcards` redirect into Practice `?tab=practice` / `?area=flashcards`); practice area segmented control switches Quiz/Flashcards; draft row first, builder with visible Start effective count, zero-selection recovery actions, `?weak=1` only (reader `?topic=` never seeds the quiz builder), Refresh clears missed-question cache, vocabulary resets on course change; embedded Flashcards keep controlled topic scope across toggles and hide Back to course in all states; collapsed Progress/Recent attempts/Missed questions; `/mistakes` returns `wrong_count` | One practice destination removes duplicated headings/cards and surfaces Resume and Start without excessive scrolling, including narrow mobile widths | Separate Practice page plus Practice tab, separate Flashcards route, hidden draft below stats, reader topic leaking into builder |
| 60 | Single-screen Settings + accurate privacy wording: sections Appearance (Theme System/Light/Dark/Dark Glass, reading size/typeface/width, reduce motion), AI configuration (one form: key status/Change, ModelCombobox + manual Refresh preserving pending unsaved edits, Thinking), Speech recognition, Storage (real runtime paths with copy/open, size breakdown, per-course usage, Manage storage cleanup confirmations), System (Dependencies with missing tools prominent and healthy list collapsed behind one `All installed` details; Diagnostics details); Save disabled until dirty; duplicate saved-model summary removed; Usage UI removed (backend token tracking retained); InfoHint click/tap/focus pin behavior; help text explains local SQLite/media + external OpenCode Zen AI calls; global local-only footer removed | Removes duplicate controls/long dependency lists, avoids eager gateway requests, makes storage inspectable/safe to clean, and stops overstating local-only processing | Tabbed settings with duplicated status cards, always-expanded dependency list, duplicate saved-model rows, eager usage fetch, misleading footer, opaque storage paths |
| 61 | Frontend test hardening: `src/test/setup.ts` promotes unexpected React rendering warnings (`validateDOMNesting`, etc.) to test failures; specs cover App header/focus-mode markup + startup appearance preferences/theme mode, BuildDock/BuildStepper work-unit/indeterminate/count/ETA states, CourseHeader/CourseStatusStrip single-indicator behavior, CoursePage duplicate on-demand/TopicMergeDialog + focus mode, SettingsPage/SetupCard local-first + Appearance/Storage/Diagnostics + dependency collapse, `ui` InfoHint/CollapsibleSection, motion static PageTransition/focus trap/reduced-motion/wrapping, reader NoteBody/ReaderControls width/ReaderRail/readingPosition/TopicReader/useCourseReader, CoveragePanel summary/lazy detail, CurationPanel delete warning/affected sessions, ContinueCard multi-row, creation/AddMaterialModal, CoursePracticeTab, SessionPage, ResultsPage CountUp, FlashcardsPage, and all existing flows | Catches invalid HTML/markup regressions and important simplification/accessibility invariants in the offline Vitest suite | Ignoring console warnings, browser-only QA |
| 62 | Single AI-generation indicator: global BuildDock shows detailed BuildCard/BuildStepper progress; Generate dialog collapses to minimal Working… + Cancel while a run is active; CourseHeader shows no running status, CourseStatusStrip shows only source readiness/recovery (no running strip), Dashboard's legacy ActiveBuildsStrip is unmounted, and Dashboard consumes SSE build events only for course signals/fallback polling | Running builds stay visible from anywhere without duplicate progress bars competing in the header/materials/dashboard; source processing remains clearly separate from AI generation | Header status text + course strip + dashboard strip + dock all showing progress |
| 63 | Visual/accessibility polish: `--color-accent-contrast` `@theme` token, AA-contrast muted text tokens, distinct course identity palettes/cover presets with solid white glyphs in EmptyCourseState/QuickSetup, removal of `MasteryRing`/`DURATION_RING`, reduced-motion guards for page/stagger/sliding indicators and hover transforms plus in-app reduce-motion, `SlidingPill`/`SlidingUnderline` wrap at 320px, compact narrow header, AnimatedModal focus trap/restore, Esc/outside controlled menus, and `InfoHint` click/touch/focus pinning | Calm visuals stay readable and keyboard/touch/320px usable in both themes without misleading or duplicate UI states | Low-contrast palette, missing focus management, unmounted closed menus blocking shortcuts, overflowing 320px tabs/header |
| 64 | Immutable session snapshots + server timer enforcement: migration `028` stores `question_snapshots_json` at creation and `last_interacted_at`; session GET/grading read snapshots (legacy rows fall back to live bank); submit claims the row atomically inside one transaction, grades once, updates stats once, and persists results/timestamps; expired timers lock drafts (`{ok, locked}`) and late submits grade the persisted draft; shuffle flags default true; explicit topic scopes are preserved and `__unassigned__` is selectable | Open/submitted quizzes survive question edits/deletes, concurrent submits cannot double-count stats, and timed sessions stay honest server-side | Live-bank session display, non-atomic submit, client-only timer enforcement |
| 65 | Safe topic merge: `POST /api/courses/{id}/topics/merge/preview` read-only impact counts; merge body `content_mode` (`combine`/`keep_source`/`keep_target`) + `personal_notes_mode` (`preserve_both`/`keep_source`/`keep_target`); one atomic transaction preserves/combines notes, personal notes, history, custom flashcards, and chat threads; migration `029` `topic_merge_snapshots` + `POST .../merge/{merge_id}/undo`; delete/replace preserve sessions and return `affected_sessions`; TopicMergeDialog review/preview/confirm/undo | Merges never silently lose authored content or history and can be undone; deleting questions no longer destroys active drafts | Destructive merge, dropping one side's notes, irreversible merges, deleting active sessions |
| 66 | Storage API + Settings Storage UI: `GET /api/storage` (resolved `paths`, disjoint `breakdown`, per-course `courses` usage), `POST /api/storage/open` (validated `data`/`logs`/`models`/`course` targets), `POST /api/storage/cleanup` (`logs`/`media`/`artifacts`, optional course scope, symlink/traversal-safe, never DB/settings/models/learner data, shared uploads preserved); Settings shows real paths with copy/open, breakdown, Manage storage confirmations; Usage UI removed while backend token tracking stays for diagnostics/build history | Learners can see and safely reclaim disk space without risking personal data or models | Opaque storage paths, destructive cleanup, user-facing token Usage clutter |
| 67 | On-demand duplicate/coverage read models: duplicate detection removed from course detail and served by `GET /api/courses/{id}/duplicate-topics` (Unicode/C++/C# normalization, actual note content, reasons, conservative cluster scores); `GET /coverage` returns cheap summary counts/topic rows and `GET /coverage/topic/{topic_id}` returns the detailed matrix; CoveragePanel filters unsupported topics and lazy-loads detail | Polled course detail and large coverage panels stay lightweight while review tools remain available | Eager duplicate/coverage computation on every poll, full-matrix DOM |
| 68 | Appearance preferences: `cg-theme-mode` System/Light/Dark/Dark Glass (legacy `cg-theme` kept in sync; Dark Glass sets `html[data-theme="dark"]` + `html[data-glass="true"]` to opt every `.panel`/glass/reader-paper surface into the transparent glass theme, other modes keep original solid surfaces; note text near pointer lights up with a soft glow via CSS Custom Highlight), `cg-reader-width` + `html[data-reader-width]`, `cg-reduce-motion` + `html[data-reduce-motion]`; App applies stored preferences at startup and follows OS color-scheme changes in System mode; Settings Appearance applies instantly; search label clarified to "Search course content" | Theme/motion/width choices persist and apply before interaction without reloads, and controls describe what they search | Per-page preferences, reload-required settings, ambiguous search label |
| 69 | Animated dropdowns everywhere: `components/Select.tsx` wraps a real native `<select>` trigger for labels/values/forms and renders a shared `motion.tsx::DropdownPanel` listbox (unfolds from the measured trigger edge upward/downward with clip-path + translateY + opacity, reverses on close, keyboard navigation, scroll/resize tracking; first pre-paint placement flip re-seeds the entrance without remounting later); all popup menus use the same `DropdownPanel`; `AnimatedDetails` keeps native `<details>` semantics with animated body open/close and renders a static downward chevron; `Collapse` animates controlled sections; every dropdown/disclosure chevron stays downward open or closed; reduced motion collapses durations to zero |
| 70 | Modal/menu geometry fixes: shared `AnimatedModal` shell uses `w-fit` so each dialog matches its caller-sized form instead of a full-width blank surface; shared `hooks/useViewportPlacement.ts` measures trigger/panel space and flips anchored menus (Library card `CourseMenu`) upward near the viewport bottom, with entrance direction settled before first paint and Select/ModelCombobox measuring before open; `AnimatedDetails` supplies the disclosure chevron for all callers |
| 71 | Minimal LRU Continue slider: `ContinueCard` renders one active slide at a time with prev/next buttons and dots; slides sort by move-to-front LRU (`cg-continue-lru`, no duplicates/stacking) from clicked targets, then newest `lastActiveAt` (local last-visited epoch or session `last_interacted_at`/`created_at`). Clicking a resume link moves that target to the LRU front so it appears first next visit |
| 72 | Prompt-guided topic regeneration + single previous version: `POST .../regenerate?preview=true` requires non-blank `{instruction}` (max 2000 chars) appended to the versioned notes prompt; the Regenerate tab requires the field (no guidance paragraph or optional label) and disables preview until filled; preview stays non-mutating. Accepting snapshots the current note+question rows into `topic_previous_versions` (migration `030`, one row per topic) before replacing; `GET .../regenerate/previous` reports availability and `POST .../regenerate/redo` atomically swaps current and stored previous versions (only current + last kept, toggleable) |
| 73 | Long-book topic extraction fix: books/text are grouped into bounded ~50-page / ~80k-character chunks isolated per extraction call (`_source_text_blocks`), preserving page boundaries and yielding many topics instead of collapsing the whole PDF into one 1–3-topic call; first-build same-title extracted topics are grouped and regenerated from old + new subtopics so cross-chunk duplicate names do not create duplicate topics; `_split_content` now splits newline-free paragraphs and long media by words/chars under the cap; normal videos under the cap keep existing batched behavior |
| 74 | Review ordering fix: `web/routers/sessions.py::_serialize_results` orders result entries by the session's frozen `question_ids` and applies each question's stored `option_orders` permutation to its returned `options` list for both POST submit and GET results, so the review page replays the same question sequence and shuffled option positions as the quiz while persisted canonical snapshots remain immutable. |
| 75 | Ordered parallel build calls: `courses/parallel.py::run_ordered_parallel` caps blocking HTTP worker pools at `MAX_PARALLEL_HTTP_CALLS=50` (`_PARALLEL_EXTRACT`/`_PARALLEL_NOTES`/`_PARALLEL_CALLS`) and delivers results by original index; extraction chunks/lessons, note batches, and quiz batches/fallback calls overlap while parsing, DB writes, pending-work clearing, fallbacks, and progress commit strictly in chunk/topic order so fast later work waits for earlier work. Extraction wraps worker tasks with the builder run context and locks the shared reference cache. |

## 14. Open questions

- Extracting diagrams/images from PDFs with a VLM, or text/OCR-only for now?
- Tuning the auto-link and LLM-judge thresholds on real courses?
- Is a local VLM worth it for frame captions, or OCR text is sufficient?
- Should accepted curation/regeneration revisions keep an audit history?
- Should custom/generated flashcards export as a dedicated Anki deck in addition
  to the question/note rows currently emitted by the Anki export?
- When may the retained legacy SM-2 columns, `study_activity`, `/api/reviews/*`
  routes, and backend `mode:"due"` be removed in a future migration?
