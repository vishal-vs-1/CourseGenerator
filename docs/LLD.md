# Low-Level Design (LLD)

Status: living document. Update in the same change that alters interfaces, schemas,
algorithms, prompts, error handling, config, or the test strategy. Architecture
lives in [`HLD.md`](HLD.md); rules live in [`AGENTS.md`](../AGENTS.md).

## 1. Package layout

```
src/course_generator/
  __init__.py
  config.py                # Frozen Settings/LLMSettings dataclasses + env/.env loading
  cli.py                   # course-gen serve | export | dump
  exporter.py              # dump_course() full JSON backup (dump/2 incl. session snapshots/navigator) + import_course() restore
  learner_backup.py        # highlights, notes, completions, cards, marks: learner part of the backup
  logging_setup.py         # Session log file under data/logs + console logging
  setup_check.py           # optional tools (platform-aware check): installed or not, and how to install them
  settings_store.py        # UI-saved key/model/thinking in data/llm_settings.json
  domain/
    __init__.py
    answers.py             # short_answer_matches(): forgiving typed-answer comparison
    enums.py               # SourceKind (+audio/web_article/text_file), JobState, SegmentKind (+text), Question/Type, ExplanationStyle
    errors.py              # CourseGeneratorError taxonomy (+BuildCancelled)
    models.py              # Frozen dataclasses: Course (incl. library metadata), Source, CourseTopic, Note (edited_at), Question (flagged/edited_at)...
    titles.py              # capitalize_title() for course title normalization
  ports/
    __init__.py
    llm.py                 # Message + LLMPort protocol
    research.py            # Researcher protocol
  sources/
    __init__.py
    ytdlp.py               # YouTubeSource: yt-dlp subprocess, captions, media, thumbnail enrichment
    local.py               # LocalVideoSource: uploaded file + optional sidecar VTT
    pdf.py                 # PyMuPDF read_pages/read_toc/render_page_image/page_count
    web_article.py         # SSRF-guarded public article fetcher + dependency-free HTML extractor
    playlist_sync.py       # Pure new-playlist-item detection against existing sources
  selection/
    __init__.py
    parse.py               # "1,3,5-8" parser (all/none keywords)
    strategies.py          # ExplicitSelector, AllSelector, InteractiveSelector
  pipeline/
    __init__.py
    worker.py              # Worker loop + Processor protocol + claim heartbeat/fencing + on_event hook
    source_processor.py    # Routes a job to a processor by SourceKind
    video_processing.py    # VideoProcessor: metadata, captions, ASR, media, visual pass
    pdf_processing.py      # PdfProcessor: PDF page text + scanned-page OCR fallback; PdfReader/PyMuPdfReader
    audio_processing.py    # AudioProcessor: uploaded audio -> local ASR transcript segments
    text_processing.py     # TextProcessor + split_text_chunks: Markdown/text -> TEXT segments
    article_processing.py  # ArticleProcessor: web article fetch -> TEXT segments
    transcript.py          # WebVTT parse, rolling-caption dedupe, caption quality gate
    asr.py                 # Local Parakeet TDT 0.6B v2 via sherpa-onnx + download(progress_callback)
    visual.py              # VisualAnalyzer, FfmpegKeyframeExtractor, TesseractOcr
  courses/
    __init__.py
    extraction.py          # LessonExtractor: batched extraction, web references, grounding, markers
    build.py               # CourseBuilder orchestration, notes/quiz batching, regenerate, preview, extend/gapfill
    merger.py              # Embeddings + LLM judge + topic merge/regeneration logic
    outline.py             # Deterministic or LLM-validated outline ordering
    coverage.py            # Pure cross-source coverage matrix/gaps/single-source ideas
  notes/
    __init__.py
    generator.py           # Deep-note generation, gap computation, batch fallback
    diagrams.py            # Structural Mermaid validation
  quiz/
    __init__.py
    generator.py           # Question validation/normalization, embedding dedupe, extension/gapfill
    sampler.py             # Seeded weighted sampling + option shuffling
    scheduler.py           # Pure SM-2 review rating/state/schedule/due math (retained legacy)
    flashcards.py          # Deterministic flashcard deck from notes/questions (no LLM)
  research/
    __init__.py
    web.py                 # Keyless fail-open WebResearcher (DuckDuckGo Instant Answer + Stack Exchange)
    retrieval.py           # Hybrid FTS5 + LIKE fallback segment retrieval scoped to course/topic
    ask.py                 # Grounded answer over retrieved segments + citation verification
  llm/
    __init__.py
    gateway.py             # GatewayLLM (LLMPort over HTTP), model capabilities/effort, usage
    runtime.py             # RuntimeLLM: rebuildable adapter wrapper after settings changes
    prompts.py             # Single versioned prompt module (PROMPT_VERSION + builders incl. ask_course_messages)
    schemas.py             # Pydantic schemas + live-response aliases/coercions (+AskCourseSchema)
  render/
    __init__.py
    markdown.py            # render_notes() / render_quiz() pure Markdown
    html.py                # Self-contained printable HTML study guide
    docx.py                # Dependency-free minimal OOXML .docx
    anki.py                # Anki TSV/CSV question + note-card export
    obsidian.py            # Interlinked Obsidian Markdown vault ZIP
  storage/
    __init__.py
    db.py                  # SQLite connection, PRAGMAs, numbered migration runner
    repositories.py        # Compatibility facade re-exporting storage.repos classes
    playlist_batches.py    # PlaylistBatchRepository: persisted chunked playlist queue
    repos/
      __init__.py
      common.py            # utcnow/new_id/citation JSON helpers
      courses.py           # CourseRepository (+VISUAL_HEIGHTS, metadata patch/update, explicit scoped-session delete)
      sources.py           # SourceRepository (+artifacts/extraction markers)
      jobs.py              # JobRepository (+MAX_RETRIES/MAX_RATE_LIMIT_RETRIES)
      segments.py          # SegmentRepository
      topics.py            # TopicRepository (+course topics/subtopics, topic_views, topic_completions, topic_personal_notes)
      notes.py             # NotesRepository (manual-edit guard/save_manual)
      questions.py         # QuestionRepository (+stats/mastery/delete preserve_manual)
      sessions.py          # SessionRepository (drafts/submissions, frozen results snapshots, navigator current_index/flags)
      explanations.py      # ExplanationRepository
      gateway_models.py    # GatewayModelRepository
      build_runs.py        # BuildRunRepository (history/usage)
      curation.py          # CurationRepository (topics/notes/questions, question reports; keeps submitted sessions)
      search.py            # SearchRepository + sanitize_fts_query
      annotations.py       # HighlightRepository, ChatRepository
      bookmarks.py         # BookmarkRepository
      spaced_repetition.py # ReviewRepository (retained legacy SM-2 on question_stats + study_activity; due = scheduled only)
      flashcards.py        # FlashcardRepository (retained SM-2 state in flashcard_stats)
      playlists.py         # PlaylistRepository (source_playlists)
    migrations/
      001_initial.sql ... 023_learning_experience.sql
  web/
    __init__.py
    app.py                 # create_app(): lifespan (stale run cleanup/worker pools), middleware, handlers, routers
    deps.py                # AppContainer, build_container, create_run_llm, sync_gateway_models
    serializers.py         # JSON payload builders + _answers_match
    builds.py              # BuildManager: threads, cancellation, progress snapshots, build_runs persistence, SSE
    progress.py            # Learner status/mastery/manual completion, classify_session_scope, snapshot-aware analytics, summaries, generation freshness
    media.py               # Upload streaming/resolution/source file URL, playlist selection, store helpers
    events.py              # EventBroker + format_sse
    routers/
      __init__.py
      courses.py           # courses CRUD/notes/PATCH metadata/topic-view/manual-complete/personal-note/references/exports
      sources.py           # youtube (duplicate-guarded)/pdf/video/audio/text/article/inspect/retry/file/delete
      builds.py            # build start/status/cancel/active/history + usage telemetry
      quiz.py              # progress/quiz/mistakes/extension/gapfill/session creation (latest-attempt missed/unseen pools, all-topic normalization)
      sessions.py          # session get/draft (navigator state)/results (immutable snapshots)/explain
      settings.py          # settings/model catalog/ASR status/download
      events.py            # GET /api/events SSE
      reviews.py           # retained legacy: scheduled-only due reviews + explicit SM-2 rating
      flashcards.py        # deck (generated + custom cards, last_rating/times_reviewed, scheduled-only due flags), custom create + rating
      annotations.py       # highlights CRUD + ask/threads
      coverage.py          # coverage matrix
      playlists.py         # saved playlists list/check
      bookmarks.py         # bookmarks list/add/remove
      search.py            # FTS grouped search
      curation.py          # topic/note/question edits + question report + regeneration preview/accept
      spa.py               # health/favicon/redirects/SPA shell
    static/spa/            # Built React SPA (index.html + hashed assets/fonts)
webui/                     # React + Vite + Tailwind + Framer Motion source (`npm run build` writes web/static/spa/)
  index.html, package.json, tsconfig.json, vite.config.ts, vitest.config.ts
  src/
    main.tsx               # Fonts + KaTeX CSS + theme bootstrap + BrowserRouter(basename=/app)
    App.tsx                # Routes/nav (layoutId pill, header search/HelpButton, MotionConfig)/theme/ToastProvider/BuildDock/CommandPalette/ShortcutHelp
    api.ts, types.ts, courseTheme.ts, index.css
    hooks/useEventStream.ts
    test/setup.ts          # Vitest setup: jest-dom matchers, cleanup/storage reset, matchMedia/IntersectionObserver/ResizeObserver/scroll polyfills
    pages/                 # Dashboard (+ Dashboard.test.tsx), CoursePage, QuizPage (+ test), SessionPage (+ test), ResultsPage (+ test),
                           # SelectPage (+ test), SettingsPage, FlashcardsPage (+ test), NotFoundPage
    components/
      NoteBody.tsx, NoteProse.tsx (+ NoteProse.test.tsx), MermaidDiagram.tsx (+ MermaidDiagram.test.ts),
      ReaderControls.tsx, ReadingProgress.tsx, ShortcutHelp.tsx (+ ShortcutHelp.test.tsx)
      ui.tsx, motion.tsx, ToastProvider.tsx, ModelCombobox.tsx, BuildStepper.tsx, BuildDock.tsx, CommandPalette.tsx, clipboard.ts
      creation/            # draft.ts (+ draft.test.ts), MaterialComposer.tsx
      dashboard/           # CourseCard, CourseMenu, CompactCourseRow, LibraryFilters, CreateCourseModal (+ CreateCourseModal.test.tsx),
                           # coverPresets.ts, librarySignals.ts, ActiveBuildsStrip, ContinueCard, EmptyLibraryOnboarding
      course/              # CourseHeader, CourseMetadataCard, CourseBackupCard, CoursePracticeTab (+ test),
                           # TopicSidebar (+ TopicSidebar.test.tsx), TopicReader (+ TopicReader.test.tsx),
                           # NoteSearch (+ test), noteSearchLogic (+ test), PersonalNotesPanel (+ test),
                           # readingPosition (+ test), groupTopics (+ test), courseTabs (+ test), buildProgressFormat (+ test),
                           # errorDiagnosis (+ test), TopicReferences, ReaderRail, GenerationCard, TopicQuizTag,
                           # MaterialCard, BuildCard (+ BuildCard.test.tsx), VisualCard, ModelFallbackModal, QuickSetup,
                           # CourseStatusStrip, EmptyCourseState, TopicExtendQuestions, useCourseData (+ test),
                           # useCourseBuild, useCourseMaterials, useCourseReader (+ useCourseReader.test.tsx),
                           # useNoteSelection (+ test), useScrollSpy
      features/            # AdditionalSourceForms, AskDrawer, BuildHistoryPanel, CoveragePanel, CurationPanel,
                           # ExportMenu, HighlightsPanel (+ test), PdfTocPicker, PlaylistSyncPanel, SelectionPopover (+ test), SourcePlayer (+ test)
      reader/              # highlightColors.ts
      results/             # MasteryCelebration, ShortAnswerDiff, resultsLogic.ts
      quiz/                # quizLogic.ts (+ test), QuestionNavigator.tsx (+ test), ReportQuestionButton.tsx, draftSaveQueue.ts (+ test)
tests/
  conftest.py              # Autouse env isolation + live-network guard for default tests
  support/stub_llm.py      # Deterministic StubLLM double (never imported by production)
  unit/                    # Pure logic tests (+events, scheduler, web_article, playlist_sync, export_renderers, ...)
  integration/             # Fake-backed pipeline/repository/web tests (+ opt-in live cases)
  golden/notes.md, quiz.md # Markdown snapshots
```

Empty `__init__.py` files exist only to make packages importable; they contain a
one-line docstring, nothing else.

### 1.1 Web surface

The only frontend is the React SPA (`webui/`, Vite + Tailwind, built into
`web/static/spa/` and served at `/app`) backed by the JSON API under `/api/*`.
`web/app.py` is the composition root (lifespan, middleware, exception handlers,
router registration); routes live in `web/routers/*.py` and share `AppContainer`
from `web/deps.py`. Every route is thin: it validates input, calls a repository or
service, and returns JSON. Rebuild the SPA with `npm run build` in `webui/`
(dev: `npm run dev` proxies `/api` to :8081). `/` redirects to `/app`; non-API
unknown paths serve the SPA shell with HTTP 404 so React Router renders NotFound.
Missing built index returns 503 JSON. Static assets mount at `/static`; the
content-hashed files under `/static/spa/assets/` are sent with a one-year
`Cache-Control` header, everything else is revalidated;
`/favicon.ico` is an inline SVG. Legacy bookmarks `/settings`, `/courses`,
`/sessions`, `/courses/...`, `/sessions/...` redirect (302) into the matching
`/app/...` route preserving the query string.

| Route | Purpose |
|---|---|
| `GET /` | Redirect to the SPA at `/app` |
| `GET /app`, `GET /app/{path}` | SPA shell for client-side routing |
| `GET /settings`, `/courses`, `/sessions`, `/courses/{rest}`, `/sessions/{rest}` | Legacy redirects into `/app/...` preserving query strings |
| `GET /favicon.ico`, `GET /health`, `GET /healthz` | Inline SVG favicon; liveness probe (`{"status": "ok"}`) |
| `GET /api/courses` | Course summaries (id, title, visual settings, library metadata `favorite`/`pinned`/`archived`/`folder`/`cover_color`, source_count, topic_count, job_counts, status, completed_topics, and scope-aware learning stats: `question_count`, `questions_mastered`, `questions_seen`, `questions_missed`, `mastery_pct`, `full_quiz_best_score`, `full_quiz_latest_score`, `full_quiz_count`, `mixed_sample_best_score`, `mixed_sample_latest_score`, `mixed_sample_avg_score`, `mixed_sample_count`, `sessions_submitted`, `has_draft_session`, `last_studied_at`, `remaining_read_minutes`, deprecated `best_score` alias = `full_quiz_best_score`) + `default_visual_enabled` |
| `POST /api/courses` | Create a course (title title-cased; optional per-course visual switch/timing/height defaulting from Settings; starts unfavorited/unpinned/active/unfiled with automatic cover) |
| `POST /api/courses/import` | Restore a full-course JSON backup (`course-generator-dump/1` or `/2`) as a new course; `/2` restores session result snapshots, `current_index`, and `flags` remapped to new ids |
| `DELETE /api/courses/{id}` | Delete a course, its rows (including explicitly deleting course-scoped `quiz_sessions`), and its artifact directories |
| `PATCH /api/courses/{id}` | Update title and/or library metadata (`title`, `favorite`, `pinned`, `archived`, `folder`, `cover_color`; omitted fields stay, `folder`/`cover_color` accept explicit `null`/blank to clear). Title is title-cased and non-empty; folder trimmed; cover color must match `^[a-z0-9_-]{1,24}$`; `archived` stamps/clears `archived_at`; returns `{course:{id,title,favorite,pinned,archived,folder,cover_color}}`; 404 unknown course |
| `GET /api/courses/{id}` | Lightweight polled payload: library metadata fields (`favorite`/`pinned`/`archived`/`folder`/`cover_color`) at top level, source rows (with optional PDF page range + `file_url`), jobs, build state + `build_progress` (incl. `current_stage`/`elapsed_seconds`/`eta_seconds`), learner `status`/`completed_topics`, top-level scope-aware learning stats (same fields as list), topic metadata (subtopic count, `has_note`, `status`/`accuracy`/`answered`/`total`/`mastered`/`missed`/`manually_completed`, `topic_quiz_best_score`/`topic_quiz_latest_score`/`topic_quiz_count` from single-topic sessions only; no notes/subtopic refs), `generation` freshness summary (incl. `manual_notes`), visual settings, `playlist_batches` progress |
| `POST /api/courses/{id}/settings` | Persist per-course `visual_enabled` / `visual_timing` / `visual_height` |
| `POST /api/courses/{id}/visual` | Queue deferred OCR (`ocr_pending` job) for every video source (`youtube_video`, `local_video`); other kinds are skipped |
| `POST /api/courses/{id}/youtube` | Add a single video directly (`{type:"single", source}`), or enumerate playlist items (`{type:"playlist", items:[{index, video_id, title, duration_s, thumbnail_url}]}`) for selection; rejects a URL or extracted video id already registered as a course YouTube source (`ValueError` 400) across watch/youtu.be/shorts/embed forms |
| `POST /api/courses/{id}/youtube/select` | Register checked playlist entries (empty/mismatched or already-registered video ids rejected; optional `batch_size`; saves the playlist URL in `source_playlists`) |
| `POST /api/courses/{id}/pdf` | Upload a PDF book (multipart, streamed under upload cap); optional `page_start`/`page_end` form fields select a page range |
| `POST /api/courses/{id}/pdf/inspect` | Inspect an uploaded PDF without storing it: returns `{page_count, toc:[{level,title,page}]}`; temp file cleaned; 400 for non-PDF/corrupt |
| `POST /api/courses/{id}/video` | Upload a local video (+ optional sidecar VTT captions) |
| `POST /api/courses/{id}/audio` | Upload an audio file (mp3/wav/m4a/flac/ogg/opus) transcribed by local ASR |
| `POST /api/courses/{id}/text` | Upload a Markdown/plain-text file (md/markdown/txt) split into TEXT segments |
| `POST /api/courses/{id}/article` | Register a public web-article URL (static SSRF validation, then resolver-backed guard at fetch) |
| `POST /api/courses/{id}/sources/{sid}/retry` | Re-queue one dead source |
| `POST /api/courses/{id}/sources/retry-dead` | Re-queue every dead source at once (`{retried}`) |
| `GET /api/courses/{id}/sources/{sid}/file` | Serve the source's local downloaded/uploaded file inline (video/audio/PDF/captions/text, `FileResponse` supporting Range/206); 404 when no local file exists |
| `DELETE /api/courses/{id}/sources/{sid}` | Delete one source (rows cascade; artifact dir cleaned best-effort); merged topics/notes/questions stay and references to the removed source are dropped |
| `POST /api/courses/{id}/build` | Start a background build; body must include explicit `model` (+ optional `thinking`, `batch_size`, `mode`: `build` default or `regenerate`); 400 if `model` is missing or not in the catalog (never falls back to the saved global default). Real-gateway builds refresh the catalog first (best effort) so a model that expired after page load is rejected before starting; one build per course; returns initial `progress` with effective `model` and `mode`; persists a `build_runs` row |
| `POST /api/courses/{id}/build/cancel` | Request cooperative cancellation of the running build (`{cancelling, building}`); build stops at the next checkpoint and finishes `status=cancelled` |
| `GET /api/courses/{id}/build/status` | Whether a build is running + current/last `progress` snapshot (incl. `current_stage`, `elapsed_seconds`, `eta_seconds`) |
| `GET /api/builds/active` | Running builds plus recently completed/failed/cancelled snapshots for the global build dock (same timing/stage fields) |
| `GET /api/courses/{id}/builds` | Paginated persisted build history (`limit` 1–100 default 20, `offset` >= 0) -> `{runs:[{id, course_id, mode, model, thinking_mode, status, message, error, steps, usage, topics_count, notes_count, questions_count, started_at, finished_at}], total}` |
| `GET /api/telemetry/usage` | Aggregate token usage by model/task and average complete-build duration: `{by_model, by_model_task, avg_build_seconds, runs_counted}` |
| `GET /api/events` | Server-Sent Events stream (`?course_id=` optional filter): `connected` frame, then `build.started/progress/finished/failed/cancelled`, `job.updated`, `playlist.batch` frames; 15 s keep-alive comments |
| `GET /api/courses/{id}/notes` | Topics (plain subtopic texts) + deep notes (summary/sections/examples/key_points/diagram/prompt_version/`edited`) + sources |
| `GET /api/courses/{id}/progress` | Learner status, `completed_topics`, `topic_count`, top-level scope-aware learning stats (same fields as list incl. `last_studied_at` and `remaining_read_minutes`), `next_topic_id`, per-topic `status`/`accuracy`/`answered`/`total`/`mastered`/`missed`/`manually_completed` + `topic_quiz_best_score`/`topic_quiz_latest_score`/`topic_quiz_count` (single-topic sessions only), and recent sessions (newest first, 12-item cap after aggregation) scored from immutable results snapshots with legacy fallback, with `scope_kind`/`scope_label`/`topic_ids`/`mode` (default `"all"`) + submitted scores/draft progress |
| `POST /api/courses/{id}/topics/{topic_id}/view` | Mark a topic opened (idempotent, preserves first `viewed_at`) in `topic_views` -> `{ok, topic_id}`; 404 when the course or topic-in-course is missing; never alters mastery, counts, or sessions |
| `PUT /api/courses/{id}/topics/{topic_id}/complete` | Manually mark topic complete/incomplete (`{completed: bool}`, idempotent; `INSERT OR IGNORE` keeps first timestamp) -> `{ok, topic_id, completed}`; 404 missing/cross-course topic; never alters accuracy/mastery/counts |
| `GET /api/courses/{id}/topics/{topic_id}/personal-note` | Learner's private personal note for a topic -> `{topic_id, content, updated_at}` (`content: ""`, `updated_at: null` when unset); 404 missing/cross-course topic |
| `PUT /api/courses/{id}/topics/{topic_id}/personal-note` | Upsert personal note (`{content: str}`, max 100,000 chars; empty allowed) -> `{topic_id, content, updated_at}`; 400 over limit, 404 missing/cross-course topic |
| `GET /api/courses/{id}/topics/{topic_id}/references` | Per-subtopic source references: source title/kind, timestamp or PDF page, and local file link with `#t=`/`#page=` fragment when downloaded (YouTube timestamp fallback otherwise); deleted sources skipped |
| `GET /api/courses/{id}/quiz` | Course + topic metadata + per-topic and total latest-attempt `all`/`unseen`/`missed` counts (missed = seen and latest attempt wrong; unseen = never seen) + citation-free question bank (with `flagged`/`edited` booleans) + sources |
| `GET /api/courses/{id}/export/notes` | Download rendered `notes.md` |
| `GET /api/courses/{id}/export/quiz` | Download rendered `quiz.md` (answers collapsed) |
| `GET /api/courses/{id}/export/json` | Download full stored course backup as JSON (`course-generator-dump/2`, includes `bookmarks` and additive session `results`/`current_index`/`flags`) |
| `GET /api/courses/{id}/export/html` | Printable self-contained HTML study guide (inline disposition; Save as PDF via browser print) |
| `GET /api/courses/{id}/export/docx` | Minimal OOXML Word `.docx` study guide (attachment) |
| `GET /api/courses/{id}/export/anki?format=tsv\|csv` | Anki-compatible questions + note-derived cards; invalid format -> 400 |
| `GET /api/courses/{id}/export/obsidian` | ZIP of interlinked Obsidian Markdown notes + `Index.md` |
| `POST /api/courses/{id}/quiz/extension` | Generate extension questions about a focus (`focus`, `count` 1-50); exposed in CoveragePanel, not general Quiz page |
| `POST /api/courses/{id}/quiz/gapfill` | Generate gap-fill questions from stored note gaps (`count` 1-50); exposed in CoveragePanel |
| `GET /api/courses/{id}/mistakes` | Mistake notebook: questions whose latest attempt is wrong (`times_seen > 0` and `last_correct` false) -> `{course:{id,title}, count, questions:[...question_json + topic_title + times_seen]}` (topic title falls back to `"Unassigned"`); 404 unknown course |
| `POST /api/courses/{id}/session` | Create a seeded randomized session; optional `topic_ids` scope (selecting every course topic normalizes to no topic filter), `mode` (`all`/`missed` = seen and latest attempt wrong/`unseen` = never seen/legacy `due` = explicitly scheduled reviews only), explicit `question_ids` retry pool (takes precedence over `mode`), optional `count` (1-100; omitted = all eligible) |
| `GET /api/sessions/{id}` | Session questions with options in stored shuffled order + saved `draft_answers`, navigator `current_index`, `flags` (question ids), and `submitted` flag |
| `POST /api/sessions/{id}/draft` | Autosave/resume in-progress `answers` plus optional `current_index` (`>= 0`) and `flags` (question ids); omitted navigator fields keep stored values via `COALESCE`; ignored once submitted, including legacy rows with non-empty `answers_json` and NULL `submitted_at` |
| `POST /api/sessions/{id}/results` | Grade + persist `answers` (the only declared field), freeze an immutable `results_json` snapshot of serialized question + chosen + correct, and record latest-attempt mastery stats (`times_seen`/`correct`/`wrong`/`last_correct`) on first submit; never auto-schedules SM-2 reviews or `study_activity` (legacy extra `confidence`/`ratings` payload fields are ignored by Pydantic); idempotent once submitted (returns stored snapshot/results without rewriting answers or re-recording stats) |
| `GET /api/sessions/{id}/results` | Return stored frozen results snapshot (`submitted: true`); legacy submitted rows without a snapshot are re-graded from stored answers; `{results: [], submitted: false}` until submitted |
| `GET /api/sessions/{id}/explain/{qid}` | On-demand styled explanation (`style`, `answer` query params; cached) |
| `GET /api/reviews/due` | Retained legacy endpoint (no primary UI caller): scheduled review questions where `next_review_at IS NOT NULL AND next_review_at <= now` (unseen questions are never due; optional `course_id` filter) + `count`, `by_course`, `streak`, `today_reviews` |
| `POST /api/reviews/{question_id}/rate` | Retained legacy explicit SM-2 rating (`rating` 0 Again..3 Easy) -> updated review `state`; 404 unknown question |
| `GET /api/courses/{id}/flashcards` | Deterministic flashcard deck plus selection-created custom cards (`?topic_id=` optional) appended as `custom:<id>` with `source:"custom"` and topic title fallback `"General"`; each card has `id`, `front`, `back`, `topic_id`, `topic_title`, `source`, `state` + additive `last_rating` and `times_reviewed` (= `state.last_rating`/`state.repetitions`) + honest scheduled-only `due` flag (true only when `state.next_review_at` is set and `<= now`; never for unseen cards), plus `count`/`due_count`; the SPA uses its self-paced filters and ignores the flags |
| `POST /api/courses/{id}/flashcards/custom` | Create a selection flashcard (`{front, back?, topic_id?}`) -> 201 `{card}` (same deck card payload with `custom:<id>`); blank front/unknown topic -> 400/404; persists in `custom_flashcards` |
| `POST /api/courses/{id}/flashcards/rate` | Rate one flashcard (`card_id`, `rating` 0..3; custom ids included) -> persisted `state` + `due`; 404 unknown card |
| `GET /api/courses/{id}/highlights` | List highlights for a course (optional `?topic_id=`) |
| `POST /api/courses/{id}/highlights` | Create a highlight (`topic_id`, `quote`, optional `section_index`/`note_text`/`color`) -> 201 `{highlight}` |
| `PATCH /api/highlights/{id}` / `DELETE /api/highlights/{id}` | Update quote/note/color or delete one highlight |
| `POST /api/courses/{id}/ask` | Grounded Q&A over retrieved course segments (`question`, optional `topic_id`, `thread_id`): verifies model citations against supplied segments, persists thread/messages, returns `{course_id, thread_id, thread_title, answer, citations, grounded, messages}` |
| `GET /api/courses/{id}/ask/threads` | Saved ask-chat threads for a course (newest first) |
| `GET /api/ask/threads/{id}` | One chat thread with chronological messages and citations |
| `GET /api/courses/{id}/coverage` | Cross-source coverage matrix: `sources`, `topics` (subtopics with `covered_by`/`missing`), `gaps_by_source`, `single_source_subtopics`, `source_ids` |
| `GET /api/courses/{id}/playlists` | Saved YouTube playlist URLs for the course |
| `POST /api/courses/{id}/playlists/check` | Re-enumerate every saved playlist; returns each with `new_items` (unregistered only), `count`, `last_checked_at`, per-playlist `error` if one fails |
| `POST /api/courses/{id}/playlists/{playlist_id}/check` | Check one saved playlist for new videos |
| `GET /api/courses/{id}/bookmarks` | Bookmark topic ids (`bookmarks`) + timestamped `items` |
| `PUT /api/courses/{id}/bookmarks/{topic_id}` | Idempotently bookmark a topic (404 when topic not in course) |
| `DELETE /api/courses/{id}/bookmarks/{topic_id}` | Remove a bookmark (idempotent) |
| `GET /api/search` | Global FTS5 search (`q`, optional `course_id`, comma-separated `types` course/topic/note/question/segment, `limit` 1–100 default 25) -> grouped `{courses, topics, questions, transcripts}` + flat `results` with snippets/ranks |
| `PATCH /api/courses/{id}/topics/{tid}` | Rename topic and/or edit summary |
| `POST /api/courses/{id}/topics/reorder` | Persist full outline reorder (`topic_ids` must be exact permutation) |
| `POST /api/courses/{id}/topics/merge` | Merge `source_topic_id` into `target_topic_id` (subtopics, questions, note, highlights, bookmarks move) |
| `DELETE /api/courses/{id}/topics/{tid}` | Delete a topic (notes cascades, questions become unassigned); renumber remaining |
| `PUT /api/courses/{id}/topics/{tid}/note` | Save manual note edits (stamps `edited_at`; optional manual note creation) |
| `PATCH /api/questions/{qid}` / `DELETE /api/questions/{qid}` | Edit question fields/flag/topic (MCQ invariants enforced); delete question and stats, deleting only empty unsubmitted sessions freezing it (submitted sessions retain frozen results snapshots) |
| `POST /api/questions/{qid}/report` | Record a learner report (`{reason?}` truncated to 500 chars) in `question_reports`, flag the question (`flagged=1`), return `{ok:true, flagged:true}`; 404 unknown question |
| `POST /api/courses/{id}/topics/{tid}/regenerate?preview=` | Generate a proposed note + questions for one topic; `preview=true` returns `{preview, topic, current_note, proposed_note, current_questions, proposed_questions}` without writing; `preview=false` (default) applies immediately and returns `{note, questions}` (submitted sessions keep frozen snapshots; only empty unsubmitted sessions referencing replaced questions are removed) |
| `POST /api/courses/{id}/topics/{tid}/regenerate/accept` | Persist a previewed `{note, questions}` proposal without calling the model again (same submitted-history preservation) |
| `GET /api/settings` | Key/model status (key never returned), stored model list, enriched `model_catalog` (`id,label,reasoning,efforts,vision,free,context`), thinking mode; a saved default absent from the catalog is reported as-is (`stored_model` retained) but `configured` is false when the non-empty catalog does not list it, never auto-replaced |
| `POST /api/settings` | Save key/model/thinking: blank `api_key`/`thinking` keep stored; `model` omitted keeps, empty string clears, non-empty replaces; never auto-selects first discovered model; rebuild LLM adapter and clear cached explanations only when key or model changes |
| `POST /api/settings/models/refresh` | Re-fetch gateway `/v1/models`, reconcile `gateway_models` only (never rewrites saved default; failed fetch 502 leaves table intact); returns `{added, removed, ...settings}` |
| `GET /api/setup` | Optional tools from `setup_check.py` as `items[{key,label,needed_for,installed,fix}]`; looks tools up only, never installs anything |
| `GET /api/asr/model/status` | ASR provider/dir/installed/downloading/error + `bytes_downloaded`, `total_bytes`, `percent`, `eta_seconds` |
| `POST /api/asr/model/download` | Start explicit Parakeet model download in background (202; idempotent) with progress callback |

Default dev-server port is **8081** (`course-gen serve`, `run.bat`, `run.ps1`).
The Windows launchers set `COURSE_VISUAL=1` and select the ASR provider/model
directory (`COURSE_ASR_PROVIDER=cuda` with a GPU fp32 export dir, `cpu`/fp32
otherwise). Local Parakeet needs no API key.

### 1.2 Implementation notes

- `domain/`: enums (`SourceKind` includes `audio`, `web_article`, `text_file`;
  `SegmentKind` includes `text`), frozen dataclasses (`Course.favorite`/`pinned`/
  `archived_at`/`folder`/`cover_color`, `Note.edited_at`,
  `Question.flagged`/`edited_at`, `PlaylistItem.thumbnail_url`), validation
  invariants, error taxonomy (+`BuildCancelled`); no I/O or framework imports.
- `storage/`: SQLite WAL + foreign keys on + busy_timeout 5000, numbered SQL
  migrations tracked in `schema_migrations` (`001_initial` through
  `025_topic_pending_work`), each migration applied atomically in `BEGIN IMMEDIATE`;
  repositories split under `storage/repos/` and re-exported by the
  `storage/repositories.py` compatibility facade (common, courses,
  gateway_models, sources, jobs, segments, topics, notes, questions, sessions,
  explanations, build_runs, curation, search, annotations, bookmarks,
  spaced_repetition, flashcards, playlists); atomic transactions, claim
  fencing/heartbeat lease (3600 s), retry reset on state transition. Migration
  `012` adds practice draft/submission fields
  (`quiz_sessions.draft_answers_json`, `submitted_at`),
  `question_stats.last_correct`, and optional PDF page range fields on sources.
  Migration `013` rebuilds `playlist_batches` with
  `course_id REFERENCES courses(id) ON DELETE CASCADE` preserving rows (the
  repository's explicit batch cleanup remains harmless). Migration `014` creates
  `build_runs`; `015` creates FTS5 `search_index` + insert/update/delete triggers
  for courses/topics/notes/questions/searchable segments; `016` adds SM-2 columns
  to `question_stats` and `study_activity`; `017` creates `highlights`,
  `chat_threads`, `chat_messages`; `018` creates `bookmarks`; `019` adds
  `notes.edited_at` and `questions.flagged`/`edited_at`; `020` creates
  `flashcard_stats`; `021` creates `source_playlists`; `022` creates
  `topic_views` (`topic_id` PK `REFERENCES topics(id) ON DELETE CASCADE`,
  `viewed_at`; first open timestamp, written by `TopicRepository.mark_viewed`);
  `023` adds course library metadata (`favorite`, `pinned`, `archived_at`,
  `folder`, `cover_color`), `topic_completions` (manual completion),
  `topic_personal_notes` (100k limit enforced in repo), `question_reports`,
  `custom_flashcards`, and `quiz_sessions.results_json`/`current_index`/
  `flags_json` (all additive). Migration `024` creates `search_index_lookup`
  (`doc_rowid` PK, `(entity_type, entity_id)` indexed), backfills it from
  `search_index`, and recreates all FTS triggers to delete/update by rowid
  instead of scanning the full virtual table per row (fixing O(n²)
  course/source deletion). Migration `025` creates `topic_pending_work`
  (`topic_id`, `stage` `notes`|`quiz`), written by `TopicRepository.add_pending_work`
  after a merge and removed by `clear_pending_work` once that stage is saved.
  Migrations `022`/`023`/`024`/`025` are additive and no
  destructive migration has been added: SM-2 columns on `question_stats`,
  `study_activity`, and `flashcard_stats` remain as retained legacy/internal
  state (see §7.14). Course
  titles are
  normalized via `domain.titles.capitalize_title` in `CourseRepository.create`
  (covers import too). `CourseRepository.update_metadata` (alias
  `update_course`) patches title/library metadata with `_UNSET` sentinels so
  omitted fields stay and explicit `None`/blank clears folder/archived/cover;
  `CourseRepository.delete` explicitly deletes course-scoped `quiz_sessions`
  via `json_extract(scope_json, '$.course_id')` before deleting the course.
- `sources/`: `YouTubeSource` wraps `yt-dlp` subprocesses (`SubprocessRunner` with
  timeouts; single `--sleep-requests 1` per invocation; process-wide pacing gate
  with per-kind cooldowns and timedtext quota latch; optional cookies/proxies),
  direct timedtext fetch for one preferred English caption track, audio/video
  downloads; flat-playlist items include `thumbnail_url` (explicit thumbnail,
  largest listed size, or deterministic `i.ytimg.com/vi/<id>/mqdefault.jpg`
  fallback; `None` only without a video id). `LocalVideoSource` returns uploaded
  file/sidecar VTT. `pdf.py` reads pages (`read_pages`), renders one page to PNG
  (`render_page_image(path, page_number, dpi=200)`), reads outline entries
  (`read_toc` -> `{level,title,page}` 1-based, skipping invalid/non-positive
  pages) and page count via PyMuPDF; all failures raise `PdfError(PermanentError)`.
  `web_article.py` validates public URLs (`validate_public_url_static` scheme
  http/https, no credentials, no localhost/`.local`, no blocked IP literal;
  `validate_public_url` resolver-backed), fetches with `httpx` (no auto redirects,
  <=3 hops, each hop re-validated, 20 s timeout, 2 MB body cap), and extracts
  title/block text via `html.parser` skipping script/style/noscript/svg/template.
  `playlist_sync.py` provides pure `youtube_video_id_from_source` and
  `new_playlist_items` (items not already course sources).
- `pipeline/`: `Worker` claims one job, runs `SourceProcessor` (registered
  processors per `SourceKind`: video, local video, PDF, audio, text, article),
  persists transition/failure, renews the claim token via heartbeat, and invokes
  optional `on_event(payload)` publishing `job.updated`; `VideoProcessor` handles
  captions/ASR/visual pass; `PdfProcessor` stores one `PDF_TEXT` segment per
  non-empty page (respecting an optional `page_start`/`page_end` range) and, when
  the per-course visual switch is on, OCRs pages with `<20` native characters via
  `render_page_image` + shared `TesseractOcr` under `ml_lock`, storing
  `SegmentKind.OCR` with page locator (per-page render/OCR failures degrade);
  `AudioProcessor` transcribes uploaded audio via the transcriber under `ml_lock`
  into `TRANSCRIPT` segments (missing transcriber/empty result -> `PermanentError`);
  `TextProcessor`/`split_text_chunks` split Markdown/text at headings/paragraphs
  into `TEXT` segments with 1-based section locators (max 4000 chars);
  `ArticleProcessor` fetches an article and splits text into `TEXT` segments.
  `transcript.py` parses VTT, dedupes rolling captions, quality gate (WPM >= 30,
  bracket ratio <= 0.3); `asr.py` implements local Parakeet TDT 0.6B v2 and
  `download_asr_model(model_dir, progress_callback=None)` streams files while
  invoking `(downloaded_bytes, total_bytes)` with cumulative/skipped bytes;
  `visual.py` samples fixed-interval frames and runs Tesseract OCR.
- `courses/extraction.py`: `LessonExtractor` owns one-batch-one-send whole-content
  extraction (numbered lessons `1. …`, `2. …` in plain prose with optional
  subject/web reference); `_full_content` prefers document segments (`PDF_TEXT`
  and uploaded text/web-article `TEXT`) joined in locator order (reported as
  book-like lessons), else joins `TRANSCRIPT`/`OCR` by start time; `_ground_ref`
  emits page-based `SourceCitation` for document kinds (`PDF`, `TEXT_FILE`,
  `WEB_ARTICLE`) and timestamp citations for media/audio. Batch cap `_MAX_BATCH_CHARS=600_000` split into
  consecutive combined calls, single-lesson block cap `_MAX_CONTENT_CHARS=300_000`,
  failed combined call falls back to per-lesson calls; model returns 2-6
  curriculum topics with 1-3 major subtopics per lesson/source
  (`MAX_SUBTOPICS_PER_SOURCE=3`), app maps lesson numbers back to sources and
  grounds each subtopic by word overlap to a segment timestamp/page (first segment
  fallback when no overlap; none when the source has no segments); extract
  markers in `sources.metadata_json` carry `PROMPT_VERSION`; a marker from any
  version means "already extracted" while the course has topics; research helpers (`_meaningful_subject`, cached `_research_reference`,
  `_lookup_terms`, `_complete_extraction` model-requested follow-up). All
  progress/cancel go through injected callbacks.
- `courses/build.py`: `CourseBuilder` orchestrates extract → merge → outline →
  notes/quiz; keeps no mutable per-run callback attributes: each call enters a
  thread-local `_BuildContext` (`_run_scope`) holding progress/cancel callbacks
  plus a `local_cancel` event shared by the notes/quiz worker subtrees. Notes and
  quiz run concurrently (2 threads) via `_parallel_notes_quiz`; on first failure
  it sets `local_cancel` so the sibling exits at its next checkpoint, then
  re-raises the original error. `build_in_batches(..., progress=...)` scales each
  batch's local progress into 100 sub-units per batch and prefixes messages with
  `Batch i/N:`; `regenerate` runs notes/quiz over all existing topic ids without
  extraction/merge/outline. `preview_topic_regenerate(course_id, topic_id)`
  generates a proposed note + questions for one topic without writing anything
  (raises LookupError unknown topic, ValueError topic without subtopics).
  Compatibility delegates retain old method names on the builder (delegating to
  `LessonExtractor`). `extend`/`fill_gaps` remain available to `/quiz/extension`
  and `/quiz/gapfill` (now surfaced in CoveragePanel). Manual preservation:
  notes batches 4 topics/call, `_PARALLEL_NOTES=3` calls at a time (workers only call
  the model; all database access stays on the stage thread); quiz batches 10 topics/call with per-topic
  fallback (`_PARALLEL_CALLS=5`); touched-topic question deletion uses
  `delete_for_topic(..., preserve_manual=True)`; `_generate_notes` loads
  `NotesRepository.manual_topic_ids(course_id)` and skips manually edited topics
  (`edited_at` set) before computing excerpts or calling the LLM, logging the
  skipped count at INFO; generated note upserts skip edited notes too.
  Per-build model/thinking overrides apply only to that build: the
  web layer constructs a dedicated per-run `CourseBuilder` + LLM adapter
  (`_new_llm(model, thinking)`) inside `BuildManager._run_build`; builds remain
  serialized by `BuildManager._execution_lock` for SQLite write politeness,
  while live request handlers use `runtime_llm` built from saved/default
  settings.
- `courses/merger.py`: plan-then-apply merge; embeddings batched (existing topics
  + extracted topics), batch LLM match proposals with title/summary/excerpts,
  title near-match judge, cosine auto-link/judge band, up to `merge_max_links`
  links per extracted topic, regeneration batched 10 matched topics/call with
  per-topic fallback; unmatched/new topics stored directly; subtopics validated
  against allowed sources, normalized duplicates union coverage/refs, summaries
  fall back to existing, grounded after merge; single apply transaction. Module
  default thresholds (`AUTO_LINK=0.65`, `JUDGE_LINK=0.35`) are tuned for offline
  stub hashed embeddings; web wiring passes Settings values (`0.88` / `0.75`).
- `courses/outline.py`: deterministic default sorts by earliest subtopic ref
  (source insertion order, then timestamp/page), falling back to coverage order;
  `outline_mode="llm"` asks for an `OutlineSchema` permutation, accepting only an
  exact permutation, otherwise deterministic.
- `courses/coverage.py`: pure `build_coverage(topics, sources)` returning
  `sources`, per-topic subtopics with `covered_by`/`missing`, `gaps_by_source`,
  `single_source_subtopics`, and `source_ids` (no I/O; backs
  `GET /api/courses/{id}/coverage`).
- `llm/`: `GatewayLLM` over HTTP (`base_url` default
  `https://opencode.ai/inference/go`; chat `/openai/v1/chat/completions`,
  embeddings `/openai/v1/embeddings`, catalog `/v1/models`). OpenCode Zen is the
  only supported provider today; the adapter stays behind `LLMPort` so other
  providers would be additive. Bearer auth,
  `x-opencode-session` only on `*.opencode.ai` hosts, JSON-object mode on
  OpenCode hosts, Pydantic validation with 2 repair attempts, retry 429/5xx/
  timeouts honoring `Retry-After`, per-task model resolution/usage tracking,
  capability-gated reasoning effort mapped from thinking mode, fallback stripping
  rejected `reasoning_effort`/`json_schema` once; no response cache. `RuntimeLLM`
  rebuilds the adapter when settings change. Prompt builders live in single
  `llm/prompts.py` with `PROMPT_VERSION = "2026-12-21"` (unchanged; ask and
  diagram-repair helpers do not alter existing stage contracts).
- `notes/generator.py`: deep notes with required `sections` (min 1) and
  `examples` (min 1), plus summary/key_points/optional diagram; loose string
  entries coerced; prompt forbids citations/timestamps/source ids; timestamps
  discarded, gaps computed internally for gap-fill only; diagram validated
  structurally and, if invalid, repaired with one focused `DiagramSchema` call
  (`diagram_repair_messages`); if still invalid/empty or `ValidationError`, the
  diagram is dropped while validated prose/summary/sections/examples/key points
  stay verbatim (no whole-note retry); batched notes fallback per topic; existing
  note passed as revision context.
- `quiz/generator.py`: mixed-type generation (mostly MCQ, some true/false,
  occasional short answer; difficulty 1-3), per-item validation/drop, true/false
  normalized to `("True","False")`, short answers drop options, source_ref always
  `None`, embedding dedupe against bank (cosine >= 0.9, best-effort) + DB
  `content_hash`; extension/gap-fill generation.
- `quiz/sampler.py`: seeded weighted sampling without replacement (Efraimidis–
  Spirakis `u ** (1 / weight)`), weight `1 + 3*(unseen) + 2*(wrong>0) +
  1/(1+times_seen)`, recent-session exclusion when enough fresh questions
  remain; option shuffle permutations stored; answer matched by text.
- `quiz/scheduler.py` + `quiz/flashcards.py`: retained legacy SM-2-style
  scheduling helpers (`ReviewRating` 0 Again/1 Hard/2 Good/3 Easy mapped to
  qualities 1/3/4/5; `schedule_review` updates ease (SM-2 formula, 1.3 floor),
  resets repetitions and interval to 1 day on quality <3, otherwise 1 then 6
  then `interval*ease`; `next_review_at` UTC ISO; `is_due` true when
  unset/unparseable or <= now; `rating_from_result(correct, confidence)` -> Again
  incorrect, Hard for guessed/unsure correct, Easy for sure correct, else Good,
  retained for legacy routes/tests only and no longer invoked on session
  submit). `build_flashcards(topics, notes, questions)` deterministically derives
  cards (id `note:<tid>:kp:<n>`, `note:<tid>:sec:<n>`, `question:<qid>`) from
  note key points, note section headings/bodies, and quiz questions, deduping
  on front+back without LLM calls.
- `research/web.py`: `WebResearcher` keyless fail-open lookup (DuckDuckGo
  Instant Answer then Stack Exchange search, 6 s timeout, bounded text);
  `reference(subject, context)` builds up to two queries (subject programming for
  code-like content + context terms, cached per subject per builder);
  generic/empty subject falls back to content-derived terms (`__content__` key).
  Model-requested `research_terms` (<=3) resolved via `lookup()` and fed into one
  follow-up extraction call; never fails extraction.
- `research/retrieval.py` + `research/ask.py`: hybrid retrieval of real segments
  (FTS5 query scoped to course, optional topic source filter, LIKE fallback when
  too few hits, deleted-source safe, max 6 chunks with formatted `ts`/page
  locators); `answer_course_question` returns an honest ungrounded answer with
  zero LLM calls when no segments match, otherwise one `task="ask"` call using
  `ask_course_messages` + `AskCourseSchema`, then verifies each claimed citation
  by `segment_id` or `source_id` (+ ts/page preference) against the supplied
  chunks, dropping hallucinated/unsupplied citations (`grounded: true`).
- `render/`: pure renderers over domain objects — `markdown.py`
  (`render_notes` summary/sections/examples/key points/optional Mermaid and
  `render_quiz` grouped answers-collapsed quiz), `html.py` (self-contained
  printable HTML with inline CSS and escaped text), `docx.py` (dependency-free
  minimal OOXML ZIP with `word/document.xml`, styles, content types),
  `anki.py` (`render_anki` CSV / `render_anki_tsv` TSV with front/back/tags rows
  for questions and note cards), `obsidian.py` (ZIP vault with YAML
  frontmatter, `Index.md`, wikilinks, sanitized filenames). All escape text and
  carry no external assets.
- `web/`: FastAPI app split into focused modules. `app.py` is composition only:
  `create_app(settings, youtube, visual, transcriber, llm, researcher)` wires the
  `AppContainer` via `web/deps.py` (`build_container`, `create_run_llm`,
  `sync_gateway_models`), keeps `app.state.*` attributes/closures for tests,
  configures logging, mounts static/SPA, installs CSRF + access-log middleware
  and exception handlers (`LookupError`/HTTPException/`ValueError`/`ConfigError`),
  and registers all routers. Lifespan marks stale `build_runs` `running` rows
  failed, releases orphaned job claims/workers, runs the subtitle/download
  supervisor, playlist feeder (publishes `playlist.batch` only; never builds),
  fixed ML pool, startup gateway catalog sync, and bounded graceful shutdown.
  `deps.py` constructs repos, processors (video/local video/PDF/audio/text/
  article) with one shared `ml_lock`, `TesseractOcr`, `Worker`s with
  `on_event` publishing `job.updated`, playlist feeder deps, `BuildManager`,
  runtime LLM wrapper, ASR download progress state, and model-catalog helpers.
  `serializers.py` maps sources/jobs/questions/topics/notes/batches/review
  states to JSON and owns `_answers_match`. `builds.py` `BuildManager` owns
  per-course build threads, global execution lock, cancel events, in-memory
  progress snapshots (five weighted build stages extract 30/merge 15/outline
  5/notes 25/quiz 25; regenerate notes 50/quiz 50), persisted `build_runs`
  lifecycle (start/progress/finish with usage from `usage_by_task`, steps,
  counts; persistence errors never block builds), SSE publishing, finished
  snapshot TTL 25 s/prune 600 s, model validation/catalog sync, and explicit
  model required in route body; snapshots include `current_stage` plus
  `elapsed_seconds`/`eta_seconds` derived from `started_ts`/`finished_ts`
  (ETA only while running and percent >= 5); `regenerate` runs notes/quiz over
  existing topic ids without extraction/reset and never clears markers.
  `progress.py` classifies session scopes (`classify_session_scope`), derives
  topics/questions/status/mastery/manual completion, scope-aware quiz aggregates
  (full-course, mixed-sample, single-topic) scoring submitted sessions from
  frozen result snapshots with legacy re-grade fallback, course progress/history
  with `last_studied_at` and `remaining_read_minutes`, lightweight course
  summary, generation freshness (`needs_rebuild`, `manual_notes`), and
  `topic_status_data` (manual completions make topics/course complete without
  changing accuracy/mastery). `quiz.py` counts/filters missed/unseen from
  latest-attempt mastery, normalizes an all-topics selection to the
  whole-course scope, and serves `/mistakes`; `sessions.py` persists answers +
  frozen `results_json` snapshots and navigator state (`current_index`/`flags`)
  with latest-attempt mastery only (no automatic SM-2/activity);
  `reviews.py` and `flashcards.py` keep legacy review routes, custom-card
  creation, and optional clock injection. `media.py` streams uploads under
  `max_upload_bytes`
  (content-addressed video/audio/text blobs, PDF moved to
  `data/<source>/book.pdf`, sidecar VTT, allowed suffix sets), resolves local
  paths inside `data_dir` for `source_file_url`/file serving (PDF/video/audio/
  text/local uploads/web-article None), removes source artifact dirs, registers
  playlist chunks, saves playlist URLs via `PlaylistRepository` on select,
  creates/chunks `playlist_batches`, and implements store_pdf/video/audio/
  text/article helpers. `events.py` has bounded `EventBroker`
  subscribe/unsubscribe/publish with course filtering/drop-oldest and
  `format_sse`. Routers live in `web/routers/` (`courses`, `sources`, `builds`,
  `quiz`, `sessions`, `settings`, `events`, `reviews`, `flashcards`,
  `annotations`, `coverage`, `playlists`, `bookmarks`, `search`, `curation`,
  `spa`) behind `build_*_router(container)` factories; `spa.py` handles
  health/favicon/legacy redirects/SPA shell with true 404 status.
  Settings save semantics (`model` omitted keeps, `""` clears, never
  auto-selects) and explanation cache clearing only on key/model change remain;
  `GET /api/settings` also returns enriched chat `model_catalog`
  (`id,label,reasoning,efforts,vision,free,context`, catalog filtered to chat
  models with reasoning vision/free/context derived), `POST /api/settings`
  persists/rebuilds; `GET /api/asr/model/status` includes byte progress/percent/
  ETA; download runs on a daemon thread with progress callback clamped/revised.
  Course detail derives statuses once (`topic_status_data` ->
  `course_progress(precomputed=...)`); course list uses `course_summary`.
  Builds persist and publish SSE events; completed/failed/cancelled snapshots
  are served from memory and history from `build_runs`; upload caps, PDF range
  validation, SSRF-guarded article add, duplicate YouTube rejection on
  add/select, and full-course import
  (`import_course` validates `/1` or `/2`, maps all ids, restores
  sources/segments/topics/notes/questions/stats/sessions including result
  snapshots/current_index/flags/bookmarks, cleans up partial course on failure).
  Curation routes delegate to `CurationRepository` and
  `CourseBuilder.preview_topic_regenerate`; search/bookmarks/annotations/
  coverage/playlists routes delegate to their repos/pure helpers; legacy
  reviews/flashcards routes delegate to `ReviewRepository`/`FlashcardRepository`
  and pure helpers; SSE publishes `build.*`, `job.updated`, `playlist.batch`.
  `GET /api/courses/{id}` remains lightweight; SPA fetches `/notes` separately,
  refreshes notes live on a throttled ~2 s loop while a build writes notes,
  surfaces notes fetch errors with Retry, refreshes notes/quiz counts when builds
  finish, and subscribes to SSE (fallback polls only while disconnected and not
  hidden).
- SPA (`webui/src`): React Router (basename `/app`) pages Dashboard (`/`),
  CoursePage (`/courses/:courseId`), SelectPage (`/courses/:courseId/select`),
  QuizPage (`/courses/:courseId/quiz`), FlashcardsPage
  (`/courses/:courseId/flashcards`), SessionPage (`/sessions/:sessionId`),
  ResultsPage (`/sessions/:sessionId/results`), SettingsPage (`/settings`),
  NotFoundPage (`/404`); `/courses/:id/notes` redirects to `/courses/:id`.
  `main.tsx` imports bundled `@fontsource-variable/inter` (+italic),
  `jetbrains-mono` (+italic), `newsreader` (+italic), and `katex/dist/katex.min.css`
  locally (no CDN), applies theme before first paint from localStorage
  `cg-theme` or system `prefers-color-scheme`, mounts `<BrowserRouter
  basename="/app">`. `App.tsx` wraps `<MotionConfig reducedMotion="user">` and
  `<ToastProvider>`, refreshes gateway catalog once on mount
  (`api.refreshModels`, failures ignored), renders a "Skip to content" link and
  a header with brand, discoverable search trigger (`Search courses & notes…` +
  `Ctrl K` on md+, icon-only on mobile; dispatches `cg:open-command`), primary
  nav (`Courses`/`Settings` inside a `LayoutGroup` with a shared-`layoutId`
  sliding active pill and `aria-current`), a HelpButton (lucide `HelpCircle`,
  opens `ShortcutHelp`, `aria-keyshortcuts="?"`) beside the theme toggle (lucide
  icons; Courses active on `/`, `/courses...`, `/sessions...`), route-driven
  `document.title` and scroll reset, routed content inside a keyed
  `PageTransition` (the library is in the main bundle; every other page is a
  `React.lazy` chunk behind one `Suspense` spinner), `BuildDock`, `CommandPalette` (Ctrl/Cmd+K), `ShortcutHelp`
  (portal `AnimatedModal` with global `?` toggle via `shouldToggleShortcutHelp`
  ignoring typing targets, modifier chords, key repeats, already-handled events,
  and other open dialogs/menus; groups Global/Reader/Flashcards/Quiz, Tab focus
  trap, focus restore), and footer. **Motion system**
  (`components/motion.tsx`, Framer Motion): exports `EASE_OUT_EXPO`,
  `DURATION_MICRO`/`DURATION_PANEL`/`DURATION_RING`, `PageTransition`,
  `StaggerGrid`/`StaggerItem`, `SlideOver`, `AnimatedModal` (portal-mounted,
  Escape/scroll-lock aware), `CountUp` (animates from 0 to the final value;
  while counting the visual counter is `aria-hidden` with the final value in an
  `sr-only` span), `MasteryRing` (animated SVG ring with gradient stroke and
  `role="img"` label), and `layoutId` `SlidingPill`/`SlidingUnderline` controls;
  every primitive honors reduced motion. `CountUp` is used only on the results
  page. CSS feedback classes: `.animate-nudge` (wrong pick), `.tick-draw` (right
  answer), `.animate-bar` (topic bars, 70 ms apart). `courseTheme.ts` exports `STATUS_META`,
  deterministic `coursePalette` (12 curated `{from, mid, to}` palettes; `mid` is
  a backward-compatible extra) and `coursePattern` (10 SVG data-URI overlays:
  diagonal lines, dots, concentric rings, diamonds, plus, waves, grid corner,
  weave, topographic lines, concentric arcs), `monogram`, and last-visited
  helpers (`cg-last-visited:<courseId>`, read/record/clear/latest). The library's Open
  and Practice buttons update only the visit time; without `?topic=` the course page
  reopens the saved topic, then falls back to the first one.
  **Toasts** (`ToastProvider.tsx`): fixed top-right `aria-live="polite"` queue of at most
  three non-shifting toasts (tones success/info/error with
  `role="alert"` for errors, optional action button) animated with
  `AnimatePresence`/motion; auto-dismiss (4 s default, 6 s when actionable,
  7 s for errors) is driven by a deadline-based countdown bar that pauses on hover or
  focus-within; reduced motion skips the rAF paint loop and bar entirely while
  the timeout still dismisses. `pushToast`/`dismissToast`/`ToastInput` API is
  unchanged; used for transient feedback across Settings, Dashboard, CoursePage
  hooks, and feature panels; `ui.tsx` still provides ErrorBanner/NoticeBanner/
  ProgressBar/Skeleton/Spinner/EmptyState, etc.
  **Dashboard** (`Dashboard.tsx` +
  `components/dashboard/{CourseCard,CourseMenu,CompactCourseRow,LibraryFilters,CreateCourseModal,ActiveBuildsStrip,ContinueCard,EmptyLibraryOnboarding}.tsx`
  + `coverPresets.ts`, `librarySignals.ts`):
  loads `/api/courses`, recent builds (`api.activeBuilds`), and the settings
  configured flag; zero `/api/reviews/due` calls, no due/streak/stats strip, and
  no cross-course quiz averages (never reads deprecated `best_score`). Compact
  header (`Your courses`, `N courses · M sources · K topics`,
  `Import`, `+ New course` opening `CreateCourseModal` via
  `AnimatedModal`; empty library also shows a 4-step onboarding card). Listens
  for `cg:new-course` from CommandPalette. `ActiveBuildsStrip` renders only when
  at least one build is running. `ContinueCard` (prominent Continue learning
  banner) renders only when a real last-visited topic still exists or a draft
  session exists; progress is fetched only for the last-visited course and
  courses with `has_draft_session`, archived courses participate only in the
  Archived tab, and it shows cover preset/pattern, completed-topic progress bar,
  relative visit time, and Resume topic / Resume quiz / Open course actions.
  `LibraryToolbar` provides tabs All / In Progress / Completed / Favorites /
  Processing / Failed / Archived with counts, folder chips when any course has a
  folder, search, sort Recent/Name/Most mastered (`mastery_pct`, null last)/Most
  topics/Most sources, Grid/List toggle persisted in localStorage
  `cg-library-view`, and refresh. `deriveCourseSignals` (`librarySignals.ts`)
  combines active job counts and recent builds into processing/failed signals;
  `formatRemainingReading` and `formatLastStudied` produce relative/readable
  labels. Grid cards in `StaggerGrid`/`StaggerItem` (stagger only for first 6;
  `max-w-md` single-course layout): `h-24` cover using `coverGradientFor` (7
  cover presets indigo/emerald/rose/amber/violet/teal/slate or deterministic
  palette) + pattern with `motion-safe` hover drift/sheen, monogram, status
  chip, favorite/pin indicators, conditional `Draft quiz` pill, folder chip,
  failed-signal rose left border + "N failed" badge; title + topic/source/
  question metadata; complete-topics progress bar + `mastery_pct% mastered`
  (`—` when null); `Full quiz: X% best` or `No full quiz yet` plus
  conditional `Missed: N` / `Unseen: N`, remaining reading time, and last
  studied; footer Open (primary), Practice (when `topic_count > 0`), and
  overflow `CourseMenu`. List view renders `CompactCourseRow` rows (dense
  title/status/folder/processing/failed indicators, progress/reading/last
  studied metadata, Open/Practice, same overflow menu). `CourseMenu` actions:
  Flashcards, JSON backup export, Favorite/Unfavorite, Pin/Unpin, inline Rename
  (`PATCH title`), Move to folder (suggested known folders), Archive/Unarchive,
  cover-color preset swatches including Auto, and two-step inline Delete
  confirmation (`onUpdate`/`onDelete` delegate mutations; animated, roving
  keyboard focus, Escape/outside-click close). Archived courses are excluded
  from non-Archived tabs and Continue resolution. Empty library shows workflow
  steps. `CreateCourseModal` + `creation/draft.ts` + `MaterialComposer` stage
  mixed materials (YouTube/PDF/video/website/audio/text), drag-drop
  auto-detection/classification, title heuristics from file names and URLs,
  canonical duplicate detection, PDF page ranges, optional video captions,
  local object-URL PDF/video previews (revoked on close/unmount), inline
  validation errors for item/queue/draft, collapsed Advanced OCR options
  (enabled/timing/height) prefilled from `cg-create-prefs` and remembered. On
  submit it first queues whatever is still typed in the composer (`onPendingChange`),
  so a pasted link is never dropped, then creates the course, applies OCR prefs, sequentially adds staged
  materials with per-item progress and a failure summary, toasts results, calls
  `onCreated` (records visit, refreshes library, navigates) — or for a YouTube
  playlist hands off to `/courses/:id/select?url=...` with route state
  `{items, url}` (one playlist handoff per creation; extra playlist materials
  are reported for later selection from the course). Import in the header feeds
  `api.importCourse`; delete clears the last-visited pointer and reloads.
  **CommandPalette** (`CommandPalette.tsx`): exports
  `OPEN_COMMAND_EVENT = "cg:open-command"`; toggles on Cmd/Ctrl+K or that window
  event with capture listeners, focus/body-scroll lock, focus trap,
  Escape/backdrop close; overlay animated via `AnimatePresence`/motion; quick
  actions New course (navigates `/` + dispatches `cg:new-course`), Toggle dark
  mode (`onToggleTheme` from App), Open Settings, Jump to Practice; debounced
  (200 ms) `api.search` grouped Courses, Topics & Notes, Questions, Transcripts
  with stale-response guards; renders only literal `<mark>` snippets as
  highlights (escaped text otherwise); arrow/Enter navigation + click; hit routing
  to course reader `?topic=` (segments/topics/notes/questions) or course root;
  error panel with retry; ARIA combobox/listbox.
  **CoursePage** (`CoursePage.tsx`, orchestration only): composes hooks
  `useCourseData` (URL sync `?tab=`/`?topic=<id>` using `courseTabs.ts`:
  `parseCourseView` accepts learn/materials/generate/practice/more and maps
  legacy `?tab=sources` -> materials, `?tab=settings` -> generate; legacy values
  are normalized in place and replace for tab/push for topic; Learn is the
  default tab so `tab` is omitted unless `?tab=learn` was explicit
  (`tabParamForView`); loads detail, notes with `notesLoading`/
  `notesError`/`retryNotes`, quiz counts; header refresh calls `refreshAll` so
  detail + notes + quiz counts reload together; SSE subscriptions coalescing progress
  refreshes (250 ms), build lifecycle refreshes notes/quiz counts/history key
  and pushes completion/failure toasts, fallback 2 s detail polling only while
  active work exists and SSE is disconnected and tab visible; one-shot
  location-state notice becomes a toast; live notes refresh throttled to at
  most one ~2 s request while a build writes notes with pending refresh cleanup
  on build end; Smart Quick Setup when empty course with no explicit
  `?tab=learn`; selected topic fallback/prev/next), `useCourseBuild` (refreshes
  settings/catalog on mount/after failure, saved model/thinking, never
  auto-substitutes an absent saved model and filters stale unlisted saved
  defaults out of both the picker and the fallback prompt (`usableSavedModel`);
  Build/Regenerate send explicit model+thinking+mode; model-missing prompt
  offers the saved default only when it is still listed; auto-build
  flag waits for source processing to settle then builds; catalog refresh +
  stale selection clear on failed snapshot), `useCourseMaterials` (add-tab
  state YouTube/PDF/video, uploads, source search/state filter done/active/dead,
  retry/delete/retry-dead, visual toggle/timing/height/Add pictures, Quick Setup
  add/build helpers, enable-visual-and-retry), and `useCourseReader` (Focus
  Mode, SQLite bookmark load + one-time legacy `cg-bookmarks:<courseId>`
  migration then localStorage removal, optimistic bookmark toggle rollback on
  failure, bookmark-only + full-text topic/note search, scroll-spy integration,
  last-visited recording, records the displayed not_started topic's first open
  via `api.markTopicViewed` (ref guards duplicate POSTs per topic; success
  reloads course detail; failure leaves it retryable), scroll-to-top on topic
  switch, keyboard shortcuts F/[/]/K/J ignoring inputs/modals, `Quiz this topic`
  session with topic question count, `?topic=` persistence, sources jump,
  open-visual-settings scroll). Composes `CourseHeader` (breadcrumb, monogram,
  title, status/building/cancelling/dead chips, `completed/topic_count topics
  complete · mastery_pct% mastered` with `— mastered` when null,
  `Full quiz best X%` only when `full_quiz_best_score !== null`, optional
  question count, never `best_score`; Flashcards/Curate/ExportMenu/Practice/
  Refresh, Learn/Materials/Generate/Practice/More tabs via `SlidingUnderline`
  with horizontal scroll on narrow screens), `CourseStatusStrip` (running slim
  BuildStepper/cancel AI-generation strip with View details link when not on
  Generate; readiness "N of M sources ready" + processing/failed/batch counts +
  Auto-build switch + Build/Rebuild now; recovery cards from `errorDiagnosis`
  classifying ASR, scanned PDF (Enable Visual OCR & retry / settings),
  rate-limit, generic errors listing failed source titles/errors with a group
  Retry N failed action; `GenerationCard` adds per-source Retry), `TopicSidebar`/`TopicMobileDisclosure` (curriculum
  progress, search, bookmark filter, per-topic mastery `mastered/total · %` with
  green check at 100%, `Started` even before any answer after a topic open
  (backend status), `New`/`No questions` states, `TopicQuizTag` `Quiz X%` from
  `topic_quiz_best_score`, collapsible topic groups above 12 topics in chunks of
  10 persisted per course in `cg-topic-groups:<courseId>` (active topic's group
  auto-expands; filtered views stay flat), keyboard hints), `TopicReader`
  (toolbar Mark complete/Completed optimistic toggle with rollback and
  `onTopicStatusChanged` refresh, Bookmark/Ask/Flashcards/prev/next/Focus
  (Flashcards link passes `?topic=<topic.id>` so the deck opens scoped to the
  active topic); heading/summary/reading time/status/accuracy/manual-complete
  chip; `NoteSearch` in-note search with match count/dropdown/jump/Esc;
  `NoteBody` inside selection-capturing wrapper with `SelectionPopover`
  (Highlight 5 colors + optional note, Explain/Simplify via grounded
  `askCourse` with inline answer/citations, Ask handoff, Card form via
  `createCustomFlashcard`, Copy), `PersonalNotesPanel` (loads/saves
  `/personal-note`, 900 ms debounced autosave + Save button, failure Retry
  without retry loops, separate from AI notes), lazy `TopicReferences`
  (clicking a reference opens `SourcePlayer` via `onOpenReference`, with an
  adjacent new-tab `ref.url` link when present); `HighlightsPanel` with 5-color
  editing and Ask hook; mastery card (`Complete` at 100% or manually complete,
  `In progress` says to get every question right to complete) + Quiz this
  topic; `TopicExtendQuestions` compact "Generate more questions" disclosure
  calling `api.extendQuiz` and refreshing; prev/next nav; reading-position
  restore/save via `readingPosition.ts` in `cg-scroll:<courseId>` throttled
  300 ms and flushed on topic switch/unmount; notes error card with Retry),
  `ReaderRail` (scroll-spy On this page TOC + key-takeaways/sources jumps),
  `QuickSetup` (URL or drag/choose PDF/video staging; Build course = add then
  arm auto-build; Add without building; settings/materials link),
  `EmptyCourseState`, `ModelFallbackModal` (animated portal dialog via
  AnimatePresence/motion "Cannot find model", Yes use default/Cancel, Esc),
  `MaterialCard` (open-by-default collapsible Sources panel first with processed/failed
  counts, search/state filters, progress bar, per-source stage badges and
  open/retry/delete actions; add-material forms below with YouTube/PDF/video
  tabs, page range fields, `PdfTocPicker` shown for selected PDF; `refreshAll`
  after chapter uploads), `AdditionalSourceForms`
  (Audio / Markdown-text / Web-article tabs with validation/drag-drop),
  `PlaylistSyncPanel` (saved playlists check + per-playlist new items/
  thumbnails, errors, navigate to selection with new items), `VisualCard`,
  `BuildCard` (floating-popover ModelCombobox listing model names, thinking,
  Build/Regenerate/Use default/Cancel,
  Save as default with inline notice/error, and a line saying what Regenerate
  keeps, using the `manualNotes` count), `GenerationCard` (freshness counters + `manual_notes` note + rebuild +
  backup link + live AI-generation BuildStepper/cancel + failed-build recovery +
  failed source titles/errors with Retry failed or per-source Retry),
  `BuildHistoryPanel` (collapsible recent runs with status/mode/model/thinking/
  timestamps/message/error/counts/token total/step markers, refreshKey from
  hook), `CoveragePanel` (matrix/gaps/single-source ideas + gap-fill/extension
  forms), `CoursePracticeTab` (Practice tab: parallel `getProgress` +
  `getMistakes` with independent loading/error/retry, quick links Practice
  quiz/Flashcards/Weak topics/Missed, MasteryRing + study stats incl. full quiz
  best/latest, sessions submitted, missed questions, recent attempts with scope
  pills and Review/Resume links, mistake notebook cards with topic title,
  times-seen chip, prompt/answer/why and Review notes link), `CourseMetadataCard`
  (More tab: topics complete, questions, mastery, last studied, reading left,
  manual edited notes, Visual OCR, prompt version, Global Settings link), and
  `CourseBackupCard` (More tab export grid: JSON backup, Markdown notes/quiz,
  printable HTML, DOCX, Anki TSV, Obsidian ZIP), plus overlays `CurationPanel`
  (animated portal slide-over via AnimatePresence/motion with tabs
  Topics/Note/Questions/Regenerate: topic metadata, reorder, merge, delete;
  manual note create/edit preserving omitted fields; question edit/flag/delete;
  preview-then-accept single-topic regeneration with Current vs Proposed columns;
  actionable config error cards), `AskDrawer` (animated portal drawer, new chat,
  follow-up thread_id, citation chips opening the source player, actionable
  config card, Esc/backdrop close), and animated portal-mounted `SourcePlayer`
  (voice/video/PDF/YouTube/iframe logic: side-by-side right-hand panel on
  wide screens / bottom dock toggle persisted in `cg-source-dock`, HTML5
  `<video>`/`<audio>` seek to `ts` + autoplay, YouTube no-cookie embed with
  `start`, PDF iframe `#page=`, article/text external links, open-in-new-tab
  with `#t=`/`#page=`, media error fallback, Esc close unless typing).
  `useScrollSpy` observes `note-section-{i}` with IntersectionObserver, and
  `useNoteSelection` captures note selections (min 3 chars, max 500, nearest
  section index, mouse + touch/pen `selectionchange`/`touchend`/non-mouse
  `pointerup`, blocked inside inputs/dialogs, dismiss on scroll/outside/topic
  switch). `ShortcutHelp`/HelpButton expose the reference; `noteSearchLogic.ts`
  powers in-note matches. Route overlays dispatch toasts via `useToast`.
  **Learn reader rendering**: `NoteBody` overview lead, reading time, in-topic
  TOC anchors `note-section-{i}`/key-takeaways, sections, worked examples, key
  points, optional diagram rendered via `MermaidDiagram`; `ReaderControls` (`Aa`
  S/M/L + Sans/Serif persisted `cg-reader-prefs`); `ReadingProgress` top bar.
  `NoteProse` uses react-markdown + remark-gfm + remark-math + rehype-katex with
  curated highlight.js grammars (registered languages include bash/c/cpp/csharp/
  css/diff/go/java/javascript/json/kotlin/markdown/php/powershell/python/ruby/
  rust/sql/typescript/xml/yaml; fenced code gets language label + copy button;
  unfenced `looksLikeCode` snippets are fenced; code blocks over 12 lines start
  collapsed with "Show more"/"Show less" via `collapseCodeLines` — only the
  visible slice is highlighted), GitHub callouts parsed via `splitCallouts`
  (`note-callout-{note,tip,important,warning,caution}`), GFM tables wrapped in
  `.note-table-wrap` horizontal scroll with an Expand button opening a portal
  wide scrollable modal (scroll lock, Escape/Close), URL transform allowing only
  http/https/mailto/in-page anchors, external links target `_blank` +
  `rel=noreferrer noopener`, `useCopyFeedback` transient "Copy failed"/"Copied".
  `MermaidDiagram`: lazy `import("mermaid")` once,
  `initialize({ startOnLoad:false, securityLevel:"strict", themeVariables from
  live CSS tokens })`, MutationObserver on `[data-theme]` re-renders; loading
  spinner, parse-error fallback showing raw source with Copy Source; rendered
  figure with hover toolbar (Zoom opens lightbox with zoom limits 0.5–4,
  +/-/0 keys, wheel/pinch + Ctrl wheel, double-click, Esc/backdrop close; native
  Fullscreen toggle with graceful fallback; Reset; Download SVG via `Blob` URL
  filename `diagram-<caption>.svg`/`diagram.svg`; Copy SVG; Copy Source; Toggle
  source), caption.
  **SelectPage** (`SelectPage.tsx`): playlist items with lazy 16:9 thumbnails
  + placeholder on error, title search, Hide Shorts (<120 s)/Long lessons
  (>900 s) filters, range-select input parsing `1,3,5-8`-style spec (mirrors
  backend parser with errors), sessionStorage `cg-select:<courseId>` storing
  items/url/selectedIds, accepts route state `{items, url}` or `?url=` handoff
  from CreateCourseModal (prefers route-state items, else cached snapshot only
  when it belongs to the requested URL), already-in-course detection by parsing
  video ids from course sources (disabled badges, existing count, selection
  cleanup), header/summary show total playlist duration and selected duration,
  select all/clear/summary sticky bar, submits `api.selectYouTube` then
  navigates to the course; server batching default. **SettingsPage** (`SettingsPage.tsx`):
  URL-synced tabs `?tab=gateway|stt|data|usage` (gateway default omits param)
  rendered as a wrapping `SlidingPill` tab bar; Gateway & Models status cards (key configured/not, saved model or "No model
  selected", env key present/not), form with API key input (blank keeps),
  searchable floating-popover `ModelCombobox` (portaled fixed menu at least
  30rem wide, model names only, keyboard nav) populated from
  `status.model_catalog` falling back to raw ids, thinking select, "No model
  selected" clear behavior (no
  auto-substitution), Save via `api.saveSettings` + success toast, Refresh
  catalog button; Speech-to-Text tab shows ASR provider/dir/installed/
  downloading/error, byte progress/total, percent, ETA, ProgressBar, download
  button/polling every second while downloading; Defaults & Data tab resets
  `cg-reader-prefs` via toast and documents SQLite/settings/media/log paths;
  Usage tab lazily loads `/api/telemetry/usage`, token totals by model and
  model+task table, average build duration, Refresh/error/empty states.
  **FlashcardsPage** (`FlashcardsPage.tsx`): loads deck + course detail (deck
  includes selection-created custom cards appended after deterministic cards);
  always opens on filter `All cards`; filters `All cards` / `Needs review` (cards last
  self-rated Again/Hard, `last_rating` 0/1) / `Unseen` (never rated,
  `last_rating === null`, with `repetitions === 0` fallback when `last_rating`
  is absent); quiet header `N cards · N needs review · N unseen`; `?topic=<id>`
  seeds the initial topic filter when matched against deck card topic ids (else
  All topics) and filter/topic/shuffle changes keep the query in sync
  (`replace: true`) without refetching; topic selector (when >1 topic),
  client-side Shuffle toggle, progress bar; Framer Motion spring 3D flip
  (`stiffness: 260, damping: 24`, `preserve-3d`; instant under reduced motion)
  and directional `AnimatePresence mode="wait"` card transitions (±20px); reveal
  via click/Space/Enter then self-assess Again/Hard/Good/Easy (keys 1–4) as
  personal self-assessment; each rating posts `api.rateFlashcard`, updates the
  local card state from the response (fallback to submitted rating), advances,
  and tallies per-pass ratings; errors keep the revealed card for retry; quiet
  empty-filter recovery (`Study all` / `Reset filters` / `Back to course`) and
  completion view (`Deck complete`, `N cards reviewed`, tally, `Review missed`,
  `Shuffle all`, `Reset filters`, `Back to course`); no due/"caught up for
  today" copy; keyboard hints, loading/error/empty states.
  **QuizPage** (`QuizPage.tsx`): practice builder with `SlidingPill` pool
  options All questions / Missed only (currently missed on latest attempt) /
  Unseen only (no Due), lengths Quick 10 (default)/Standard 20/All eligible,
  Question Pool counts + All eligible count derived from selected topics via
  `selectedPoolCounts` (so narrowing topics updates visible counts),
  `SlidingPill` Exam mode vs Instant feedback, optional `Timer (60s/question)`
  toggle (`sessionTimerSeconds` = 60s per question; off by default; copy shows
  countdown/auto-submit at 00:00), topic search + checklist with
  per-mode counts and per-topic mastery (`mastered/total · pct` or check
  `100%`; green only at 100%, 90-99% neutral) + `Quiz X%` tag from
  `topic_quiz_best_score`, Weak topics quick-select (`answered > 0` and
  accuracy < 90), Show all/Clear/Select shown, `cg-practice:
  <courseId>` storing `{mode, size, topicIds, feedback, timed}`. Fetches
  `/api/courses/{id}/progress` best-effort for the Course stats sidebar:
  `MasteryRing` + subtitle, Full quiz best/latest or "Not attempted yet" hint,
  Short practice avg/count, breakdown chips (Topics complete / Unseen / Missed /
  Weak topics), recent sessions with scope pills from server `scope_label` +
  `scopeChipClass` tint and `formatSessionScore`, Review/Resume actions. Start
  practice creates session, writes `cg-session-mode:<sessionId>`
  (`writeSessionMode`), writes `cg-session-timer:<sessionId>` with
  `sessionTimerSeconds(actual item count)` when timed (or clears stale timer
  marker when untimed; resuming leaves existing marker untouched), and navigates
  to session.
  **SessionPage** (`SessionPage.tsx`): loads session with `cg-session-mode:
  <sessionId>` sessionStorage feedback mode; redirects to results immediately
  when `submitted: true`; restores draft answers via `sanitizeAnswers` (blank/
  whitespace normalized), backend `current_index` via `resolveInitialIndex`, and
  `flags` filtered to session question ids; persists edits through a serialized
  `DraftSaveQueue` (choices/flags/navigation save immediately; short-answer
  typing debounces 200 ms; flush on unmount, Exit, pagehide, visibility hidden,
  and submit; status shows Saving/Draft saved or "Draft not saved" + Retry
  without dropping local answers; `beforeunload` warns while answers exist);
  Exam mode allows changing answers and opens a Review & submit summary modal
  (`AnimatedModal` with Answered/Unanswered/Flagged counts and an unanswered
  skipped warning) before submit; Instant feedback reveals correctness locally
  after choosing via `answersMatch` and locks that answer; Clear answer resets
  reveal/lock and saves immediately; flag toggle persists; `ReportQuestionButton`
  calls `api.reportQuestion` once (disabled "Reported" state remembered in
  localStorage `cg-reported:<questionId>`, retry affordance on failure);
  directional question slide via `AnimatePresence
  mode="wait"` (±24px custom direction), animated selection ring/spring
  check/cross icons, reveal fade; keyboard shortcuts; `QuestionNavigator`
  renders numbered buttons for sessions of any length with answered/unanswered/
  current/flagged states, compact 3-cell legend (11px labels + tight padding so
  Answered/Remaining/Flagged fit the fixed 240px sidebar), sticky desktop sidebar / collapsible
  mobile panel, "Next unanswered", and "Review & Submit" (all buttons,
  including navigator cells, receive the coarse-pointer 40px min-height like
  other controls); `isAnswered` treats whitespace as
  blank everywhere; `cg-session-timer:<sessionId>` counts down mm:ss once per
  second (rose tint <=60 s), persists remaining seconds, auto-submits once at 0
  (clearing marker), untimed sessions render no timer; no confidence pills or
  review-rating controls/state (legacy `cg-confidence`/`cg-review-rating` keys
  are no longer read or written); submit calls `api.submitResults(sessionId,
  answers)` only, caches results in sessionStorage `results:<sessionId>`,
  navigates to results; exit-to-practice behavior; reduced-motion aware.
  **ResultsPage** (`ResultsPage.tsx`): reads `results:<sessionId>` cache or
  refetches `/api/sessions/{id}/results`; `MasteryRing` + `CountUp` score
  summary, Correct/Incorrect/Skipped summary cards (skipped = blank/whitespace
  chosen via `isAnswered`; `resultsLogic.ts` also builds per-topic performance
  bars from question `topic_id` + note titles, recommended revision list for
  topics below 100%, and `isCorrectResult` guards blank picks); `SlidingPill`
  All/Missed filter where Missed covers incorrect + skipped, Retry incorrect
  (`question_ids` retry of non-correct results), Practice again,
  MasteryCelebration (confetti burst + badge when topic mastery crossed,
  remembered per session in sessionStorage `cg-celebrated:<sessionId>`,
  reduced-motion aware), `Review topic` opens a portal `SlideOver` note drawer
  fetched lazily from `/api/courses/{id}/notes` with "Open full page"; each
  result offers Open notes deep link, ReportQuestionButton, skipped "Not
  answered (skipped)" state, short-answer wrong answers render
  `ShortAnswerDiff`; "Why was I wrong?" hidden for correct answers; expanded
  explanation styles fetched via API; no per-question review-rating control
  (`ReviewRating` removed).
  **Global BuildDock** (`BuildDock.tsx`): mounted in App, subscribes to
  `useEventStream` `build.*` events to upsert snapshots (stale-frame and
  request-race reconciliation via per-course sequence numbers; preserves
  `current_stage`/`elapsed_seconds`/`eta_seconds`), fetches `/api/builds/active`
  on mount and as fallback poll every 3 s only while SSE status is not
  connected (skips while `document.hidden`, refreshes on visibility regain),
  schedules terminal refreshes at 1.5 s/26 s, shows running cards with an
  "Building" chip, compact `BuildStepper` (current stage, percent bar,
  elapsed/estimated remaining mm:ss, step states/counters), model, View details
  link to `/courses/:id?tab=generate`, and cancel; finished cards
  complete/cancelled/failed with links to the Generate tab/Global Settings,
  dismissal set, Dismiss all finished. Running cards animate with
  `AnimatePresence`/`layout` and can collapse to a floating pill (`Building N%`
  / `Regenerating N%` / `Cancelling…`, aria-label "Show build progress") via
  an `aria-expanded` control, expanding back to the card; collapse state clears
  when the run finishes and new runs open expanded. `BuildStepper` (`BuildStepper.tsx`
  + `course/buildProgressFormat.ts`) resolves the active step/stage label, ticks
  a 1s local clock only for snapshots lacking server `elapsed_seconds`, formats
  `mm:ss`, renders `Elapsed`/`Est. remaining` while running, and marks the
  failed step for failed builds. `useEventStream` (shared per browser tab)
  keeps ONE `EventSource("/api/events")` across all hook callers (BuildDock and
  CoursePage no longer open separate connections), attaches known + caller event
  names, filters course-scoped frames client-side by payload `course_id`
  (`build.*`, `playlist.batch`; `job.updated` is delivered globally), reports
  shared status `connected` only after the server `connected` frame, handles
  browser CLOSED with bounded exponential reconnect (1 s→15 s), ignores
  malformed frames, guards handler errors, and ref-counts subscribers so the
  source closes when the last one unsubscribes.
  **Visual design system** (`index.css`): warm paper/warm-black neutrals + one ink-blue
  accent (`--accent: #23527c` light, `#8db9dd` dark; slate canvas
  `#f7f4ee` light / `#12110f` dark; green is reserved for "correct") with paired semantic tint tokens
  (green/amber/rose/sky/cyan/violet/fuchsia + indigo/neutral) and dedicated
  `--success`/`--error`/`--danger`/`--danger-hover`/`--danger-contrast` tokens;
  `--surface-elevated`, `--panel-sheen`, subtle shadows;
  panels use the elevated surface + inner sheen hairline + panel shadow;
  flat page background (no glows or noise);
  neutral skeleton shimmer using `surface-2`/hover tones; `h1`/`h2` in the
  Newsreader serif, everything else in Inter, `.stat-figure`, tabular numerals on numeric roles,
  12px minimum text size, sentence-case `.eyebrow` labels only where a group
  has no heading; `theme.test.ts` checks that every text
  token passes AA on every surface in both themes.
  Utilities include `.btn-primary`, `.btn-ghost`, `.btn-quiet`,
  `.btn-danger`, `.btn-danger-ghost`, `.touch-target`, `.focus-ring`,
  `.tooltip` (CSS `data-tooltip` on hover/focus-visible), `.chip`, `.input`,
  `.panel`/`.panel-hover`; `ui.tsx` dismiss controls (banners/confirm cancel)
  use lucide `X` icons with `focus-ring`/hover classes. Coarse-pointer media
  query grows interactive controls and `.touch-target` to 40px min-height
  (navigator numbered buttons inherit the same coarse-pointer sizing). An
  extended `prefers-reduced-motion: reduce` block settles
  animations/transitions instantly and disables looping/skeleton/confetti/
  transform hover motion. CSS tokens also provide bundled font variables,
  reader utilities (`.reader-measure`, `.reader-sm` 15px / `.reader-md` 19px /
  `.reader-lg` 21px, `.reader-sans/serif`), note-prose GFM/KaTeX/callout/code/
  table styles, Mermaid/lightbox/toolbar, reader paper, scroll-spy TOC links,
  slide-over panels, and toasts. The header search trigger dispatches
  `cg:open-command` to the animated CommandPalette; HelpButton opens
  `ShortcutHelp`; `ExportMenu` and `ModelFallbackModal` overlays animate with
  `AnimatePresence`/motion while preserving portals/Esc/focus behavior. Notes
  page is gone; legacy `/notes` route redirects to the course reader.
  Multi-format exports and backup are wired through `ExportMenu` (JSON backup,
  HTML print, DOCX, Anki TSV/CSV, Obsidian ZIP, Markdown notes/quiz) plus the
  More tab `CourseBackupCard`; Dashboard exposes Import and per-card overflow-
  menu Export backup (.json).
- Known implementation drift: `ports/` formalizes only `LLMPort` and
  `Researcher`; repositories remain concrete classes imported by
  pipeline/courses/web (split modules but no formal repository port/fake layer);
  prompts live in one module under one version (new focused helpers do not bump
  `PROMPT_VERSION`); selection strategies are library-level (web UI uses
  checkboxes; CLI has no add command); visual pass is fixed-interval Tesseract
  OCR plus scanned-PDF page OCR, with no scene detection/VLM; `Question.source_ref`,
  `Note.timestamps`, `Note.gaps` and DB columns remain internally/legacy but are
  not exposed or populated with references for new output. Retained
  legacy/internal state: SM-2 columns on `question_stats`, `study_activity`,
  `quiz/scheduler.py`, `/api/reviews/*`, backend `mode:"due"`, and flashcard
  `due`/`due_count` flags (scheduled-only: true only when a rated card's
  `next_review_at` is set and `<= now`, never for unseen/unscheduled cards) remain
  for compatibility, but Dashboard/QuizPage/FlashcardsPage do not call or
  surface them. Course library metadata, manual completions, personal notes,
  question reports, and custom flashcards are additive local SQLite state and
  intentionally not included in the study-content JSON dump/export; only the
  additive session `results`/`current_index`/`flags` fields travel in `/2`
  backups.

## 2. Domain model

```python
# domain/enums.py
class SourceKind(StrEnum):
    YOUTUBE_VIDEO = "youtube_video"
    LOCAL_VIDEO = "local_video"
    PDF = "pdf"
    AUDIO = "audio"
    WEB_ARTICLE = "web_article"
    TEXT_FILE = "text_file"

class JobState(StrEnum):
    PENDING = "pending"
    MEDIA_PENDING = "media_pending"  # subtitles/metadata fetched; media downloads next
    INGESTED = "ingested"            # media downloaded / PDF registered
    EXTRACTED = "extracted"          # transcript or PDF page text
    ENRICHED = "enriched"            # visual analysis; no-op for PDF
    OCR_PENDING = "ocr_pending"      # deferred visual pass requested after topics
    TOPICS_DONE = "topics_done"      # processing finished
    DEAD = "dead"

class SegmentKind(StrEnum):
    TRANSCRIPT = "transcript"
    OCR = "ocr"
    VISION = "vision"
    CHAPTER = "chapter"
    PDF_TEXT = "pdf_text"
    TEXT = "text"

class QuestionOrigin(StrEnum):
    VIDEO = "video"
    EXTENSION = "extension"
    GAPFILL = "gapfill"

class QuestionType(StrEnum):
    MCQ = "mcq"
    SHORT = "short"
    TRUE_FALSE = "truefalse"

class ExplanationStyle(StrEnum):
    SIMPLE = "simple"
    EXAMPLE = "example"
    WHY_WRONG = "why_wrong"
    STEP_BY_STEP = "step_by_step"
```

```python
# domain/models.py (frozen dataclasses, no I/O)
@dataclass(frozen=True)
class Course:
    id: str
    title: str
    visual_enabled: bool = False
    visual_timing: str = "after"    # "during" | "after"
    visual_height: int = 480
    favorite: bool = False          # library metadata (migration 023)
    pinned: bool = False
    archived_at: str | None = None
    folder: str | None = None
    cover_color: str | None = None

@dataclass(frozen=True)
class Source:
    id: str
    course_id: str
    kind: SourceKind
    title: str
    location: str
    duration_s: float | None = None
    page_count: int | None = None
    page_start: int | None = None   # optional PDF chapter/page range (1-based inclusive)
    page_end: int | None = None

@dataclass(frozen=True)
class Locator:
    start_s: float | None = None
    end_s: float | None = None
    page_start: int | None = None
    page_end: int | None = None
    # __post_init__: exactly one of time/page, both bounds required,
    # non-negative time, end >= start, 1-based pages

@dataclass(frozen=True)
class SourceCitation:
    source_id: str
    kind: SourceKind
    ts: str | None = None
    page: int | None = None
    excerpt: str | None = None
    # __post_init__: document kinds (PDF, TEXT_FILE, WEB_ARTICLE) require page
    # (no ts); media kinds (YouTube/local video/audio) require ts (no page)

@dataclass(frozen=True)
class Subtopic:
    text: str
    covered_by: tuple[str, ...]  # source ids
    refs: tuple[SourceCitation, ...]

@dataclass(frozen=True)
class CourseTopic:
    id: str
    course_id: str
    title: str
    summary: str
    position: int
    subtopics: tuple[Subtopic, ...]
    @property
    def source_ids(self) -> tuple[str, ...]: ...  # sorted union coverage + refs

@dataclass(frozen=True)
class Segment:
    id: str
    source_id: str
    kind: SegmentKind
    text: str
    locator: Locator
    confidence: float = 1.0

@dataclass(frozen=True)
class Question:
    id: str
    course_id: str
    topic_id: str | None
    origin: QuestionOrigin
    type: QuestionType
    prompt: str
    options: tuple[str, ...]
    answer: str
    explanation: str
    difficulty: int
    source_ref: SourceCitation | None
    flagged: bool = False            # manual curation marker
    edited_at: str | None = None     # set when manually edited
    # __post_init__: MCQ needs >=2 options and answer in options

@dataclass(frozen=True)
class Job:
    id: str
    source_id: str
    state: JobState
    retry_count: int
    error: str | None = None
    claimed_at: str | None = None      # also the fencing token
    next_attempt_at: str | None = None

@dataclass(frozen=True)
class NoteSection:
    heading: str
    body: str

@dataclass(frozen=True)
class NoteExample:
    title: str
    body: str

@dataclass(frozen=True)
class Note:
    topic_id: str
    summary: str
    key_points: tuple[str, ...]
    diagram: dict[str, str] | None
    gaps: dict[str, list[str]]          # internal; gap-fill only
    timestamps: tuple[dict[str, str], ...]  # legacy; new notes use ()
    prompt_version: str
    sections: tuple[NoteSection, ...] = ()
    examples: tuple[NoteExample, ...] = ()
    edited_at: str | None = None        # set after manual note edit; generated upserts preserve it

@dataclass(frozen=True)
class QuizSession:
    id: str
    seed: int
    question_ids: tuple[str, ...]
    option_orders: dict[str, list[int]]

@dataclass(frozen=True)
class PlaylistItem:
    index: int
    video_id: str
    title: str
    duration_s: float | None
    thumbnail_url: str | None = None

@dataclass(frozen=True)
class QuizScope:
    course_ids: frozenset[str] | None = None
    topic_ids: frozenset[str] | None = None
    difficulty: tuple[int, int] | None = None
    origins: frozenset[QuestionOrigin] | None = None
```

`ExtractedSubtopic`/`ExtractedTopic` are ephemeral build-time shapes in
`courses/merger.py` (not persisted). `SourceTopic` was removed by migration 008.
`Question.source_ref` is retained for legacy rows/optional compatibility but new
questions always store `None`, prompts/schemas omit citations, and API
serializers never expose it.

## 3. Ports and collaboration seams

Formal ports (`ports/`):

```python
# ports/llm.py
@dataclass(frozen=True)
class Message:
    role: Literal["system", "user", "assistant"]
    content: str

class LLMPort(Protocol):
    def complete(self, *, task: str, prompt_version: str,
                 messages: Sequence[Message], schema: type[T]) -> T: ...
    def embed(self, texts: Sequence[str]) -> list[list[float]]: ...

# ports/research.py
class Researcher(Protocol):
    def lookup(self, query: str) -> str: ...
    def reference(self, subject: str, context: str = "") -> str: ...
```

Other collaboration seams are module-local `Protocol`s or duck-typed classes:

- `pipeline/worker.py`: `Processor.process(job) -> JobState`, plus optional
  `on_event(payload)` observer callback.
- `pipeline/video_processing.py`: `MediaProvider` (`video_info`, `captions`,
  `audio`, `video`), `Transcriber` (`transcribe`).
- `pipeline/pdf_processing.py`: `PdfReader` (`read_pages`; optional
  `render_page_image(path, page_number, dpi)` for scanned-page OCR); `PyMuPdfReader`
  wraps the `sources.pdf` functions.
- `pipeline/audio_processing.py`: `AudioTranscriber.transcribe(path) -> list[Cue]`.
- `pipeline/article_processing.py`: `ArticleFetcher.__call__(url) -> WebArticle`.
- `pipeline/visual.py`: `KeyframeExtractor`, `OcrEngine`.
- `sources/ytdlp.py`: `CommandRunner`.
- `sources/web_article.py`: resolver callable `host -> list[str]` and injectable
  `httpx.Client` for SSRF-guarded fetching.
- `selection/strategies.py`: selectors expose `select(items) -> frozenset[str]`.
- `web/deps.py`: `GatewayAdapter(LLMPort)` adds `catalog(timeout_s=None)` for the
  concrete gateway adapter; `container` injects all repos/adapters/workers/builds.
- `web/routers/reviews.py` / `flashcards.py`: optional `clock` injection for
  deterministic time-based tests.

Repositories are concrete SQLite classes in `storage/repos/*.py` (re-exported by
the `storage/repositories.py` facade) and `storage/playlist_batches.py`;
`Worker`, `CourseBuilder`, processors, and the web routes type-hint those
concrete classes. There is no formal repository port module or fake repository
layer yet; tests use temporary SQLite databases and injected
`LLM`/`Transcriber`/researcher/fetcher doubles.

## 4. Persistence schema

`data/course.db`, WAL mode, foreign keys on, busy_timeout 5000 ms. Migrations are
numbered SQL files applied in order in one `BEGIN IMMEDIATE` transaction per
script and recorded in `schema_migrations`. Final schema after migrations
`001`–`025` (comments summarize evolution):

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE courses (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  visual_enabled INTEGER NOT NULL DEFAULT 0,     -- 003
  visual_timing TEXT NOT NULL DEFAULT 'after',   -- 005 ('during'|'after')
  visual_height INTEGER NOT NULL DEFAULT 480,    -- 006
  favorite      INTEGER NOT NULL DEFAULT 0,      -- 023 library metadata
  pinned        INTEGER NOT NULL DEFAULT 0,      -- 023
  archived_at   TEXT,                            -- 023 NULL = active
  folder        TEXT,                            -- 023 optional learner folder
  cover_color   TEXT                             -- 023 preset key, validated in repo
);

CREATE TABLE sources (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,          -- youtube_video | local_video | pdf | audio | web_article | text_file
  external_id   TEXT,                   -- youtube id or file hash
  title         TEXT NOT NULL,
  location      TEXT NOT NULL,          -- URL or path (upload:<digest>[#pages=a-b] for PDF)
  duration_s    REAL,
  page_count    INTEGER,
  page_start    INTEGER,                -- 012: optional PDF page range (1-based)
  page_end      INTEGER,                -- 012
  metadata_json TEXT,                   -- includes prompt-versioned extraction markers
  created_at    TEXT NOT NULL,
  UNIQUE (course_id, kind, location)
);

CREATE TABLE jobs (
  id              TEXT PRIMARY KEY,
  source_id       TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  state           TEXT NOT NULL DEFAULT 'pending',
  retry_count     INTEGER NOT NULL DEFAULT 0,
  error           TEXT,
  next_attempt_at TEXT,
  claimed_at      TEXT,                 -- lease/fencing token (microsecond ISO timestamp)
  updated_at      TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
-- 002 replaces idx_jobs_claim with (state, next_attempt_at, claimed_at)

CREATE TABLE segments (
  id         TEXT PRIMARY KEY,
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  text       TEXT NOT NULL,
  start_s    REAL,
  end_s      REAL,
  page_start INTEGER,
  page_end   INTEGER,
  confidence REAL NOT NULL DEFAULT 1.0,
  meta_json  TEXT
);
CREATE INDEX idx_segments_source ON segments(source_id, start_s, page_start);
-- 002 adds unique idx_segments_locator(source_id, kind, start_s, end_s, page_start, page_end)
-- after deleting pre-existing duplicates.

CREATE TABLE topics (
  id        TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title     TEXT NOT NULL,
  summary   TEXT,
  position  INTEGER NOT NULL
);
-- source_topics + topic_links existed in 001 and were dropped by 008.

CREATE TABLE topic_subtopics (
  id              TEXT PRIMARY KEY,
  topic_id        TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  text            TEXT NOT NULL,
  covered_by_json TEXT NOT NULL,       -- JSON list of source ids
  refs_json       TEXT NOT NULL        -- JSON [{source_id, kind, ts|page, excerpt}]
);

CREATE TABLE notes (
  id              TEXT PRIMARY KEY,
  topic_id        TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  summary         TEXT NOT NULL,
  key_points_json TEXT NOT NULL,
  diagram_json    TEXT,                -- {kind, mermaid, caption} or NULL
  gaps_json       TEXT,                -- per source: missing subtopics (internal)
  timestamps_json TEXT NOT NULL,       -- legacy field; new notes store []
  sections_json   TEXT,                -- [{heading, body}] (011)
  examples_json   TEXT,                -- [{title, body}] (011)
  prompt_version  TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  edited_at       TEXT                 -- 019: manual edit marker; generated upserts preserve it
);
CREATE UNIQUE INDEX idx_notes_topic ON notes(topic_id); -- from 001

CREATE TABLE questions (
  id               TEXT PRIMARY KEY,
  course_id        TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id         TEXT REFERENCES topics(id) ON DELETE SET NULL,
  origin           TEXT NOT NULL,      -- video | extension | gapfill
  type             TEXT NOT NULL,      -- mcq | short | truefalse
  prompt           TEXT NOT NULL,
  options_json     TEXT,               -- canonical order; shuffled per session
  answer           TEXT NOT NULL,      -- answer TEXT, never an index
  explanation      TEXT NOT NULL,
  difficulty       INTEGER NOT NULL DEFAULT 2,
  source_ref_json  TEXT,               -- legacy column; new rows NULL (no citations)
  content_hash     TEXT NOT NULL UNIQUE,-- normalized prompt + answer (course-scoped)
  prompt_version   TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  flagged          INTEGER NOT NULL DEFAULT 0, -- 019: manual flag for review
  edited_at        TEXT                         -- 019: manual edit marker
);
CREATE INDEX idx_questions_course_topic ON questions(course_id, topic_id);

CREATE TABLE question_stats (
  question_id  TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  times_seen   INTEGER NOT NULL DEFAULT 0,
  correct      INTEGER NOT NULL DEFAULT 0,
  wrong        INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT,
  last_correct INTEGER,                -- 012: 1/0 for latest attempt; legacy NULL falls back
  ease_factor  REAL NOT NULL DEFAULT 2.5,  -- 016 retained legacy SM-2 (not auto-scheduled on submit)
  interval_days REAL NOT NULL DEFAULT 0,
  repetitions  INTEGER NOT NULL DEFAULT 0,
  next_review_at TEXT,
  last_rating  INTEGER
);

CREATE TABLE quiz_sessions (
  id                 TEXT PRIMARY KEY,
  scope_json         TEXT NOT NULL,    -- {"course_id": ..., "topic_ids": [...] optional, "mode": "missed|unseen|due" optional, "question_ids": [...] optional}
  seed               INTEGER NOT NULL,
  question_ids_json  TEXT NOT NULL,    -- ordered selection
  option_orders_json TEXT NOT NULL,    -- per-question permutation
  answers_json       TEXT NOT NULL DEFAULT '{}', -- submitted answers (007)
  draft_answers_json TEXT NOT NULL DEFAULT '{}', -- 012: in-progress autosave
  submitted_at       TEXT,                       -- 012: set when answers submitted
  results_json       TEXT,                       -- 023: immutable graded snapshot [{question, chosen, correct}]
  current_index      INTEGER NOT NULL DEFAULT 0, -- 023: navigator position restored with draft
  flags_json         TEXT NOT NULL DEFAULT '[]', -- 023: flagged question ids
  created_at         TEXT NOT NULL
);

CREATE TABLE explanations (
  question_id    TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  style          TEXT NOT NULL,
  answer_hash    TEXT NOT NULL DEFAULT '',  -- why_wrong depends on user answer
  prompt_version TEXT NOT NULL,
  text           TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  PRIMARY KEY (question_id, style, answer_hash, prompt_version)
);

CREATE TABLE playlist_selections (
  id                TEXT PRIMARY KEY,
  course_id         TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  playlist_url      TEXT NOT NULL,
  selected_ids_json TEXT NOT NULL,
  strategy          TEXT NOT NULL,
  created_at        TEXT NOT NULL
); -- legacy table; current web flow does not write rows

CREATE TABLE artifacts (
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,            -- captions | audio | video | pdf | keyframes
  path       TEXT NOT NULL,
  sha256     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (source_id, kind)
);

CREATE TABLE playlist_batches (        -- 004; FK cascade added by 013
  id                      TEXT PRIMARY KEY,
  course_id               TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  playlist_url            TEXT NOT NULL,
  batch_size              INTEGER NOT NULL,
  next_index              INTEGER NOT NULL DEFAULT 0,
  total                   INTEGER NOT NULL,
  items_json              TEXT NOT NULL,
  current_source_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL
);

CREATE TABLE gateway_models (          -- 010
  id         TEXT PRIMARY KEY,
  item_json  TEXT NOT NULL DEFAULT '{}',
  fetched_at TEXT NOT NULL
);

CREATE TABLE build_runs (              -- 014: persisted build history + token telemetry
  id              TEXT PRIMARY KEY,
  course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  mode            TEXT NOT NULL,          -- build | regenerate
  model           TEXT,
  thinking_mode   TEXT,
  status          TEXT NOT NULL,          -- running | complete | failed | cancelled
  message         TEXT,
  error           TEXT,
  steps_json      TEXT NOT NULL DEFAULT '[]',
  usage_json      TEXT NOT NULL DEFAULT '{}', -- per-task prompt/completion/total tokens
  topics_count    INTEGER,
  notes_count     INTEGER,
  questions_count INTEGER,
  started_at      TEXT NOT NULL,
  finished_at     TEXT
);
CREATE INDEX idx_build_runs_course ON build_runs(course_id, started_at DESC);

CREATE VIRTUAL TABLE search_index USING fts5 ( -- 015: global FTS5 index
  entity_type UNINDEXED,                -- course | topic | note | question | segment
  entity_id UNINDEXED,
  course_id UNINDEXED,
  topic_id UNINDEXED,
  title,
  body,
  tokenize = 'porter unicode61'
);
-- 015 installs insert/update/delete triggers on courses (title),
-- topics (title/summary), notes (summary/key_points/sections/examples), questions
-- (prompt/options/answer/explanation), and segments (text/kind; only
-- transcript/ocr/pdf_text/text), backfills existing rows, and SearchRepository.rebuild()
-- can reconstruct the index.
CREATE TABLE search_index_lookup (       -- 024: rowid map for O(log n) FTS sync
  doc_rowid   INTEGER PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL
);
CREATE INDEX idx_search_lookup_entity
  ON search_index_lookup(entity_type, entity_id);
-- Migration 024 backfills the lookup from search_index and recreates the 015
-- triggers to delete/insert FTS rows by rowid through this map.

CREATE TABLE topic_pending_work (      -- 025: generation left to do, survives a failed build
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  stage    TEXT NOT NULL CHECK (stage IN ('notes', 'quiz')),
  PRIMARY KEY (topic_id, stage)
);

CREATE TABLE study_activity (          -- 016: retained legacy daily review counters (not written on normal quiz submit)
  day     TEXT PRIMARY KEY,            -- UTC date ISO YYYY-MM-DD
  reviews INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE highlights (              -- 017: personal annotations
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id      TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  section_index INTEGER NOT NULL DEFAULT 0,
  quote         TEXT NOT NULL,
  note_text     TEXT NOT NULL DEFAULT '',
  color         TEXT NOT NULL DEFAULT 'yellow',
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_highlights_course ON highlights(course_id, topic_id);

CREATE TABLE chat_threads (            -- 017: grounded Ask history
  id         TEXT PRIMARY KEY,
  course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id   TEXT,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_chat_threads_course ON chat_threads(course_id, created_at DESC);

CREATE TABLE chat_messages (
  id             TEXT PRIMARY KEY,
  thread_id      TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  role           TEXT NOT NULL,         -- user | assistant
  content        TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  created_at     TEXT NOT NULL
);

CREATE TABLE bookmarks (               -- 018: per-course topic bookmarks
  course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id   TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (course_id, topic_id)
);

CREATE TABLE flashcard_stats (         -- 020: retained rating/repetition state per deterministic card id
  card_id        TEXT PRIMARY KEY,
  course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  ease_factor    REAL NOT NULL DEFAULT 2.5,
  interval_days  REAL NOT NULL DEFAULT 0,
  repetitions    INTEGER NOT NULL DEFAULT 0,
  next_review_at TEXT,
  last_rating    INTEGER,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_flashcard_stats_course ON flashcard_stats(course_id);

CREATE TABLE source_playlists (        -- 021: saved YouTube playlist URLs for sync checks
  id              TEXT PRIMARY KEY,
  course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  url             TEXT NOT NULL,
  title           TEXT NOT NULL DEFAULT '',
  last_checked_at TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (course_id, url)
);
CREATE INDEX idx_source_playlists_course ON source_playlists(course_id);

-- 022: opened topics mark topic/course Started without affecting quiz mastery.
CREATE TABLE topic_views (
  topic_id  TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  viewed_at TEXT NOT NULL
);

-- 023: manually completed topics (no mastery/accuracy change).
CREATE TABLE topic_completions (
  topic_id     TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  completed_at TEXT NOT NULL
);

-- 023: one private learner note per topic (upserted; 100k chars enforced in repo).
CREATE TABLE topic_personal_notes (
  topic_id   TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  content    TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- 023: learner question reports (question flagged=1 in the same transaction).
CREATE TABLE question_reports (
  id          TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  reason      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_question_reports_course ON question_reports(course_id);

-- 023: selection-created flashcards appended to the deterministic deck as custom:<id>.
CREATE TABLE custom_flashcards (
  id         TEXT PRIMARY KEY,
  course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id   TEXT REFERENCES topics(id) ON DELETE SET NULL,
  front      TEXT NOT NULL,
  back       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_custom_flashcards_course ON custom_flashcards(course_id);

-- Dropped by migrations: source_topics/topic_links (008), llm_cache (009).
-- 012 adds quiz_sessions.draft_answers_json/submitted_at, question_stats.last_correct,
-- sources.page_start/page_end. Later migrations: 014 build_runs, 015 FTS5 search,
-- 016 SM-2/study_activity, 017 highlights/chat, 018 bookmarks, 019 curation columns,
-- 020 flashcard_stats, 021 source_playlists, 022 topic_views, 023 learning
-- experience (course library metadata, topic_completions, topic_personal_notes,
-- question_reports, custom_flashcards, quiz_sessions results/current_index/flags),
-- 024 search_index_lookup rowid map + fast FTS triggers.
```

`updated_at` columns and diagnostic tables (`jobs`, `question_stats`,
`explanations`) are implementation metadata; content facts live in `courses`,
`sources`, `segments`, `topics`, `topic_subtopics`, `notes`, `questions`.

## 5. Job state machine

States represent **completed progress**. A failure does not move the job backwards:
`JobRepository.record_failure` increments `retry_count`, records `error`, sets
`next_attempt_at`, and clears `claimed_at`. A successful transition clears the
claim, resets `retry_count`/`next_attempt_at`/`error`.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> media_pending: metadata/chapters/captions fetched (video) or file present (PDF)
    media_pending --> ingested: media downloaded if needed (video) or no-op (PDF)
    ingested --> extracted: transcript parsed/ASR or PDF page text stored
    extracted --> enriched: visual pass done/skipped (video) or no-op (PDF)
    enriched --> topics_done: processing finished
    topics_done --> [*]
    ocr_pending --> topics_done: deferred OCR done
    ocr_pending --> [*]
    dead --> [*]
```

| Current state | Handler | Video path | PDF path | Audio / text / article path | Next |
|---|---|---|---|---|---|
| `pending` | `VideoProcessor` / `PdfProcessor` / `AudioProcessor` / `TextProcessor` / `ArticleProcessor` | metadata, chapters (`CHAPTER` segments), preferred caption track download | verify `book.pdf` exists | verify uploaded audio/text file exists (audio/text) or no-op (article) | `media_pending` |
| `media_pending` | same | download media when captions unusable/missing and ASR available (video when visual enabled for course, else audio); no-op otherwise | no-op | no-op | `ingested` |
| `ingested` | same | parse cached VTT or re-fetch; quality gate; fall back to ASR; store `TRANSCRIPT` segments; or fail `PermanentError` if no captions/ASR | if segments already stored (retry) skip; else read pages via PyMuPDF within optional range, store `PDF_TEXT` per non-empty page; pages with `<20` native chars are rendered + OCR'd as `OCR` segments when per-course visual is enabled; `PermanentError` if no text | audio: ASR transcribe under `ml_lock` -> `TRANSCRIPT` segments; text/article: split text/Markdown into `TEXT` segments (1-based section locators); empty/failure -> `PermanentError` | `extracted` |
| `extracted` | same | run visual pass inline only when per-course timing is `during`; otherwise skip | no-op | no-op | `enriched` |
| `enriched` | same | no-op | no-op | no-op | `topics_done` |
| `ocr_pending` | `VideoProcessor` (other processors unsupported) | deferred visual pass on request; stores OCR segments | raises `PermanentError` | raises `PermanentError` | `topics_done` |

Retry policy (`storage/repos/jobs.py`): normal failures allow
`MAX_RETRIES = 3`; rate-limit/bot-check failures (error text contains `429`,
`too many requests`, `sign in to confirm`, `not a bot`) allow
`MAX_RATE_LIMIT_RETRIES = 12`. When `retry_count >= effective_max` the job becomes
`dead`. Backoff delay is
`min(cap, base * 2 ** (retry_count - 1)) * uniform(0.8, 1.2)` with
`(base, cap) = (5 s, 300 s)` for normal failures and `(60 s, 600 s)` for
rate-limit failures. Claim lease defaults to 3600 s; heartbeat renews and rotates
`claimed_at` during processing so long ASR/OCR does not lose the job; stale
tokens update no rows.

OCR timing is per course (`courses.visual_timing`, default `after`): `during`
runs video-frame OCR inline in `extracted`; `after` skips it there so transcripts
and topics/build can proceed first, and `POST /api/courses/{id}/visual` queues one
`ocr_pending` job per video source. With `after`, the front-loaded media download uses
the video file (per-course `visual_height`, default 480p) if ASR needs media and
visual is enabled, so OCR/ASR share one file; a failed video fetch falls back to
audio. OCR segments are included when that source is extracted by a build
(deferred OCR itself does not clear an already-recorded extraction marker).
Independently, the same per-course `courses.visual_enabled` switch gates scanned
PDF page OCR during the PDF `ingested` state; PDFs never use `ocr_pending`.
Uploaded audio uses local ASR whenever its job reaches `ingested`, serialized
with OCR/video-ASR by the shared ML lock.

Course assembly (`merge → outline → notes → quiz`) is **not** a job; it is an
idempotent build command (`courses/build.py`) running on a background thread
started by the web API (or invoked directly by tests/CLI tooling).

## 6. Worker runtime

`Worker` (`pipeline/worker.py`) is synchronous per iteration (`run_once`) and
`SourceProcessor` routes to the registered processor by source kind. In
`web/app.py` the lifespan marks stale `build_runs` `running` rows failed, then
`build_container` creates:

- **Subtitle pool**: `Worker(states={PENDING})`; supervisor thread spawns up to
  `settings.subtitle_threads` (default 3) threads based on `count_by_state(PENDING)`;
  threads idle-exit after 10 s and are respawned when work appears.
- **Media/download pool**: `Worker(states={MEDIA_PENDING})`; same auto-scaling
  up to `settings.download_threads` (default 2).
- **ML pool**: `Worker(states={INGESTED, EXTRACTED, ENRICHED, OCR_PENDING})`;
  fixed `settings.ml_threads` threads (default 2). `VideoProcessor`, `PdfProcessor`
  (scanned-page OCR), and `AudioProcessor` (ASR) share `threading.Lock`
  (`ml_lock`) around ASR and OCR so heavy work serializes while downloads/caption
  parsing stay parallel; text/article processing needs no lock.
- Workers receive an optional `on_event` callback wired to
  `EventBroker.publish("job.updated", payload)` (job id, source id, state
  transition, worker label, outcome/error/next state); observer failures are
  swallowed.
- **Event broker**: `web/events.py::EventBroker` holds thread-safe per-subscriber
  bounded drop-oldest queues (default 100), supports optional `course_id`
  filtering, and `format_sse(event, data)` renders `event:`/`data:` frames.
- **Playlist feeder**: thread loops incomplete `playlist_batches`, advances one
  chunk when the current source ids are terminal (or initial), enqueues next
  chunk, and publishes `playlist.batch`. The feeder never starts an AI build;
  playlist ingestion leaves notes/quiz untouched until the learner presses an
  explicit Build action with a chosen model. `BuildManager.start_build(course_id,
  model, ...)` requires a non-empty explicit `model` (`ConfigError` otherwise)
  and no longer falls back to the saved global default.
- **Build threads**: one thread per course managed by `web/builds.py::BuildManager`;
  `_execution_lock` serializes whole builds for SQLite write politeness; each run
  creates a dedicated `CourseBuilder` + LLM adapter; notes and quiz stages run
  concurrently via `ThreadPoolExecutor(max_workers=2)`. Each run creates a
  `build_runs` row and updates it on progress/finish with steps, usage
  (`usage_by_task` on the per-run adapter), and resulting topic/note/question
  counts; build events publish to the broker. Snapshot entries track
  `started_ts`/`finished_ts`, `current_stage`, and derive `elapsed_seconds` and
  `eta_seconds` (ETA only while running with computed percent >= 5; null
  otherwise). Finished snapshots stay available to `/api/builds/active` for 25 s
  (pruned after 600 s).
- **ASR model download thread**: started on `POST /api/asr/model/download`;
  in-memory status on `AppContainer` tracks `running`, `error`, cumulative
  `bytes_downloaded`/`total_bytes`, `started_ts`; status endpoint computes
  `percent` and `eta_seconds`, and download failures surface via `error`.
- **Heartbeat thread** per claimed job (daemon, renews lease every
  `min(60, max(1, lease/6))` seconds).
- **Startup**: releases all outstanding claims (`release_all_claims()`) on the
  assumption a previous process is dead; marks stale build runs failed; syncs
  gateway model catalog once (errors logged, stored list kept). **Shutdown**:
  sets stop event, joins threads up to a shared 30 s deadline; if any worker is
  still busy it leaves claims to expire and skips closing the DB mid-stage.

Claim query (state filter optional; all states shown):

```sql
UPDATE jobs
SET claimed_at = :now, updated_at = :now
WHERE id = (
  SELECT id FROM jobs
  WHERE state NOT IN ('topics_done', 'dead')
    AND (next_attempt_at IS NULL OR next_attempt_at <= :now)
    AND (claimed_at IS NULL OR claimed_at <= :lease_cutoff)
  ORDER BY created_at, id
  LIMIT 1
)
RETURNING *;
```

`lease_cutoff = now - lease_seconds` (lease 3600 s). `Worker.run_once` starts a
heartbeat thread, runs the processor, catches `TransientError`/`CourseGeneratorError`
→ `record_failure`, `PermanentError` → `kill`, unexpected `Exception` at the
worker boundary → `record_failure`, successful `transition` with the current
token. `run_forever` polls every 0.5 s, optionally exits after
`idle_exit_after`.

## 7. Stage contracts

### 7.1 Ingest and playlist selection

- CLI (`course-gen`) has three subcommands: `serve [--host --port]`, `export
  <course_id> [--out]` (writes `notes.md` + `quiz.md` via renderers), and `dump
  <course_id> [--out]` (full JSON snapshot). There is no CLI `add` command.
- Web ingestion flow: `POST /api/courses/{id}/youtube {url}` enumerates via
  `YouTubeSource.playlist_items`; a single result is checked by
  `_reject_duplicate_youtube` (normalized trimmed URL or extracted video id from
  watch/youtu.be/shorts/embed/live/v forms against existing YouTube sources;
  duplicate -> `ValueError` 400), then registers a source and enqueues a job; a
  playlist returns `{type: "playlist", items: [...]}` to the SPA selection screen,
  each item carrying `index`, `video_id`, `title`, `duration_s`, and
  `thumbnail_url` (best explicit/listed thumbnail or deterministic
  `i.ytimg.com/vi/<id>/mqdefault.jpg` fallback).
  `POST .../youtube/select {url, video_ids, batch_size?}` rejects any selected
  video id already present as a course YouTube source (400), then keeps checked
  ids present in the playlist, rejects an empty match with `ValueError` (400),
  saves the playlist URL via `PlaylistRepository.upsert(course_id, url)`,
  registers sources + pending jobs, and returns `{added, queued, batch_size,
  batch_id}`.
  With an effective batch size > 0 it creates a `playlist_batches` row via
  `PlaylistBatchRepository` and advances the first chunk; the feeder registers
  each next chunk only after the current chunk's latest jobs are terminal
  (`topics_done` or `dead`). `GET .../playlists` lists saved rows; `POST
  .../playlists/check` re-enumerates each saved URL using `new_playlist_items`
  (compares video ids parsed from existing source locations with
  `youtube_video_id_from_source`), touches `last_checked_at`, returns each
  playlist with `new_items`/`count` and an inline `error` for any failing URL;
  `POST .../playlists/{playlist_id}/check` checks one (404 cross-course, 400 on
  fetch failure).
- PDF inspect: `POST /api/courses/{id}/pdf/inspect` streams the upload under the
  cap, requires `%PDF` magic, writes a temp PDF under `data/tmp/`, reads
  `page_count` and `read_toc` (outline entries `{level,title,page}`), deletes the
  temp file in `finally`, and stores nothing (invalid/corrupt -> 400).
- Selection helpers in `selection/`: `parse_selection(spec, count)` handles
  `1,3,5-8`, `all`, `none`, empty → none, rejects invalid/out-of-range/reversed
  tokens with `SelectionError`; `ExplicitSelector`, `AllSelector`, and
  `InteractiveSelector` wrap it (library/CLI-facing; web UI uses checkboxes).
  Empty input or `none` never means "all"; `all` is explicit.
- Uploads (`POST .../pdf`, `.../video`, `.../audio`, `.../text`) stream to
  `data/uploads/` under `max_upload_bytes` with server-side extension checks
  (PDF `.pdf`; video mp4/mkv/mov/webm/m4v/avi; audio mp3/wav/m4a/flac/ogg/opus;
  text md/markdown/txt); PDFs move to `data/<source_id>/book.pdf`, video/audio/
  text files are content-addressed (`data/uploads/<sha256><suffix>`) with
  optional sidecar `.vtt` (capped at min(max_upload_bytes, 16 MB)); sources are
  unique by `(course_id, kind, location)`, so re-adding identical content is a
  no-op. `POST .../article {url}` validates with `validate_public_url_static`
  synchronously (PermanentError converted to ValueError/400), stores `SourceKind.
  WEB_ARTICLE` with the cleaned URL as title/location, and defers the full
  resolver-backed SSRF check to the article processor at fetch time.
- Source file storage & serving: YouTube downloads live under
  `data/<source_id>/<video_id>.<ext>` (mp4 video preferred, m4a audio, vtt
  captions, recorded in `artifacts`); uploaded videos/audio/text under
  `data/uploads/` (`source.location`); uploads' own file exempt from cache
  deletion; PDFs at `data/<source_id>/book.pdf`; web articles have no local file.
  `source_media_path` resolves only files inside the data root and returns
  `None` for web articles; `_source_payload`/`_source_json` expose `file_url`
  when a file exists, and `GET /api/courses/{id}/sources/{sid}/file` returns a
  `FileResponse` with guessed media type and inline disposition (Starlette
  supports HTTP Range/206 so in-app audio/video seeking works). Topic reference
  URLs use that endpoint (with `#t=` seconds or `#page=` page) when available;
  deleted sources are skipped so notes/quizzes survive source removal cleanly.
  Source titles are normalized with `domain.titles.capitalize_title` in
  `CourseRepository.create` (and therefore import too).
- `playlist_selections` exists from the initial schema but current code does not
  persist rows there (saved playlists live in `source_playlists`).

### 7.2 Media ingest (`sources/ytdlp.py`, `pipeline/video_processing.py`)

- All yt-dlp subprocess calls pass options separately from the URL (`--`), have
  timeouts (metadata 120 s, captions 600 s, downloads 1800 s), and pass
  `--sleep-requests 1`; optional `--cookies-from-browser`/`--cookies` and
  rotating `--proxy` (every `COURSE_YTDLP_PROXY_ROTATE_EVERY`, default 4
  invocations) are applied through a common flag builder.
- A process-wide pacing gate spaces invocation starts at least 2 s apart across
  all pools; rate-limit text from any yt-dlp result extends per-kind cooldowns
  (`subs` vs `other`, 60 s doubling to 600 s) and tracks streaks separately.
  The first timedtext 429 latches `subtitles_exhausted` for
  `COURSE_SUBTITLE_RESET_SECONDS` (default 900 s); `captions()` returns `None`
  immediately while latched, then resumes.
- Playlist enumeration: `yt-dlp --flat-playlist --dump-single-json --no-warnings
  -- <url>`; single video also supported. Metadata: `--dump-single-json
  --no-warnings --skip-download -- <url>`; chapters stored as `CHAPTER` segments
  (start/end/title) on `pending`.
- Captions: one preferred English track chosen from the metadata payload
  (uploaded `en`/`en-*` > auto `en-orig`/`en` > other `en-*`), fetched as VTT
  with one direct timedtext HTTP request (browser cookies header from cookies
  file when configured); browser-cookie mode uses legacy `--write-subs
  --write-auto-subs --sub-langs en.* --sub-format vtt --sleep-subtitles 5`.
  Recorded artifact `captions`; a missing caption artifact is re-downloaded on
  extract.
- Caption quality gate (`transcript.py`): parse VTT cues (strip tags, unescape,
  normalize), drop rolling duplicates by longest suffix/prefix overlap, require
  words-per-minute >= 30 and bracketed sound words <= 30%; empty/poor captions
  with ASR available fall back to ASR, otherwise empty-raises `PermanentError`.
- Media: audio `-x --audio-format m4a --concurrent-fragments 4`; low-res video
  `-f "bv*[height<={max_height}]+ba/b[height<={max_height}]"
  --merge-output-format mp4 --concurrent-fragments 4`. Downloads happen at
  `media_pending` only when ASR needs media (or to support visual pass). Cached
  audio/video artifacts are ffprobe-validated before reuse (invalid cache deleted
  and re-downloaded), except a local upload's own file (its location equals the
  artifact path, never deleted as cache).
- Visual video fetch prefers low-res video when per-course visual enabled (at
  `visual_height`), even if OCR is deferred, so ASR can use its audio and OCR can
  reuse it; video fetch failure falls back to audio. Local videos are their own
  media file; sidecar `.vtt` with same stem is used when present.
- yt-dlp subprocess errors are classified: explicit permanent phrases (private/
  removed/age-restricted/copyright/404/terminated) → `PermanentError`; timeouts,
  crashes, 429/bot-check/network/temporarily phrases and unknown stderr →
  `TransientError`.

### 7.3 PDF extraction (`sources/pdf.py`, `pipeline/pdf_processing.py`)

- Uploaded PDF is stored at `data/<source_id>/book.pdf`; source `location` is
  `upload:<sha256>`, plus `#pages=<start>-<end|end>` when a range is given so each
  chapter of one book is its own source; original/staging cleaned/moved; source row unique.
- `sources/pdf.py` exposes `read_pages(path)` (one `PdfPage(number, text)` per
  page, 1-based), `render_page_image(path, page_number, dpi=200)` (PNG bytes,
  validates page number), `read_toc(path)` (PyMuPDF `get_toc(simple=True)` mapped
  to `{"level","title","page"}` dicts, skipping invalid/non-positive pages), and
  `page_count(path)`; missing PyMuPDF or read/render failures raise
  `PdfError(PermanentError)`.
- `PdfProcessor`: `pending` verifies file exists; `media_pending` no-op;
  `ingested` skips work when segments already exist (retry idempotent), reads
  pages via `PdfReader.read_pages`, filters pages with non-empty text and (when
  set) the source's optional `page_start`/`page_end` inclusive range. For a page
  whose native text is shorter than `_MIN_NATIVE_TEXT_CHARS = 20` and the
  per-course visual switch is enabled (`ocr_enabled(course_id)`, `ocr` present,
  reader has callable `render_page_image`), it renders the page to PNG and runs
  the shared `TesseractOcr.text(image)` under `ml_lock` (if provided); non-empty
  cleaned OCR text replaces the page text with `SegmentKind.OCR` (same 1-based
  page locator); render/OCR failures log a warning and degrade per page, while
  `PermanentError` propagates. Stores one segment per page with
  `Locator(page_start=number, page_end=number)`; no segments raises
  `PermanentError` (`"PDF has no extractable text in the selected page range ..."`
  when a range was set, else `"PDF has no extractable text (scanned?)"`).
  `extracted` and `enriched` are no-ops → `topics_done`; `ocr_pending` raises
  `PermanentError`. Upload form fields `page_start`/`page_end` are validated
  (`>= 1`, end >= start) before storing the source. `POST .../pdf/inspect`
  exposes `page_count` + `toc` without storing; the SPA `PdfTocPicker` computes
  each chapter's inclusive page range (to the page before the next same-or-
  shallower TOC entry, clamped to page count) for single-range apply or
  sequential multi-chapter uploads.
- Whole document text is sent to the build's content extraction prompt like a
  video lesson (book text joins pages in order); chapters/TOC are never used as
  topic titles automatically.

### 7.4 Transcript and ASR

- VTT parsing/quality gate as §7.2. Stored transcript cues become
  `SegmentKind.TRANSCRIPT` segments.
- ASR fallback is **local Parakeet TDT 0.6B v2** via `sherpa-onnx` (replaced
  faster-whisper; no cloud quota). Single supported model export: FP32 v2 ONNX
  files (`encoder.onnx`, `decoder.onnx`, `joiner.onnx`, `tokens.txt` + weights)
  ~2.4 GB downloaded explicitly from Hugging Face
  (`csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2`); existing files skipped on
  resume. `download_asr_model(model_dir, progress_callback=None)` streams each
  file in 1 MiB chunks and invokes `progress_callback(skipped_bytes +
  downloaded_bytes, skipped_bytes + declared_file_total)` (total grows from
  `Content-Length` headers, 0 when omitted). No automatic download anywhere;
  `POST /api/asr/model/download` runs it on a background thread (202, idempotent
  if installed/running) and `GET /api/asr/model/status` polls state and returns
  `bytes_downloaded`, `total_bytes`, `percent`, and `eta_seconds` computed from
  elapsed/downloaded rate. Default model dir: `data/models/parakeet-tdt-0.6b-v2`
  (override `COURSE_ASR_MODEL_DIR`). Missing model raises `PermanentError` naming
  the Settings button, so caption-less videos fail clearly while captioned videos
  still process.
- Uploaded audio sources use the same local Parakeet transcriber via
  `AudioProcessor` (`pipeline/audio_processing.py`) under `ml_lock`; missing
  transcriber or empty transcription raises `PermanentError`.
- Provider: `COURSE_ASR_PROVIDER=cpu` (default) accepts FP32 `.onnx` and int8
  `.int8.onnx` files if placed manually; `cuda` requires FP32 `.onnx` only
  (dynamic-int8 ops are not CUDA-accelerated; fp16 crashes the transducer
  decoder). CUDA registers pip-installed NVIDIA DLL directories; if CUDA isn't
  usable sherpa falls back to CPU. `model_type="nemo_transducer"`, intra-op
  threads default to logical CPU count, recognizer built lazily under a lock.
- Media is ffprobe'd and cut into WAV chunks (default 30 s, env
  `COURSE_ASR_CHUNK_SECONDS` min 10 s); a chunk rejected by the encoder is
  halved recursively down to 30 s, otherwise `TransientError`. Token timestamps
  are grouped into cues on punctuation/sentence end, >0.6 s gap, 30 s length,
  or chunk end; cue text normalized whitespace/wordpiece markers. Empty
  transcription raises `PermanentError`; probe/cut timeouts `TransientError`.

### 7.5 Visual analysis (`pipeline/visual.py`)

- Per-course opt-in (`courses.visual_enabled`, inherited from
  `Settings.visual_enabled` / `COURSE_VISUAL` at creation, changeable via
  the course Generate tab). Timeline per course as §5. UI exposes switch, timing
  (`during`/`after`), height `240/360/480/720/1080`, and **Add pictures (OCR)**
  button (`POST .../visual` queues OCR jobs). The shared `TesseractOcr` and
  `ml_lock` instance are also used by `PdfProcessor` for scanned-page OCR; the
  same per-course switch gates both.
- `FfmpegKeyframeExtractor(interval_s=30.0)`: probe duration with ffprobe
  (timeout 30 s), then for each timestamp spawn ffmpeg to extract one JPEG frame
  (`-ss <t> -i video -frames:v 1 -f image2pipe -vcodec mjpeg -`) with 120 s
  timeout, streaming one `Keyframe(timestamp_s, image bytes)` at a time.
- `TesseractOcr`: runs tesseract (`stdin stdout`) with 120 s timeout; uses PATH
  binary or Windows standard install path fallback.
- `VisualAnalyzer.analyze`: OCR each sampled frame; skip empty text and text
  identical to previous segment; store `SegmentKind.OCR` segment with
  `Locator(start_s=timestamp, end_s=timestamp+1.0)`, confidence default.
- Missing ffmpeg/ffprobe/tesseract or extraction failure raises
  `VisualError(PermanentError)` (video download failure before OCR only logs and
  skips the visual pass; OCR execution errors propagate through the processor and
  park the job). There is no scene detection, PySceneDetect, salience scoring,
  VLM, or frame-diff logic in the current code.

### 7.6 Lesson topic extraction (`courses/extraction.py`, `courses/build.py`)

- AI-only: chapters, TOC, fixed windows never become topics; failed extraction
  yields no topics for that lesson.
- **One batch, one send:** batch lessons are numbered (`1. …`, `2. …`) as plain
  prose (media transcript+OCR segments in time order; PDF pages and uploaded
  text/web-article `TEXT` chunks in page/section order; whitespace collapsed)
  with course subject hint (omitted if generic title: only
  stop/course words/numbers → `""`) and optional cached web reference. Batches
  over `_MAX_BATCH_CHARS=600_000` split into consecutive combined chunks that each
  fit; a single lesson >600k goes through the per-lesson fallback path (where
  `_split_content` splits at character cap `_MAX_CONTENT_CHARS=300_000` by
  paragraphs, one extraction call per block). Failed combined chunk falls back
  to per-lesson calls; a failed lesson call logs and contributes no topics; empty
  text (<40 chars) skipped. `ConfigError` and `BuildCancelled` are never swallowed.
  When `_MAX_DEAD_CALLS=2` lesson calls fail before anything was extracted, or every
  lesson failed, extraction raises `PermanentError` so the build ends as failed.
- **Curriculum topics:** `ContentTopicsSchema` returns `topics` (schema aliases:
  topics/items/results; topic fields title/summary, subtopics aliases
  points/claims/key_points, `source` optional lesson number) and
  `research_terms` (aliases lookup_terms/unknown_terms/unclear_terms). Each
  subtopic echoes its 1-based lesson number (`ContentSubtopicSchema.text` aliases
  text/point/claim/title; `source` aliases source/lesson/source_index/
  lesson_index). `_parse_extracted` maps lesson number to source id; dedupes by
  normalized text + source; caps
  `MAX_SUBTOPICS_PER_SOURCE=3` per lesson/source without a global cap (3 + 3 = 6
  across lessons kept); drops invalid/unknown lesson numbers; `used_numbers`
  picks primary source/excerpt for merge; topic with no valid subtopics is kept
  only if its `source` valid. Prompt asks for 2-6 major topics per batch, 2-3
  major subtopics per lesson, short noun-phrase titles (no lesson numbers/meta
  wording), clean summaries.
- **Web reference:** `_subject` returns `_meaningful_subject(course.title)` (empty
  for generic titles). `_research_reference(subject, context)` called once per
  build (cache key subject or `"__content__"`, fail-open to `""`); `WebResearcher`
  builds queries and returns bounded text. If response contains `research_terms`,
  `_lookup_terms` resolves up to `_MAX_RESEARCH_TERMS=3` via `Researcher.lookup`
  and re-asks extraction once with combined references and `allow_research=False`.
- **Prompt-version migration:** a stored merge marks each extracted source in
  `sources.metadata_json` (`topics_extracted`, `prompt_version`). A marker from
  any prompt version counts as extracted while the course still has topics, so an
  app update never deletes topics or learner data. Notes from an older prompt are
  rewritten by the next build. A course without topics is extracted again.
- **Grounding:** `_ground_ref(source_id, claim)` picks the segment with maximum
  word overlap (alphanumeric tokens) in that source, falling back to the first
  segment when no overlap; returns `SourceCitation` with media `ts` (`m:ss` or
  `h:mm:ss`, segment start) or a document `page` for `PDF`/`TEXT_FILE`/
  `WEB_ARTICLE` sources (including `TEXT` segment locators) and 200-char excerpt;
  `None` only when source has no segments. Model-invented locators are never
  requested.
- Extracted topics are ephemeral `ExtractedTopic(key, title, summary,
  source_id, subtopics: tuple[ExtractedSubtopic(text, source_id)], excerpt)` in
  `courses/merger.py`; never persisted directly.

### 7.7 Course topic merge (`courses/merger.py`)

- Thresholds: module defaults `AUTO_LINK=0.65`, `JUDGE_LINK=0.35` (tuned for
  test double hashed embeddings); `CourseBuilder` receives Settings values
  (`merge_auto_link=0.88`, `merge_judge_link=0.75`, `merge_max_links=3`).
  `CANDIDATES=5`, `MAX_SUBTOPICS_PER_SOURCE=3`.
- Plan-then-apply: embeddings batched (existing topics' `title\nsummary`, then
  extracted topics), then:
  1. `_llm_match_proposals`: one batched `topic_match_messages` call with
     existing ids/titles/summaries + extracted keys/titles/summaries and optional
     content excerpts (`topic_excerpts`, built from `_match_excerpts`: extracted
     excerpt first 800 chars, existing topic's combined excerpts first 800);
     parses `TopicMatchSchema` matches validated against both id sets; failures
     log and yield no proposals (embedding/judge still run).
  2. For each extracted topic: rank existing by cosine (and newly-created
     `new:<key>` placeholders in vectors); title near-match
     (`titles_look_same`: same normalized significant words or >=2 shared words
     and >=2/3 containment) always judged by `same_topic_messages` →
     `SameTopicSchema`; cosine >= auto links without judge; cosine in
     [judge, auto) judged; LLM proposals link after judge loop; stops at
     `max_links` per extracted topic; unmatched creates `new:<key>` placeholder
     with vector/title text.
  3. Regeneration only for matched **existing** topics, batched 10 per merge
     call with aliases `T1…` (`merge_batch_messages` → `MergeBatchSchema`);
     missing/failed chunk falls back per-topic `merge_messages` →
     `TopicMergeSchema`; evidence lines = existing subtopics + new extracted
     topic lines (`[source_id] title: subtopic text`). Merged title/summary and
     `_validated_subtopics`:
     - trim/drop empty; drop invalid text-less items;
     - `covered_by` restricted to allowed source ids (extracted sources +
       existing subtopic source ids; if none valid, falls back to all allowed);
     - refs converted via `SourceCitation` invariants; invalid refs dropped;
     - normalized duplicate text merges coverage/refs preserving order;
     - empty merged summary falls back to existing summary; empty title falls
       back to existing title.
     Then `_grounded_subtopics` re-runs `ground_refs` for each `covered_by`
     source; grounded refs replace model refs; model refs kept only if no
     grounding found.
  4. Brand-new topics: union member extracted topics' direct subtopics verbatim,
     exact normalized-text dedup, each grounded via `_direct_subtopics`; if a
     direct topic has no subtopics its summary becomes one claim; no LLM call.
  5. Apply in one SQLite transaction: create placeholders/new topics, update
     regenerated topic titles/summaries and replace subtopics, replace direct
     subtopics. Any model failure before apply leaves prior course topics intact.
- First batch/empty course fast path: `_create_direct` stores extracted topics
  and grounded subtopics directly (zero embeddings/judges/merge LLM calls).
- Schema aliases: `TopicMergeSchema` title/title/label/name/topic, summary/
  summary/description/overview, subtopics/subtopics/points/claims/sub_topics;
  `SubtopicSchema` text/text/name/title/point/claim/subtopic, covered_by/
  covered_by/src/sources/source_ids/covered (single string coerced to list),
  refs/refs/references/citations; `MergedTopicItemSchema` key/key/topic_id/topic/
  id; `MergeBatchSchema.topics` topics/items/results.
- Gap computation lives in `notes/generator.py` (`compute_gaps(topic)`):
  `{source_id: [subtopic.text for subtopic if source_id not in covered_by]}`
  for every `topic.source_ids`.
- Outline ordering (`courses/outline.py`): default deterministic sort by earliest
  subtopic ref (source insertion order then timestamp/page); fallback coverage
  order if no refs; `outline_mode="llm"` (`llm.complete(task="outline",
  messages=outline_messages, schema=OutlineSchema)`) must be an exact permutation
  of topic ids (same length/set) or deterministic order is used; persisted via
  `topics.set_positions`.

### 7.8 Notes (`notes/generator.py`, `notes/diagrams.py`)

- `generate_note(topic, llm, excerpts, existing_note)` computes `gaps =
  compute_gaps(topic)`, builds evidence from excerpts (source text without source
  ids/coverage lines) + `MAJOR SUBTOPICS` bullets, calls prompt builder
  `notes_messages(topic.title, evidence, existing_note=...)` → `NotesSchema`,
  returns `Note` with `timestamps=()`, gaps internal, `prompt_version=PROMPT_VERSION`.
- `_topic_excerpts` in build: for each source in `topic.source_ids`, picks
  segments referenced by subtopic refs: document page refs (`PDF_TEXT` and
  `TEXT` segments) include locators from `ref.page` to `ref.page+2`; media refs
  include transcript/OCR segments in window `[ts - 30 s, ts + 240 s)`
  (`_EXCERPT_WINDOW_S=240`); dedupes by segment id; if none picked uses first 20
  segments; joins whitespace, caps at `_EXCERPT_CHARS=6000` per source.
- Build-time skip: `CourseBuilder._generate_notes` fetches
  `NotesRepository.manual_topic_ids(course_id)` (topics in the course whose note
  has `edited_at` set) and filters those topics out before computing excerpts or
  invoking the batch/per-topic LLM calls, logging the skipped count at INFO, so
  manual edits cost zero note-generation tokens (matching the
  `NotesRepository.upsert` guard).
- `NotesSchema` (`llm/schemas.py`): `sections` required min_length 1
  (aliases sections/deep_dive/details; heading aliases heading/title/name; body
  aliases body/content/text/explanation; bare string entry coerced to heading
  "Overview"), `examples` required min_length 1 (aliases examples/
  worked_examples/code_examples/example; title aliases title/heading/name
  optional; body aliases body/content/text/code/example; bare string coerced to
  title "Example"), `summary` required, `key_points` optional default [],
  `diagram` optional `DiagramSchema(kind, mermaid, caption)`, legacy `topic`,
  `gaps`, `timestamps` accepted but ignored/discarded.
- Prompt requires: summary 2-3 sentences big picture; 2-4 substantial sections
  with multi-paragraph own-words explanation; 1-3 concrete worked examples/code
  snippets; 3-5 complete takeaways; optional Mermaid only when useful; no
  citations/timestamps/source ids/gaps; do not invent claims about sources.
  Existing note rendered as compact Markdown (summary, sections/full key points
  fallback, examples) as revision context.
- Batch path: `generate_notes_batch(items, llm)` packs up to
  `_NOTES_BATCH_TOPICS=4` topics into one `notes_batch_messages` call
  (`BatchNotesSchema`, aliases notes/items/topics, item `topic_id` aliases
  topic_id/topic/key/id; aliases T1.. echoed); missing items/whole-chunk failure
  fall back per topic (`generate_note`). Build only schedules topics touched,
  missing notes, or notes with older `prompt_version`, and with subtopics.
- Diagram validation (`notes/diagrams.py`): structural only — non-empty, no
  ` ``` ` fence breakout, first non-empty line starts with a known type
  (`flowchart`, `graph`, `sequenceDiagram`, `classDiagram`, `stateDiagram-v2`,
  `stateDiagram`, `erDiagram`, `gantt`, `pie`, `mindmap`, `timeline`), balanced
  `[]{}()` brackets, <=15 nodes (definitions/edges), <=60 lines. No mermaid-cli
  rendering or source-grounding heuristic. Invalid diagram triggers one focused
  repair call `llm.complete(task="notes", messages=diagram_repair_messages(
  topic.title, mermaid, error), schema=DiagramSchema)`; if the repaired mermaid
  is still invalid/empty or raises `ValidationError`, the diagram is dropped
  while the already-validated summary/sections/examples/key points stay verbatim
  (no whole-`NotesSchema` retry). `PROMPT_VERSION` stays `2026-12-21` because
  the main notes contract/outputs are unchanged.
- Persistence: `NotesRepository.upsert(note, overwrite_manual=False)` stores
  summary, key_points_json, diagram_json, gaps_json, timestamps_json ("[]" for
  new notes), sections_json, examples_json, prompt_version, created_at (unique
  topic_id conflict update), and clears `edited_at` on generated writes; if the
  existing row has `edited_at` and `overwrite_manual` is false the upsert is
  skipped so manual edits survive incremental rebuilds. `save_manual(note)` calls
  the upsert with `overwrite_manual=True` then stamps `edited_at`. Curation
  `PUT /api/courses/{id}/topics/{id}/note` merges only provided fields (summary
  required non-empty; sections with blank headings dropped; preserves diagram/
  gaps/timestamps/prompt_version unless supplied) and saves via `save_manual`
  (can also create a manual note when none exists).
- UI/API: `_note_json` exposes summary, sections, examples, key_points, diagram,
  prompt_version, and `edited` bool only (gaps/timestamps stripped). SPA renders
  the note body through `NoteBody` in the canonical Course → Learn reading pane:
  overview lead, `ReaderControls` (`Aa` S/M/L size + Sans/Serif persisted in
  `cg-reader-prefs`), reading-time estimate, section TOC scroll-spy (right rail
  on `xl+`), `MermaidDiagram` for optional diagrams, and lazily loaded
  `TopicReferences` panel backed by `/api/courses/{id}/topics/{topic_id}/references`.
  `NoteProse` parses GFM Markdown via react-markdown + remark-gfm + remark-math +
  rehype-katex with curated highlight.js grammars, GitHub-style callouts
  (`[!NOTE]`/`[!TIP]`/`[!IMPORTANT]`/`[!WARNING]`/`[!CAUTION]`), no raw HTML
  (`rehype-raw` absent), URL sanitization (`http`/`https`/`mailto`/in-page
  anchors; external links `target=_blank rel=noreferrer noopener`), and copy
  controls using `useCopyFeedback` ("Copy failed" on rejection). `MermaidDiagram`
  lazy-imports mermaid, initializes with `securityLevel: "strict"` and theme
  variables read from live CSS tokens (re-rendering on `[data-theme]` change via
  MutationObserver), shows raw source + Copy Source on parse error, and offers a
  hover toolbar (Zoom lightbox with +/-/0/keys/wheel/pinch/double-click/Esc,
  native Fullscreen toggle, Reset, Download SVG, Copy SVG, Copy Source, Toggle
  source). Long fenced code starts collapsed past 12 lines with Show more/less;
  tables scroll horizontally inside `.note-table-wrap` and offer an Expand modal.
  Notes have no timestamps/source chips/
  gap warnings; build freshness/prompt staleness appears only in the course
  Generate tab. Citations/annotations: text selection in the reader opens
  `SelectionPopover` (five-color highlight + optional note saved via `POST
  /api/courses/{id}/highlights`, Explain/Simplify inline grounded answers, Ask
  handoff, custom flashcard form via `POST .../flashcards/custom`, Copy); saved
  highlights are listed/edited/deleted in `HighlightsPanel` with the same
  five-color palette; references route keeps source title, timestamp/page, and
  local `#t=`/`#page=` links.

### 7.9 Quiz generation (`quiz/generator.py`)

- `to_question(course_id, topic_id, item, origin)` validates/normalizes one
  `QuestionSchema` item:
  - type aliases normalized to `mcq`/`short`/`truefalse` (spellings like
    true/false, multiple-choice, short_answer etc via validator);
  - prompt/explanation/answer stripped; any empty → drop;
  - MCQ: >=2 nonempty options and answer exactly in options, otherwise drop;
  - true/false: answer casefold true/false only, normalized to answer
    `"True"`/`"False"` and options `("True","False")`;
  - short: drops any options, answer truncated to 300 chars;
  - difficulty clamped 1..3; `source_ref=None`; domain invariants enforced;
  - returns `Question` with random `q_<12hex>` id or None.
- `QuestionSchema` accepts aliases: `answer` aliases answer/correct_answer/
  correct/answer_text default `""`; `explanation` default `""`; `difficulty`
  default 2; `type` default `mcq`; no `source_ref` field (stray fields ignored).
- Prompt (`_QUIZ_SYSTEM` in `prompts.py`): mostly 4-option MCQ, some true/false,
  occasional short answer, varied angles, difficulty 1-3; every answer
  supported by evidence; no citations/timestamps/source ids; explanation always
  required. Existing questions (prompts/answers, up to 20) passed for revision in
  touched batch path.
- Evidence: source excerpts (all linked source kinds) + major subtopic bullets;
  no source ids/citations.
- Batch: `generate_questions_batch` packs up to `_BATCH_TOPICS=10` topics per
  call (`BatchQuizSchema` topics/items/results, item topic_id aliases, aliases
  T1..); missing topic or whole-chunk failure falls back per-topic
  `generate_questions` via `ThreadPoolExecutor(max_workers=5)` on main thread
  writes sequential. New questions for a touched topic first go through
  `dedupe_against_bank` against the bank without the rows being replaced
  (`QuestionRepository.replaceable_ids`). If none are left, the old questions stay.
  Otherwise `delete_for_topic(topic_id, preserve_manual=True)` removes the old rows
  except edited (`edited_at`), flagged, or already answered (`times_seen > 0`)
  questions, then `QuestionRepository.add_many` (exact
  `content_hash` of `course_id|normalized prompt|answer` unique; returns inserted
  count).
- Manual curation (`CurationRepository`): `update_question` patches
  prompt/options/answer/explanation/difficulty (1..5)/flagged/topic_id, enforces
  MCQ invariants (>=2 options, answer in options), validates topic ownership,
  and stamps `edited_at`; `DELETE /api/questions/{qid}` deletes the question
  (stats cascade) and removes only empty unsubmitted `quiz_sessions` whose
  frozen `question_ids_json` contains it (`submitted_at IS NULL` and empty/
  `'{}'` `answers_json`); submitted sessions retain immutable result snapshots.
  `_question_json` exposes `flagged`/`edited` booleans. Note
  single-topic regeneration preview (`CourseBuilder.preview_topic_regenerate`)
  generates a proposed note via `generate_note` and proposed questions via
  `generate_questions` without writing; accept/apply uses
  `CurationRepository.replace_note_and_questions`, which deletes only empty
  unsubmitted `quiz_sessions` freezing the topic's current questions (submitted
  histories stay), deletes the topic's
  questions, upserts the note with `overwrite_manual=True`, then inserts the
  normalized questions with the note's prompt_version.
- Embedding dedupe: `dedupe_against_bank` embeds `prompt\nanswer` for new questions
  and bank (each text once per build through the shared `vectors` map), drops new ones with cosine >= `DEDUPE_COSINE=0.9`; if embedding call
  fails logs warning and keeps all (DB hash still applies).
- Extension: `builder.extend(course_id, focus, count)` requires topics; picks
  best topic by word overlap of focus with topic title+summary; gathers source
  ids from subtopic `covered_by`; retrieves up to 20 segments matching focus
  words across those sources formatted `[source_id] text` (300 chars) or None;
  `generate_extension_questions` calls `quiz_messages("Extension: focus",
  evidence or focus, count)` and stamps `origin=extension`, `source_ref=None`.
- Gap-fill: `builder.fill_gaps(course_id, count)` iterates topics with stored
  note gaps, flattens missing subtopic texts per topic, calls
  `generate_gap_questions` → prompt `"Missing ideas: ..."` with missing list,
  stamps `origin=gapfill`; adds via `add_many`. No citations displayed/stored.
  Extension and gap-fill routes are surfaced in the SPA Coverage panel
  (`CoveragePanel.tsx`) and the Learn reader's `TopicExtendQuestions` disclosure
  alongside the coverage matrix; the practice builder does not show them.
  Actionable `ConfigError` messages (missing gateway key/model) surface in the
  panel with an Open Settings link.
- Short-answer grading (`web/serializers.py::_answers_match`): short answers
  go through `domain/answers.py::short_answer_matches`, which ignores case, spacing,
  edge punctuation, a leading article, letter hyphens, and simple plurals and accepts
  either half of `Long name (ABBR)`; `quizLogic.ts::shortAnswerMatches` mirrors it; MCQ/truefalse
  exact option text.

### 7.10 Session assembly, drafts, progress (`web/routers/quiz.py`, `web/progress.py`, `web/routers/sessions.py`)

```python
# web/routers/quiz.py::_create_session (abridged)
selected = list(dict.fromkeys(topic_ids or []))
requested = list(dict.fromkeys(question_ids or []))
if selected:
    all_topic_ids = {topic.id for topic in course_topics(course_id)}
    if set(selected) == all_topic_ids:
        selected = []  # selecting every topic == no topic filter
pool = questions.list_for_course(course_id)
if selected:
    pool = [q for q in pool if q.topic_id in set(selected)]
if requested:
    pool = [q for q in pool if q.id in set(requested)]
    if not pool:
        raise ValueError("none of the requested questions are available; start a new practice")
elif mode in ("missed", "unseen"):
    # Latest-attempt mastery: qid -> (last_ok, times_seen)
    mastery = questions.mastery_for_course(course_id)
    if mode == "missed":
        pool = [q for q in pool if mastery.get(q.id, (False, 0))[1] > 0
                and not mastery.get(q.id, (False, 0))[0]]
    else:
        pool = [q for q in pool if mastery.get(q.id, (False, 0))[1] == 0]
elif mode == "due":  # retained legacy, backend only
    due_ids = {str(item["id"]) for item in ReviewRepository(db).due_questions(course_id)}
    pool = [q for q in pool if q.id in due_ids]
seed = random.SystemRandom().randrange(2**31)
picked, orders = make_session(
    pool, len(pool) if count is None else count, seed,
    questions.stats_for_course(course_id),
    recent_ids=sessions.recent_question_ids(no_repeat_sessions),
)
scope_json = {"course_id": course_id}
if selected: scope_json["topic_ids"] = selected
if requested: scope_json["question_ids"] = requested
elif mode != "all": scope_json["mode"] = mode
sessions.create(json.dumps(scope_json), seed, [q.id for q in picked], orders)
```

- Request body: optional `topic_ids` (empty = whole course bank; selecting
  every existing course topic is normalized to `[]` so checking all boxes
  behaves exactly like no topic filter); optional `mode` in
  `all|missed|unseen|due`; optional `question_ids` explicit retry pool
  (validated against the selected/course pool; empty result raises 400 "none of
  the requested questions are available"; takes precedence over `mode`);
  optional `count` 1-100 (omitted = every eligible question; explicit count caps
  draw by pool size). `missed` uses latest-attempt mastery: seen and latest
  attempt wrong (`times_seen > 0 and last_ok == False`), so answering a missed
  question correctly removes it from the pool immediately; `unseen` is
  `times_seen == 0`. Legacy `due` filters to ids returned by
  `ReviewRepository.due_questions(course_id)`, which now means explicitly
  scheduled reviews only (`next_review_at IS NOT NULL AND next_review_at <= now`),
  never unseen questions; the primary UI no longer sends or offers it. Error
  messages distinguish selected-topic-empty, mode-empty (`"no <mode> questions in
  the selected topics"`), requested-missing, and no-questions-yet.
- `make_session` (pure, deterministic for seed): raises if count < 1; if recent
  ids provided and enough fresh questions remain to fill `min(count, len(pool))`,
  pool excludes recent ids (never empties session); for each question computes
  weight `1 + 3*(times_seen == 0) + 2*(wrong > 0) + 1/(1 + times_seen)` and key
  `rng.random() ** (1/weight)`, sorts descending, picks first `count`; generates
  option permutation with `rng.sample(range(len(options)), len(options))` for each
  picked question with options.
- **Grading & mastery**: `_ResultsSubmit` declares only `answers: dict[str, str]`;
  legacy clients may still send extra `confidence`/`ratings` fields and
  Pydantic's default extra-field ignoring accepts the request, but those fields
  are ignored. On first submit, `_grade_session` grades answers against the
  current question models, freezes a `results_json` snapshot of
  `{"question": _question_json(q), "chosen": chosen, "correct": bool}` for every
  item, persists answers + snapshot via `SessionRepository.save_answers` (clears
  the draft), and calls `QuestionRepository.record_answer(question_id, correct)`,
  updating `question_stats` `times_seen`, `correct`/`wrong`, `last_seen_at`, and
  latest-attempt `last_correct` (1/0). Legacy rows with NULL `last_correct` fall
  back to `wrong == 0 and correct > 0` (in `mastery_for_course`). Submission
  never calls `ReviewRepository.apply_review`/`record_activity` and never writes
  `study_activity`; SM-2 columns on the same `question_stats` row (`ease_factor`,
  `interval_days`, `repetitions`, `next_review_at`, `last_rating`) are retained
  legacy/internal state touched only by explicit `/api/reviews/*` routes or
  `ReviewRepository.save_state`. Resubmission returns stored results/snapshot
  before any write, so mastery stats are never double-counted; later edits or
  deletions of questions never alter the frozen snapshot (`_grade_stored_session`
  returns snapshot rows; only legacy submitted rows without a snapshot re-grade
  stored answers against current bank questions).
- **Scope classification & honest stats** (`web/progress.py::classify_session_scope`):
  a session's parsed `scope_json` is classified using `valid_question_ids`
  (session question ids still present in the bank), `question_count` (course
  bank size), and existing topic titles. Topic ids are de-duplicated, unknown/
  deleted topic ids dropped, and a topic list covering every existing course
  topic is normalized to `[]`. `mode` defaults to `"all"` when absent/blank.
  Rules in priority order:

  | Condition | `scope_kind` | `scope_label` |
  |---|---|---|
  | `question_ids` non-empty | `retry` | `Retry missed` |
  | `mode == "missed"` | `missed` | `Missed practice` |
  | `mode == "unseen"` | `unseen` | `Unseen practice` |
  | `mode == "due"` (legacy) | `due` | `Review practice` |
  | 1 effective topic | `single_topic` | `Topic: <title>` |
  | >1 effective topics | `multi_topic` | `<k> topics` |
  | no topic/question/mode scope, `question_count > 0`, `total == question_count` | `full_course` | `Full course` |
  | otherwise (no effective topic/question/mode scope) | `mixed_sample` | `N-question practice` (`total`) |

  Each classification also returns `topic_ids` (effective topic scope list) and
  `mode`. Session aggregation (`_session_analytics`) runs over every session in
  `sessions.list_for_course` (newest first). Submitted rows carrying a results
  snapshot derive question ids/correct/answered from the snapshot
  (`_snapshot_metrics`, preferring snapshot question ids so deleted questions
  still count in the original denominator and classification uses
  `max(question_count, len(snapshot_ids))`); legacy rows fall back to grading
  stored answers against current bank questions. It computes:
  - `full_quiz_best_score`, `full_quiz_latest_score`, `full_quiz_count` from
    `full_course` sessions only (newest-first rows make the first full score
    latest);
  - `mixed_sample_best_score`, `mixed_sample_latest_score`,
    `mixed_sample_avg_score` (rounded mean), `mixed_sample_count` from
    `mixed_sample` sessions only;
  - per-topic `topic_quiz_best_score`, `topic_quiz_latest_score`,
    `topic_quiz_count` from `single_topic` sessions targeting that topic only
    (multi-topic, retry, missed/unseen, and legacy due sessions never affect
    topic quiz stats);
  - `sessions_submitted` (all submitted sessions) and `has_draft_session` (an
    unsubmitted session with non-empty draft answers);
  - `last_studied_at` = max of latest `topic_views.viewed_at`
    (`TopicRepository.last_viewed_at`), session `created_at` for unsubmitted
    rows, and `submitted_at`/`created_at` for submitted rows (ISO strings).
  `_learning_totals` derives `question_count`, `questions_mastered` (`last_ok`
  and seen), `questions_seen` (`times_seen > 0`), `questions_missed`
  (`seen - mastered`), and `mastery_pct` (`round(100 * mastered / question_count)`
  or `null` when there are 0 questions). `_remaining_read_minutes` sums
  `max(1, ceil(words / 200))` over notes of topics whose status is not complete
  (word count spans summary, section headings/bodies, example titles/bodies, key
  points). The shared top-level learning stats
  fields are exactly `COURSE_LEARNING_STAT_FIELDS`: `question_count`,
  `questions_mastered`, `questions_seen`, `questions_missed`, `mastery_pct`,
  `full_quiz_best_score`, `full_quiz_latest_score`, `full_quiz_count`,
  `mixed_sample_best_score`, `mixed_sample_latest_score`,
  `mixed_sample_avg_score`, `mixed_sample_count`, `sessions_submitted`,
  `has_draft_session`, `last_studied_at`, `remaining_read_minutes`, and
  deprecated `best_score`, which is always assigned
  `full_quiz_best_score` (never cross-scope). They appear at the top level of
  `GET /api/courses` (each item also has `id`, `title`, visual settings,
  library metadata, `source_count`, `topic_count`, `job_counts`),
  `GET /api/courses/{id}` (each topic also has `answered`/`total`/`mastered`/
  `missed`/`manually_completed` and `topic_quiz_*`), and
  `GET /api/courses/{id}/progress`.
- **Learner progress & completion**: `GET /api/courses/{id}/progress` returns
  `course_id`, `status` (`not_started` / `started` / `complete`),
  `completed_topics`, `topic_count`, the learning stats above (including
  `last_studied_at`/`remaining_read_minutes`), `next_topic_id`
  (first incomplete topic id, else first topic, else null), `topics` (each:
  `id`, `title`, `status`, `accuracy`, `answered`, `total`, `mastered`,
  `missed` = `seen - mastered`, `manually_completed`,
  `topic_quiz_best_score`, `topic_quiz_latest_score`, `topic_quiz_count`), and
  `sessions` (history rows newest-first, capped at 12 after full aggregation;
  each has `id`, `created_at`, `submitted_at`, `submitted`, `answered`, `total`,
  `score`, `has_draft`, `scope_kind`, `scope_label`, `topic_ids`, `mode`;
  unsubmitted rows with zero answered are omitted). A question is mastered when
  `last_correct = 1`; `TopicRepository.viewed_topic_ids` supplies opened topic
  ids and `completed_topic_ids` supplies manual completions. A topic is
  `complete` when `(total > 0 and mastered == total)` (100% latest-attempt
  mastery) **or** manually completed (`topic_completions` row); manual
  completion never changes `accuracy`/`mastered`/`answered`; otherwise
  `started` when it was opened (`topic_views`) or any question was seen, else
  `not_started`. Accuracy is
  `round(100 * mastered / total)` once seen, else `null`. Course `complete`
  when topics exist and every topic is complete; `started` when any topic was
  opened/seen/manually completed; otherwise `not_started`. `course_summary`
  shares the same helpers for the Dashboard list; course detail topics include
  the same per-topic learning stats.
  `POST /api/courses/{id}/topics/{topic_id}/view` validates course/topic
  ownership, inserts into `topic_views` with `INSERT OR IGNORE` (first
  `viewed_at` kept), and returns `{ok, topic_id}`;
  opening never writes `question_stats` or session rows.
  `PUT /api/courses/{id}/topics/{topic_id}/complete` toggles
  `topic_completions` (`INSERT OR IGNORE` keeps first `completed_at`, false
  deletes) and returns `{ok, topic_id, completed}`. Personal notes are separate
  from `notes`: `GET/PUT .../topics/{topic_id}/personal-note` read/upsert
  `topic_personal_notes` (`content` up to 100,000 chars, empty allowed; 400
  beyond limit; 404 cross-course/missing topic), and are never overwritten by
  note generation.
  Completion no longer accepts a 90% topic: weak-topic practice threshold
  remains `accuracy < 90` only as a QuizPage preset.
  Generation freshness lives only in the course Generate tab (`generation`:
  prompt version, notes total/current/outdated, `manual_notes` = notes with
  `edited_at`, questions total/current/outdated, sources processed/failed/
  outdated, `needs_rebuild`).
- `GET /api/sessions/{id}` returns questions in frozen order with
  `options = shuffled_options(question, order)` (stored permutation), plus
  `draft_answers`, `current_index`, `flags`, and `submitted`.
  `POST /api/sessions/{id}/draft {answers, current_index?, flags?}` saves
  in-progress answers to `draft_answers_json` and navigator state to
  `current_index`/`flags_json` (`COALESCE` keeps omitted fields) only when
  `submitted_at IS NULL` AND `answers_json` is NULL/empty/`{}` (ignored after
  submission, including legacy rows with answers but NULL `submitted_at`;
  missing session → 404). SessionPage restores drafts/index/flags and persists
  edits through `DraftSaveQueue` (choices/flags/nav immediate, short-answer
  typing 200 ms debounce, flush on unmount/Exit/pagehide/visibility/submit);
  Exit saves/returns to practice; submitted session answers + frozen
  `results_json` persist with `submitted_at` (`007` + `012` + `023`). If GET
  reports `submitted: true`, SessionPage redirects (`replace`) to results and
  skips autosave.
- `GET/POST /api/sessions/{id}/results` grade per frozen order; `is_submitted`
  is true when `submitted_at` is set or legacy `answers_json` is non-empty;
  `GET .../results` returns `{results: [], submitted: false}` until submitted
  and otherwise uses `_grade_stored_session` (snapshot when present, else legacy
  re-grade). `POST .../results` is idempotent: if already submitted it returns
  stored results/snapshot without mutating answers or calling `record_answer`
  again; the first submit grades the questions that still exist (`_live_questions`
  skips removed ones; 404 only when none are left), persists answers + frozen
  snapshot via `save_answers` (clears draft), then records mastery stats once
  for answered questions only (skipped ones keep their previous state)
  (no SM-2/activity writes).
  Deleting a
  question or accepting/regenerating a topic removes only empty unsubmitted
  sessions freezing removed questions.
- Runtime UI flow: QuizPage builds sessions from All/Missed (latest attempt)/
  Unseen pools, length, topic selection, Weak topics preset (`answered > 0` and
  accuracy < 90), Exam/Instant feedback, and optional 60s/question timer
  (default Quick 10, All questions, all topics; localStorage
  `cg-practice:<courseId>` remembers `{mode, size, topicIds, feedback, timed}`);
  creating a timed session writes `cg-session-timer:<sessionId>` =
  `sessionTimerSeconds(actual item count)` (clears stale marker when untimed)
  and writes `cg-session-mode:<sessionId>`; Dashboard has no due card and never
  calls `/api/reviews/due` (ContinueCard uses last visit + draft sessions;
  My Library tabs/folders/Grid-List organize courses). QuizPage
  fetches `/api/courses/{id}/progress` best-effort for its Course stats sidebar,
  shows `/quiz` counts (`counts` and `topic_counts`, latest-attempt
  missed/unseen), scope-aware stats (mastery ring, full quiz vs mixed samples,
  breakdown chips), and recent sessions with scope pills (submitted →
  score/Review; draft → Resume). SessionPage handles DraftSaveQueue auto-save/
  Retry, navigator/flags, clear/flag/report, summary modal, countdown
  timer/auto-submit, instant feedback/keyboard, and submits answers only;
  ResultsPage renders `MasteryRing`+`CountUp`, Correct/Incorrect/Skipped cards,
  topic performance bars, recommended revision, skipped-aware All/Missed filter,
  Retry incorrect (`question_ids`), Review topic `SlideOver`, answer-report
  buttons, Open notes links, short-answer diff, mastery celebration, and
  explanation styles (no review rating; details in §1.2). The Practice tab
  surfaces stats, recent attempts, and the mistake notebook from
  `GET /api/courses/{id}/mistakes`. Selecting a topic in the sidebar does not
  show generation/pending details.
- `QuizScope` dataclass exists in domain for future/query use; current session
  code filters by course_id, topic_ids, mode, and question_ids directly.
- Mistake notebook: `GET /api/courses/{id}/mistakes` walks
  `questions.list_for_course`, keeps rows with `times_seen > 0` and
  `last_correct` false from `mastery_for_course`, adds `topic_title` from course
  topics (fallback `"Unassigned"`) and `times_seen`, returns
  `{course:{id,title}, count, questions}` (ordered bank order).
- Question reports: `CurationRepository.report_question(question_id, reason="")`
  gets the question (LookupError 404), inserts `question_reports` with id
  `qr_...` and reason truncated to 500 chars, and sets `questions.flagged = 1`
  inside one transaction; `POST /api/questions/{qid}/report` returns
  `{ok: true, flagged: true}`.

### 7.11 Explanations (`web/routers/sessions.py::_explain_text`, `llm/prompts.py`)

- Static `explanation` is generated with every question.
- On demand `GET /api/sessions/{session_id}/explain/{question_id}?style=...&answer=...`:
  validate style in `{simple, example, why_wrong, step_by_step}`; load session
  and question; truncate answer to 2000 chars; hash `sha256(answer)[:16]`; cache
  lookup `(question_id, style, answer_hash, PROMPT_VERSION)`; if miss, evidence
  = legacy `question.source_ref.excerpt` if present else `question.explanation`;
  call `llm.complete(task="explain", messages=explain_messages(question.prompt,
  question.answer, answer or None, style, evidence, options=question.options,
  explanation=question.explanation), schema=ExplanationSchema)`; store and return
  text. Invalid style → 400 ValueError.
- Context includes prompt, correct answer, options, user answer, static
  explanation, legacy excerpt fallback, style instructions; answers are cached by
  `(question_id, style, answer_hash, prompt_version)`. Cached rows are cleared on
  settings save only when the saved API key or model identity changes
  (unchanged/thinking-only saves keep them). `/explain` always uses
  `runtime_llm` (`container.active_llm`) built from saved settings, never a
  background build's per-run override adapter. No citations/source links are
  requested or rendered. ResultsPage omits the `why_wrong` style button for
  correctly answered questions (both button row and rendered explanation) and
  renders `ShortAnswerDiff` (matched/missing/extra token highlighting with
  case-insensitive matching, punctuation forgiveness, and missing summary) for
  wrong typed short answers.

### 7.12 Rendering, exports, and backup (`render/*.py`, `exporter.py`)

- `render/markdown.py`: pure Markdown renderers. `render_notes`: header
  `# <course_title>`, one section per merged topic `## <n>. <title>`, note
  summary, `### <heading>` sections with body, optional `### Examples` heading
  with `**<title>**` and body (raw code-like bodies fenced automatically by
  heuristic), `**Key points**` bullet list, optional ```` ```mermaid ... ``` ````
  block with italic caption. Missing note → `_No notes yet._`. No timestamps,
  citations, source refs, or gaps printed. `render_quiz`: header
  `# <course_title> - Quiz`, groups by origin headings `Grounded in sources`
  (video), `Extension questions`, `Gap-fill questions`; prompts as
  `### n. <prompt>`, options as `- [ ] <option>` (canonical order; no session
  shuffle in export); all answers/explanations collapsed in
  `<details><summary>Reveal answers</summary>` numbered list with bold answer and
  italic explanation. No source/citation lines.
- `render/html.py`: `render_html(course_title, topics, notes, questions)` returns
  a complete self-contained printable HTML document (inline CSS, escaped text,
  topic sections with summary/sections/examples/key points/diagram source, quiz
  section with answers) served inline so the browser can Save as PDF.
- `render/docx.py`: `render_docx(course_title, topics, notes)` builds a minimal
  valid OOXML ZIP (`[Content_Types].xml`, `_rels/.rels`,
  `word/_rels/document.xml.rels`, `word/styles.xml`, `word/document.xml`) with
  escaped text, Title/Heading1/Heading2/Code styles, examples, key points, and
  diagram text — no `python-docx` dependency.
- `render/anki.py`: `render_anki_tsv`/`render_anki` emit `front, back, tags` rows
  (TSV/CSV, no header) for every question (prompt -> answer + explanation) and
  note-derived cards (key points and section headings/bodies) with normalized
  course/topic/origin/flashcard tags; HTML-escaped with `<br>` line breaks.
- `render/obsidian.py`: `render_obsidian_zip` returns a ZIP with `Index.md`,
  one Markdown file per topic (sanitized unique filenames, YAML frontmatter,
  sections/examples/key points/diagram, `## Related topics` wikilinks), and
  escaped YAML quoting.
- Export routes (`web/routers/courses.py`): `GET .../export/notes` and `.../quiz`
  (Markdown attachments), `.../export/json` (`course-generator-dump/2`
  attachment), `.../export/html` (inline `text/html`), `.../export/docx`
  (`application/vnd.openxmlformats-officedocument.wordprocessingml.document`),
  `.../export/anki?format=tsv|csv` (invalid format -> 400
  `"format must be 'tsv' or 'csv'"`), `.../export/obsidian`
  (`application/zip`); filenames use an ASCII-sanitized title stem. CLI
  `export`/`dump` remain Markdown/JSON only.
- Full-course backup/restore (`exporter.py`): `dump_course(db, course_id)`
  produces `format: "course-generator-dump/2"` with course visual settings,
  sources (external_id, metadata, page ranges, latest job state/error, segments),
  topics/subtopics (refs/covered_by), notes (sections/examples/gaps/timestamps/
  prompt_version), questions with prompt_version/stats, `unassigned_questions`,
  this course's sessions only (`scope_json.course_id`; scope, seed, question_ids, option_orders, answers, draft_answers,
  additive `results` frozen snapshot or null, `current_index`, `flags`,
  submitted flag/timestamp), playlist_batches, and `bookmarks`
  rows (`topic_id`, `created_at`). The `learner` key (`learner_backup.py`,
  `dump_learner_data`/`import_learner_data`) holds `library`, `highlights`,
  `personal_notes`, `completions`, `views`, `edited_notes`, `question_marks`
  (flagged/edited/`last_correct`), `custom_flashcards`, `flashcard_ratings`, and
  `playlists`; ids are remapped on import and a missing key is accepted. It does
  not include `build_runs`, Ask chats, question reports, or uploaded files, and
  playlist batches are not restored. Legacy `Note.timestamps` are carried only
  as stored. `import_course` accepts `/1` and `/2`
  snapshots: validates format/title, creates a new course, maps old→new
  source/topic/question ids, restores sources/segments (marking metadata-less
  imported sources extracted with `PROMPT_VERSION`), recreates completed
  `topics_done` jobs, subtopics refs, notes, questions (+stats deriving
  `last_correct` from wrong/correct), sessions (mapping answers/drafts/orders,
  remapping frozen result snapshot question ids/course_id/topic_id and
  current_index/flags, preserving submitted state), and bookmarks (string or
  dict entries; absent in `/1`), and deletes the partial course on any failure.
  `POST /api/courses/import`
  bounds uploads by `max_upload_bytes`; CLI `dump` writes `<course_id>.json`.
  Dashboard exposes Import course (.json) + per-card overflow-menu Export backup
  (.json); the course More tab offers `CourseBackupCard` (JSON backup, Markdown
  notes/quiz, printable HTML, DOCX, Anki TSV, Obsidian ZIP) alongside
  `ExportMenu`. No explanation Markdown file/export exists.

### 7.13 Additional source kinds (`audio`, `text_file`, `web_article`)

- `SourceKind` adds `AUDIO`, `TEXT_FILE`, `WEB_ARTICLE`; `SegmentKind` adds
  `TEXT`. `media.py` store helpers stream uploads under `max_upload_bytes` with
  suffix validation: `store_audio` accepts `.mp3/.wav/.m4a/.flac/.ogg/.opus`,
  `store_text_file` accepts `.md/.markdown/.txt` (filename sanitized to basename),
  `store_article` runs `validate_public_url_static` (PermanentError -> ValueError
  400) and stores the cleaned URL as title/location; audio/text files are
  content-addressed under `data/uploads/<sha256><ext>`; `enqueue_if_idle` queues
  a job unless an active/completed job exists; `source_media_path` returns the
  uploaded path for `AUDIO`/`TEXT_FILE` and `None` for `WEB_ARTICLE`.
- `AudioProcessor`: `pending` verifies the file exists; `media_pending` no-op;
  `ingested` skips if TRANSCRIPT segments already exist, otherwise requires a
  transcriber (`PermanentError` when unconfigured), transcribes under `ml_lock`
  into `SegmentKind.TRANSCRIPT` segments with `Locator(start_s,end_s)` per cue
  (empty cues -> `PermanentError("transcription produced no text")`);
  `extracted`/`enriched` no-op; `other()` raises `PermanentError`.
- `TextProcessor`: `pending` verifies file exists; `ingested` reads UTF-8 with
  replacement (`OSError`/empty -> `PermanentError`), calls
  `split_text_chunks(text, max_chars=4000)` (normalizes newlines, splits
  paragraphs, starts a new chunk at Markdown headings matching
  `^#{1,6}\s+\S`, splits over-long blocks at `max_chars` into sequential pieces),
  stores `SegmentKind.TEXT` segments with sequential page-like locators
  (`page_start=page_end=index`, 1-based). `ArticleProcessor` shares the same
  splitter/fetcher: `pending`/`media_pending` no-op, `ingested` skips when
  segments exist, fetches via `fetch_web_article` (injectable fetcher; propagates
  `PermanentError`/`TransientError`), splits `WebArticle.text`, stores `TEXT`
  segments, logs title; empty -> `PermanentError`. Both processors raise
  `PermanentError` on unexpected states.
- `sources/web_article.py` SSRF guard: scheme http/https only, no username/
  password, host required; rejects `localhost`, `localhost.localdomain`,
  `*.local`, and blocked IP literals (private, loopback, link-local, multicast,
  reserved, unspecified; IPv4-mapped IPv6 unwrapped). `validate_public_url` also
  resolves the host (injectable resolver; DNS OSError/empty -> TransientError)
  and rejects if any resolved address is blocked (PermanentError). Fetch loop
  uses `httpx.Client(follow_redirects=False, timeout=20)` and re-validates each
  301/302/303/307/308 redirect target (max 3 hops); 5xx/network -> TransientError,
  4xx/oversize (2 MB)/empty text -> PermanentError; decodes declared charset,
  parses HTML with `HTMLParser` skipping script/style/noscript/svg/template and
  block-separating text, falls back to paragraph splitting for plain text, title
  falls back to URL netloc or `"Web article"`, text capped at 200k chars.
- Extraction integration: `LessonExtractor._full_content` reads document
  segments (`PDF_TEXT` + uploaded text/article `TEXT`) in locator page/section
  order when present, otherwise `TRANSCRIPT`/`OCR` in time order;
  `CourseBuilder._topic_excerpts` treats `TEXT` like `PDF_TEXT` page windows;
  `SourceCitation` accepts page-based citations for document kinds
  (`PDF`, `TEXT_FILE`, `WEB_ARTICLE`) and timestamp-based for media kinds.
  `TEXT` segments are also FTS-indexed and retrieved by grounded Ask.

### 7.14 Spaced repetition (retained legacy) and self-paced flashcards

- **Self-paced model:** normal quiz submission updates latest-attempt mastery
  only and never touches SM-2 columns or `study_activity`; there is no daily due
  queue, streak, or forced rating prompt in the primary UI. The pure
  `quiz/scheduler.py` (`ReviewRating` IntEnum `AGAIN=0, HARD=1, GOOD=2, EASY=3`,
  `ReviewState(ease_factor=2.5, interval_days=0.0, repetitions=0,
  next_review_at=None, last_rating=None)`, `rating_from_result(correct,
  confidence)`, `schedule_review(state, rating, now)`, `is_due(state, now)`); the
  SM-2 columns on `question_stats` are retained legacy/internal state used only
  by the explicit `/api/reviews/*` routes and tests (flashcard state lives in
  `flashcard_stats`). Scheduling math is
  unchanged: SM-2 quality mapping (`Again=1, Hard=3, Good=4, Easy=5`), ease
  `ease + (0.1 - (5-q)*(0.08 + (5-q)*0.02))` floored at 1.3, quality <3 resets
  repetitions=0/interval=1.0, otherwise intervals 1.0 then 6.0 then
  `max(1.0, interval_days) * ease`, `next_review_at` UTC ISO seconds;
  `is_due(state, now)` is true when `next_review_at` is unset/unparseable or
  `<= now`; flashcard routes guard with `state.next_review_at is not None`
  before calling it, so unseen/unscheduled cards are never reported due.
  `rating_from_result` is not called by session submit anymore.
- `storage/repos/spaced_repetition.py::ReviewRepository` persists legacy SM-2
  state on `question_stats` (`get_state`/`save_state` upsert without touching
  answer counters; unseen -> default state), `apply_review(question_id, rating,
  correct=None, now=None)` schedules + records one `study_activity` row for the
  UTC day (`reviews +1`, `correct +1` when correct defaults rating != Again),
  `due_questions(course_id=None, now=None)` returns only explicitly scheduled
  questions whose `next_review_at IS NOT NULL AND next_review_at <= now`
  (`LEFT JOIN question_stats`, ordered by `next_review_at, id`; unseen questions
  are never reported due), `due_counts_by_course`, `streak_days` (consecutive
  active days ending today or yesterday), `today_reviews_count`, and
  `recent_review_ratings`.
- Legacy review routes (internal/compatibility; no primary UI caller):
  `GET /api/reviews/due?course_id=` -> `{due, count, by_course, streak,
  today_reviews}` (initial `count` is 0 for unseen questions);
  `POST /api/reviews/{question_id}/rate {rating: 0..3}` (via Pydantic
  `ReviewRating`, 422 invalid, 404 unknown question) -> `{question_id, rating,
  state}`. `POST /api/courses/{id}/session` still accepts `mode:"due"` and
  filters to `due_questions` ids (legacy backend only); `POST
  /api/sessions/{id}/results` no longer accepts or applies `confidence`/`ratings`
  (extra fields ignored; mastery only).
- Flashcard routes: `GET /api/courses/{id}/flashcards?topic_id=` builds the
  deterministic deck via `build_flashcards`, then appends custom rows from
  `custom_flashcards` filtered by course/topic (oldest first) as
  `custom:<row_id>` with `source: "custom"` and `topic_title` from the course's
  topics (fallback `"General"` when topic_id is null/unknown); merges
  `FlashcardRepository.states_for_course` (scheduled-only `due` helper requiring
  `next_review_at is not None` + `is_due`). Each card returns `{id, front, back,
  topic_id, topic_title, source, state, last_rating, times_reviewed, due}` plus
  top-level `{course, count, due_count}` where `last_rating = state.last_rating`
  and `times_reviewed = state.repetitions` (additive, backward compatible;
  unknown course 404). `POST /api/courses/{id}/flashcards/custom {front, back?,
  topic_id?}` trims/validates non-empty front (400), validates optional topic
  belongs to course (404), inserts a `cf_...` row, and returns 201 `{card}` with
  the deck payload (`custom:<id>`, `source:"custom"`). `due`/`due_count` are
  retained compatibility flags, true only when a rated card's scheduled
  `next_review_at <= now` (never for unseen cards), and the SPA ignores them.
  `POST /api/courses/{id}/flashcards/rate {card_id, rating}` validates card id
  belongs to the course deck (generated or custom; `LookupError` 404) and
  persists state via `FlashcardRepository.rate` (course-scoped `flashcard_stats`
  upsert) returning `{card_id, rating, state, due}` where `due` uses the same
  scheduled-only rule. Both routers accept injectable clock.
  SPA `FlashcardsPage` is self-paced: default `All cards`, filters `Needs review`
  (`last_rating` 0/1) and `Unseen` (`last_rating === null`, fallback
  `repetitions === 0`), plus topic filter seeded from `?topic=<id>`; ratings are
  personal self-assessment (Again/Hard/Good/Easy keys 1–4 after reveal) and
  never block the deck with "due" wording.
- Persistence: `flashcard_stats` rows keyed by deterministic or `custom:<id>`
  card id with `course_id` FK cascade and ease/interval/repetitions/next-review/
  last-rating/updated_at; `custom_flashcards.topic_id` FK is `ON DELETE SET NULL`
  and rows cascade with course deletion; no LLM calls for decks or ratings.

### 7.15 Highlights, grounded Ask, and coverage

- `storage/repos/annotations.py`: `Highlight` dataclass and
  `HighlightRepository` create (trimmed non-empty quote required -> ValueError,
  id `hl_...`, default color `yellow`), list_for_course(topic filter), get
  (LookupError), update(note_text/color/quote with non-empty quote validation),
  delete. `ChatRepository`: create_thread(course_id, title, topic_id optional;
  id `chat_...`, title fallback `"Course questions"`), get_thread, list_threads
  newest first, add_message (validates thread exists, stores citations JSON),
  list_messages chronological with parsed citations (safe fallback `[]`).
  SPA highlight palette (`components/reader/highlightColors.ts`) offers five
  colors (yellow, green, blue, pink, purple), normalizes legacy aliases
  (`rose`->pink, `violet`->purple, `amber`->yellow, `sky`->blue, unknown->
  yellow), and is shared by `SelectionPopover` and `HighlightsPanel` (note/color
  editing, delete confirmation, Ask hook). Selection toolbar also offers
  Explain/Simplify (grounded `POST /ask` with selected quote and inline answer/
  citation chips), Card (custom flashcard form), Copy, and Ask handoff.
- Retrieval (`research/retrieval.py`): `retrieve_course_segments(db, course_id,
  query, topic_id=None, limit=6)` returns only existing-source searchable segments
  (`transcript/ocr/pdf_text/text`); optional topic filter restricts to sources in
  that topic's `source_ids` (unknown topic/empty sources -> []). Uses
  `SearchRepository.search` for candidate ids first (course-scoped, types
  segment), then LIKE fallback over terms >= 3 chars (`max(limit*3, 12)`), dedupes
  by segment id, maps `start_s` -> formatted `ts`, `page_start` -> `page`, title
  from source, text. Returns `{segment_id, source_id, title, kind, ts, page,
  locator, text}`.
- Grounded answer (`research/ask.py`): `answer_course_question(db, llm,
  course_id, question, topic_id=None, limit=6)` trims/validates non-empty
  question; retrieves chunks; no chunks -> `{answer: "I couldn't find relevant
  material in this course's sources to answer that question.", citations: [],
  grounded: false, segments: []}` without calling the LLM; otherwise calls
  `llm.complete(task="ask", prompt_version=PROMPT_VERSION,
  messages=ask_course_messages(question, prompt_chunks), schema=AskCourseSchema)`
  (ConfigError propagates), then verifies each returned citation: if
  `segment_id` supplied it must be in supplied chunks and match optional
  `source_id`; else `source_id` must be in supplied sources, preferring a
  supplied chunk with claimed `ts`/`page` else first; unmatched citations are
  dropped, duplicates collapsed on `(segment_id, source_id)`. Output citation
  `{source_id, segment_id, title, ts, page, excerpt=(quote or chunk text)[:400]}`;
  returns `{answer: text or fallback, citations, grounded: true, segments:[...]}`.
- Routes (`web/routers/annotations.py`): `GET/POST /api/courses/{id}/highlights`
  (POST validates topic belongs to course -> 404; returns 201; list returns
  `{"highlights": [asdict...]}`), `PATCH/DELETE /api/highlights/{id}`;
  `POST /api/courses/{id}/ask {question, topic_id?, thread_id?}` validates course,
  non-empty question (ValueError 400), topic ownership (LookupError 404), optional
  thread belongs to course (404), answers, creates thread if absent (title =
  question[:80]), appends user message and assistant message with citations,
  returns `{course_id, thread_id, thread_title, answer, citations, grounded,
  messages:[user, assistant]}`; `GET /api/courses/{id}/ask/threads` returns
  `{threads}`; `GET /api/ask/threads/{thread_id}` returns `{thread, messages}`
  (LookupError 404).
- Coverage (`courses/coverage.py` + `web/routers/coverage.py`):
  `GET /api/courses/{id}/coverage` returns `{course_id, ...build_coverage}` where
  sources are `{id,title,kind}`, topics list subtopics with `text`,
  `covered_by` (filtered to existing source ids), `missing` (course source ids
  not covered), `gaps_by_source`, and `single_source_subtopics` entries
  `{topic_id, topic_title, subtopic, source_id, source_title}` for subtopics
  covered by exactly one course source. Unknown course 404.

### 7.16 Global search, curation, SSE, and build history contracts

- FTS search (`storage/repos/search.py`): `sanitize_fts_query(query)` extracts up
  to 12 `[\w+#]+` tokens (drops tokens that are only `+#` once quoted), strips
  quotes, wraps each as `"token"` joined with ` AND `; returns None when no token
  remains (empty query -> no hits, no SQL). `SearchRepository.search(query,
  course_id=None, types=None, limit=25)` queries `search_index MATCH ?` with
  optional course/type filters (`course|topic|note|question|segment`), selecting
  `snippet(search_index, -1, '<mark>', '</mark>', '…', 18)` and
  `bm25(search_index) AS rank` ordered by rank, limit clamped 1..100. Returns hit
  dicts `entity_type/entity_id/course_id/topic_id/title/snippet/rank`.
  `search_grouped` groups `course -> courses`, `topic|note -> topics`,
  `question -> questions`, else `transcripts`, plus flat `results`.
  `rebuild()` atomically deletes/reinserts all rows and `search_index_lookup`
  from current tables and returns count. Search triggers (recreated in migration
  `024` on top of `015`) keep rows in sync on insert/update/delete of
  courses(title), topics(title/summary), notes(content), questions(...), and
  searchable segments (transcript/ocr/pdf_text/text); every trigger maps
  `(entity_type, entity_id)` to the FTS rowid through the indexed
  `search_index_lookup` table, so deleting a source/course with many segments
  no longer scans the whole FTS table per segment (O(n²)). Deleting a topic
  removes its notes' index rows (notes cascade FK; topic trigger cleans
  search_index and lookup).
  Route `GET /api/search` parses a comma-separated `types` list; unknown names
  leave no allowed entity types so the result is empty (no fallback to all), and
  `limit` defaults to 25 clamped 1..100.
- Curation (`storage/repos/curation.py` + `web/routers/curation.py`):
  `update_topic` trims/non-empty title, updates summary; `reorder_topics`
  requires exact permutation of existing topic ids (ValueError 400) and calls
  `set_positions`; `delete_topic` deletes notes explicitly (trigger cleanup),
  nulls questions' `topic_id` (keeps bank), deletes topic (subtopics/highlights/
  bookmarks cascade), renumbers remaining positions; `merge_topics` rejects
  self-merge, validates both topics, unions subtopics normalized
  casefold/whitespace with deduped coverage/refs, moves questions to target,
  moves source note only if target has none, moves highlights, moves bookmarks,
  deletes source, uses one transaction; `update_note` described §7.8;
  `update_question` described §7.9; `delete_question` deletes only empty
  unsubmitted sessions whose `question_ids_json` contains it (submitted sessions
  keep snapshots), then question; `report_question` inserts `question_reports`
  (reason max 500 chars) and flags question in one transaction;
  `replace_note_and_questions` deletes topic questions, upserts note
  `overwrite_manual=True`, inserts questions, dropping only empty unsubmitted
  sessions referencing replaced questions. Route payloads: `PATCH topics/{tid} {title?,summary?}` ->
  `{topic:{id,title,summary}}`; `POST topics/reorder {topic_ids}` ->
  `{topics:[{id,position}]}`; `POST topics/merge {source_topic_id,
  target_topic_id}` -> `{topic_id}`; `DELETE topics/{tid}` -> `{ok:true}`;
  `PUT topics/{tid}/note` uses `model_fields_set` to update only provided fields
  (summary/key_points/sections/examples/diagram/gaps/timestamps) -> `{note:
  _note_json}`; `PATCH /api/questions/{qid}` updates provided fields
  (prompt/options/answer/explanation/difficulty/flagged/topic_id) -> `{question:
  _question_json}`; `DELETE /api/questions/{qid}` -> `{ok:true}` (404 when
  missing); `POST /api/questions/{qid}/report {reason?}` -> `{ok:true,
  flagged:true}`; `POST .../topics/{tid}/regenerate?preview=` calls
  `preview_topic_regenerate`; `preview=true` returns `{preview:true, topic:{id,
  title}, current_note, proposed_note, current_questions, proposed_questions}`,
  otherwise applies proposal immediately returning `{note, questions}`;
  `POST .../regenerate/accept {note, questions}` validates note summary/non-empty
  question bodies via Pydantic request schemas (origin/type valid, MCQ
  invariants; regenerates `q_` ids when missing/invalid prefix), persists via
  `replace_note_and_questions`, returns `{note, questions}`.
  `CourseRepository.update_metadata`/`update_course` (via `PATCH /api/courses/{id}`)
  patches title/library metadata with omitted-field sentinels, trims/clears
  folder, validates cover colors, stamps/clears `archived_at`, and title-cases
  non-empty titles; `CourseRepository.delete` explicitly deletes course-scoped
  `quiz_sessions` before deleting the course.
- SSE route (`web/routers/events.py`): `GET /api/events?course_id=` subscribes to
  `EventBroker`, yields `event: connected` first, polls subscriber queue in a
  worker thread (0.5 s poll), emits `format_sse` frames, sends `: keep-alive`
  comments every 15 s, exits on client disconnect, unsubscribes in `finally`.
  Headers `Cache-Control: no-cache`, `Connection: keep-alive`,
  `X-Accel-Buffering: no`, media type `text/event-stream`. Broker drops oldest
  frame on full queue (`dropped_frames` counter), filters by course when both
  event and subscriber have course ids, and exposes `subscriber_count`.
- Build history/telemetry (`storage/repos/build_runs.py`): `create` inserts a
  `running` row (id `run_...`, default message `"Starting build..."`),
  `update_progress` updates steps/message, `finish` writes status/message/error/
  steps/usage/counts/finished_at, `mark_stale_running_failed(message="Server
  restarted during build.")` updates all running rows and returns count,
  `list_for_course(limit=20 clamped 1..100, offset>=0)` returns `{runs, total}`
  newest-first (`started_at DESC, rowid DESC`), `usage_summary()` aggregates
  `usage_json` across all rows into `by_model` and `by_model_task` token totals
  (unknown model -> `"unknown"`) and computes `avg_build_seconds` over complete
  runs with parseable start/finish timestamps plus `runs_counted`. `BuildManager`
  creates/updates/finishes rows with `usage` copied from the per-run adapter's
  `usage_by_task` (only dict entries with int-like prompt/completion/total) and
  current topic/note/question counts when repos are wired; all persistence errors
  are suppressed so builds still run. Routes `GET /api/courses/{id}/builds`
  (course existence 404) and `GET /api/telemetry/usage`.
- BuildManager model validation (`_require_gateway_model`) rejects missing
  key/model (`ConfigError` "no gateway key/model configured...") and models not
  in the persisted catalog when a real adapter is used (injected `llm` bypasses
  validation for tests), with available ids in the message. `start_build`
  resolves effective model override > stored > env for snapshots, begins a
  persisted run, creates a cancel event, spawns daemon thread; duplicate live
  thread for same course returns False. Progress callbacks record
  `current_stage` and snapshot builds steps with `elapsed_seconds`/`eta_seconds`
  (ETA only while running and percent >= 5). `_finish_build` publishes
  `build.finished`/`build.failed`/`build.cancelled` and persists finish; cancel
  sets event + `cancel_requested`/`"Cancelling build..."` snapshot. Failure and
  cancel never clear extraction markers: sources are marked only after their topics
  are merged (`LessonExtractor.mark_sources_saved`), and topics without finished
  notes/quiz stay in `topic_pending_work`, so the next build resumes. Mid-build `ConfigError`
  appends `"Pick a current model in Course Settings and rebuild."` (code string
  retained for compatibility) and triggers catalog sync when using the real
  gateway.

## 8. LLM gateway client (`llm/gateway.py`)

`GatewayLLM` implements `LLMPort` against **OpenCode Zen**, the only supported AI
provider today (direct OpenAI/Anthropic/Google/OpenRouter keys are not
supported). The HTTP adapter is base-URL compatible so other providers could be
added later without touching business logic.

| Concern | Detail |
|---|---|
| Provider | OpenCode Zen only |
| Base URL (default) | `https://opencode.ai/inference/go` (`OPENCODE_BASE_URL` internal/env override) |
| Alternate base URL | `https://opencode.ai/inference` via `OPENCODE_BASE_URL` (still OpenCode Zen, not a separate provider) |
| Chat path | `/openai/v1/chat/completions` |
| Embeddings path | `/openai/v1/embeddings` |
| Model list path | `/v1/models` |
| Auth | `Authorization: Bearer <key>` |
| Key source | `/settings` stored key (`data/llm_settings.json`) → `OPENCODE_API_KEY` → `OPENCODE_GO_API_KEY` → legacy `OC_API_KEY` |
| Model source | `/settings` stored model → `COURSE_LLM_MODEL`/default; task overrides `COURSE_MODEL_<TASK>` for segmentation/merge/notes/quiz/validation/explain/embed (plus `task_models["ask"]` if set programmatically); IDs validated against stored `gateway_models` catalog |
| Session header | `x-opencode-session: ses_course_generator` only when base host is `opencode.ai` or `*.opencode.ai`; omitted otherwise |
| Model discovery | `GET /v1/models` fetched at startup, on settings save, and on `POST /api/settings/models/refresh`; reconciled into `gateway_models` (insert new, delete removed; never wiped on failure). Catalog sync never rewrites `data/llm_settings.json`; an absent saved model is shown as "No model selected" with `configured: false`, the SPA filters it out of pre-selection/fallback prompting, and build requests must send an explicit listed model. Views/validation read SQLite; GatewayLLM falls back to lazy discovery once if no stored catalog; `GET /api/settings` also exposes enriched chat `model_catalog` metadata |
| Usage | Per-task token totals accumulated from chat/embedding response `usage` (`usage_by_task`); `BuildManager` copies this on build finish into `build_runs.usage_json` (aggregated by `/api/telemetry/usage`); no `/v1/usage` call exists |
| User agent | `course-generator/0.1` |

Client behavior:

- On OpenCode hosts sends `response_format: {"type": "json_object"}`; for other
  hosts sends no response_format. No `max_tokens` is sent. Pydantic always parses
  and validates the JSON content; on validation error it appends the error
  message and retries up to 2 repair attempts (3 total calls).
- Reasoning effort: `pick_reasoning_effort(thinking_mode, available_efforts)`
  maps configured `off`/`low`/`medium`/`high`/`xhigh` onto the model's advertised
  effort vocabulary from catalog capabilities (`off` sends `"none"` only if
  advertised, else nothing; unknown mode prefers first available; when catalog
  has no efforts, nothing sent). If gateway rejects `reasoning_effort` (4xx
  ConfigError from `_request`) it strips that field and retries once; the same
  fallback would switch a `json_schema` response format to `json_object` if one
  were present (current requests send `json_object` only).
- Transport: retries 429/5xx/timeout/network up to `max_retries` attempts
  (default 3) with exponential backoff + jitter, honoring `Retry-After` header
  (capped 300 s, otherwise min(60, 2**attempt) * 0.8-1.2); other 4xx →
  `ConfigError`; exhausted → `TransientError`. Default request timeout 120 s.
- Unknown model check: stored catalog or lazy discovery; unknown id raises
  `ConfigError` listing available ids (discovery failure logs warning and
  proceeds rather than blocking every call).
- Embeddings use same client/key, model resolved from task "embed" override or
  `embed_model` (default `text-embedding-3-small`), returns one vector per input
  (mismatch/malformed → `TransientError`).
- Never logs keys/headers; `x-opencode-session` omitted off OpenCode hosts.

## 9. Prompt contracts

Prompts are versioned code in single module `llm/prompts.py`:
`PROMPT_VERSION = "2026-12-21"`; builders return `Sequence[Message]`:
`content_topics_messages`, `batch_content_topics_messages`,
`topic_match_messages`, `merge_messages`, `merge_batch_messages`,
`same_topic_messages`, `notes_messages`, `notes_batch_messages`,
`quiz_messages`, `quiz_batch_messages`, `outline_messages`, `explain_messages`,
`diagram_repair_messages`, `ask_course_messages`. Bump `PROMPT_VERSION` for
contract/prompt changes; extraction markers, notes prompt_version, explanations
cache key all use it. `diagram_repair_messages` (schema `DiagramSchema`) and
`ask_course_messages` (schema `AskCourseSchema`) are focused helpers added
without changing existing stage contracts/outputs, so `PROMPT_VERSION` remains
`2026-12-21`.

Extraction output (`ContentTopicsSchema`): one batch's numbered lessons in, the
batch's major canonical curriculum topics out, each with 2-3 major subtopics per
lesson it draws from (distinct subtopics from multiple lessons kept, no global
cap) whose `source` echoes the lesson number that taught them — no locators; app
grounds them by text search. Optional `research_terms` (≤3) asks the app for web
reference before finalizing:

```json
{
  "research_terms": ["ServiceLoader"],
  "topics": [
    {
      "title": "Java Modules (JPMS)",
      "summary": "How modules isolate packages and expose services.",
      "subtopics": [
        { "text": "Exports and requires", "source": 2 },
        { "text": "ServiceLoader services", "source": 3 }
      ]
    }
  ]
}
```

Schema tolerance: topic `subtopics` accepts `points`/`claims`/`key_points`;
subtopic `text` accepts `point`/`claim`/`title`; `source` accepts
`lesson`/`source_index`/`lesson_index`; `topics` accepts `items`/`results`;
`research_terms` accepts `lookup_terms`/`unknown_terms`/`unclear_terms`.

Topic merge output (`TopicMergeSchema`):

```json
{
  "title": "Compression basics",
  "summary": "Two or three sentences merging all sources.",
  "subtopics": [
    {
      "text": "gzip is faster on small payloads",
      "covered_by": ["src_1"],
      "refs": [{ "source_id": "src_1", "kind": "youtube_video", "ts": "12:34" }]
    }
  ]
}
```

Aliases: title `label`/`name`/`topic`; summary `description`/`overview`;
subtopics `points`/`claims`/`sub_topics`; subtopic text `name`/`title`/`point`/
`claim`/`subtopic`; covered_by `src`/`sources`/`source_ids`/`covered` (string
coerced to one-item list); refs `references`/`citations`; batch item key `key`/
`topic_id`/`topic`/`id`; batch topics `items`/`results`; batch schema requires
the exact JSON shape in prompt. `same_topic_messages` returns
`SameTopicSchema {same_topic: bool}`; batch match proposals return
`TopicMatchSchema {matches: [{source_topic_id, course_topic_id}]}`.

Outline output (`OutlineSchema`): `{"topic_ids": [...]}` ordered list; validated
as exact permutation of course topics (same length and set), else fallback
deterministic order.

Notes output (`NotesSchema`; `sections` and `examples` required min_length=1;
loose string lists coerced to structured shape; `topic` optional default "",
`key_points` default [], `diagram` optional, legacy `gaps`/`timestamps`
accepted but discarded):

```json
{
  "topic": "Compression basics",
  "summary": "Two or three sentences giving the big picture.",
  "sections": [
    {
      "heading": "How dictionary compression works",
      "body": "Multi-paragraph explanation in the model's own words, with paragraphs, lists, and `inline code`."
    }
  ],
  "examples": [
    {
      "title": "Small payload trade-off",
      "body": "```python\nzlib.compress(payload, level=6)\n```\nGzip's small dictionary wins on short responses."
    }
  ],
  "key_points": ["..."],
  "diagram": {
    "kind": "flowchart",
    "mermaid": "flowchart LR\n  A[input] --> B[encoder]",
    "caption": "Pipeline overview"
  }
}
```

`DiagramSchema`: `{kind: str="flowchart", mermaid: str, caption: str=""}`.
Validation per §7.8 (structural; one repair retry; drop if still invalid).
`BatchNotesSchema`: `{notes: [{topic_id, ...NotesSchema fields}]}` with aliases
for notes/items/topics and item topic_id aliases.

Question output (`QuestionSchema`):

```json
{
  "type": "mcq",
  "prompt": "Why does gzip beat brotli on short responses?",
  "options": ["Lower CPU cost", "Higher ratio", "Better dictionary", "Smaller window"],
  "answer": "Lower CPU cost",
  "explanation": "Brotli's stronger dictionary and window cost more CPU...",
  "difficulty": 2
}
```

`type` default `"mcq"`; `options` default `[]`; `answer` default `""` with
aliases `correct_answer`/`correct`/`answer_text`; `explanation` default `""`;
`difficulty` default 2; unlisted fields (including stray `source_ref`/citations)
ignored. Missing/unmatched answer drops only that question; empty prompt or
explanation drops it. `QuizSchema {questions: [...]}`; `BatchQuizSchema
{topics: [{topic_id, questions: [...]}]}` (aliases items/results, item topic_id
aliases). Stub LLM (`tests/support/stub_llm.py`) parses prompt marker tokens for
offline tests; production prompts never depend on stub behavior.

`ExplanationSchema {text: str}`; `explain_messages` carries style constraints
(simple, example, why_wrong, step_by_step) with question, options, answer, user
answer, static explanation, optional legacy excerpt.

Grounded ask output (`AskCourseSchema`): system message instructs the model to
answer ONLY from supplied `COURSE SEGMENTS` (never outside facts or invented
citations); user message lists each chunk as
`[n] SEGMENT_ID: … | SOURCE_ID: … | TITLE: … | LOCATOR: …` plus up to 1600
chars of text. Schema:

```json
{
  "answer": "Ownership ties each value to one owner.",
  "citations": [
    {
      "source_id": "src_1",
      "segment_id": "seg_1",
      "ts": "1:05",
      "page": null,
      "quote": "one mutable owner"
    }
  ]
}
```

`AskCitationSchema` accepts `source_id` (default `""`), `segment_id`, `ts`,
`page` int, and `quote` (aliases `excerpt`/`text`). `research/ask.py` verifies
each citation against the exact supplied chunks by `segment_id`/`source_id`
(+ preferred matching `ts`/`page`) and drops any unsupplied/hallucinated entry
(see §7.15); no-segment questions skip the LLM entirely.

## 10. Configuration (`config.py`)

Values come from environment variables (optionally seeded from `.env` in cwd;
existing env wins; malformed `.env` lines ignored; no YAML file is read).
`Settings`/`LLMSettings` are frozen dataclasses. Numeric parse failures warn and
fall back to defaults; booleans accept 1/true/yes/on and 0/false/no/off (warn and
default otherwise). `Settings()` direct defaults are test-friendly
(`web_research=False`); `Settings.from_env()` defaults `COURSE_WEB_RESEARCH=true`.

```yaml
# LLMSettings
llm:
  base_url: https://opencode.ai/inference/go       # OPENCODE_BASE_URL
  api_key_env: OPENCODE_API_KEY
  session_id: ses_course_generator
  timeout_s: 120                                    # COURSE_LLM_TIMEOUT_S
  max_retries: 3                                    # COURSE_LLM_MAX_RETRIES
  model: ""                                         # COURSE_LLM_MODEL
  embed_model: text-embedding-3-small               # COURSE_EMBED_MODEL
  thinking_mode: off                                # COURSE_LLM_THINKING_MODE (off|low|medium|high|xhigh)
  task_models: {}                                   # COURSE_MODEL_<SEGMENTATION|MERGE|NOTES|QUIZ|VALIDATION|EXPLAIN|EMBED>
  # api_key_override: stored UI key / env OPENCODE_API_KEY / OPENCODE_GO_API_KEY / OC_API_KEY

settings:
  data_dir: data                                    # COURSE_DATA_DIR
  db_path: data/course.db                           # COURSE_DB_PATH
  workers_enabled: true                             # COURSE_WORKERS
  subtitle_threads: 3                               # COURSE_SUBTITLE_THREADS or fallback COURSE_WORKER_THREADS
  download_threads: 2                               # COURSE_DOWNLOAD_THREADS
  ml_threads: 2                                     # COURSE_ML_THREADS
  visual_enabled: false                             # COURSE_VISUAL (default for new courses)
  visual_timing: after                              # COURSE_VISUAL_TIMING (during|after)
  subtitle_reset_seconds: 900                       # COURSE_SUBTITLE_RESET_SECONDS
  playlist_batch_size: 0                            # COURSE_PLAYLIST_BATCH_SIZE (0 = all at once)
  asr_provider: cpu                                 # COURSE_ASR_PROVIDER (cpu|cuda)
  asr_model_dir: null                               # COURSE_ASR_MODEL_DIR
  asr_chunk_seconds: 30                             # COURSE_ASR_CHUNK_SECONDS (min 10)
  visual_max_height: 480                            # COURSE_VISUAL_MAX_HEIGHT
  yt_dlp_cookies_from_browser: null                 # COURSE_YTDLP_COOKIES_FROM_BROWSER
  yt_dlp_cookies_file: null                         # COURSE_YTDLP_COOKIES_FILE
  yt_dlp_proxies: []                                # COURSE_YTDLP_PROXIES (comma-separated)
  yt_dlp_proxy_rotate_every: 4                      # COURSE_YTDLP_PROXY_ROTATE_EVERY
  merge_auto_link: 0.88                             # COURSE_MERGE_AUTO_LINK
  merge_judge_link: 0.75                            # COURSE_MERGE_JUDGE_LINK
  merge_max_links: 3                                # COURSE_MERGE_MAX_LINKS
  outline_mode: deterministic                       # COURSE_OUTLINE_MODE (deterministic|llm)
  no_repeat_sessions: 3                             # COURSE_NO_REPEAT_SESSIONS
  web_research: false (true from_env)               # COURSE_WEB_RESEARCH
  max_upload_bytes: 536870912                       # COURSE_MAX_UPLOAD_MB (default 512 MB)
```

Model IDs are validated against the persisted `gateway_models` catalog when
available; an unknown ID raises `ConfigError` with available ids. UI settings
precedence: stored `data/llm_settings.json` values override env for key/model/
thinking; saving a new key syncs the model catalog and clears cached
explanations.

## 11. Caching and persistence boundaries

| Cache/data | Key / behavior |
|---|---|
| LLM responses | none — every gateway call goes live (no response cache; `llm_cache` dropped by 009) |
| Gateway model catalog | `gateway_models` table persisted; reconciled at startup/settings save/refresh; failed fetch leaves prior rows |
| Artifact files | `artifacts(source_id, kind)` path+sha256 for captions/audio/video/PDF (keyframes reserved, not persisted); media files re-probed before reuse (uploads' own files exempt) |
| Extracted topics | ephemeral in-memory per build; source `metadata_json` markers store `prompt_version`; markers from any version count as extracted while the course has topics |
| Web subject reference | per `CourseBuilder` dict keyed by meaningful subject or `"__content__"`; model term lookups via `lookup()` uncached |
| Merged topics | stable topic ids; only matched/touched topics regenerate; brand-new topics stored directly; curation edits/reorder/merge persist in DB |
| Notes | upsert by `topic_id`; regenerated when touched, missing, or prompt_version outdated; manual edits (`edited_at`) excluded before LLM calls and skipped by upsert unless `overwrite_manual=True` (curation `save_manual` or accepted regeneration) |
| Questions | exact unique `content_hash` (course-scoped) in DB + best-effort embedding cosine dedupe (>=0.9) against bank; edited/flagged/answered rows preserved by touched-topic deletion |
| Explanations | `(question_id, style, answer_hash, prompt_version)`; cleared on settings save only when API key or model changes (prompt version constant) |
| Sessions | persisted `scope_json` (course + optional topic_ids/mode/question_ids; legacy `mode:"due"` accepted), seed, question ids, option permutations, submitted answers + `submitted_at`, `draft_answers_json`, navigator `current_index`/`flags_json`, and immutable `results_json` snapshot `[{question, chosen, correct}]` on first submit; submission is answers-only (legacy `confidence`/`ratings` payload fields ignored; mastery lives in `question_stats`, no review state scheduled/stored); resubmission/GET replay snapshot, legacy rows without snapshot re-grade |
| Spaced repetition / flashcards | SM-2 columns on `question_stats` keyed by `question_id` + daily `study_activity` are retained legacy (written only by explicit `/api/reviews/*` routes, never auto-scheduled on submit); `flashcard_stats` keyed by deterministic or `custom:<id>` card id with course FK holds self-paced self-assessment state (`last_rating`/`repetitions` feed Needs review/Unseen filters); `custom_flashcards` rows persist selection-created cards; no cache of LLM output |
| Annotations / chat | `highlights` per course/topic (five-color SPA palette with legacy alias normalization); `chat_threads` + `chat_messages` persist grounded ask history and citation JSON; no external sync |
| Bookmarks | SQLite `bookmarks` `(course_id, topic_id)`; legacy localStorage `cg-bookmarks:<courseId>` merged once then removed; included in JSON dump `/2` |
| Topic views / completions / personal notes | SQLite `topic_views` (first `viewed_at` via `POST .../view`), `topic_completions` (manual complete via `PUT .../complete`, no mastery change), `topic_personal_notes` (one up-to-100k note per topic via `GET/PUT .../personal-note`); all cascade on topic/course delete and are part of the JSON backup (`learner`) |
| Library metadata / reports / custom cards | `courses.favorite`/`pinned`/`archived_at`/`folder`/`cover_color` via `PATCH /api/courses/{id}`; `question_reports` + `questions.flagged=1` via `POST /api/questions/{qid}/report`; `custom_flashcards` via `POST .../flashcards/custom`; local SQLite only (not in dump/export) |
| Global search | SQLite `search_index` FTS5 virtual table kept current by triggers through the indexed `search_index_lookup` rowid map (migration `024`); rebuilt via `SearchRepository.rebuild()`; no separate search cache |
| Build progress | in-memory `BuildManager._progress` keyed by course (mode build/regenerate, stage callbacks + `current_stage`, weighted percent, effective `model`, error, `cancel_requested`, status running/complete/failed/cancelled, `started_ts`/`finished_ts` -> `elapsed_seconds`/`eta_seconds`; snapshots returned by `/api/builds/active` for 25 s, pruned after 600 s; cancel events in `_cancel_events`); persisted `build_runs` rows carry status/steps/usage/counts and history survives restart; stale `running` rows marked failed on boot |
| Live events | in-memory `EventBroker` per-subscriber queues only (default 100, drop-oldest); no replay/persistence; SSE heartbeat 15 s |
| Full-course backup | Study-content JSON dump/import (`export/json` / `POST /api/courses/import`), format `/2` includes bookmarks plus session frozen `results`/`current_index`/`flags`, `/1` supported; restores course/sources/segments/topics/notes/questions/stats/sessions/bookmarks and the `learner` section with re-keyed ids and remapped snapshot question ids; omits build_runs, Ask chats, question_reports, uploaded files, and playlist-batch progress |
| SPA local preferences | `cg-theme` theme; `cg-reader-prefs` reader size/font; `cg-library-view` Grid/List library view; `cg-create-prefs` remembered create-course advanced options/last source type; `cg-scroll:<courseId>` per-topic reading scroll ratios; `cg-topic-groups:<courseId>` collapsed curriculum chapter groups; `cg-source-dock` source player side/bottom dock; `cg-practice:<courseId>` practice pool/size/topic selection/feedback/timed; `cg-session-mode:<sessionId>` sessionStorage feedback mode; `cg-session-timer:<sessionId>` optional timed-session remaining seconds; `cg-reported:<questionId>` reported-question marker; `cg-celebrated:<sessionId>` sessionStorage mastery celebration marker; `cg-last-visited:<courseId>` last opened course/topic; `cg-select:<courseId>` playlist items/url/selection in sessionStorage; `results:<sessionId>` sessionStorage result cache (server answers are source of truth); legacy `cg-bookmarks:<courseId>` removed after SQLite migration; legacy `cg-confidence:<sessionId>` / `cg-review-rating:<sessionId>` keys are no longer read or written (old entries remain inert); `cg:new-course`, `cg:open-command`, and `cg-toggle-theme` are window events, not storage |
| Playlist batches / saved playlists | `playlist_batches` row with items JSON and current source ids (feeder advances one chunk at a time); `source_playlists` stores unique `(course_id, url)` rows with last-checked timestamps |
| Upload staging | content-addressed video/audio/text blobs under `data/uploads/`; PDF moved to `data/<source_id>/book.pdf`; YouTube downloads in `data/<source_id>/`; local files served inline via `GET .../sources/{sid}/file` (Range/206 supported); source rows unique by `(course_id, kind, location)`; web articles have no local file |

## 12. Error handling

| Error | Cause | Handling |
|---|---|---|
| `TransientError` | network, 429, 5xx, timeout, DNS resolution failure | job retry with backoff from same state (normal 3 attempts, rate-limit 12); gateway retries transport errors up to `max_retries`; article fetch 5xx/network maps TransientError |
| `PermanentError` | video unavailable/private/corrupt PDF/no text/missing ASR model/visual binary missing/audio transcriber missing/empty transcription/blocked or invalid article URL/article 4xx/oversized or unreadable article | job parked `dead` with error recorded; visual download failures inside processor degrade/skip; PDF OCR failures degrade per page; web article static validation maps to ValueError/400 on the add route |
| `ValidationError` | LLM output failed Pydantic schema after repair attempts | gateway raises after 2 feedback retries; stage fails/retries via worker; batch callers fall back per-item/per-topic |
| `SelectionError` | invalid playlist selection spec/range | raised by selection parser/CLI helpers; `ValueError` subclass so web maps it to 400 |
| `ConfigError` | missing key/model, unknown model, gateway 4xx | fail fast/raise; web maps to HTTP 400 with fix-it detail (or 502 for model refresh failure); Coverage panel/Ask surface actionable errors with Settings link |
| `LookupError` | missing course/source/session/question/topic/highlight/chat thread/flashcard/playlist; cross-course topic for complete/personal-note/custom flashcard; missing question on report | web exception handler returns 404 JSON under `/api/`, redirect SPA otherwise; cross-course ownership checks raise LookupError |
| `StarletteHTTPException` | unknown API route (404), model refresh failure (502), missing refresh key (400), wrong method | `/api/*` returns JSON `{"detail": exc.detail}` preserving real messages (`"Not found."` fallback only when detail empty); unknown non-API 404 serves SPA shell with status 404; legacy `/settings`, `/courses/...`, `/sessions/...` redirect into `/app` with query preserved |
| `ValueError` | domain validation/web bad input (empty title, invalid selection/upload extension/range, bad explanation style, no questions for scope, empty ask question, invalid curation title/note summary/MCQ patch/reorder permutation, missing PDF header/invalid export format, invalid cover color/folder type, duplicate YouTube add/select, personal note over 100,000 chars, blank custom flashcard front) | web handler returns 400 `{"detail": ...}` |
| Web lookup/fetch failure | timeout/HTTP/parse in `WebResearcher`; SSRF/DNS/fetch errors in `fetch_web_article` | research fail-open (debug/warning log, return `""`, build continues); article errors are Permanent/Transient as classified and park/retry job |
| Embedding dedupe failure | embed transport/schema error | warning log, keep all new questions (DB content_hash still dedupes) |
| PDF page OCR/render failure | scanned-page fallback errors | non-PermanentError degrades that page (logs warning, no OCR text); PermanentError propagates |
| Build history persistence failure | DB error writing `build_runs` | logged/suppressed; build still runs and in-memory dock/history-less status works |
| SSE overload / malformed frame | slow subscriber queue full; invalid browser event JSON | broker drops oldest frame and counts; SPA hook ignores malformed frames and reconnects; fallback polling covers disconnect |
| Unexpected worker error | any other Exception at processor boundary | logged with traceback, recorded as job failure (never leaves job claimed) |

The worker catches the domain taxonomy explicitly and has one last-resort
`Exception` boundary in `Worker.run_once`/`run_forever` so a bug cannot wedge a
claimed job or kill a worker thread. Optional integrations (web research,
embedding dedupe, visual download) also catch broad errors deliberately and
degrade. Domain/web code maps `LookupError`→404, `ValueError`→400,
`ConfigError`→400, `PermanentError`→400, `TransientError`→503, and
`ValidationError`→502, always with the real message in `detail`.

## 13. Testing strategy

```
tests/
  conftest.py              # Autouse env-key isolation + live HTTPTransport guard
  support/stub_llm.py      # StubLLM deterministic double (parses prompt markers/JSON)
  unit/                    # Pure logic: prompts, schemas, sampler, scheduler,
                           # selection parse/strategies, transcript, citation, locator,
                           # enums, config, gateway, markdown golden, export renderers
                           # (HTML/DOCX/Anki/Obsidian), research, visual, ASR,
                           # yt-dlp wrapper, playlist sync/thumbnail, web_article,
                           # events broker, flashcards/coverage, exporter, CLI,
                           # hardening/hygiene, build context, diagram repair
  integration/             # Fake-backed repos/build/worker/web tests (tmp SQLite,
                           # StubLLM/fake YouTube/transcriber/fetcher/clock):
                           # test_learning_flow.py, test_progress_scopes.py (scope
                           # classification + scope-aware stats/topic quiz/all-topic
                           # normalization/12-item history cap), test_course_library.py
                           # (library PATCH/list/detail metadata, delete session cleanup,
                           # manual completion/personal notes, last_studied/reading
                           # minutes/manual_notes, snapshot progress history),
                           # test_quiz_history.py (immutable snapshots on edit/delete/
                           # regenerate, draft navigator state, question reports,
                           # mistakes endpoint, custom flashcards, build stage/elapsed/
                           # ETA snapshot, duplicate YouTube rejection, dump/import
                           # snapshot+navigator remap), test_phase4_features.py
                           # (reviews/flashcards/highlights/ask/coverage/PDF inspect/
                           # Range/playlist sync/exports/bookmarks), test_curation.py,
                           # test_events_history.py, test_build_runs.py, test_search.py,
                           # test_spaced_repetition.py, test_annotations_chat.py,
                           # test_bookmarks.py, test_ask_course.py, test_new_sources.py,
                           # test_pdf_ocr.py, plus existing build/api/repositories/worker/
                           # web tests (two live cases marked integration)
  golden/notes.md|quiz.md  # Markdown snapshots asserted by test_render_markdown
```

Frontend tests (`webui/`, Vitest + jsdom + React Testing Library, `npm test`
-> `vitest run`; config `vitest.config.ts`, setup `src/test/setup.ts`):
They cover:

```
webui/src/
  pages/                         # Dashboard (library tabs/folders/grid-list/continue/
                                 # creation modal/update/delete/import/signals),
                                 # QuizPage (practice builder+timed toggle),
                                 # SessionPage (draft queue/navigator/flags/timer/
                                 # summary/report), ResultsPage (summary/topic bars/
                                 # revision/skipped filter/report), SelectPage
                                 # (handoff/duration totals), FlashcardsPage
  components/dashboard/          # CreateCourseModal
  components/creation/           # draft.ts helpers (prefs, title heuristics,
                                 # duplicate keys, page range, material adds)
  components/course/             # BuildCard (manual-notes regenerate guard),
                                 # buildProgressFormat, CoursePracticeTab,
                                 # courseTabs, errorDiagnosis, groupTopics,
                                 # NoteSearch, noteSearchLogic, PersonalNotesPanel,
                                 # readingPosition, TopicReader, TopicSidebar,
                                 # useCourseBuild (stale saved-default filtering),
                                 # useCourseData, useCourseReader, useNoteSelection
  components/quiz/               # quizLogic, draftSaveQueue
  components/features/           # HighlightsPanel, SelectionPopover, SourcePlayer
  components/                    # MermaidDiagram, NoteProse, ShortcutHelp
```

- pytest config (`pyproject.toml`): `testpaths=["tests"]`, `addopts='-q -m "not
  integration and not slow"'`, `pythonpath=["src","."]`, markers `integration`
  (network/ffmpeg/yt-dlp/PyMuPDF) and `slow` (ASR/OCR models). Default run is
  offline/fast. `tests/conftest.py` adds an autouse fixture that removes
  `OPENCODE_API_KEY`, `OPENCODE_GO_API_KEY`, `OC_API_KEY`, and
  `OPENCODE_BASE_URL` from the environment (so host keys never leak into tests
  or trigger startup gateway syncs) and patches `httpx.HTTPTransport`/
  `AsyncHTTPTransport` to raise an explicit error for real outbound requests
  unless the test is marked `integration`; `httpx.MockTransport` and Starlette
  `TestClient` transports bypass the guard. Tests marked `integration` opt in
  (`tests/integration/test_end_to_end.py`, one `test_web_courses.py` live case).
  Other integration tests use temp SQLite + fakes and run by default.
- Frontend test stack: `webui/package.json` scripts `"build": "tsc --noEmit -p
  tsconfig.json && vite build"` and `"test": "vitest run"`; devDependencies
  `vitest`, `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`;
  dependency `framer-motion`. `webui/vitest.config.ts` uses
  `@vitejs/plugin-react`, `environment: "jsdom"`, setupFiles
  `./src/test/setup.ts`, include `src/**/*.test.{ts,tsx}`, `clearMocks` and
  `restoreMocks`. `src/test/setup.ts` imports jest-dom matchers, unmounts RTL
  trees and clears localStorage/sessionStorage after each test, and polyfills
  `matchMedia`, `IntersectionObserver`, `ResizeObserver`, `scrollIntoView`, and
  `scrollTo`. Tests mock `api` or exercise pure helpers; no backend/network is
  used. `npm run build` is
  clean (tsc + Vite; only Vite's >500 kB chunk-size advisory for the
  mermaid/entry chunks).
- `tests/unit/test_hardening.py` includes Hypothesis property tests when
  Hypothesis is importable: selection range round-trip and option shuffle
  preserves answer; deterministic stand-ins also run when not installed.
- Merge tests with fake embeddings and StubLLM cover auto-link, judge-link,
  proposal links, new-topic creation, many-to-many links, duplicate coverage
  merging, aliases, grounding, and gap computation.
- Outline test: invalid LLM permutation falls back to deterministic order.
- Golden tests check `tests/golden/notes.md` and `tests/golden/quiz.md`.
- Prompt-contract tests assert curriculum-topic naming, 2-3 major subtopics per
  lesson, merged topics keep non-clashing subtopics (3 + 3 = 6), subject/reference
  context, required deep-note sections/examples, varied quiz prompt, and
  citation-free outputs.
- Build/quiz/session tests cover citation-free quizzes (`source_ref` None/absent
  API), notes with no timestamps/references/gaps exposed, true/false + short
  answer normalization, tolerant short-answer grading, live-response schema
  aliases, same/near-title judge candidates, prompt-version reset/scoped session
  cleanup, topic-scoped sessions with omitted count including all questions,
  quiz payload topic/counts metadata, and the practice builder (default Quick 10,
  modes, remembered selections, recent-session resume). Build progress tests
  assert the five weighted stages complete at 100% and `/api/builds/active`
  exposes completed/failed snapshots; a failing LLM test verifies background
  failure capture (`status=failed`, error/message surfaced) instead of silent logs;
  a blocking-LLM cancellation test verifies `/build/cancel` returns
  `{cancelling:true}`, surfaces `cancel_requested`, ends in `status=cancelled`,
  keeps prior course content, and leaves unmerged sources unmarked for a retry.
  Snapshot assertions cover the build's explicit `model` in course detail and
  `/api/builds/active`; `POST /build` without a model returns 400 without
  starting a build; a pre-build catalog refresh rejects a model removed after
  page load with 400 and stores the fresh list; a mid-build `ConfigError`
  surfaces the "Pick a current model in Course Settings" hint in course detail
  and `/api/builds/active`; catalog refresh leaves an obsolete saved model
  untouched in `llm_settings.json` and in API status (the SPA shows "No model
  selected"), sets `configured: false`, and `useCourseBuild` filters it out so
  the fallback prompt is never offered a stale default. A regenerate test verifies `mode: "regenerate"` makes zero extraction
  calls, keeps topic ids stable, rewrites notes/questions (new question ids),
  reports only `notes`/`quiz` steps at 100% with `mode: "regenerate"` in course detail
  and `/api/builds/active`.
- `tests/integration/test_learning_flow.py` covers learner progress semantics
  (opening a topic marks topic+course Started without touching mastery,
  90% stays Started, 100% latest-attempt mastery completes topic/course,
  scope-aware fields, topic accuracy), practice modes missed/unseen using latest-attempt mastery and
  explicit retry `question_ids`, quiz counts/topic_counts, draft autosave/restore
  + session history + ignored post-submit drafts, topic references endpoint
  (timestamp links/PDF pages), PDF page range filtering and invalid-range 400,
  generation prompt-staleness summary, and full course JSON export/import
  round-trip (content, stats, sessions/drafts, refs, and malformed backup
  rejection).
- `tests/integration/test_progress_scopes.py` covers `classify_session_scope`
  rules; a single-topic quiz updating only its topic's `topic_quiz_*` and
  mastery while `full_quiz_best_score` stays null; retry sessions never changing
  full/topic quiz stats; mixed-sample vs full-course stats staying separate;
  selecting every topic matching the empty-filter scope; multi-topic scope and
  draft session progress fields; and aggregates covering sessions beyond the
  12-item history cap.
- `tests/integration/test_course_library.py` covers course library metadata
  PATCH validation/round-trip (title casing, favorite/pin/archive/folder/cover
  clearing), list/detail metadata fields, explicit course-scoped quiz-session
  deletion, manual topic completion toggling status without changing
  accuracy/mastery/counts, personal-note GET/PUT round-trip/100k limit/404s,
  `last_studied_at` from views and session create/submit, `remaining_read_minutes`
  excluding complete topics, `generation.manual_notes`, and frozen snapshot
  progress history after question edit/delete.
- `tests/integration/test_quiz_history.py` covers immutable results snapshots
  after question edit/delete and topic regeneration (submitted sessions retained,
  only empty unsubmitted sessions removed), draft `current_index`/flags
  round-trip, question report persistence + flagging, mistakes endpoint
  latest-missed filtering, custom flashcard creation/deck append/rating/cascade,
  build snapshot `current_stage`/`elapsed_seconds`/`eta_seconds`, duplicate
  YouTube add and selection rejection, and dump/import remapping of snapshots
  and navigator state.
- Frontend specs cover: Dashboard library tabs/folder chips/Grid-List
  persistence/Continue banner/favorite-pin-archive-rename-folder-cover actions/
  processing-failed signals/CreateCourseModal; `creation/draft.ts` prefs/title
  heuristics/duplicate keys/page-range validation/addMaterial; CoursePage tabs
  and legacy aliases, useCourseData notes error/retry/live throttled refresh,
  BuildCard manual-notes confirmation, buildProgressFormat mm:ss/ETA/active step,
  errorDiagnosis grouping, groupTopics collapse storage, NoteSearch/noteSearchLogic,
  PersonalNotesPanel autosave/retry, readingPosition restore/save, TopicReader
  completion/selection/personal notes, TopicSidebar groups, useCourseReader view
  recording, useNoteSelection touch/pen; HighlightsPanel 5 colors; SelectionPopover
  highlight/Explain/Simplify/Ask/Card/Copy and inline forms; SourcePlayer dock
  persistence/modes; MermaidDiagram zoom/fullscreen/reset/download/fallback;
  NoteProse code collapse/table expand/sanitization; ShortcutHelp `?` rules/focus;
  QuestionNavigator compact legend/states/next-unanswered/review; draftSaveQueue serialization/
  debounce/retry/flush/dispose; quizLogic answers/sanitizing/timer/practice prefs;
  SessionPage restore/save/flags/timer/summary/report/clear; ResultsPage summary/
  topic bars/revision/skipped filter/retry/report; QuizPage timed toggle/persist;
  SelectPage handoff/duration totals; FlashcardsPage filters/flip/rating.
- Source/title tests: `test_source_file_endpoint_serves_local_downloads_and_
  reference_links` verifies inline video/PDF serving (`inline` disposition,
  content types, 404 for missing) and local reference URLs with `#t=`/`#page=`;
  `test_deleting_source_keeps_notes_quizzes_and_drops_dead_references` verifies
  notes, topics, and questions survive deletion while dead refs are dropped;
  unit tests cover `capitalize_title` and repository-normalized course titles.
- Web researcher tests use `httpx.MockTransport` (DuckDuckGo abstract, Stack
  Exchange fallback, fail-open, context-aware subject query, generic/empty
  subject content-term fallback). Build tests cover batched multi-lesson topics
  mapped per subtopic, 3-subtopic cap, model-requested lookups, topics
  kept across prompt versions, old-note regeneration.
- Phase 1 reliability tests cover: idempotent result resubmission and legacy
  draft protection; settings model omission/clearing and key/model-only
  explanation cache invalidation; build override isolation from `/explain`
  (`FakeGateway` records per-instance model); batched progress callbacks with
  `Batch i/N:` scaling; regenerate stage-key gating; sibling cancellation on
  first failure and thread-local context isolation; legacy deep-link redirects
  + preserved API error details; dashboard summary equality with single status
  derivation; diagram-only repair; migration 013 playlist batch cascade; and
  title capitalization/repository normalization.
- Phase 2–4 hardening tests cover: SSE broker fan-out/course filter/drop-oldest
  and `format_sse`; SSE route streams `connected` then published frames; build
  history/usage endpoints, stale-running cleanup at startup, and BuildManager
  persisting usage/counts; FTS query sanitization (including quotes/operators),
  trigger sync on insert/update/delete, grouped `/api/search`, and index
  rebuild; retained SM-2 scheduling intervals/ease floor/rating mapping
  (including Hypothesis monotonic/bounded interval property) and
  ReviewRepository due (scheduled-only; unseen questions never due)/streak/
  activity persistence; session submit is mastery-only (no auto SM-2/activity)
  and ignores legacy `confidence`/`ratings` payload fields; phase4 endpoint
  suite for legacy reviews/due session, flashcards additive
  `last_rating`/`times_reviewed` + rating, highlights/ask citation verification
  + threads, coverage matrix, PDF inspect temp cleanup, source-file Range 206,
  playlist sync, exports (HTML/DOCX/Anki/Obsidian), bookmark routes, and clear
  missing-model extension/gapfill errors; curation tests for manual note
  preservation, the `_generate_notes` skip of manually edited notes before LLM
  calls (zero note LLM calls for edited topics), topic
  rename/reorder/merge/delete, question patch/flag/delete, and non-mutating
  regeneration preview followed by accept/apply; annotations/chat repo round
  trips; bookmarks backup `/2` round-trip and `/1` compatibility; new source
  processors (audio ASR under lock, Markdown heading splitting/paragraph chunks,
  article fetch/split, processor error propagation); PDF mixed text+scanned OCR
  under lock, no-OCR permanent error, all-scanned success, OCR PermanentError
  propagation; text/web-article `TEXT` segments building course topics, notes,
  and quiz with section-based citations; grounded ask retrieval scoping/deleted
  sources + hallucinated
  citation dropping + no-segment skip; export renderer escaping/valid OOXML/ZIP;
  and web-article SSRF/IP/redirect/error-mapping unit tests, plus document-kind
  citation validation (`TEXT_FILE`/`WEB_ARTICLE` require page). The default
  backend suite runs without network, ffmpeg, GPU, yt-dlp, or the optional
  extras. Test counts are not written here because they change with every task.
- Every bug fix adds a regression test first. Coverage target is domain +
  application logic >= 90%; coverage config exists in `pyproject.toml`.

## 14. Performance budgets

| Scenario | Target |
|---|---|
| 60-min lecture, captions present | notes + quiz in a few minutes (LLM-bound) |
| 60-min lecture, no captions | local Parakeet CPU transcription dominates; minutes per lecture |
| 300-page PDF | PyMuPDF text extraction in seconds; shared ML lock bounds OCR of near-empty pages; extraction/notes/quiz LLM-bound |
| 20-video playlist | batches overlap ingest/build; subtitle/media threads bounded; ASR/OCR serialized by one lock |
| Course merge | embeddings batched; LLM only for batch proposals, borderline titles/judges, and touched-topic regeneration |
| Visual pass / scanned PDF OCR | optional per course; fixed 30 s frames or near-empty PDF pages rendered at 200 dpi + Tesseract; repeats dropped; no VLM budget yet |
| Live updates | SSE push instead of idle polling; broker fan-out O(subscribers) with bounded per-subscriber queue (100); fallback polling 2–3 s only while disconnected/visible |
| Build progress / live notes | in-memory stage snapshots with O(steps) serialization, SSE push; elapsed/ETA arithmetic constant time; live note refreshes throttled to <=1 request per ~2 s while notes are written; no polling while the SSE stream is connected |
| Global search | FTS5 `search_index` ranking/snippet query, limited 1–100 (UI 25); no full-table LIKE scans outside fallback retrieval |
| Self-paced flashcards / legacy review / coverage / exports | pure local computation + SQLite queries (including custom cards and mistake notebook reads); zero LLM calls; exports stream in-memory bytes/strings |
| Dashboard / design system | course cards sit above the fold at 1280×720 (browser smoke at ~855×670 placed card bottom ~643 px); warm paper/warm-black tokens on a flat background; cover hover uses `motion-safe` transforms; coarse pointers grow controls to 40px min-height |
| Motion / animation | transform/opacity animations with shared `layoutId` indicators; portal overlays avoid clipping by route transforms; `prefers-reduced-motion` settles instantly and disables looping/shimmer/confetti; toasts skip rAF paint under reduced motion |
| Frontend tests | Vitest + jsdom suite runs offline; `npm run build` type-checks with `tsc --noEmit` then Vite build |
| Live notes / draft saves | live notes refresh throttled to <=1 request/~2 s while notes are being generated; draft saves serialized single-flight with immediate choice/flag/nav saves and 200 ms short-answer debounce; timer ticks once per second only on timed sessions |
| Grounded Ask | one retrieval query (+ fallback) + at most one LLM call over <=6 capped chunks; zero LLM calls when no segments match |
| SQLite queries | indexed hot paths (jobs lease/state, segments by source, notes/questions by topic/course, FTS5 search_index + search_index_lookup rowid deletes, build_runs course/started_at, flashcard_stats course) |
