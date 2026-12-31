# Low-Level Design (LLD)

Status: living document. Update in the same change that alters interfaces, schemas,
algorithms, prompts, error handling, config, or the test strategy. Architecture
lives in [`HLD.md`](HLD.md); component values and motion choices live in
[`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md); rules live in [`AGENTS.md`](../AGENTS.md);
developer decisions/removals and their rationale live in
[`DECISION_HISTORY.md`](DECISION_HISTORY.md) (required reading while analyzing
issues).

## 1. Package layout

```
src/course_generator/
  __init__.py
  config.py                # Frozen Settings/LLMSettings dataclasses + env/.env loading
  cli.py                   # course-gen serve | export | dump
  exporter.py              # dump_course() full JSON backup (dump/2 incl. session results/question snapshots, exact created/submitted/interacted timestamps, navigator/scope/timer/newly-mastered ids, stats last_correct/last_seen_at) + import_course() restore (maps retry question_ids and __unassigned__)
  learner_backup.py        # highlights, sticky notes, notes, read completions, first/last views, cards, marks: learner part of the backup
  logging_setup.py         # Session log file under data/logs + console logging
  setup_check.py           # optional tools (platform-aware check): installed or not, and how to install them
  settings_store.py        # UI-saved key/model/thinking + content-review settings (review_mode/reviewer_model/reviewer_thinking) in data/llm_settings.json
  domain/
    __init__.py
    answers.py             # short_answer_matches(): forgiving typed-answer + accepted_answers/HTTP-code comparison
    enums.py               # SourceKind (+audio/web_article/text_file), JobState, SegmentKind (+text), Question/Type, ExplanationStyle
    errors.py              # CourseGeneratorError taxonomy (+BuildCancelled)
    models.py              # Frozen dataclasses: Course (incl. library metadata), Source, CourseTopic (objectives/prereqs/objective_ids), NoteBlock (id b1..bn)/NoteSection (id)/Note (edited_at), Question (assessment metadata/section_id/objective_id, flagged/edited_at)...
    note_blocks.py         # Ordered block helpers: block type aliases, dict codec (incl. structured diagram), legacy section projection, plain-text extraction
    refs.py                # Stable section/objective IDs, legacy fallbacks, LessonRefs resolution/validation/coverage matching
    teaching.py            # Subject-family classifier + advisory teaching-strategy guidance for notes prompts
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
    build.py               # CourseBuilder orchestration, per-topic notes/quiz parallelism, optional review/repair/rollback, regenerate, preview, extend/gapfill
    parallel.py            # Bounded parallel execution (ordered by default; preserve_order=False commits as tasks finish)
    merger.py              # Embeddings + LLM judge + topic merge/regeneration logic
    outline.py             # Deterministic or LLM-validated outline ordering
    coverage.py            # Pure coverage summary + on-demand per-topic detail (legacy full matrix helper retained)
    duplicates.py          # Pure duplicate-topic detection over Unicode-aware titles + actual note content (C/C++/C#, reasons, conservative cluster scores, 3+ clusters)
  notes/
    __init__.py
    generator.py           # Deep-note generation, validation retries, gap computation, stable block ids (b1..bn)
    validation.py          # Strict post-generation note validation (new generation only)
    structured_diagram.py  # Versioned structured diagram schema (flow/sequence/step_trace/ring + tones) + accessible text
    visuals.py             # HTML/CSS visual safety validation contract
    diagrams.py            # Structural Mermaid validation
  review/
    __init__.py
    service.py             # AI content review, targeted repair, verification, manual protection, report aggregation
    routing.py             # RoutedReviewLLM: review task routing to optional reviewer adapter + combined usage_by_task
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
    prompts.py             # Single versioned prompt module (PROMPT_VERSION + REVIEW_PROMPT_VERSION + notes/quiz/review/repair/verify/ask builders)
    schemas.py             # Pydantic schemas + live-response aliases/coercions (+AskCourseSchema, review/repair/verification schemas, NoteBlockSchema.id)
  render/
    __init__.py
    markdown.py            # render_notes() / render_quiz() pure Markdown
    html.py                # Self-contained theme-aware/scoped printable HTML study guide
    diagram.py             # Diagram theme tokens, caption decode, render-time visual normalization/scoping
    structured_diagram.py  # Safe static HTML/SVG renderer for validated flow/sequence/step_trace/ring diagrams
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
      topics.py            # TopicRepository (+course topics/subtopics, topic_views first/last stamps, topic_completions, topic_personal_notes)
      notes.py             # NotesRepository (manual-edit guard/save_manual, block ids, delete for review rollback)
      questions.py         # QuestionRepository (+stats/mastery_details wrong/last_seen/delete preserve_manual)
      sessions.py          # SessionRepository (drafts/submissions, immutable question snapshots, frozen results snapshots, navigator current_index/flags, frozen scope fields, timer_expires_at, last_interacted_at, atomic claim/finalize, timer lock)
      explanations.py      # ExplanationRepository
      gateway_models.py    # GatewayModelRepository
      build_runs.py        # BuildRunRepository (history/usage/review_json)
      review_drafts.py     # ReviewDraftRepository (unpublished blocked/failed review drafts, lossless Note/Question codecs)
      curation.py          # CurationRepository (topics/notes/questions, merge preview/modes/atomic snapshot+undo, regeneration previous-version snapshot+redo swap, question reports; preserves all sessions)
      search.py            # SearchRepository + sanitize_fts_query
      annotations.py       # HighlightRepository, ChatRepository
      bookmarks.py         # BookmarkRepository
      spaced_repetition.py # ReviewRepository (retained legacy SM-2 on question_stats + study_activity; due = scheduled only)
      flashcards.py        # FlashcardRepository (retained SM-2 state in flashcard_stats)
      playlists.py         # PlaylistRepository (source_playlists)
    migrations/
      001_initial.sql ... 036_review_drafts.sql
  web/
    __init__.py
    app.py                 # create_app(): lifespan (stale run cleanup/worker pools), middleware, handlers, routers
    deps.py                # AppContainer, build_container, create_run_llm, sync_gateway_models
    serializers.py         # JSON payload builders + _answers_match
    builds.py              # BuildManager: threads, cancellation (SSE snapshot), work-unit progress incl. review/repair stages, reviewer adapter routing, synchronous retry_review_topic, real failed/skipped counts, build_runs persistence incl. review_json, SSE
    progress.py            # Reading/coverage/accuracy/mastery progress, classify_session_scope (persisted-aware, delete/merge-safe), submit-ordered snapshot analytics, precomputed-notes reuse, summaries, generation freshness
    media.py               # Upload streaming/resolution/source file URL, playlist selection, store helpers
    events.py              # EventBroker + format_sse
    routers/
      __init__.py
      courses.py           # courses CRUD/notes/PATCH metadata/topic-view/read/complete/personal-note/references/exports/on-demand duplicate-topics
      sources.py           # youtube (duplicate-guarded)/pdf/video/audio/text/article/inspect/retry/file/delete
      builds.py            # build start/status/cancel/active/history + usage telemetry + review-drafts list/retry-review
      quiz.py              # progress/quiz/mistakes(+wrong_count)/extension/gapfill/session creation (pools, unassigned pseudo-topic, explicit scope, shuffle flags, timer_seconds, frozen scope, snapshots)
      sessions.py          # session get(snapshots+timer+last_interacted_at)/draft(locked)/results (atomic idempotent snapshots, persisted newly_mastered_topic_ids)/explain
      settings.py          # settings/model catalog/ASR status/download + content-review fields
      events.py            # GET /api/events SSE
      reviews.py           # retained legacy: scheduled-only due reviews + explicit SM-2 rating
      flashcards.py        # deck (generated + custom cards, last_rating/times_reviewed, scheduled-only due flags), custom create + rating
      annotations.py       # highlights CRUD/range-remove + sticky-notes CRUD + ask/threads
      coverage.py          # coverage summary + on-demand topic detail
      playlists.py         # saved playlists list/check
      bookmarks.py         # bookmarks list/add/remove
      search.py            # FTS grouped search
      curation.py          # topic/note/question edits + merge preview/modes/undo + question report + regeneration preview/accept
      storage.py           # GET /api/storage, POST /api/storage/open, POST /api/storage/cleanup (safe paths/breakdown/cleanup)
      spa.py               # health/favicon/redirects/SPA shell
    static/spa/            # Built React SPA (index.html + hashed assets/fonts)
webui/                     # React + Vite + Tailwind + Framer Motion source (`npm run build` writes web/static/spa/)
  index.html, package.json, tsconfig.json, vite.config.ts, vitest.config.ts
  src/
    main.tsx               # Fonts + KaTeX CSS + theme bootstrap + BrowserRouter(basename=/app)
    App.tsx                # Routes/nav (layoutId pill, mobile icon-only Settings link, safe-area header/main, header search/HelpButton, MotionConfig)/appearance prefs (theme mode, reader width)/ToastProvider/BuildDock/CommandPalette/ShortcutHelp
    themeMode.ts           # Shared cg-theme-mode System/Light/Dark/Dark Glass -> data-theme + data-glass helpers
    api.ts, types.ts, courseTheme.ts, index.css, coverPresets helpers, mobileContract.test.ts
    hooks/useEventStream.ts, useViewportPlacement.ts (+ test), glassPointer.ts (+ test; delegated Dark Glass panel tracking), useMediaQuery.ts (+ test)
    components/mobileSheets.test.tsx # Bottom-sheet AnimatedModal + AskDrawer mobile/desktop behavior
    test/setup.ts          # Vitest setup: jest-dom matchers, cleanup/storage reset, browser polyfills, promote unexpected React warnings to failures
    pages/                 # Dashboard (+ Dashboard.test.tsx), CoursePage (+ CoursePage.test.tsx), QuizPage (legacy wrapper, not routed), SessionPage (+ test), ResultsPage (+ test),
                           # SelectPage (+ test), SettingsPage (+ test), FlashcardsPage (+ test), NotFoundPage
    components/
      NoteBody.tsx (+ NoteBody.test.tsx), NoteProse.tsx (+ NoteProse.test.tsx), MermaidDiagram.tsx (+ MermaidDiagram.test.ts),
      HtmlVisual.tsx (+ test), diagramVisual.ts (+ test), StructuredDiagram.tsx (+ test), structuredDiagramModel.ts (+ test),
      structuredDiagramLayout.ts (+ test), structuredDiagramTrace.ts (+ test), structuredDiagramVisualMatrix.test.tsx,
      ReaderControls.tsx (+ ReaderControls.test.tsx), ReadingProgress.tsx, ShortcutHelp.tsx (+ ShortcutHelp.test.tsx)
      ui.tsx (+ ui.test.tsx), motion.tsx (+ motion.test.tsx), ToastProvider.tsx, ModelCombobox.tsx (+ test), BuildStepper.tsx (+ test), BuildDock.tsx (+ test), CommandPalette.tsx, clipboard.ts
      creation/            # draft.ts (+ draft.test.ts), MaterialComposer.tsx, AddMaterialModal.tsx (+ AddMaterialModal.test.tsx)
      dashboard/           # CourseCard, CourseMenu, CompactCourseRow, LibraryFilters, CreateCourseModal (+ CreateCourseModal.test.tsx),
                           # coverPresets.ts, librarySignals.ts, ActiveBuildsStrip (legacy, unmounted; + test), ContinueCard (+ test), EmptyLibraryOnboarding
      course/              # CourseHeader (+ test), CourseTabs via header, CourseDialogs, CourseBackupCard, CoursePracticeTab (+ test),
                           # TopicSidebar (+ test), TopicReader (+ test), CoverTiles (+ test),
                           # NoteSearch (+ test), noteSearchLogic (+ test), noteProximity (+ test), noteHighlights (+ test),
                           # PersonalNotesPanel (+ test),
                           # readingPosition (+ test), groupTopics (+ test), courseTabs (+ test), buildProgressFormat (+ test),
                           # errorDiagnosis (+ test), TopicReferences, ReaderRail (+ test), GenerationCard, TopicQuizTag,
                           # MaterialCard (+ test), BuildCard (+ test), VisualCard, ModelFallbackModal, QuickSetup,
                           # CourseStatusStrip (+ test), EmptyCourseState, TopicExtendQuestions, TopicMergeDialog (+ test), useCourseData (+ test),
                           # useCourseBuild (+ test), useCourseMaterials, useCourseReader (+ test),
                           # useNoteSelection (+ test), useScrollSpy
      features/            # AdditionalSourceForms, AskDrawer, BuildHistoryPanel (+ BuildHistoryPanel.test.tsx, expandable review report), CoveragePanel (+ CoveragePanel.test.tsx), CurationPanel (+ CurationPanel.test.tsx),
                           # ExportMenu, HighlightsPanel (+ test), PlaylistSyncPanel
      reader/              # highlightColors.ts
      results/             # MasteryCelebration, ShortAnswerDiff, resultsLogic.ts
      quiz/                # quizLogic.ts (+ test), QuestionNavigator.tsx (+ test), ReportQuestionButton.tsx, draftSaveQueue.ts (+ test)
tests/
  conftest.py              # Autouse env isolation + live-network guard for default tests
  support/stub_llm.py      # Deterministic StubLLM double (never imported by production)
  unit/                    # Pure logic tests (+events, scheduler, web_article, playlist_sync, export_renderers, ...)
  integration/             # Fake-backed pipeline/repository/web tests (+ opt-in live cases),
                           # including test_progress_v2.py, test_build_progress_v2.py,
                           # test_session_runtime_v2.py, test_topic_merge_v2.py,
                           # test_duplicates_coverage_v2.py, test_storage_api.py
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
| `GET /api/courses` | Course summaries (id, title, visual settings, library metadata `favorite`/`pinned`/`folder`/`cover_color`, source_count, topic_count, job_counts, status, completed_topics/read_topics, and scope-aware learning stats: `question_count`, `questions_mastered`, `questions_seen`, `questions_missed`, `unassigned_questions` `{total,answered,missed}`, `mastery_pct`, `read_topics`, `mastered_topics`, `reading_pct`, `coverage_pct`, `accuracy_pct` (cumulative correct attempts / total submitted attempts), `weak_topic_count`, `full_quiz_best_score`, `full_quiz_latest_score`, `full_quiz_count`, `mixed_sample_best_score`, `mixed_sample_latest_score`, `mixed_sample_avg_score`, `mixed_sample_count`, `sessions_submitted`, `has_draft_session`, `last_studied_at`, `last_studied_topic_id`, `last_studied_topic_title`, `remaining_read_minutes`, deprecated `best_score` alias = `full_quiz_best_score`) + `default_visual_enabled` |
| `POST /api/courses` | Create a course (title title-cased; optional per-course visual switch/timing/height defaulting from Settings; starts unfavorited/unpinned/unfiled with automatic cover) |
| `POST /api/courses/import` | Restore a full-course JSON backup (`course-generator-dump/1` or `/2`) as a new course; `/2` restores session result snapshots, immutable `question_snapshots`/`question_snapshots_json` remapped to new ids, exact `created_at`/`submitted_at`/`last_interacted_at`, persisted `newly_mastered_topic_ids`, frozen scope/bank/timer, `current_index`, and `flags`; legacy imports preserve remapped retry `question_ids` and `__unassigned__` in session scope |
| `DELETE /api/courses/{id}` | Delete a course, its rows (including explicitly deleting course-scoped `quiz_sessions`), and its artifact directories |
| `PATCH /api/courses/{id}` | Update title and/or library metadata (`title`, `favorite`, `pinned`, `folder`, `cover_color`; omitted fields stay, `folder`/`cover_color` accept explicit `null`/blank to clear). Title is title-cased and non-empty; folder trimmed; cover color must match `^[a-z0-9_-]{1,24}$`; returns `{course:{id,title,favorite,pinned,folder,cover_color}}`; 404 unknown course |
| `GET /api/courses/{id}` | Lightweight polled payload: library metadata fields (`favorite`/`pinned`/`folder`/`cover_color`) at top level, source rows (with optional PDF page range + `file_url`), jobs, build state + `build_progress` (incl. work units, `indeterminate`, `current_stage`/`elapsed_seconds`/`eta_seconds`, real `failed_items`/`skipped_items`), learner `status`/`completed_topics`/`read_topics`, top-level learning stats (same fields as list), topic metadata (subtopic count, `has_note`, `status`/`reading_status`/`accuracy`/`coverage_pct`/`answered`/`total`/`mastered`/`missed`/`wrong_count`/`manually_completed`/`read`/`completed_at`/`first_viewed_at`/`last_viewed_at`/`last_practiced_at`/`weak`, `topic_quiz_best_score`/`topic_quiz_latest_score`/`topic_quiz_count` plus `topic_quiz_best_correct`/`topic_quiz_best_total`/`topic_quiz_latest_correct`/`topic_quiz_latest_total` from single-topic sessions only; no notes/subtopic refs), `generation` freshness summary (incl. `manual_notes`), visual settings, `playlist_batches` progress. Notes, full question bank, and duplicate-topic groups are not included; precomputed topic statuses and already-loaded notes are reused for progress/generation |
| `GET /api/courses/{id}/duplicate-topics` | On-demand duplicate-topic groups computed from Unicode-aware normalized titles and actual lesson/note content -> `{groups:[{topic_ids, titles, title_similarity, content_similarity, reason}]}` (3+ connected topics in one cluster, conservative minimum-edge group scores, each topic once, max 10 groups); 404 unknown course |
| `POST /api/courses/{id}/settings` | Persist per-course `visual_enabled` / `visual_timing` / `visual_height` |
| `POST /api/courses/{id}/visual` | Queue deferred OCR (`ocr_pending` job) for every video source (`youtube_video`, `local_video`); other kinds are skipped |
| `POST /api/courses/{id}/youtube` | Add a single video directly (`{type:"single", source}`), or enumerate playlist items (`{type:"playlist", items:[{index, video_id, title, duration_s, thumbnail_url}]}`) for selection; rejects a URL or extracted video id already registered as a course YouTube source (`ValueError` 400) across watch/youtu.be/shorts/embed forms |
| `POST /api/courses/{id}/youtube/select` | Register checked playlist entries (empty/mismatched or already-registered video ids rejected; optional `batch_size`; saves the playlist URL in `source_playlists`) |
| `POST /api/courses/{id}/pdf` | Upload a PDF book (multipart, streamed under upload cap); the SPA always uploads the whole book (no page inputs), while optional `page_start`/`page_end` form fields remain accepted for legacy/API callers |
| `POST /api/courses/{id}/pdf/inspect` | API-only (no SPA caller): inspect an uploaded PDF without storing it:
| `POST /api/courses/{id}/video` | Upload a local video (+ optional sidecar VTT captions) |
| `POST /api/courses/{id}/audio` | Upload an audio file (mp3/wav/m4a/flac/ogg/opus) transcribed by local ASR |
| `POST /api/courses/{id}/text` | Upload a Markdown/plain-text file (md/markdown/txt) split into TEXT segments |
| `POST /api/courses/{id}/article` | Register a public web-article URL (static SSRF validation, then resolver-backed guard at fetch) |
| `POST /api/courses/{id}/sources/{sid}/retry` | Re-queue one dead source |
| `POST /api/courses/{id}/sources/retry-dead` | Re-queue every dead source at once (`{retried}`) |
| `GET /api/courses/{id}/sources/{sid}/file` | Serve the source's local downloaded/uploaded file inline (video/audio/PDF/captions/text, `FileResponse` supporting Range/206); 404 when no local file exists |
| `DELETE /api/courses/{id}/sources/{sid}` | Delete one source (rows cascade; artifact dir cleaned best-effort); merged topics/notes/questions stay and references to the removed source are dropped |
| `POST /api/courses/{id}/build` | Start a background build; body must include explicit `model` (+ optional `thinking`, `batch_size`, `mode`: `build` default or `regenerate`, and optional `review_mode`/`reviewer_model`/`reviewer_thinking` per-run overrides); 400 if `model` is missing or not in the catalog (never falls back to the saved global default). Review config resolution: request mode if present, else explicitly stored `review_mode`, else `off` (existing API callers stay review-disabled); reviewer model defaults to the build model (validated against catalog when distinct) and reviewer thinking must be valid. Real-gateway builds refresh the catalog first (best effort) so a model that expired after page load is rejected before starting; one build per course; returns initial `progress` with effective `model` and `mode` (plus dynamic review/repair steps when enabled); persists a `build_runs` row |
| `POST /api/courses/{id}/build/cancel` | Request cooperative cancellation of the running build (`{cancelling, building}`); build stops at the next checkpoint and finishes `status=cancelled` |
| `GET /api/courses/{id}/build/status` | Whether a build is running + current/last `progress` snapshot (incl. work units, `indeterminate`, `current_stage`, `elapsed_seconds`, `eta_seconds`) |
| `GET /api/builds/active` | Running builds plus recently completed/failed/cancelled snapshots for the global build dock (same work-unit/timing/stage fields) |
| `GET /api/courses/{id}/builds` | Paginated persisted build history (`limit` 1–100 default 20, `offset` >= 0) -> `{runs:[{id, course_id, mode, model, thinking_mode, status, message, error, steps, usage, topics_count, notes_count, questions_count, started_at, finished_at, review}], total}` (`review` is the compact content-review report or null for legacy/off runs) |
| `GET /api/courses/{id}/review-drafts` | List saved unpublished review drafts for the course newest-first -> `{drafts:[{topic_id, course_id, status, review, updated_at}]}` |
| `POST /api/courses/{id}/topics/{topic_id}/retry-review` | Synchronously re-review one saved draft (optional body `{model?, review_mode?, reviewer_model?, reviewer_thinking?}`; omitted values fall back to stored settings) without regenerating sources/notes; returns `{ok, blocked, topic_id, ...}` (promoted content serialized with `note`/`questions`, or unresolved/error detail); 404 unknown course/topic or missing draft, 400 review disabled/invalid config; blocked/error retries keep the draft and leave published content untouched |
| `GET /api/telemetry/usage` | Aggregate token usage by model/task and average complete-build duration: `{by_model, by_model_task, avg_build_seconds, runs_counted}` (backend-only; no Settings Usage UI) |
| `GET /api/events` | Server-Sent Events stream (`?course_id=` optional filter): `connected` frame, then `build.started/progress/finished/failed/cancelled`, `job.updated`, `playlist.batch` frames; 15 s keep-alive comments |
| `GET /api/courses/{id}/notes` | Topics (plain subtopic texts) + deep notes (summary/sections/examples/key_points/diagram/prompt_version/`edited`) + sources; sections include optional ordered `blocks` plus `subtopic`/`visual_html`/`visual_caption`/`examples`/`diagram` fields when present (legacy notes keep the old shape) |
| `GET /api/courses/{id}/progress` | Learner status, `completed_topics`/`read_topics`/`mastered_topics`, `topic_count`, top-level learning stats (same fields as list incl. `unassigned_questions`, `last_studied_topic_id`/`title`, `coverage_pct`/`accuracy_pct`/`reading_pct`/`weak_topic_count`/`last_studied_at`/`remaining_read_minutes`), `next_topic_id`, per-topic progress fields (same as detail incl. `wrong_count`/`weak`/reading timestamps) + `topic_quiz_*` (single-topic sessions only incl. latest/best correct/total), and recent sessions (newest submitted first by `submitted_at` fallback `created_at`, 12-item submitted cap after full aggregation; meaningful unfinished drafts with answers/flags/navigation/timer stay included beyond the cap) scored from immutable results snapshots with legacy fallback, with `created_at`/`started_at`/`last_interacted_at`/`submitted_at`, `scope_kind`/`scope_label`/`topic_ids`/`mode` (default `"all"`) + submitted scores/draft progress/`timer_expires_at`; totals count all bank questions including unassigned ones |
| `POST /api/courses/{id}/topics/{topic_id}/view` | Mark a topic opened (upserts `topic_views`: preserves first `viewed_at`, updates `last_viewed_at`) -> `{ok, topic_id}`; 404 when the course or topic-in-course is missing; records reading state/recency only and never alters mastery, counts, status, or sessions |
| `PUT /api/courses/{id}/topics/{topic_id}/complete` | Manually mark topic reading complete/unread (`{completed: bool}`, idempotent; `INSERT OR IGNORE` keeps first `completed_at`, false deletes) -> `{ok, topic_id, completed}`; legacy path alias of `/read`; 404 missing/cross-course topic; never alters accuracy/mastery/counts |
| `PUT /api/courses/{id}/topics/{topic_id}/read` | Mark a topic read/unread (same body/response/semantics as legacy `/complete`; reading completion only, independent of quiz mastery) |
| `GET /api/courses/{id}/topics/{topic_id}/personal-note` | Learner's private personal note for a topic -> `{topic_id, content, updated_at}` (`content: ""`, `updated_at: null` when unset); 404 missing/cross-course topic |
| `PUT /api/courses/{id}/topics/{topic_id}/personal-note` | Upsert personal note (`{content: str}`, max 100,000 chars; empty allowed) -> `{topic_id, content, updated_at}`; 400 over limit, 404 missing/cross-course topic |
| `GET /api/courses/{id}/topics/{topic_id}/references` | Per-subtopic source references: source title/kind, timestamp or PDF page, and local file link with `#t=`/`#page=` fragment when downloaded (YouTube timestamp fallback otherwise); deleted sources skipped |
| `GET /api/courses/{id}/quiz` | Course + topic metadata + per-topic and total latest-attempt `all`/`unseen`/`missed` counts (missed = seen and latest attempt wrong; unseen = never seen) + citation-free question bank (with `flagged`/`edited` booleans plus `category`/`objective`/`section`/`accepted_answers`/`grading`/`rubric`/`option_feedback` assessment metadata, safe legacy defaults) + sources |
| `GET /api/courses/{id}/export/notes` | Download rendered `notes.md` |
| `GET /api/courses/{id}/export/quiz` | Download rendered `quiz.md` (answers collapsed) |
| `GET /api/courses/{id}/export/json` | Download full stored course backup as JSON (`course-generator-dump/2`, includes `bookmarks` and additive session `results`/`newly_mastered_topic_ids`/`current_index`/`flags`/frozen scope/timer) |
| `GET /api/courses/{id}/export/html` | Printable self-contained HTML study guide (inline disposition; Save as PDF via browser print) |
| `GET /api/courses/{id}/export/docx` | Minimal OOXML Word `.docx` study guide (attachment) |
| `GET /api/courses/{id}/export/anki?format=tsv\|csv` | Anki-compatible questions + note-derived cards; invalid format -> 400 |
| `GET /api/courses/{id}/export/obsidian` | ZIP of interlinked Obsidian Markdown notes + `Index.md` |
| `POST /api/courses/{id}/quiz/extension` | Generate extension questions about a focus (`focus`, `count` 1-50); exposed in CoveragePanel, not general Quiz page |
| `POST /api/courses/{id}/quiz/gapfill` | Generate gap-fill questions from stored note gaps (`count` 1-50); exposed in CoveragePanel |
| `GET /api/courses/{id}/mistakes` | Mistake notebook: questions whose latest attempt is wrong (`times_seen > 0` and `last_correct` false) -> `{course:{id,title}, count, questions:[...question_json + topic_title + times_seen + wrong_count]}` (topic title falls back to `"Unassigned"`; `wrong_count` is actual wrong attempts, not total attempts); 404 unknown course |
| `POST /api/courses/{id}/session` | Create a seeded randomized session; optional `topic_ids` scope (explicit topic scope is preserved; all-topic selection normalizes to no filter only when no unassigned questions exist; `__unassigned__` selects questions with `topic_id=None`), `mode` (`all`/`missed` = seen and latest attempt wrong/`unseen` = never seen/legacy `due` = explicitly scheduled reviews only), explicit `question_ids` retry pool (takes precedence over `mode`), optional `count` (1-100; omitted = all eligible), optional `timer_seconds` (1-86400; persisted from current UTC clock as `timer_expires_at`), `shuffle_questions`/`shuffle_answers` (both default `true`; false keeps pool order/identity option order); freezes `scope_kind`/`scope_label`/`question_bank_size` and immutable `question_snapshots_json` at creation; returns `{session_id, seed, question_ids, timer_expires_at}` |
| `GET /api/sessions/{id}` | Session questions from immutable creation snapshots (legacy rows fall back to live bank) with options in stored shuffled order + saved `draft_answers`, navigator `current_index`, `flags` (question ids), `submitted` flag, server `timer_expires_at`, and `last_interacted_at` |
| `POST /api/sessions/{id}/draft` | Autosave/resume in-progress `answers` plus optional `current_index` (`>= 0`) and `flags` (question ids); omitted navigator fields keep stored values via `COALESCE`; ignored once submitted (including legacy rows with non-empty `answers_json` and NULL `submitted_at`); expired timed sessions reject all changes with `{ok: true, locked: true}` leaving stored state untouched; successful saves stamp `last_interacted_at` |
| `POST /api/sessions/{id}/results` | Atomically claim first submit inside one transaction, grade `answers` (the only declared field) against immutable question snapshots (legacy rows fall back to live bank), freeze an immutable `results_json` snapshot of serialized question + chosen + correct, record latest-attempt mastery stats (`times_seen`/`correct`/`wrong`/`last_correct`) once, persist `newly_mastered_topic_ids` (migration 027), and return `{results, newly_mastered_topic_ids}` where results replay the session's `question_ids` order and each question's `options` in its stored `option_orders` permutation (review matches the quiz display while snapshots stay canonical) and the ids are topics whose full question mastery transitioned from not-all-mastered to all-mastered during this submit; expired timers ignore late body answers and grade the persisted draft (empty draft = skipped); never auto-schedules SM-2 reviews or `study_activity` (legacy extra `confidence`/`ratings` payload fields are ignored by Pydantic); concurrent/later submits return the stored snapshot/results in that same session order with `newly_mastered_topic_ids: []` without rewriting answers, re-recording stats, or clearing stored ids |
| `GET /api/sessions/{id}/results` | Return stored frozen results in the session's frozen question sequence and per-question `option_orders` option order (`submitted: true`) plus persisted `newly_mastered_topic_ids` from migration 027 (`[]` for legacy rows without the column); legacy submitted rows without a snapshot are re-graded from stored answers; `{results: [], submitted: false}` until submitted |
| `GET /api/sessions/{id}/explain/{qid}` | On-demand styled explanation (`style`, `answer` query params; cached) |
| `GET /api/reviews/due` | Retained legacy endpoint (no primary UI caller): scheduled review questions where `next_review_at IS NOT NULL AND next_review_at <= now` (unseen questions are never due; optional `course_id` filter) + `count`, `by_course`, `streak`, `today_reviews` |
| `POST /api/reviews/{question_id}/rate` | Retained legacy explicit SM-2 rating (`rating` 0 Again..3 Easy) -> updated review `state`; 404 unknown question |
| `GET /api/courses/{id}/flashcards` | Deterministic flashcard deck plus selection-created custom cards (`?topic_id=` optional) appended as `custom:<id>` with `source:"custom"` and topic title fallback `"General"`; each card has `id`, `front`, `back`, `topic_id`, `topic_title`, `source`, `state` + additive `last_rating` and `times_reviewed` (= `state.last_rating`/`state.repetitions`) + honest scheduled-only `due` flag (true only when `state.next_review_at` is set and `<= now`; never for unseen cards), plus `count`/`due_count`; the SPA uses its self-paced filters and ignores the flags |
| `POST /api/courses/{id}/flashcards/custom` | Create a selection flashcard (`{front, back?, topic_id?}`) -> 201 `{card}` (same deck card payload with `custom:<id>`); blank front/unknown topic -> 400/404; persists in `custom_flashcards` |
| `POST /api/courses/{id}/flashcards/rate` | Rate one flashcard (`card_id`, `rating` 0..3; custom ids included) -> persisted `state` + `due`; 404 unknown card |
| `GET /api/courses/{id}/highlights` | List highlights for a course (optional `?topic_id=`) -> `{highlights}` |
| `POST /api/courses/{id}/highlights` | Create or replace a highlight (`topic_id`, `quote`, optional `section_index`/`color`; no note text) -> 201 `{highlight}`; an exact quote recolors in place and other overlaps in the same topic/section are replaced/trimmed instead of layered |
| `PATCH /api/highlights/{id}` / `DELETE /api/highlights/{id}` | Update quote/color or delete one highlight |
| `GET /api/courses/{id}/sticky-notes` | List sticky notes for a course (optional `?topic_id=`) -> `{sticky_notes}` |
| `POST /api/courses/{id}/sticky-notes` | Create a sticky note (`topic_id`, `quote`, `note_text`, optional `section_index`) -> 201 `{sticky_note}`; quote and note text required |
| `PATCH /api/sticky-notes/{id}` / `DELETE /api/sticky-notes/{id}` | Replace sticky note `note_text` (stamps `updated_at`) or delete one sticky note |
| `POST /api/courses/{id}/ask` | Grounded Q&A over retrieved course segments (`question`, optional `topic_id`, `thread_id`): verifies model citations against supplied segments, persists thread/messages, returns `{course_id, thread_id, thread_title, answer, citations, grounded, messages}` |
| `GET /api/courses/{id}/ask/threads` | Saved ask-chat threads for a course (newest first) |
| `GET /api/ask/threads/{id}` | One chat thread with chronological messages and citations |
| `GET /api/courses/{id}/coverage` | Cheap coverage summary: `course_id`, `topic_count`, `subtopic_count`, `supported_subtopic_count`, `unsupported_subtopic_count`, `topics:[{id,title,subtopic_count,source_count,question_count,uncited_count}]` (no missing matrix/gaps) |
| `GET /api/courses/{id}/coverage/topic/{topic_id}` | On-demand per-topic detail: `course_id`, `topic:{id,title}`, `sources:[{id,title,kind}]`, `source_ids`, `question_count`, `subtopics:[{text,covered_by,missing}]`; 404 unknown/cross-course topic |
| `GET /api/courses/{id}/playlists` | Saved YouTube playlist URLs for the course |
| `POST /api/courses/{id}/playlists/check` | Re-enumerate every saved playlist; returns each with `new_items` (unregistered only), `count`, `last_checked_at`, per-playlist `error` if one fails |
| `POST /api/courses/{id}/playlists/{playlist_id}/check` | Check one saved playlist for new videos |
| `GET /api/courses/{id}/bookmarks` | Bookmark topic ids (`bookmarks`) + timestamped `items` |
| `PUT /api/courses/{id}/bookmarks/{topic_id}` | Idempotently bookmark a topic (404 when topic not in course) |
| `DELETE /api/courses/{id}/bookmarks/{topic_id}` | Remove a bookmark (idempotent) |
| `GET /api/search` | Global FTS5 search (`q`, optional `course_id`, comma-separated `types` course/topic/note/question/segment, `limit` 1–100 default 25) -> grouped `{courses, topics, questions, transcripts}` + flat `results` with snippets/ranks |
| `PATCH /api/courses/{id}/topics/{tid}` | Rename topic and/or edit summary |
| `POST /api/courses/{id}/topics/reorder` | Persist full outline reorder (`topic_ids` must be exact permutation) |
| `POST /api/courses/{id}/topics/merge/preview` | Read-only merge impact preview (`source_topic_id`, `target_topic_id`) -> `{source:{id,title,note_summary,note_section_count,personal_note,questions_count,bookmarks_count,highlights_count,sticky_notes_count,views_count}, target:{...}}`; 400 self-merge, 404 missing/cross-course topic |
| `POST /api/courses/{id}/topics/merge` | Atomically merge `source_topic_id` into `target_topic_id` with `content_mode` (`combine` default / `keep_source` / `keep_target`) and `personal_notes_mode` (`preserve_both` default / `keep_source` / `keep_target`); unions subtopics, moves questions/stats, preserves/combines notes, personal notes, history (views earliest/latest, completions), highlights, sticky notes, bookmarks, custom flashcards, and chat threads; stores a pre-merge snapshot (migration 029, including highlights/sticky notes) and returns `{topic_id, merge_id}` |
| `POST /api/courses/{id}/topics/merge/{merge_id}/undo` | Restore the pre-merge snapshot atomically (topics, subtopics, notes, questions/stats, history, highlights, sticky notes, cards, chats) -> `{ok: true, topic_id: <restored source id>}`; 404 unknown snapshot/course |
| `DELETE /api/courses/{id}/topics/{tid}` | Delete a topic (notes cascades, questions become unassigned); renumber remaining |
| `PUT /api/courses/{id}/topics/{tid}/note` | Save manual note edits (stamps `edited_at`; optional manual note creation) |
| `PATCH /api/questions/{qid}` / `DELETE /api/questions/{qid}` | Edit question fields/flag/topic (MCQ invariants enforced); delete question and stats while preserving all sessions (drafts and submitted history from immutable snapshots) and returning `{ok: true, affected_sessions: <active unsubmitted sessions referencing it>}` |
| `POST /api/questions/{qid}/report` | Record a learner report (`{reason?}` truncated to 500 chars) in `question_reports`, flag the question (`flagged=1`), return `{ok:true, flagged:true}`; 404 unknown question |
| `POST /api/courses/{id}/topics/{tid}/regenerate?preview=` | Generate a proposed note + questions for one topic; required non-blank JSON body `{instruction}` (max 2000 chars; missing/blank returns 400) guides the note rewrite prompt; `preview=true` returns `{preview, topic, current_note, proposed_note, current_questions, proposed_questions}` without writing; non-preview applies immediately and returns `{note, questions, previous_version}` (all sessions are preserved; snapshots keep drafts/results readable) |
| `POST /api/courses/{id}/topics/{tid}/regenerate/accept` | Persist a previewed `{note, questions}` proposal without calling the model again (all sessions preserved), first snapshotting current note+questions as the single previous version; returns `{note, questions, previous_version}` |
| `GET /api/courses/{id}/topics/{tid}/regenerate/previous` | Report `{available, saved_at}` for the topic's single stored previous version |
| `POST /api/courses/{id}/topics/{tid}/regenerate/redo` | Atomically swap current topic note+questions with the stored previous version (old current becomes stored previous; toggleable); returns `{note, questions, previous_version}`; 400 when none stored |
| `GET /api/settings` | Key/model status (key never returned), stored model list, enriched `model_catalog` (`id,label,reasoning,efforts,vision,free,context`), thinking mode, and content-review settings (`review_mode` defaulting to `standard` when unset, `reviewer_model` nullable, `reviewer_thinking` defaulting to `off`); a saved default absent from the catalog is reported as-is (`stored_model` retained) but `configured` is false when the non-empty catalog does not list it, never auto-replaced |
| `POST /api/settings` | Save key/model/thinking/review settings: blank `api_key`/`thinking` keep stored; `model` omitted keeps, empty string clears, non-empty replaces; `review_mode` omitted keeps, `""` stores `off`, valid values `off|standard|thorough` (invalid 400); `reviewer_model` omitted keeps, empty clears; `reviewer_thinking` omitted keeps, empty clears, valid `off|low|medium|high|xhigh` (invalid 400); never auto-selects first discovered model; rebuild LLM adapter and clear cached explanations only when key or model changes; when a key is present reconciles the gateway catalog (same manual save path as Refresh) |
| `POST /api/settings/models/refresh` | Re-fetch gateway `/v1/models`, reconcile `gateway_models` only (never rewrites saved default; failed fetch 502 leaves table intact); returns `{added, removed, ...settings}` |
| `GET /api/setup` | Optional tools from `setup_check.py` as `items[{key,label,needed_for,installed,fix}]`; looks tools up only, never installs anything |
| `GET /api/asr/model/status` | ASR provider/dir/installed/downloading/error + `bytes_downloaded`, `total_bytes`, `percent`, `eta_seconds` |
| `POST /api/asr/model/download` | Start explicit Parakeet model download in background (202; idempotent) with progress callback |
| `GET /api/storage` | Resolved storage `paths` (`data_dir`, `db_path`, `llm_settings_path`, `logs_dir`, `models_dir`), disjoint `breakdown` (`database_bytes`, `media_bytes`, `models_bytes`, `artifacts_bytes`, `logs_bytes`, `total_bytes`), and per-course `courses:[{course_id,title,bytes,media_bytes}]` |
| `POST /api/storage/open` | Open a validated folder target (`data`/`logs`/`models`/`course` + required `course_id`) in the OS file manager -> `{ok: true, path}`; 400 invalid target/missing course_id, 404 unknown course |
| `POST /api/storage/cleanup` | Delete only regenerable files for `target` (`logs`/`media`/`artifacts`, optional `course_id`) -> `{freed_bytes}`; confined to data/logs roots, skips symlinks/traversal, never deletes DB/sidecars/settings/models/learner data, preserves shared uploads; 400 invalid target/empty course_id, 404 unknown course |

Default dev-server port is **8081** (`course-gen serve`, `run.bat`, `run.ps1`).
The Windows launchers set `COURSE_VISUAL=1` and select the ASR provider/model
directory (`COURSE_ASR_PROVIDER=cuda` with a GPU fp32 export dir, `cpu`/fp32
otherwise). Local Parakeet needs no API key.

### 1.2 Implementation notes

- `domain/`: enums (`SourceKind` includes `audio`, `web_article`, `text_file`;
  `SegmentKind` includes `text`), frozen dataclasses (`Course.favorite`/`pinned`/
  `folder`/`cover_color`, `Note.edited_at`,
  `Question.flagged`/`edited_at`/`section_id`/`objective_id`, `NoteSection.id`,
  `CourseTopic.learning_objective_ids`, `NoteBlock.diagram`, `PlaylistItem.thumbnail_url`),
  validation invariants, error taxonomy (+`BuildCancelled`); no I/O or
  framework imports. `domain/refs.py` provides deterministic legacy section/
  objective IDs, objective-ID assignment/preservation, and `LessonRefs`
  resolution/coverage helpers (exact ID first, normalized textual fallback).
- `storage/`: SQLite WAL + foreign keys on + busy_timeout 5000, numbered SQL
  migrations tracked in `schema_migrations` (`001_initial` through
  `036_review_drafts`), each migration applied atomically in `BEGIN IMMEDIATE`;
  repositories split under `storage/repos/` and re-exported by the
  `storage/repositories.py` compatibility facade (common, courses,
  gateway_models, sources, jobs, segments, topics, notes, questions, sessions,
  explanations, build_runs, review_drafts, curation, search, annotations,
  bookmarks, spaced_repetition, flashcards, playlists); atomic transactions, claim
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
  later dropped by `033`, `folder`, `cover_color`), `topic_completions` (manual completion),
  `topic_personal_notes` (100k limit enforced in repo), `question_reports`,
  `custom_flashcards`, and `quiz_sessions.results_json`/`current_index`/
  `flags_json` (all additive). Migration `024` creates `search_index_lookup`
  (`doc_rowid` PK, `(entity_type, entity_id)` indexed), backfills it from
  `search_index`, and recreates all FTS triggers to delete/update by rowid
  instead of scanning the full virtual table per row (fixing O(n²)
  course/source deletion). Migration `025` creates `topic_pending_work`
  (`topic_id`, `stage` `notes`|`quiz`), written by `TopicRepository.add_pending_work`
  after a merge or failed per-topic note generation, kept/created by
  `mark_pending_stage` when a quiz failure needs retry, and removed by
  `clear_pending_work` once that stage is saved.
  Migration `026` adds `topic_views.last_viewed_at` (backfilled from `viewed_at`),
  `quiz_sessions.scope_kind`/`scope_label`/`question_bank_size` (frozen at
  creation), and `quiz_sessions.timer_expires_at` (server absolute deadline).
  Migration `027` adds `quiz_sessions.newly_mastered_topic_ids_json` storing the
  first-submit `newly_mastered_topic_ids` so GET results can replay them (legacy
  rows keep NULL and read as `[]`). Migration `028` adds
  `quiz_sessions.question_snapshots_json` (immutable question payloads captured
  at creation; legacy rows NULL fall back to the live bank) and
  `quiz_sessions.last_interacted_at` (draft/submit interaction stamp distinct
  from `created_at`/`submitted_at`). Migration `029` creates
  `topic_merge_snapshots` (`id`, `course_id` FK cascade, `source_topic_id`,
  `target_topic_id`, `snapshot_json`, `created_at`, indexed by course/created_at)
  for atomic merge undo. Migration `030` creates `topic_previous_versions`
  (`topic_id` PK FK cascade, `course_id` FK cascade, `snapshot_json`,
  `saved_at`) holding one previous note+question raw-row snapshot per topic so
  accept snapshots before replacing and Redo swaps current/last atomically.
  Migration `031_learning_blocks_assessment.sql` adds topic learning
  objectives/prerequisites and question assessment columns; migration
  `032_stable_lesson_refs.sql` adds `topics.learning_objective_ids_json` and
  `questions.section_id`/`objective_id` (defaults empty/`[]` for legacy rows).
  Migration `033_drop_course_archive.sql` drops `courses.archived_at` after the
  archive feature was removed, so previously archived rows become visible again.
  Migration `034_sticky_notes.sql` creates `sticky_notes`, copies every
  non-empty legacy `highlights.note_text` into a sticky note (`sn_<highlight_id>`),
  and then drops `highlights.note_text` so highlight rows carry quote/color only.
  Migration `035_content_review.sql` adds nullable `build_runs.review_json` for
  the compact content-review report. Migration `036_review_drafts.sql` creates
  `review_drafts` (`topic_id` PK FK topics cascade, `course_id` FK courses
  cascade, `note_json`, `questions_json` default `'[]'`, nullable `review_json`,
  `created_at`, `updated_at`, index on `course_id`) holding unpublished attempted
  note/question content for blocked or failed topic reviews so it can be retried
  without regeneration. Migrations `022`-`032`
  are additive; apart from dropping `archived_at` in `033` and the migrated
  `highlights.note_text` column in `034`, no destructive migration has been
  added: SM-2 columns on `question_stats`, `study_activity`, and
  `flashcard_stats` remain as retained legacy/internal state (see §7.14). Course
  titles are
  normalized via `domain.titles.capitalize_title` in `CourseRepository.create`
  (covers import too). `CourseRepository.update_metadata` (alias
  `update_course`) patches title/library metadata with `_UNSET` sentinels so
  omitted fields stay and explicit `None`/blank clears folder/cover;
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
  subject/web reference); `_source_text_blocks` groups document segments
  (`PDF_TEXT`/uploaded text/web-article `TEXT`, locator order) into ~50-page /
  `_MAX_BOOK_CHUNK_CHARS=80_000` chunks and isolates multi-chunk books per
  extraction call, while `TRANSCRIPT`/`OCR` media joins by start time and stays
  one block below `_MAX_CONTENT_CHARS=300_000`; `_full_content` remains the
  flattened compatibility delegate. `_ground_ref` emits page-based
  `SourceCitation` for document kinds (`PDF`, `TEXT_FILE`, `WEB_ARTICLE`) and
  timestamp citations for media/audio. Batch cap `_MAX_BATCH_CHARS=600_000` split
  into consecutive combined calls; `_split_content` handles newlines,
  newline-free paragraphs, and long media with word/character slicing under the
  cap; failed combined call falls back to per-lesson calls. Combined chunks,
  oversized lessons, and isolated book/media chunks run concurrently up to
  `_PARALLEL_EXTRACT=MAX_PARALLEL_HTTP_CALLS=50` workers through
  `courses/parallel.py::run_ordered_parallel`; parsing, fallback, source
  markers, and progress commit strictly in original dispatch order, so a fast
  later chunk waits for earlier ones. `_reference_cache` access is lock-guarded
  and `wrap_task` propagates the builder run context into extraction workers.
  The model returns 2-6
  curriculum topics with 1-3 major subtopics per lesson/source
  (`MAX_SUBTOPICS_PER_SOURCE=3`), app maps lesson numbers back to sources and
  grounds each subtopic by word overlap to a segment timestamp/page inside the
  chunk's page range (document chunks carry `page_start`/`page_end` on
  `ExtractedSubtopic`; zero overlap cites the chunk's first page, never page 1,
  and media/no-bounds claims with zero overlap return `None`); extract
  markers in `sources.metadata_json` carry `PROMPT_VERSION`; a marker from any
  version means "already extracted" while the course has topics; research helpers (`_meaningful_subject`, cached `_research_reference`,
  `_lookup_terms`, `_complete_extraction` model-requested follow-up). All
  progress/cancel go through injected callbacks.
- `courses/build.py`: `CourseBuilder` orchestrates extract → merge → outline →
  notes/quiz; keeps no mutable per-run callback attributes: each call enters a
  thread-local `_BuildContext` (`_run_scope`) holding progress/cancel callbacks
  plus a `local_cancel` event available to worker subtrees. Notes finish, pass
  strict semantic validation (`notes/validation.py`), and are stored before quiz
  generation runs so questions are grounded in the stored lesson (`_lesson_hash`
  / `quiz.generator.note_to_lesson_text`); a topic whose notes failed this run
  is excluded from quiz generation until a valid note is saved, so a malformed
  or stale lesson never schedules a quiz refresh.
  `questions_per_topic` defaults to `None`
  (adaptive `question_target(topic, note)`); an explicit integer fixes the count.
  Each topic gets an advisory strategy from `domain/teaching.py` based on the
  course/topic title. Quiz topics include touched topics, pending work, missing
  questions, prompt-version mismatches, and lesson-hash mismatches (manual note
  edits refresh questions while preserving edited/flagged/answered rows).
  After embedding/exact deduplication, `_generate_quiz` builds coverage from the
  new questions plus retained edited/flagged/answered questions; when gaps
  remain it makes at most one focused retry (`generate_coverage_questions`)
  targeting only missing objectives/sections, dedupes the additions, rechecks
  coverage, and reports unresolved gaps explicitly instead of dropping usable
  questions.
  `build_in_batches(..., progress=...)` scales each
  batch's local progress into 100 sub-units per batch and prefixes messages with
  `Batch i/N:`; `regenerate` runs notes/quiz over all existing topic ids without
  extraction/merge/outline. `preview_topic_regenerate(course_id, topic_id,
  instruction="")` generates a proposed note + questions for one topic without
  writing anything; a non-blank instruction is appended to the versioned
  `notes_messages` rewrite prompt (existing note used as reference rather than
  extend wording), max 2000 chars. Raises LookupError unknown topic, ValueError
  topic without subtopics.
  Compatibility delegates retain old method names on the builder (delegating to
  `LessonExtractor`). `extend`/`fill_gaps` remain available to `/quiz/extension`
  and `/quiz/gapfill` (now surfaced in CoveragePanel). Manual preservation:
  notes and quiz each submit one LLM call per topic, with `_PARALLEL_NOTES=50`
  and `_PARALLEL_CALLS=50` workers respectively (workers only call the model;
  all database access stays on the stage thread). Both stages use
  `run_ordered_parallel(..., preserve_order=False)` so each finished topic's
  note/questions are committed and reported immediately (no multi-topic batch
  calls, no progress stall behind a slow topic); touched-topic
  question deletion uses
  `delete_for_topic(..., preserve_manual=True)`; `_generate_notes` loads
  `NotesRepository.manual_topic_ids(course_id)` and skips manually edited topics
  (`edited_at` set) before computing excerpts or calling the LLM, logging the
  skipped count at INFO; generated note upserts skip edited notes too.
  Per-build model/thinking overrides apply only to that build: the
  web layer constructs a dedicated per-run `CourseBuilder` + LLM adapter
  (`_new_llm(model, thinking)`) inside `BuildManager._run_build`; builds remain
  serialized by `BuildManager._execution_lock` for SQLite write politeness,
  while live request handlers use `runtime_llm` built from saved/default
  settings. `_BuildContext` tracks unique failed/skipped item keys
  (`extract:<source_id>` for failed lesson extraction via the extractor's
  `report_failure` hook, `notes:<topic_id>` for failed/skipped per-topic note
  generation, `quiz:<topic_id>` for failed quiz generation) plus human-readable
  `failures` (`_record_failure` records stage, topic title, and reason) returned
  as `BuildReport.failures`, records unresolved quiz coverage gaps separately
  (`coverage:<topic_id>` keys/labels via `_record_coverage_gap`, returned as
  `BuildReport.coverage_gaps` and appended to completion messages as
  `Unresolved quiz coverage: ...`), and forwards cumulative `(failed, skipped)`
  counts to an optional `progress.report_counts` hook without changing the
  four-argument progress callback. Per-topic workers catch expected
  `CourseGeneratorError`
  failures (`ValidationError`/`TransientError`/`PermanentError`) into
  `_NoteOutcome`/`_QuizOutcome` instead of aborting the stage: valid sibling
  topics still commit; a failed note retains its last good note and quiz, leaves
  both stages pending via `add_pending_work`, and is skipped by the quiz stage;
  a failed quiz retains existing questions and marks quiz pending via
  `mark_pending_stage`. `ConfigError`, `BuildCancelled`, and unexpected bugs
  still abort the build.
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
- `courses/coverage.py`: pure `build_coverage_summary(topics, sources,
  questions)` returning `topic_count`, `subtopic_count`,
  `supported_subtopic_count`, `unsupported_subtopic_count`, and per-topic
  `{id,title,subtopic_count,source_count,question_count,uncited_count}` (backs
  `GET /api/courses/{id}/coverage`); pure `build_topic_coverage_detail(course_id,
  topic, sources, questions)` returning `topic`, `sources`, `source_ids`,
  `question_count`, and subtopics with `covered_by`/`missing` (backs
  `GET /api/courses/{id}/coverage/topic/{topic_id}`). Legacy full-matrix
  `build_coverage(topics, sources)` remains as an importable helper only.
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
  `llm/prompts.py` with `PROMPT_VERSION = "2026-12-30.1"` and
  `REVIEW_PROMPT_VERSION = "2026-12-30.2"` (per-subtopic notes prompt requiring
  ordered content blocks, substantive non-visual teaching content in every
  section, no placeholder sentinel text, optional visuals only where they help
  with paired `--diagram-*` light/dark tokens, readable >=12px labels,
  theme-safe SVG/text pairs, responsive narrow-flow guidance, and versioned
  structured `diagram` objects for `flow`/`sequence`/`step_trace`/`ring` with
  optional semantic `tone`, preserved original labels, and custom HTML fallback;
  generic teaching-sequence guidance teaches one idea at a time through one
  concrete request/scenario, places concrete examples early without rigid
  quotas, and keeps numbers/identities consistent across prose/visual/self-check
  — subject-specific hash-ring/token-bucket examples live in the advisory
  `system_design` teaching strategy; weighted examples/self-checks,
  subject-strategy guidance, summary-last ordering, validation-error feedback on
  retry, and the rewrite-instruction block required for single-topic regenerate;
  quiz prompt grounds questions in the finished lesson, includes stable
  `section_id`/`objective_id` markers in lesson/evidence, asks for 4-option
  MCQs with comparable-option answer-cue reduction and per-option feedback,
  encourages suitable objective numerical/terminology short answers (~1 in 10
  when natural, <=8 words, accepted alternatives), rubric grading,
  category/section/objective metadata, balanced true/false guidance, and no
  difficulty score; reviewer/repair/verify prompts and visual/diagram-repair and
  ask helpers do not alter existing stage contracts).
- `notes/generator.py`: deep notes with required `sections` (min 1) whose items map one-to-one
  to the topic's `MAJOR SUBTOPICS`; each generated section gets a stable
  `sec_<hex>` id persisted with its blocks. Each new section carries ordered
  `blocks` (`paragraph`, `code`, `output`, `callout`, `table`, `example`,
  `visual`, `self_check`) with model-chosen sequence, optional visual blocks,
  and legacy fields only for old prompts/rows. Visual blocks may carry a
  validated `StructuredDiagramSchema` (`notes/structured_diagram.py`, version 1:
  `flow`, `sequence`, `step_trace`, `ring` with bounded sizes/unique IDs/
  connected endpoints/meaningful labels/matching resulting state/ring position
  bounds & ownership, plus optional semantic `tone` on flow nodes and sequence
  messages); when present it is stored in `NoteBlock.diagram`, preferred over
  legacy HTML, and derived from the same data as its accessible text. Generated
  sections assign stable block ids `b1..bn` (empty legacy blocks use positional
  fallback in reviewer serialization); manual edits preserve/fallback ids. Legacy `visual_html`
  blocks are validated by `notes/visuals.py` and repaired once with
  `VisualSchema`/`visual_repair_messages` when invalid (scripts/events/forms/
  iframes/external URLs or >12k chars), then dropped without touching prose;
  legacy Mermaid diagrams still validate/repair and drop the same way. After
  normalization, `notes/validation.py` strict-checks
  every fresh note (meaningful summary/takeaways, one usable section per
  subtopic in planned order, non-empty teaching blocks, no known placeholder
  sentinels) and `generate_note` retries only the defective topic up to three
  total attempts with specific validation errors before raising `ValidationError`;
  legacy stored notes still read permissively. Loose string examples/block
  values are coerced, but bare string sections are rejected by the schema.
  Prompt forbids citations/timestamps/source ids and requires summary last;
  evidence includes learning objectives/prerequisites when present; timestamps
  discarded, gaps computed internally for gap-fill only; every topic gets its
  own `generate_note` call; existing note rendered with blocks as revision
  context.
- `quiz/generator.py`: lesson-grounded mixed-type generation, adaptive
  `question_target(topic, note)` (3 per lesson section/objective, capped 3–20),
  per-item validation/drop, true/false normalized to `("True","False")`, short
  answers drop options and carry `accepted_answers` (objective answers only;
  >8-word/descriptive short answers dropped; rubric mode keeps criteria), MCQ
  validation requires 4 distinct options with per-option feedback and rotates
  stored option order, source_ref always `None`. `to_question(...,
  lesson_refs=...)` resolves/validates `section_id`/`objective_id` against the
  completed lesson (exact IDs first, normalized textual fallback, invalid refs
  cleared rather than fabricated); `note_to_lesson_text` includes summary,
  sections/blocks (including structured diagram text), stable `[section_id: …]`
  markers, key points, and legacy examples; optional topic argument adds
  objective ID markers. `coverage_report(topic, note, questions)` returns
  uncovered section/objective pairs from validated refs/legacy text;
  `coverage_gaps(note, questions)` remains the section-label compatibility
  helper. `generate_coverage_questions(...)` issues bounded focused retry
  prompts (`MAX_COVERAGE_RETRIES = 1`) targeting only missing objectives/
  sections with existing questions listed for dedupe; extension/gap-fill
  generation stays available.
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
  (`render_notes` summary/sections/examples/key points/HTML visuals + legacy Mermaid and
  `render_quiz` grouped answers-collapsed quiz), `html.py` (self-contained
  light/dark/print printable HTML with inline CSS, escaped text, scoped/normalized
  visual fragments), `diagram.py` (opaque light/dark `--diagram-*` tokens, shared
  diagram base CSS, caption unicode decoding, safe CSS/SVG normalization and
  per-fragment selector scoping), `docx.py` (dependency-free minimal OOXML ZIP
  with `word/document.xml`, styles, content types), `anki.py` (`render_anki`
  CSV / `render_anki_tsv` TSV with front/back/tags rows for questions and note
  cards), `obsidian.py` (ZIP vault with YAML frontmatter, `Index.md`,
  wikilinks, sanitized filenames). All model/quiz prose is escaped and exports
  carry no external assets; only validated inert `visual_html` fragments are
  emitted as normalized, scoped raw HTML (never scripts/URLs; unsafe stored
  fragments fall back to caption/“Visual unavailable.”). Visual captions decode
  literal `\uXXXX` escapes for display (search/Anki plain text included) while
  code blocks keep their literal escapes.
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
  progress snapshots, persisted `build_runs` lifecycle (start/progress/finish
  with usage from `usage_by_task`, steps, counts; persistence errors never block
  builds), SSE publishing, finished snapshot TTL 25 s/prune 600 s, model
  validation/catalog sync, and explicit model required in route body.
  `_record_build_progress` stores per-stage completed/total work units
  (monotonic within a stage, last 40 `(monotonic_ts, done)` samples; samples
  reset when a stage resumes after another stage set `current_stage`).
  `_BuildProgressReporter` exposes `report_counts(failed, skipped)` so
  `_record_build_counts` updates cumulative unique item counts and publishes a
  snapshot. `snapshot()` computes per-stage `{done,total,percent,state,message}`
  (started stages with `total > 0` and `done < total` report `running` while the
  build runs, even at 0 done) and `work_done`/`work_total` sums over stages with
  positive totals. While running, `current_stage` must name an incomplete
  started stage: if the last recorded stage is complete (e.g. quiz 31/31), it
  falls back to the most recently updated incomplete stage (e.g. notes) and
  uses that stage's message; overall
  percent is `work_done/work_total` only when every planned stage
  (`extract/merge/outline/notes/quiz`, or `notes/quiz` for regenerate) has a
  positive total, otherwise it stays at the monotonic `progress_floor` (no
  misleading partial ratio). Running percent is `min(99, max(floor, ratio))`;
  `status == "complete"` reports 100; failed/cancelled keep the floor capped at
  99 and mark active stages `failed`/`cancelled` instead of `running`.
  `indeterminate` is true only while running without all stage totals known.
  `elapsed_seconds` derives from start/finish timestamps; current-stage
  `eta_seconds` requires an active stage with remaining units, >=2 samples,
  positive elapsed time and positive completed delta (rate-based), else null.
  Snapshots also include `current_stage`, `work_done`/`work_total`,
  `failed_items`/`skipped_items`, effective `model`, and `cancel_requested`;
  cancelling publishes a progress snapshot immediately. `regenerate` runs
  notes/quiz over existing topic ids without extraction/reset and never clears
  markers. `progress.py` implements the four independent measures (Reading,
  Coverage, Accuracy, Mastery), persisted-aware `classify_session_scope`
  (migration 026 wins over live classification; persisted single/multi-topic
  scopes keep historical topic ids through delete/merge and scoring skips
  missing topic buckets safely), submit-timestamp-ordered snapshot-aware
  analytics (full-course, mixed-sample, single-topic, multi-topic,
  retry/missed/unseen), `fully_mastered_topic_ids` for genuine new-mastery
  transitions, `last_studied_at` from latest topic `last_viewed_at`/session
  stamps, `remaining_read_minutes` over unread notes, `_learning_totals`
  aggregated over every bank question including unassigned ones,
  generation freshness (`needs_rebuild`, `manual_notes`), and
  `topic_status_data` (reading/attempted/coverage/wrong_count/weak semantics;
  manual reading completion never grants mastery and only read topics make
  course complete; accuracy is cumulative correct attempts / total submitted
  attempts). Course detail passes precomputed `topic_status_data` and
  already-loaded `notes_by_topic` into `course_progress`/`generation_info` so
  notes are loaded once. `courses/duplicates.py` runs pure duplicate-topic
  detection (Unicode-aware tokens preserving `C`/`C++`/`C#`, actual note content,
  title/content similarity reasons, conservative minimum-edge cluster scores,
  3+ clusters) only for the on-demand `GET /api/courses/{id}/duplicate-topics`
  route. `quiz.py`
  counts/filters missed/unseen from latest-attempt mastery, preserves explicit
  topic scopes (all-topic normalization only when no unassigned questions exist;
  `__unassigned__` selects unassigned questions), supports
  `shuffle_questions`/`shuffle_answers` (default true), freezes
  `scope_kind`/`scope_label`/`question_bank_size` and immutable
  `question_snapshots_json` at creation, stores optional `timer_seconds` as
  `timer_expires_at`, and serves `/mistakes` with `wrong_count`; `sessions.py`
  serves/grades from snapshots (legacy fallback), atomically claims first submit
  and persists answers + frozen `results_json` snapshots, navigator state
  (`current_index`/`flags`), `last_interacted_at`, and timer expiry; draft saves
  lock after expiry (`{ok, locked}`), late submits grade the persisted draft,
  first submit persists `newly_mastered_topic_ids` and GET results replays stored
  ids (legacy rows `[]`, resubmit response `[]`, no automatic SM-2/activity);
  `storage.py` exposes resolved paths/breakdown/course usage, validated OS
  folder open, and safe regenerable-file cleanup;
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
  `storage`, `spa`) behind `build_*_router(container)` factories; `spa.py` handles
  health/favicon/legacy redirects/SPA shell with true 404 status.
  Settings save semantics (`model` omitted keeps, `""` clears, never
  auto-selects) and explanation cache clearing only on key/model change remain;
  `GET /api/settings` also returns enriched chat `model_catalog`
  (`id,label,reasoning,efforts,vision,free,context`, catalog filtered to chat
  models with reasoning vision/free/context derived), `POST /api/settings`
  persists/rebuilds; `GET /api/asr/model/status` includes byte progress/percent/
  ETA; download runs on a daemon thread with progress callback clamped/revised.
  Course detail derives statuses once (`topic_status_data` ->
  `course_progress(precomputed=...)`) and reuses `notes_by_topic` for progress
  and `generation_info` so notes are loaded once; course list uses
  `course_summary`.
  Builds persist and publish SSE events; completed/failed/cancelled snapshots
  are served from memory and history from `build_runs`; upload caps, PDF range
  validation, SSRF-guarded article add, duplicate YouTube rejection on
  add/select, and full-course import
  (`import_course` validates `/1` or `/2`, maps all ids, restores
  sources/segments/topics/notes/questions/stats including `last_correct` /
  `last_seen_at`, sessions including result snapshots, immutable question
  snapshots, exact `created_at`/`submitted_at`/`last_interacted_at`, persisted
  `newly_mastered_topic_ids`, frozen scope classification/bank size, timer
  deadline, `current_index`/flags, and remapped legacy retry `question_ids`/
  `__unassigned__` in scope, bookmarks and learner view first/last timestamps,
  cleans up partial course on failure).
  Curation routes delegate to `CurationRepository` (preview/modes/atomic merge
  with snapshot+undo, delete/replace preserving sessions and returning
  `affected_sessions`) and `CourseBuilder.preview_topic_regenerate`;
  search/bookmarks/annotations/coverage/playlists/storage routes delegate to
  their repos/pure helpers; legacy
  reviews/flashcards routes delegate to `ReviewRepository`/`FlashcardRepository`
  and pure helpers; SSE publishes `build.*`, `job.updated`, `playlist.batch`.
  `GET /api/courses/{id}` remains lightweight (no notes or full question bank);
  the SPA fetches `/notes` only when needed, refreshes notes live on a throttled
  ~2 s loop while a build writes notes, surfaces notes fetch errors with Retry,
  refreshes course detail/notes when builds finish, and subscribes to SSE
  (fallback polls only while disconnected and not hidden).
- SPA (`webui/src`): React Router (basename `/app`) pages Dashboard (`/`),
  CoursePage (`/courses/:courseId`), SelectPage (`/courses/:courseId/select`),
  SessionPage (`/sessions/:sessionId`), ResultsPage
  (`/sessions/:sessionId/results`), SettingsPage (`/settings`), NotFoundPage
  (`/404`). `/courses/:id/notes` redirects to `/courses/:id`; legacy
  `/courses/:id/quiz` redirects to `/courses/:id?tab=practice` and
  `/courses/:id/flashcards` to `/courses/:id?tab=practice&area=flashcards`.
  `QuizPage.tsx` remains a thin wrapper for compatibility but is not routed.
  `main.tsx` imports bundled `@fontsource-variable/inter` (+italic),
  `jetbrains-mono` (+italic), `newsreader` (+italic), and `katex/dist/katex.min.css`
  locally (no CDN), applies theme before first paint via shared `themeMode.ts`
  (`cg-theme-mode` System/Light/Dark/Dark Glass -> `html[data-theme]` and
  `html[data-glass]`, legacy `cg-theme` fallback/write-through; Dark Glass
  resolves to `data-theme="dark"` + `data-glass="true"`), mounts `<BrowserRouter
  basename="/app">`. `App.tsx` applies stored appearance preferences at startup
  (same theme contract with OS color-scheme listener, `cg-reader-width` ->
  `html[data-reader-width]`), installs delegated glass pointer tracking for all
  Dark Glass panels, wraps `<MotionConfig reducedMotion="user">` and
  `<ToastProvider>`, refreshes gateway catalog once on mount (`api.refreshModels`,
  failures ignored), renders a "Skip to content" link and a header marked
  `app-header` with `pt-[env(safe-area-inset-top)]` (hidden by CSS when
  `body.reader-focus-mode` is set) and main `pb-[max(2rem,env(safe-area-inset-bottom))]`
  with brand,
  discoverable search trigger (`Search course content…` label on md+,
  icon-only on mobile, no inline `Ctrl K` keycap; aria-label "Search course
  content: notes, questions, transcripts, and courses"; dispatches
  `cg:open-command`), primary nav **Library**/**Settings** inside a
  `LayoutGroup` with a shared-`layoutId` sliding active pill and `aria-current`
  (Settings renders icon-only below `sm` with an `aria-label`),
  HelpButton (`HelpCircle`, beside Settings/nav, opens `ShortcutHelp` as the
  sole shortcut reference, `aria-keyshortcuts="?"`, hidden below `sm` so the
  320px header fits in one compact row) and theme toggle; Library is active on
  `/`, `/courses...`, `/sessions...`. Route-driven `document.title` ("Library" /
  "Course" / "Select videos" / "Quiz" / "Results" / "Settings" / "404") and
  scroll reset, routed content inside a keyed `PageTransition` (library in the
  main bundle; every other page lazy behind one `Suspense` spinner), `BuildDock`,
  `CommandPalette` (Ctrl/Cmd+K), `ShortcutHelp` (portal `AnimatedModal`, global
  `?` toggle via `shouldToggleShortcutHelp` ignoring typing targets, modifier
  chords, repeats, handled events, and open dialogs/menus; focus trap/restore),
  and no global footer (privacy wording lives in Settings).
- **Motion & shared UI** (`components/motion.tsx`, `components/ui.tsx`):
  `EASE_OUT_EXPO`, `DURATION_MICRO` (0.15) / `DURATION_PANEL` (0.24),
  `panelTransition(reduce)` (zero duration under reduced motion), static
  `PageTransition` (plain div, no whole-page navigation animation),
  `StaggerGrid`/`StaggerItem`, portal `SlideOver` (0.2 s ease-out), portal
  `AnimatedModal` (shrink-wrapped `w-fit` desktop dialog shell that below `sm`
  becomes a full-width bottom sheet capped at `85dvh` with `rounded-t-2xl`;
  optional `ariaRole` defaults to `"dialog"` and accepts `"alertdialog"` for
  destructive confirms; captures the previously focused element before mount,
  moves focus to the first focusable control or dialog container, traps
  Tab/Shift+Tab, restores focus on close, locks body scroll), `CountUp`, `layoutId`
  `SlidingPill`/`SlidingUnderline` (0.18 s ease-out, wrap within narrow
  viewports), reduced-motion-aware `DropdownPanel` (single shared menu/select/
  popover surface; unfolds from the measured trigger edge upward/downward with
  clip-path + translateY + opacity easing and reverses on close; re-seeds its
  entrance placement during the first pre-paint placement flip, then freezes so
  later scroll/resize flips do not remount children or drop focus; drops
  interactive role/aria-label while exiting so shortcut guards release
  immediately) and `Collapse` (height/opacity section motion);
  `AnimatedDetails` wraps native `<details>` with animated body open/close,
  delayed native `open` clearing, and one built-in static downward chevron;
  `Select` wraps a labelled native `<select>` trigger and renders a portaled
  animated listbox with keyboard navigation, scroll/resize positioning, and
  pre-open measurement so first opens animate from the measured edge;
  `ModelCombobox` measures before opening too and (in both studio and hosted)
  opens with the selected model active/highlighted, hides the empty placeholder
  when a value is set, and exposes a bottom `Clear selection` row;
  `hooks/useViewportPlacement.ts` exports `computeViewportPlacement` and returns
  `{placement, maxHeight}`: it flips anchored menus (`CourseMenu`) upward only
  when the opposite side fully fits, otherwise uses the side with more room
  capped to available height for internal scroll, and re-measures on open,
  resize, captured scroll, ResizeObserver, and sub-view content key changes; all
  dropdown/disclosure chevrons remain static downward icons in open and closed
  states. `MasteryRing` and `DURATION_RING`
  are removed. `Stagger`/sliding indicators honor reduced motion
  (`useReducedMotion`). `ui.tsx` provides shared
  `MetricProgress` (explicit `reading`/`coverage`/`accuracy`/`mastery` kinds
  with label, percent, progress bar, optional detail), `InfoHint` (hover/focus
  open transiently; click/tap pins it open, so the first click after hover/focus
  does not close it; second click, outside press, or Escape closes it),
  `SettingRow` (responsive `basis-48` label + wrapping controls below `sm`),
  `CheckboxRow`, `CollapsibleSection` (uncontrolled or controlled
  `open` + `onToggle` callback), plus
  `ErrorBanner`/`NoticeBanner`/`ConfirmButton`/`ProgressBar`/`Skeleton`/`Spinner`/
  `EmptyState`/`JobBadge`/`SourceKindIcon`/`formatSourceMeta` and lucide dismiss
  controls; `NoticeBanner` auto-dismisses after 2 seconds by default (timer
  keyed to message, stable onDismiss ref, configurable/disable via
  `autoDismissMs`). `InfoHint` tooltip caps at `max-w-[calc(100vw-1rem)]`.
  Toasts (`ToastProvider.tsx`) are a fixed `aria-live` queue (mobile
  `inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))]`; `sm:` top-right
  `w-[min(24rem,calc(100vw-2rem))]`) of at most three non-shifting toasts with
  deadline-based countdown, optional action, error alerts, and reduced-motion
  skip of the rAF bar; default auto-dismiss is 1000ms for plain success/info,
  2000ms for actionable/error toasts, there is no close/dismiss button, and only
  actionable toasts pause on hover/focus (plain toasts keep counting down under
  the pointer).
- **Design system** (`index.css`, `courseTheme.ts`, `coverPresets.ts`): cool
  slate light palette - `--canvas: #f7f8fa`, `--surface: #ffffff`, `--surface-2:
  #f0f2f5`, `--line: #e2e5ea`, `--ink: #171a20`, `--ink-2: #2b303a`, `--ink-0:
  #454c58`, `--muted: #586170`, `--faint: #626b79`, `--accent: #285ab5`,
  `--accent-2: #1f4692`, `--accent-contrast: #ffffff`; dark warm charcoal palette
  - `--canvas: #121212`, `--surface: #1c1c1c`, `--surface-2: #252525`,
  `--surface-elevated: #252525`, `--hover: #2b2b2b`, `--line: #363636`,
  `--ink: #f4f2ee`, `--ink-2: #b8b5af`, `--muted: #969696`, `--accent: #f4ba65`,
  `--accent-2: #e0a550`, `--accent-contrast: #121212` (dark text on amber),
  `--success: #67d6a0`, `--error: #f08080`, `--sky-ink: #92b7f5`,
  `--violet-ink: #b6a0f5`; semantic green/amber/rose/muted tints and danger
  tokens; `@theme` exposes `--color-accent-contrast: var(--accent-contrast)`
  (used by filled accent controls) alongside the color tokens. Active UI
  keeps routine in-progress/job/scope chips neutral, reserves green for
  correct answers/completions, amber for warnings, rose for errors, and accent
  for selections/links/primary actions (legacy sky/violet/cyan/fuchsia
  tint utilities remain CSS compatibility tokens). Flat page background,
  subtle elevation shadows, neutral skeleton shimmer, 12px
  minimum text, sentence-case `.eyebrow` only where a group has no heading;
  `theme.test.ts` checks AA text contrast on every text/surface pair, semantic
  inks, dark palette tokens, and button contrast in both themes. Inter drives
  app chrome/titles/controls; Newsreader is reserved for reader lesson titles;
  JetBrains Mono for code. Course identity is shared across library cards, rows,
  Continue, and course header via `coverSolidFor` (preset or deterministic muted
  palette) / `coverPaletteFor`; `coursePalette` returns 8 distinct desaturated
  colors (indigo, sage, copper, amber, violet, teal, rose, slate) and
  `COVER_PRESETS` has 7 distinct presets (indigo, sage, rose, amber, violet,
  teal, slate) whose `mid` stops are darkened so solid white glyphs pass AA
  contrast, and `coursePattern` is a compatibility no-op (no gradients/patterns,
  including EmptyCourseState/QuickSetup icon tiles with solid white glyphs
  `text-white` and CourseMenu swatches). Automatic
  confetti is removed; Framer Motion animations and hover-transform utilities
  are reduced-motion aware. Purposeful CSS motion adds button press
  (`scale(0.97)`), progress-fill width, check-pop, and `.course-card` hover
  lift, all disabled under `prefers-reduced-motion`; dropdowns, selects, popup menus, and
  disclosures animate both opening and closing via Framer Motion
  (edge-aware unfold/reverse collapse in the shared `DropdownPanel` used by
  `Select` and all menus, plus `AnimatedDetails`/`Collapse`) and never rotate
  their chevrons; reader width
  uses `html[data-reader-width="wide"]` (88ch) / `"normal"` (68ch). Utilities
  include `.btn-primary`, `.btn-ghost`, `.btn-quiet`, `.btn-danger`,
  `.btn-danger-ghost`, `.touch-target`, `.focus-ring`, `.tooltip`, `.chip`,
  `.input`, `.panel`/`.panel-hover`; coarse-pointer media query grows interactive
  controls/touch targets to 40px min-height; an extended
  `prefers-reduced-motion` block settles animations and disables looping/shimmer
  transforms plus Tailwind hover translate/scale transforms and tooltip jumps,
  and `body.reader-focus-mode .app-header { display: none; }` hides global chrome
  in reader focus mode. Bundled font variables, reader utilities (`.reader-measure`,
  `.reader-sm` 15px / `.reader-md` 19px / `.reader-lg` 21px,
  `.reader-sans/serif`), note-prose GFM/KaTeX/callout/code/table styles,
  Mermaid/lightbox/toolbar, scroll-spy TOC links, slide-over panels, and toasts
  live here. `noteSearchLogic.ts` powers in-note matches; `ShortcutHelp` exposes
  the sole shortcut reference (navigator copy names numbered buttons, not dots),
  while other surfaces omit inline keycap hints and key-suffix tooltips
  (`Close`, `Clear search`, `Zoom in`, etc. describe actions only).
- **Dashboard / Library** (`pages/Dashboard.tsx` +
  `components/dashboard/{CourseCard,CompactCourseRow,CourseMenu,ContinueCard,
  LibraryFilters,ActiveBuildsStrip,EmptyLibraryOnboarding,CreateCourseModal}.tsx`
  + `coverPresets.ts`, `librarySignals.ts`): loads `/api/courses`, recent builds
  (`api.activeBuilds`), and settings configured flag; zero `/api/reviews/due`
  calls and no cross-course quiz averages. Header `Library` with Library actions
  overflow menu (Import backup; controlled open, closes on outside press/Escape
  and returns focus to its trigger) and `+ New course`; unconfigured settings
  show an amber "Connect an AI model to build courses" banner with Settings
  link. Empty library shows `EmptyState` ("No courses yet") plus
  `EmptyLibraryOnboarding` ("How it works": Add material, Build notes, Read
  topics, Practice separate from reading progress). `ActiveBuildsStrip` is a
  legacy unmounted component (tests only) - Dashboard does not render an active
  build strip; it shares `build.*` SSE snapshots for course processing/failed
  signals and polls `/api/builds/active` only while SSE is disconnected (and
  pauses when hidden). Listens for `cg:new-course` from CommandPalette.
  `ContinueCard` is a minimal **Continue learning** slider (`panel liquid-glass`)
  that shows the shared transparent glass surface in Dark Glass mode with
  selected cover tint variables from the active slide's
  `coverGlassStyle(courseTitle, coverColor)` and shared `glassPointerHandlers`
  pointer flow; other themes keep the original solid panel. It shows one
  slide at a time (40px mobile prev/next buttons and 40px dot hit targets with
  `h-1.5 w-1.5` visual dots; horizontal touch swipe with 40px threshold and
  vertical-drag guard); slides cover the last
  visited/studied reading topic (explicit **Resume reading →**) and every
  unfinished quiz draft (explicit **Resume quiz →**). Ordering is move-to-front
  LRU (`cg-continue-lru`, bounded 20, no duplicates/stacking) for clicked
  targets, then newest `lastActiveAt` (local last-visited epoch or session
  `last_interacted_at` fallback `created_at`). Clicking a resume link moves that
  target to the LRU front. Inactive slides are `aria-hidden`/`inert`. It
  resolves only for the last-visited/studied course and courses with drafts,
  and uses `/progress` only for candidate courses across the whole library.
  `LibraryToolbar` (`LibraryFilters.tsx`) shows primary tabs All courses / In
  progress / Completed plus Processing/Failed only when counts > 0 or
  active (both studio and hosted define In progress as
  `status !== "complete" && courseHasStarted(course)`; tab and folder-chip rows
  scroll horizontally with `.no-scrollbar` below `sm` and wrap at `sm+`), folder
  chips when folders exist, sort Recent/Name/Mastery/Most
  topics/Sources, Grid/List toggle persisted in `cg-library-view`, refresh, and
  an always-visible local search (`Search library…`).
  `deriveCourseSignals` combines job counts and recent builds; `CourseCard` uses
  the shared `liquid-glass` surface in Dark Glass mode (`html[data-glass="true"]`)
  with selected cover tint variables from `coverGlassStyle(course.title,
  course.cover_color)` (`--glass-tint`/`--glass-tint-2`: cover preset or Auto
  title palette, blur/saturate in `index.css`, no top highlight sheen). Other
  themes keep the original solid `.panel` look. Resting Dark Glass has no tint;
  shared `glassPointerHandlers` (plus document delegation for all `.panel`
  surfaces) write normalized `--glass-x`/`--glass-y` flow offsets and
  `--glass-glow` on pointer move so the `::before` multi-blob gradient drifts
  very lightly like water inside the card and fades out on leave/cancel. Cards show
  distinct flat identity icon, title, favorite/pin markers, status only when
  useful, folder chip when no failure, last studied topic/time, unfinished-quiz
  chip, Ready to start only when `topic_count > 0` and
  `courseHasStarted(course)` is false (status, read/completed topics, draft or
  submitted sessions, questions seen, or last-studied timestamp/topic all count
  as activity), otherwise reading `ProgressBar` (`N of M topics read`, no
  duplicate percentage; started courses with zero read topics show `0 of N
  topics read`) pinned after a flexible spacer just above the action footer so
  it aligns across cards with or without optional rows, Continue/Start +
  Practice (`Continue` whenever started), and
  row overflow `CourseMenu` (Flashcards link, JSON export, Favorite, Pin, Rename,
  Move to folder, cover-color swatches including Auto, Delete; uses an
  opaque `bg-surface border-line` panel with `useViewportPlacement` max-height
  scrolling and flips upward only when the full menu fits above; Delete closes
  the menu and opens an `AnimatedModal` `alertdialog` with Cancel initially
  focused, danger confirm button, focus trap/restore, and Escape/backdrop close
  ignored while deleting).
  `CompactCourseRow` is the dense list view with the same menu/actions and the
  same activity-aware Ready to start / progress bridge (its inline progress bar
  appears for any started course, including started courses with zero read
  topics).
- **Creation / materials picker**: `CreateCourseModal` (titled New course) owns
  a required course name (auto-suggested from materials until edited) and the
  shared `MaterialComposer`: YouTube/PDF/video/website/audio/text tiles with URL
  auto-detection, drag-drop file type detection, title heuristics, canonical
duplicate checks (including normalized pasted text bodies), whole-book PDFs,
  optional video captions, and an explicit "Or paste text" textarea on the Text
  tile (wrapped as `pasted-text.md` for upload); local object-URL PDF/video
  previews revoked on close/unmount. `MaterialComposer` renders an `Add another
  material` button that stages the current input, and the material list appears
  only when populated (labels avoid "stage"/"staged" in learner-facing copy).
  `CreateCourseModal` uses a fixed responsive width (`!w-[min(94vw,42rem)]`)
  so different uploads never resize the dialog, and keeps the Extract slide
  text (`visual_enabled`) checkbox always visible. The collapsed Advanced
  options section (OCR timing/height inside OCR details) appears only when the
  draft includes a video/YouTube material (staged or active type); PDF-only
  drafts hide those video-only controls while still persisting
  `cg-create-prefs`. Submit includes pending
  composer input, creates the course, applies OCR prefs, sequentially adds
  materials with per-item progress/error summary, toasts, calls `onCreated`, or
  hands a YouTube playlist to `/courses/:id/select?url=...` with route state
  `{items,url}`. `creation/draft.ts` holds pure draft/validation/URL/video-id/
  title/pasted-text helpers and `addStagedMaterial` (network via `api` only);
  duplicate validation wording says "already in your materials".
  `AddMaterialModal` reuses the exact picker for an existing course from the top
  of Materials, clears pending typed input and remounts the composer after
  staging so retries never re-submit it, adds sequentially, keeps only failed
  items in the list, blocks Escape/backdrop/close while busy, and navigates
  playlists to selection.
- **CoursePage workspace** (`pages/CoursePage.tsx` orchestration + hooks
  `useCourseData`, `useCourseBuild`, `useCourseMaterials`, `useCourseReader`):
  URL sync `?tab=` through `courseTabs.ts` with views `learn|practice|materials`
  (default learn omitted from URL; legacy `sources`/`settings`/`generate`/`more`
  map to `materials`); loads course detail, notes lazily only for the Learn view
  (`notesLoading`/`notesError`/`retryNotes`, never in Practice/Materials), and
  never fetches the full quiz payload for topic counts (counts come from
  detail/progress topics). Header refresh
  reloads detail + notes (when Learn); SSE subscriptions coalesce detail refreshes (250 ms),
  coalesce build lifecycle updates, refresh notes/history on build completion and
  push completion/failure toasts; fallback 2 s detail polling only while active
  work exists, SSE is disconnected, and tab visible; live notes refresh throttled
  to at most one ~2 s request while a build writes notes and Learn is visible.
  Selected topic
  fallback/prev/next and URL `?topic=`. `CoursePage` mirrors reader focus mode on
  `document.body.classList` (`reader-focus-mode`) while focus mode is active on
  Learn, cleaning up on exit/unmount; CSS hides the app header and CoursePage
  omits CourseHeader while focused. `CourseHeader`: Library breadcrumb, muted
  identity icon, title, failed
  count chip linking to Materials (no running-build status), overflow menu
  implemented as a controlled state button (not `<details>`; only mounted while
  open, closes on Escape/outside pointer, so closed menus never block shortcuts)
  with Edit course,
  Generation settings, Edit content, Coverage, Build history, Export, Backup,
  Refresh; permanent tabs Learn / Practice / Materials via
  `SlidingUnderline` and right-aligned single reading progress bar + count
  (`N of M topics read`). Duplicate-topic groups are loaded lazily on the
  on-demand endpoint while Materials (or the merge dialog) is active; a compact
  notice opens `TopicMergeDialog` (review groups, side-by-side preview, lesson
  content/personal-note modes, confirm, undo).
  **Learn**: Smart Quick Setup for empty courses with sources (or EmptyCourseState
  with Generate link), otherwise grid `240px / prose / 200px` on xl
  (`TopicSidebar` / reader / `ReaderRail` scroll-spy TOC), single column focus
  mode, mobile `TopicMobileDisclosure`. `TopicSidebar` shows topic search (title
  + note), bookmark filter, distinct status icons (check/dot/outline with
  `Read`/`Current topic`/`Reading`/`Not started` labels), optional practice
  question count badge with tooltip, bookmark indicator, collapsible groups above
  12 topics in chunks of 10 persisted in `cg-topic-groups:<courseId>` (active
  group auto-expands; filtered views flat); duplicate counters/index removed;
  no keyboard-shortcut hint footer under the rail.
  `TopicReader` toolbar (horizontally scrollable `.no-scrollbar` action strip on
  narrow screens, `px-3 py-2 sm:px-7`; quick bar/footer safe-area padded) keeps
  Bookmark, Ask, `ReaderControls` (Aa S/M/L +
  Sans/Serif in `cg-reader-prefs`, Normal/Wide width in `cg-reader-width` ->
  `html[data-reader-width]`; trigger `touch-target`, panel viewport-capped),
  and a controlled More menu (`<details>` with open
  state; closes on outside pointer/Escape so it never leaves a mounted menu
  blocking keyboard shortcuts) holding Search in note, Focus mode, Flashcards
  scoped to topic, Quiz this topic, Personal notes, Highlights, Sources &
  references, Generate more questions. Lesson heading, "N min read" reading
  time, visible Test yourself/Flashcards actions, previous topic quiz result
  (Retry test/Practice again), and summary are immediately followed by NoteBody;
  zero-question topics offer Generate questions; headings carry permalink
  anchors; Personal notes / Highlights / the single `#topic-sources`
  `TopicReferences` disclosure ("Where this topic came from" / "Sources &
  references") / Generate more questions are closed native `<details>` panels
  that lazy-load their data when opened (the More item and right-rail jump set
  `open` and dispatch `toggle`); bottom row has `Previous`, `Mark as read`
  (optimistic toggle via `api.setTopicRead` broadcasting `TOPIC_READ_EVENT` for
  immediate sidebar/header update, animated check, rollback/error toast on
  failure, no success toast), `Test yourself`/`Generate questions`, and `Next`.
  Long lessons (>2 sections or >700 words) show a sticky
  `.liquid-glass.liquid-glass-clear` quick-action bar: in Dark Glass mode it is
  50% more transparent than glass cards (surface 16% vs 32%), with backdrop
  blur/saturation and shared `glassPointerHandlers` very light water-like
  pointer flow with `--glass-tint` variables from
  `coverGlassStyle(courseTitle, coverColor)` (selected cover preset or Auto
  title palette); other themes keep the original solid floating pill. It is
  hidden when the footer is visible. In Dark Glass mode the `.reader-paper`
  reading surface joins the shared transparent glass selector
  (`html[data-glass="true"] .reader-paper`). `noteProximity.ts`
  (`installNoteProximityHighlight`) scans `#note-body` text into word ranges and
  uses the CSS Custom Highlight API (`::highlight(note-proximity)`) to light up
  words within 72px of the pointer with a soft warm color/text-shadow glow (no
  background highlight box; throttled by rAF, skipped for touch, controls/hidden
  text/permalink anchors ignored), clearing on pointer leave or when Dark Glass
  is turned off; the markdown/React DOM stays untouched. `noteHighlights.ts`
  (`applySavedNoteHighlights`) loads active-topic highlights in `TopicReader`,
  matches normalized quotes against rendered text (stored `section_index`
  first, whole-note fallback, cross-block whitespace support, controls/hidden
  text ignored), and registers ranges under `note-highlight-<color>` names with
  CSS Custom Highlight (`background-color: var(--highlight-<color>)`); a
  create/remove (`SelectionPopover` `onSaved`) or color/delete edit
  (`HighlightsPanel` `onChanged`) bumps the refresh key so ranges repaint or
  clear. `TopicReader`
  also loads active-topic sticky notes on the same refresh key and renders
  `StickyNoteAnchors` (tiny superscript markers above matched quote ends + compact editor with quote-info tooltip and icon delete calling
  `updateStickyNote`/`deleteStickyNote` with `onChanged` refresh). Notes
  render through `NoteBody` without any inline table of contents (the right `ReaderRail`
  is the sole section/key-takeaway/sources TOC). Reading position uses
  `readingPosition.ts` anchored section id + relative section ratio
  (`sectionId`/`sectionIndex`/`sectionRatio`, including `#note-examples` and
  `#note-key-takeaways`, never anchoring while scrolled above the first section
  so the whole-document `ratio` fallback applies) stored in `cg-scroll:<courseId>`
  with throttled save; effect cleanup flushes the last snapshot captured from
  the topic being left, and restore waits until the note exists. Selection
  toolbar (`SelectionPopover` — popover `max-h-[calc(100dvh-1rem)]`,
  `touch-manipulation`, `overscroll-contain`; close and six swatch buttons
  `h-10 w-10 sm:h-9 sm:w-9`; touch/pen-aware `useNoteSelection`, anchored at
  the selection focus endpoint via range client rects — last-line end for
  forward selections, first-line start for backward selections — instead of the
  union bounding box) snapshots the selection DOM `range`, computes intersecting
  saved highlight ids via `findIntersectingHighlightIds`, and offers five
  color swatches that apply the highlight immediately on click/tap (color-only,
  replacing overlapping ranges; no separate Highlight button), plus a
  transparent slashed `Remove highlight` swatch that calls `removeHighlight` ->
  `POST /api/courses/{id}/highlights/remove` with `highlight_ids` to erase
  overlapping paint for the selected range (splitting/trimming surviving
  fragments plus any-length edge overlap for targeted rows) with a `Highlight
  removed` or `No highlight to remove` toast, plus Note
  (separate sticky-note form), Ask handoff (opens AskDrawer; permission-gated on
  hosted), and Card (custom flashcard form); Copy and Explain/Simplify inline
  actions are absent. `HighlightsPanel` changes 5-color
  highlight color and deletes/re-asks quotes, reporting changes via `onChanged`;
  saved highlights are painted inline on the note text and listed below without
  note editing controls. Sticky notes are separate records shown as tiny
  superscript markers above their quoted text (no highlight color painting) and edited/deleted
  in the compact `StickyNoteAnchors` card (quote available via hover/focus info
  tooltip; compact icon-only Delete and Save buttons). `NoteBody` renders the summary first, then each per-subtopic section
  with an optional eyebrow `subtopic` label above the heading. New sections
  render `blocks` in model-chosen order through `noteBlocks` dispatch
  (paragraph/code/output/callout/table/example/visual/self_check; `visual`
  prefers validated structured diagram data rendered by `StructuredDiagram.tsx`
  from `structuredDiagramModel.ts`/`structuredDiagramLayout.ts`/
  `structuredDiagramTrace.ts` — connected inline SVG flow and sequence
  diagrams, improved step-trace timeline, interactive ring keeping original
  labels with direction/owner/unavailable/before-after/overlap behavior, shared
  semantic `--diagram-*` tokens/tones, mobile horizontal scroll, role/aria-label
  text equivalent, caption decoding — and falls
  back to the scriptless sandboxed `HtmlVisual` iframe with auto height/theme
  variables; malformed structured data falls back to legacy HTML or caption/
  `Visual unavailable.`), then any legacy section `diagram`. Sections with a
  persisted `id` expose a stable `#note-section-<id>` anchor alongside the
  legacy `#note-section-{i}` TOC/scroll-spy anchor, and section permalinks use
  the stable anchor; SessionPage/ResultsPage `Open notes` links append that
  section hash when the question/snapshot has a `section_id`. Legacy sections with no blocks
  keep the old order (body Markdown → HTML visual → legacy Mermaid → inline
  example cards); legacy note-level examples (`#note-examples`) and diagram
  remain fallbacks when present. `NoteBody`/`NoteProse`
  render GFM, KaTeX, curated highlight.js, heading permalink anchors,
  wide-measure support, fenced code copy, blocks > 12 lines collapsed via Show more/less,
  GitHub callouts, scrollable GFM tables with Expand portal modal, sanitized
  links, `MermaidDiagram` strict-mode lazy render with zoom/pan lightbox, native
  fullscreen reset, Download/Copy SVG, Copy Source, live theme re-render
  (lightbox toolbar titles describe actions only and omit the gesture/key hint
  row; zoom/close keys still work).
  In-note search (`noteSearchLogic.ts`) searches subtopic labels, ordered block
  text/table cells/self-checks/captions, and inline section examples, targeting
  the containing `#note-section-{i}` (legacy examples keep `#note-examples`);
  topic filtering includes block text; word/read-time counts include block text
  (never raw visual HTML markup), subtopic labels, examples, and diagram
  captions. `useCourseReader` posts `api.markTopicViewed` every time a topic is shown on
  Learn (including returning to Learn or revisiting the same topic after
  leaving; ref guards only duplicate poll-tick posts and resets when Learn is
  hidden; success reloads detail) and records the last-visited course/topic
  only while Learn is actually showing (never from Practice/Materials or Quick
  Setup), loads SQLite bookmarks + migrates legacy
  localStorage once, optimistic bookmark rollback, bookmark-only/full-text topic
  search, scroll-spy, keyboard F/[/]/K/J ignoring inputs and open
  dialogs/menus/overlays, `Quiz this topic` session, sources jump; focus mode
  resets when leaving Learn; `AskDrawer` (desktop right slide-over;
  `useMediaQuery` switches to a bottom sheet `max-h-[85dvh] rounded-t-2xl`
  with vertical motion below `sm`; studio citations clickable, hosted
  read-only) and `SourcePlayer` (side/bottom dock persisted `cg-source-dock`,
  video/audio seek,
  YouTube no-cookie embed, PDF page iframe, article/text links, Esc close) remain.
  **Materials**: top action bar `Materials` with `+ Add material` and `Generate`;
  `CourseStatusStrip` renders only source-processing readiness/recovery (ready
  counts, processing/failed counts, Auto-build switch, Build now; recovery cards
  for ASR/scanned PDF/rate-limit/generic failed sources with Retry failed; enable
  slide-text-and-retry) and no running-build strip (BuildDock/BuildCard own AI
  generation progress), compact duplicate-topic notice opening
  `TopicMergeDialog`, `MaterialCard` paginated 25/page **Sources** list with
  search/status filters, page clamp when rows shrink, page
  select-all + row checkboxes and Confirm-before-bulk-delete, source kind icon,
  focusable rows truncated with accessible title, quiet ready check icon,
  JobBadge for non-ready states, retried count,
  failed error
  text, Retry button only on failed rows, Open external/local file links, one
  controlled row overflow menu at a time (closes on outside press/Escape; Retry
  when failed, Delete), progress bar hidden once all ready,
  and collapsed Playlist sync panel. `useCourseMaterials` owns source filters/
  pagination input, upload/retry/delete/retry-dead/visual actions/Quick Setup
  staging. Contextual dialogs: `GenerateDialog` (`CourseDialogs.tsx`) with
  `VisualCard` (Extract slide text checkbox; video/YouTube courses additionally
  get Advanced timing/quality + Extract slide text now when enabled, while
  PDF-only courses show only a scanned-PDF ingestion note) and compact
  `BuildCard` (heading Generate course;
  searchable ModelCombobox listing model names, Thinking select, primary Generate,
  Cancel while running, Set up a model link when empty, Advanced options holding
  Save as default, Use default, and Regenerate which opens an `AnimatedModal`
  confirmation explaining overwrite/preserve: rewrites generated notes and
  unanswered questions for existing topics while keeping edited notes (count
  shown) and answered, edited, or flagged questions; Esc closes only the nested
  confirmation, and the confirmation closes if a run starts. The Generate dialog
  closes automatically as soon as a build starts; reopening it while a build
  runs shows only the minimal disabled Working/Cancelling button + Cancel
  (setup fields, VisualCard, notes summary, advanced options, and BuildStepper
  hidden so the global BuildDock owns detailed progress);
  `useCourseBuild` loads persisted `/api/settings` for saved model/thinking
  defaults and
  never triggers a gateway model refresh (the catalog refreshes only at app
  startup or via Settings' explicit Refresh button, plus backend reconciliation
  when Settings are saved with a key); after model failures it
  re-reads persisted settings. It handles stale model
  filtering/warning, model-missing `ModelFallbackModal`, build/regenerate/cancel/
  save-default/set-default, live progress, auto-build flag); `EditCourseDialog`
  (title/folder); Coverage modal (`CoveragePanel`); Build history modal
  (`BuildHistoryPanel`); Export and backup modal (`CourseBackupCard` grid: JSON
  backup, Markdown notes/quiz, printable HTML, DOCX, Anki TSV, Obsidian ZIP);
  `AddMaterialModal`; `CurationPanel` (topics edit/reorder/merge/delete, manual
  note editing, question edit/flag/report/delete, preview-then-accept single-topic
  regeneration requiring a non-blank rewrite instruction (the Regenerate tab
  shows only the heading, prompt field, and actions; preview stays disabled
  until the field has text), Current vs Proposed columns,
  Redo previous-version swap button/availability check, actionable config errors);
  `AskDrawer`; portal `SourcePlayer`. Legacy `CourseMetadataCard`/`GenerationCard`
  modules are no longer mounted by CoursePage.
- **Coverage** (`components/features/CoveragePanel.tsx`): loads the cheap
  `/coverage` summary only when its dialog opens; renders topic/subtopic/
  supported/unsupported counts, a Review unsupported topics filter, a Topic
  select and per-topic rows (source/question/uncited counts), and the selected
  topic's plain-language summary. The detailed subtopic-by-source matrix is
  fetched lazily via `GET /coverage/topic/{topic_id}` only while `Detailed
  matrix` is open, rendered with an 8-source window (Previous/Next sources,
  `Sources a-b of N`) inside a contained `overflow-x-auto` wrapper. Gap-fill and
  extension generators sit in a collapsed section with actionable Settings
  errors; the auto-filled generate focus follows the selected topic change
  (preserving a custom learner-typed focus) and resets on course change. No
  eager full matrix/DOM explosion for large courses.
- **Unified Practice** (`components/course/CoursePracticeTab.tsx`): Practice tab
  has a Quiz / Flashcards `SlidingPill` bound to `?area=flashcards` plus Refresh
  (clears the cached mistake notebook and reloads progress). Quiz area order:
  (1) active draft section ("Practice quiz · X of Y answered",
  scope/time, Resume ->) when an unsubmitted session has draft/answers; (2)
  two-column desktop builder form (`panel`): pool `All/Mistakes/Unseen/Weak
  topics` segmented with counts for selected topics (Weak topics auto-selects
  backend `weak` topics, disabled when none), count `10/20/30/50/All/Custom`
  (custom text input stays blank while editing, disables zero, clamps 1-100 on
  blur/submit), collapsed `Topics` `<details>` with summary selected/total,
  Weak topics, Select all, conditional Select shown when search has text, Clear,
  search input, scrollable checkbox list including an `Unassigned` pseudo-topic
  when unassigned questions exist, per-topic pool count and neutral `weak`
  marker; Options section with Shuffle questions / Shuffle answers (both default
  on), Instant feedback and Timed test `CheckboxRow`s with `InfoHint` tooltips
  (timed description shows countdown); zero-selection amber recovery actions
  (Switch to All questions when mode != all, Select all topics when some are
  unselected, or Open topics); full-width primary `Start quiz · N questions`
  using the effective min(selected pool, requested count) so the button always
  states actual count. Builder prefs persist in `cg-practice:<courseId>`
  (`{mode,size,topicIds,feedback,timed,shuffleQuestions,shuffleAnswers}`) and
  reset for a new course from that course's saved prefs/defaults; only `?weak=1`
  auto-selects weak topics on initial load (a reader `?topic=` never seeds the
  quiz builder). Starting creates the session with optional `timerSeconds`,
  `shuffleQuestions`, `shuffleAnswers`, sends explicit topic ids (including
  `__unassigned__`) unless every topic incl. Unassigned is selected, writes
  `cg-session-mode:<sessionId>` and, when timed, still writes the legacy
  `cg-session-timer:<sessionId>` fallback marker, then navigates to SessionPage.
  Flashcards area renders `FlashcardsPage` embedded with controlled topic scope
  (`initialTopicId`/`onTopicChange`) seeded only from a `?area=flashcards&topic=`
  deep link and preserved across Quiz/Flashcards toggles; no quiz-builder seed
  leaks from the reader.
  Below, a `Practice details` panel has collapsed sections: Unfinished attempts
  (separate list of unsubmitted sessions with Resume), Progress (`MetricProgress`
  coverage/accuracy/mastery, reading count/remaining reading minutes/last
  studied, Full quiz best/latest and Short practice average), Recent attempts
  (submitted sessions only, up to 8 rows with scope pill, score/time, Review),
  and Missed questions (loaded lazily on open/click/focus from `/mistakes`;
  shows `Missed N×` only when `wrong_count > 1`, prompt, answer, Review notes
  link).
- **SessionPage** (`pages/SessionPage.tsx`): loads session and `cg-session-mode:
  <sessionId>` feedback mode; redirects to results immediately when
  `submitted: true`; restores draft answers via `sanitizeAnswers`, backend
  `current_index` via `resolveInitialIndex`, and flags filtered to items; persists
  edits through serialized `DraftSaveQueue` (choices/flags/navigation immediate;
  short-answer typing 200 ms debounce; flush on unmount/Exit/pagehide/visibility
  hidden/submit; shows Saving / "Draft not saved" + Retry without dropping local
  answers; `beforeunload` warns while answers exist). Exam mode allows edits and
  opens a Review & submit summary modal (Answered/Unanswered/Flagged + unanswered
  warning); Instant feedback reveals correctness locally after choosing via
  `answersMatch` and locks that answer; Clear answer resets reveal/lock and saves;
  flag toggle persists; Report question lives in an overflow menu and records once
  (`cg-reported:<questionId>`); the question-actions menu is controlled (`open`
  state) and closes on Escape (restoring focus to its summary) or outside press.
  Collapsible `QuestionNavigator` renders numbered
  buttons for any length with answered/current/flagged states, compact legend,
  sticky desktop panel / collapsed-by-default mobile toggle, Next unanswered and
  Review & Submit. Progressive header/status: one position indicator
  (`N of M`), a separate answered count (`X of Y answered`) and answered
  progress bar, Exit behavior, timer only when present; no duplicate bottom-nav
  position. The bottom navigation bar has no inline shortcut hint strip
  (arrows/digits/Enter remain active). Keyboard shortcuts ignore typing
  targets, modifier/alt chords and any open overlay (`hasOpenOverlay()`), and
  focused interactive controls (including summary) keep native Enter activation
  instead of reader/session shortcuts. Timer derives remaining seconds from the
  server `timer_expires_at` absolute deadline recomputed against the clock every
  500 ms (legacy stored seconds only become an absolute deadline fallback for old
  sessions); at 0 it auto-submits once, never clears the deadline beforehand,
  locks answer inputs/choices/clear/keyboard selection, and if a draft save
  returns `locked: true` sets a server-locked state; if submission fails keeps a
  visible "Time is up. Submit your answers to finish." alert with a Submit now
  button until success. Submit calls
  `api.submitResults(sessionId, answers)` only, caches the response
  (`results` + `newly_mastered_topic_ids`) in sessionStorage
  `results:<sessionId>`, navigates to results; exits to Practice; reduced-motion
  aware.
- **ResultsPage** (`pages/ResultsPage.tsx` + `components/results/MasteryCelebration.tsx`,
  `resultsLogic.ts`, `ShortAnswerDiff.tsx`): reads session results cache (old
  array or new `{results,newly_mastered_topic_ids}` shape) or refetches
  `GET /api/sessions/{id}/results` when uncached (and backfills
  `newly_mastered_topic_ids` via GET when a newer-looking cache object lacks that
  field); header shows `X / N correct` + animated `CountUp` percent and
  summary counts, and a restrained inline `MasteryCelebration` badge list for backend
  `newly_mastered_topic_ids` only (sessionStorage `cg-celebrated:<sessionId>`
  once per session; robust to late backfilled ids; no confetti, no
  manual-completion/previously-mastered
  trigger). Three compact summary cards Correct/Incorrect/Skipped (skipped =
  blank/whitespace via `isAnswered`; `resultsLogic.ts` guards blank picks and
  builds per-topic performance); actions Retry incorrect & skipped (non-correct
  ids via `question_ids`), Review answers/Show questions to review toggle (hidden
  when every question is correct), Practice
  again, Course notes. `Questions to review` lists incorrect/skipped first by
  default (all answers when full review toggled) in the API-provided session
  question order, keeping each question's API `options` order (which replays
  the session's shuffled quiz order) in the expanded view; each as a native
  `<details>` with number, prompt, status, expanded on demand showing topic
  title, options/ShortAnswerDiff (diff only for wrong non-skipped short answers),
  correct-answer line for non-correct, static
  explanation, request-style buttons (Explain simply, Give an example, Why was I
  wrong?/Step by step - `why_wrong` omitted for correct answers - results cached
  per question/style), Open notes deep link,
  ReportQuestionButton; collapsed Performance by topic bars; no MasteryRing
  summary or review-topic slide-over.
- **FlashcardsPage** (`pages/FlashcardsPage.tsx`): renders embedded in Practice
  (`embedded` hides every Back to course link/action, including loading/error/
  empty/deck-complete states) and remains self-paced: loads deck +
  course detail; always opens on all cards; filters All cards / Needs review
  (last_rating 0/1) / Unseen (never rated, repetitions fallback); `?topic=<id>`
  seeds standalone topic scope, while embedded mode uses controlled
  `initialTopicId`/`onTopicChange` so the chosen topic survives Quiz/Flashcards
  toggles; header/filter counts are computed from the
  topic-scoped deck, never the whole deck; topic selector (when >1 topic),
  client Shuffle toggle, small progress bar; Framer Motion spring 3D flip
  (`stiffness 260/damping 24`, instant under reduced motion) and directional
  transitions; reveal via click/Space/Enter then self-assess Again/Hard/Good/Easy
  (keys 1-4) posting `api.rateFlashcard` and updating local card state; errors
  keep revealed card for retry; keyboard shortcuts guard overlays/typing;
  visible shortcut badges, footer hints, and keycaps are omitted from cards and
  rating buttons; quiet empty-filter recovery and completion view
  (`Deck complete`, tally, Review missed, Shuffle all, Reset filters); no
  due/today copy (legacy `due` ignored).
- **SettingsPage** (`pages/SettingsPage.tsx`): single screen (no tab bar,
  title `text-2xl sm:text-3xl`) that
  renders from local GET `/api/settings` and never calls
  `/api/settings/models/refresh` on open; only the explicit Refresh button
  sends that POST, awaits it, updates catalog/status, and announces the result
  while preserving pending unsaved model/thinking/API-key edits and the saved
  baseline. Sections: Appearance (Theme System/Light/Dark/Dark Glass
  applying/persisting `cg-theme-mode` + legacy `cg-theme`; Dark Glass sets
  `html[data-theme="dark"]` + `html[data-glass="true"]` to enable the reusable
  glass styling on every `.panel`/glass/reader-paper surface, while other modes
  set `data-glass="false"` and keep original solid surfaces; Storage runtime
  path rows use `min-w-0`/`flex-1`/`break-all` so long Windows paths wrap inside
  the panel instead of overflowing horizontally; reading size/typeface/width
  applying
  immediately with reset `cg-reader-prefs`; no in-app reduce-motion control or
  stored key exists, and animations follow OS `prefers-reduced-motion`);
  Appearance reading-preference guidance lives in one section-level `InfoHint`
  (`About Appearance`, no theme explanation) instead of inline row hints;
  AI configuration (one form with no duplicate saved-model summary: key
  Configured/Not set row with Change/Done toggle and password input, Model
  `ModelCombobox` from catalog with raw-id fallback and Refresh button,
  Thinking select side-by-side with Model in a responsive grid
  `sm:grid-cols-[minmax(0,1fr)_11rem]` with aligned `h-7` label rows, Save
  disabled until dirty; one section-level `InfoHint` (`About AI
  configuration`) carries the env-key note only when `env_key` plus the
  Thinking reasoning note; no per-row info icons, no save/cache helper copy,
  no inline hints; `ModelCombobox` shows the empty placeholder only when no
  model is selected, highlights the selected model row, and offers a
  `Clear selection` row when a value is set; "No model selected" behavior and
  no auto-substitution);
  Speech recognition (ASR provider/dir/installed/downloading/error, byte
  progress/percent/ETA, ProgressBar, Download button, Manage/Hide disclosure,
  polling while downloading); Storage (real resolved paths with Copy/Open
  folder, size breakdown, per-course usage, Export backup link, Manage storage
  dialog with per-course Open folder and confirmed Clear logs/Clear artifacts
  cleanup, accurate local-storage vs external-processing wording); System
  (embedded Dependencies `SetupCard`: missing tools/install commands shown
  prominently and expanded, healthy list collapsed behind a single `All
  installed` details; Diagnostics details with AI config/environment/runtime
  paths). Usage UI is intentionally absent (backend token tracking remains for
  diagnostics/build history). No global footer.
- **BuildDock / build progress UI** (`components/BuildDock.tsx`,
  `BuildStepper.tsx`, `course/buildProgressFormat.ts`, `course/useCourseData.ts`,
  `hooks/useEventStream.ts`): `BuildDock` subscribes to shared `build.*` SSE
  frames to upsert snapshots (per-course sequence numbers prevent stale
  responses/frames rolling progress back; `parseSnapshot` validates required
  fields and preserves optional `current_stage`/`elapsed_seconds`/`eta_seconds`/
  `indeterminate`/`work_done`/`work_total`/`failed_items`/`skipped_items`
  fields), fetches `/api/builds/active` on mount and
  polls every 3 s only while SSE status is not connected (paused when hidden,
  refreshed on visibility), schedules terminal refreshes, and renders running
  cards with BuildStepper (stage label, indeterminate "Working…" spinner or
  percent bar, locally-ticked elapsed from `started_at` and current-stage ETA in
  short wording only when present, step states/counters, separate failed/skipped
  item counts when positive), model, View details link to
  `/courses/:id?tab=materials`, and Cancel (publishes cancelling snapshot
  promptly); finished cards show complete/cancelled/failed with animated
  completion tick, Generate/Settings links, failed/skipped counts, and dismiss
  controls; running cards collapse to a floating pill ("Cancelling…", "Working…"
  when indeterminate, or "Building N%") and expand back. `BuildStepper` ticks a
  local 1 s clock from `started_at` while running, formats mm:ss, shows
  `Elapsed`/`Current stage · <short> remaining` only while running (ETA hidden
  when null; dock header shows the same current-stage wording), marks the last
  active step failed with `!`, and renders failed/skipped counts only when >0
  via `formatBuildItemCounts`. `formatShortEstimate` uses "Less than 10
  seconds", whole seconds under a minute, `Xm Ys`, and rounded `~N minutes` for
  >=3 minutes/exact minutes. `BuildDock`/`BuildCard`/`CourseStatusStrip` share
  these formatting helpers. CourseStatusStrip renders no running-build strip,
  and Dashboard does not render ActiveBuildsStrip (legacy, unmounted).
  `useEventStream` keeps ONE `EventSource("/api/events")` per browser tab across
  BuildDock, CoursePage, and Dashboard, attaches known + caller events, filters
  course-scoped frames client-side (`build.*`, `playlist.batch`; `job.updated`
  global), reports shared `connected` only after the server `connected` frame,
  reconnects with bounded exponential backoff, ignores malformed frames, guards
  handler errors, and ref-counts subscribers. Dashboard uses the same build
  events only for course processing/failed signals and polls `/api/builds/active`
  only while disconnected. `courseTabs.ts`, `buildProgressFormat.ts`,
  `readingPosition.ts`,
  `quizLogic.ts`, `resultsLogic.ts`, `draft.ts`, `librarySignals.ts` stay pure
  testable helpers.
- **CommandPalette** (`CommandPalette.tsx`): exports
  `OPEN_COMMAND_EVENT = "cg:open-command"`; toggles on Cmd/Ctrl+K or that window
  event with capture listeners, focus/body-scroll lock, focus trap, Escape/backdrop
  close; mobile safe-area/top padding, `max-h-[calc(100dvh-1.5rem)]` panel,
  32px clear button + mobile-only `Close command palette` button; overlay
  animated via `AnimatePresence`/motion; quick actions New course
  (navigates `/` + dispatches `cg:new-course`), Toggle dark theme, Open Settings,
  Jump to Practice; debounced (200 ms) `api.search` grouped Courses, Topics &
  Notes, Questions, Transcripts with stale-response guards; renders only literal
  `<mark>` snippets as highlights (escaped text otherwise); arrow/Enter navigation
  + click; hit routing to course reader `?topic=` or course root; error panel
  with retry; ARIA combobox/listbox; no inline Esc keycap or footer shortcut
  strip (keyboard behavior unchanged).
- **SelectPage** (`SelectPage.tsx`): playlist items with lazy 16:9 thumbnails +
  placeholder on error, title search, Hide Shorts (<120 s)/Long lessons (>900 s)
  filters, range-select input parsing `1,3,5-8`-style spec (mirrors backend
  parser), sessionStorage `cg-select:<courseId>` storing items/url/selectedIds,
  accepts route state `{items,url}` or `?url=` handoff from CreateCourseModal
  (prefers route-state items, else cached snapshot only when it belongs to the
  requested URL), already-in-course detection by video ids (disabled badges,
  existing count, selection cleanup), header/summary total playlist and selected
  durations, select all/clear sticky bar, submits `api.selectYouTube` then
  navigates to course; server batching default.
- **Known implementation notes**: `theme.test.ts` validates token contrast;
  `src/test/setup.ts` clears storage, polyfills browser APIs, and promotes
  unexpected React rendering warnings (`validateDOMNesting`, etc.) to test
  failures. The reader still exposes legacy structural note fields (`gaps`,
  `source_ref`) internally for coverage/flashcards; they are not shown inline.
  Legacy standalone routes are redirects into the three-tab workspace and
  Practice area.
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
  for compatibility, but Dashboard/Practice/Flashcards do not call or surface
  them. Course library metadata, manual reading completions, first/last views,
  personal notes, highlights, sticky notes (legacy highlight notes convert on
  import), custom flashcards, flashcard ratings, edit/flag
  marks, saved playlists, and library settings travel in the `/2` JSON backup
  `learner` section; `question_reports`, Ask chats, `build_runs`, and uploaded
  files stay local/omitted. Sessions in `/2` also carry frozen scope
  classification/bank size, `timer_expires_at`, persisted
  `newly_mastered_topic_ids`, immutable question snapshots, exact
  `created_at`/`submitted_at`/`last_interacted_at`, and remapped legacy retry
  `question_ids`/`__unassigned__` alongside `results`/`current_index`/`flags`.
  CurationPanel warns that deleting a question preserves submitted history and
  active drafts from immutable snapshots and surfaces `affected_sessions` as an
  info toast.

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
    learning_objectives: tuple[str, ...] = ()
    prerequisites: tuple[str, ...] = ()   # prerequisite topic titles or concept names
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
    category: str = ""               # recall/understanding/application/prediction/...
    objective: str = ""              # learning objective checked
    section: str = ""                # lesson section/subtopic checked
    accepted_answers: tuple[str, ...] = ()  # objective short-answer alternatives
    grading: str = "exact"           # exact | rubric (descriptive, never string-matched)
    rubric: tuple[str, ...] = ()     # model-answer key points for rubric grading
    option_feedback: dict[str, str] = field(default_factory=dict)  # by option text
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
class NoteBlock:
    type: str                              # paragraph/code/output/callout/table/example/visual/self_check
    text: str = ""
    title: str = ""
    variant: str = ""                      # callout/example variant
    language: str = ""                     # code language
    code: str = ""
    headers: tuple[str, ...] = ()          # table headers
    rows: tuple[tuple[str, ...], ...] = () # table rows
    visual_html: str = ""                  # validated HTML/CSS visual fragment
    visual_caption: str = ""
    diagram: dict[str, object] | None = None  # validated structured diagram (flow/sequence/step_trace/ring)
    question: str = ""                     # self_check question
    answer: str = ""                       # self_check answer
    id: str = ""                           # stable per-section block id (b1..bn; empty legacy)

@dataclass(frozen=True)
class NoteSection:
    heading: str
    body: str                              # legacy/derived fallback prose
    subtopic: str = ""
    examples: tuple[NoteExample, ...] = ()  # legacy/derived
    diagram: dict[str, str] | None = None   # legacy Mermaid fallback
    visual_html: str = ""                  # legacy visual fallback
    visual_caption: str = ""
    blocks: tuple[NoteBlock, ...] = ()     # ordered teaching blocks (new notes)
    id: str = ""                           # stable section id (sec_...; empty legacy)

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
    sections: tuple[NoteSection, ...] = ()      # new notes: per-subtopic sections w/ visual_html + inline examples
    examples: tuple[NoteExample, ...] = ()      # legacy fallback when sections have no inline examples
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
`001`–`036` (comments summarize evolution):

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
  position  INTEGER NOT NULL,
  learning_objectives_json TEXT NOT NULL DEFAULT '[]', -- 031: 1-3 observable objectives
  prerequisites_json       TEXT NOT NULL DEFAULT '[]'  -- 031: prerequisite titles/concepts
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
  sections_json   TEXT,                -- [{heading, body, id?, blocks?:[{..., id?}], subtopic?, ...}] (011; blocks+ids in 2026-12-29/30)
  examples_json   TEXT,                -- [{title, body}] (011 legacy fallback)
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
  edited_at        TEXT,                        -- 019: manual edit marker
  category         TEXT NOT NULL DEFAULT '',    -- 031: recall/understanding/application/...
  objective        TEXT NOT NULL DEFAULT '',    -- 031: learning objective checked
  section          TEXT NOT NULL DEFAULT '',    -- 031: lesson section/subtopic checked
  accepted_answers_json TEXT,                   -- 031: JSON alternatives for objective short answers
  grading          TEXT NOT NULL DEFAULT 'exact', -- 031: exact | rubric (descriptive, never string-matched)
  rubric_json      TEXT,                        -- 031: JSON model-answer rubric points
  option_feedback_json TEXT,                    -- 031: JSON {option text: feedback}
  lesson_hash      TEXT NOT NULL DEFAULT ''     -- 031: finished-note hash questions were generated from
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
  scope_kind         TEXT,                       -- 026: frozen session scope classification
  scope_label        TEXT,                       -- 026: frozen human scope label
  question_bank_size INTEGER,                    -- 026: bank size at creation
  timer_expires_at   TEXT,                       -- 026: server absolute timer deadline
  newly_mastered_topic_ids_json TEXT,            -- 027: first-submit mastery transitions for GET results (NULL legacy = [])
  question_snapshots_json TEXT,                  -- 028: immutable question payloads captured at creation (NULL legacy -> live bank)
  last_interacted_at TEXT,                       -- 028: last draft/submit interaction stamp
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
  review_json     TEXT,                   -- 035: compact content-review report (NULL legacy/off)
  started_at      TEXT NOT NULL,
  finished_at     TEXT
);
CREATE INDEX idx_build_runs_course ON build_runs(course_id, started_at DESC);

CREATE TABLE review_drafts (           -- 036: unpublished blocked/failed review drafts
  topic_id       TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  note_json      TEXT NOT NULL,
  questions_json TEXT NOT NULL DEFAULT '[]',
  review_json    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_review_drafts_course ON review_drafts(course_id);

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

CREATE TABLE topic_merge_snapshots (   -- 029: pre-merge snapshot for atomic undo
  id              TEXT PRIMARY KEY,
  course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  source_topic_id TEXT NOT NULL,
  target_topic_id TEXT NOT NULL,
  snapshot_json   TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_topic_merge_snapshots_course
  ON topic_merge_snapshots(course_id, created_at);

CREATE TABLE topic_previous_versions ( -- 030: single last version per topic for Redo swap
  topic_id      TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  snapshot_json TEXT NOT NULL,
  saved_at      TEXT NOT NULL
);

CREATE TABLE study_activity (          -- 016: retained legacy daily review counters (not written on normal quiz submit)
  day     TEXT PRIMARY KEY,            -- UTC date ISO YYYY-MM-DD
  reviews INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE highlights (              -- 017: quote highlights (034 drops legacy note_text)
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id      TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  section_index INTEGER NOT NULL DEFAULT 0,
  quote         TEXT NOT NULL,
  color         TEXT NOT NULL DEFAULT 'yellow',
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_highlights_course ON highlights(course_id, topic_id);

CREATE TABLE sticky_notes (            -- 034: private notes anchored to quoted passages
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id      TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  section_index INTEGER NOT NULL DEFAULT 0,
  quote         TEXT NOT NULL,
  note_text     TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_sticky_notes_course ON sticky_notes(course_id, topic_id);
-- Hosted adds user_id (default 'local') + idx_sticky_notes_user(user_id, course_id, topic_id).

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

-- 022/026: topic open timestamps (reading recency only; never quiz mastery or course start).
CREATE TABLE topic_views (
  topic_id       TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  viewed_at      TEXT NOT NULL,          -- 022: first viewed_at (preserved on reopen)
  last_viewed_at TEXT                    -- 026: latest opened timestamp (backfilled)
);

-- 023: manually read topics (reading completion only; no mastery/accuracy change).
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
-- 025 topic_pending_work (generation left to do after merges/failed builds).
-- 026 topic_views.last_viewed_at + quiz_sessions scope_kind/scope_label/
-- question_bank_size/timer_expires_at.
-- 027 quiz_sessions.newly_mastered_topic_ids_json (first-submit transitions
-- replayed by GET results; legacy rows NULL read as []).
-- 028 quiz_sessions.question_snapshots_json (immutable creation snapshots;
-- legacy rows NULL fall back to live bank) + last_interacted_at.
-- 029 topic_merge_snapshots (id, course_id FK cascade, source_topic_id,
-- target_topic_id, snapshot_json, created_at; index on course_id, created_at)
-- for atomic merge undo.
-- 031_learning_blocks_assessment.sql adds topic objectives/prerequisites and
-- question assessment columns; 032_stable_lesson_refs.sql adds stable lesson
-- section/objective reference columns; 033_drop_course_archive.sql drops
-- courses.archived_at (archive feature removed); 034_sticky_notes.sql creates
-- sticky_notes, migrates legacy highlights.note_text into sn_<id> rows, and
-- drops highlights.note_text.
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
  creates a dedicated `CourseBuilder` + LLM adapter; notes run and validate
  before the quiz stage starts (topic batches still run concurrently within
  each stage via bounded `run_ordered_parallel`). `BuildManager.retry_review_topic`
  also takes `_execution_lock`, resolves stored/request review+model config,
  wraps a distinct reviewer adapter in `RoutedReviewLLM`, and synchronously
  delegates to `CourseBuilder.retry_review_topic` for a saved draft (see §7.17).
  Each run creates a
  `build_runs` row and updates it on progress/finish with steps, usage
  (`usage_by_task` on the per-run adapter), and resulting topic/note/question
  counts; build events publish to the broker. Snapshot entries track
  `started_ts`/`finished_ts`, `current_stage`, per-stage
  `{done,total,samples,message,updated_ts}` work units, `progress_floor`,
  `failed_items`/`skipped_items` (unique keys from `_BuildProgressReporter.report_counts`),
  and derive `work_done`/`work_total`, monotonic `percent` (ratio only when
  every planned stage total is known, capped at 99 until complete, 100 only
  complete), `indeterminate` while running with any stage total unknown,
  `elapsed_seconds`, and current-stage `eta_seconds` from sampled throughput
  (>=2 samples, positive elapsed/done delta; samples reset when a stage resumes
  after another stage; null otherwise). Failed/cancelled snapshots mark active
  sibling stages failed/cancelled (never running) and keep their last floor.
  Cancelling publishes a snapshot (`cancel_requested`, "Cancelling build...")
  over SSE immediately; terminal failures carry their error/message. Finished
  snapshots stay available to `/api/builds/active` for 25 s (pruned after 600 s).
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
  exposes `page_count` + `toc` without storing. Both the optional page-range
  fields and the inspect endpoint are API-only for legacy callers; the SPA
  always uploads whole books and has no page-range inputs or TOC picker.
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
  the Materials Generate dialog's **Extract slide text** checkbox/VisualCard).
  Timeline per course as §5. For courses with at least one video/YouTube source,
  the dialog exposes timing (`during`/`after`) and quality height
  `240/360/480/720/1080` under Advanced, plus **Extract slide text now**
  (`POST .../visual` queues OCR jobs); PDF-only courses hide those video-only
  controls and show that scanned PDF pages are read during ingestion. The
  shared `TesseractOcr` and `ml_lock` instance are also used by `PdfProcessor`
  for scanned-page OCR; the same per-course switch gates both.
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
  stop/course words/numbers → `""`) and optional cached web reference. Books are
  first grouped into ~50-page / ~80k-char chunks (`_MAX_BOOK_PAGES_PER_CHUNK=50`,
  `_MAX_BOOK_CHUNK_CHARS=80_000`, `_chunk_document_segments`) and multi-chunk
  books are extracted as isolated per-chunk calls so each block returns up to
  1-3 topics; normal media below `_MAX_CONTENT_CHARS=300_000` keeps the existing
  batch path. Batches over `_MAX_BATCH_CHARS=600_000` split into consecutive
  combined chunks that each fit; oversized single lessons go through the
  per-lesson fallback where `_split_content` splits newline-separated or
  newline-free paragraphs (word/char slicing) under `_MAX_CONTENT_CHARS=300_000`.
  Combined chunks, oversized lessons, and isolated chunks run in parallel via
  `run_ordered_parallel` (bounded by `_PARALLEL_EXTRACT=50`), with indexed
  results committed in original chunk order so out-of-order completions never
  reorder topics/fallbacks/progress. Failed combined chunk falls back to
  per-lesson calls; a failed lesson call logs
  and contributes no topics; empty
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
- **Grounding:** `_ground_ref(source_id, claim, *, page_start=None,
  page_end=None)` picks the segment with maximum positive word overlap
  (alphanumeric tokens). Document chunks pass the chunk's page bounds (carried
  on `ExtractedSubtopic.page_start`/`page_end` from `_source_text_chunks` /
  `_chunk_document_entries`), and only segments inside that page range are
  considered so wording repeated in an earlier chapter cannot move a later
  topic forward. Zero-overlap claims inside a known chunk cite the chunk's first
  page (never page 1 by default); media claims and claims without bounds with
  zero overlap return `None` rather than fabricating a citation. Returns
  `SourceCitation` with media `ts` (`m:ss` or `h:mm:ss`, earliest matching
  segment start) or a document `page` for `PDF`/`TEXT_FILE`/`WEB_ARTICLE`
  sources (including `TEXT` segment locators) and 200-char excerpt; `None` when
  the source has no segments. Model-invented locators are never requested.
- Extracted topics are ephemeral `ExtractedTopic(key, title, summary,
  source_id, subtopics: tuple[ExtractedSubtopic(text, source_id, page_start,
  page_end)], excerpt)` in `courses/merger.py`; never persisted directly.
  `_direct_subtopics` forwards claim page bounds to the resolver;
  `_grounded_subtopics` (duplicate-title groups and merged/regenerated topics)
  matches each rewritten claim against extracted/existing claim hints
  (`_page_bounds_for_claim`, widest hint range as fallback) so merge grounding
  stays in the originating chunk range. Two-argument resolvers remain supported
  when a claim has no page bounds.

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
- First batch/empty course path: `_create_direct` groups extracted topics by
  exact normalized title (`_group_extracted_by_title`, casefold + whitespace).
  Singleton groups store extracted topics and grounded subtopics directly
  (zero embeddings/judges/merge calls). Same-title groups are regenerated
  together before the transaction via `_merge_duplicate_extracted_groups`
  (batched 10 per `merge_batch_messages` → `MergeBatchSchema`, per-topic
  fallback `merge_messages` → `TopicMergeSchema`; evidence lines are all old +
  new subtopic claims / summary fallback) then `_validated_subtopics` unions
  exact-name subtopic coverage/refs and `_grounded_subtopics` regrounds refs;
  `_direct_group_subtopics` is the deterministic union fallback when no
  subtopics come back. A failure before apply leaves the course empty.
- Schema aliases: `TopicMergeSchema` title/title/label/name/topic, summary/
  summary/description/overview, subtopics/subtopics/points/claims/sub_topics,
  learning_objectives/objectives/goals, prerequisites/prereqs/requires;
  `SubtopicSchema` text/text/name/title/point/claim/subtopic, covered_by/
  covered_by/src/sources/source_ids/covered (single string coerced to list),
  refs/refs/references/citations; `MergedTopicItemSchema` key/key/topic_id/topic/
  id; `MergeBatchSchema.topics` topics/items/results.
- Curriculum metadata: extraction maps trimmed/deduped `learning_objectives`
  and `prerequisites` from `ContentTopicSchema` onto `ExtractedTopic`; merge
  unions existing/extracted/model objectives and prerequisites (case/whitespace
  insensitive, order-preserving, never dropping existing values) into
  `topics.learning_objectives_json`/`prerequisites_json` via
  `TopicRepository.create_topic`/`update_topic`.
- Gap computation lives in `notes/generator.py` (`compute_gaps(topic)`):
  `{source_id: [subtopic.text for subtopic if source_id not in covered_by]}`
  for every `topic.source_ids`.
- Outline ordering (`courses/outline.py`): `_deterministic_order` first ranks
  topics by earliest subtopic ref (source insertion order, timestamp/page,
  creation position; unreferenced topics after referenced ones of their source
  via coverage order then creation position), then applies pure
  `prerequisite_order(course_topics, base_order)`: prerequisite names resolve
  to topic ids by normalized title (case/whitespace/punctuation-insensitive;
  unknown/self edges ignored), Kahn's algorithm emits ready topics in base
  provenance order (so no-prerequisite courses are unchanged), and a cycle is
  broken by emitting the remaining topic with the smallest base rank (logged)
  so the result is always a full permutation. `outline_mode="llm"`
  (`llm.complete(task="outline", messages=outline_messages, schema=OutlineSchema)`)
  passes prerequisite triples and accepts the proposal only when it is an exact
  permutation and respects every resolvable prerequisite edge; otherwise the
  deterministic topological order is used. Persisted via
  `topics.set_positions`; manual reorder remains an explicit learner override.

### 7.8 Notes (`notes/generator.py`, `notes/diagrams.py`)

- `generate_note(topic, llm, excerpts, existing_note, instruction="", *, strategy="general")`
  computes `gaps = compute_gaps(topic)`, builds evidence as `SOURCE CONTENT:`
  (full source text without source ids/coverage lines), a numbered `MAJOR SUBTOPICS`
  checklist (exact text echoed in each section's `subtopic`; empty subtopics omit
  the block), optional `LEARNING OBJECTIVES:` and `PREREQUISITES:` lists, calls
  prompt builder `notes_messages(topic.title, evidence, existing_note=...,
  instruction=..., strategy=strategy, validation_errors=...)` -> `NotesSchema`,
  normalizes to a `Note` with `timestamps=()`, gaps internal,
  `prompt_version=PROMPT_VERSION`, then runs
  `notes/validation.py::validate_generated_note(topic, note)` on the final
  normalized note. Validation failures log the specific errors and retry only
  that topic up to `_MAX_NOTE_ATTEMPTS=3` total calls (initial + two repair
  attempts); retries append `PREVIOUS ATTEMPT REJECTED VALIDATION:` with the
  exact errors to the notes user prompt. Exhaustion raises `ValidationError`
  naming the topic and remaining errors. A non-blank instruction adds a REWRITE
  INSTRUCTION block and treats existing note as reference (not extend). Existing
  note context is rendered from ordered blocks when present
  (paragraph/code/output/callout/table/example/visual caption/self-check)
  otherwise legacy subtopic/heading/body/examples/diagram fields.
- Subject strategy (`domain/teaching.py`): `detect_subject_strategy(course_title,
  topic_title)` classifies a course/topic into `programming`, `algorithms`,
  `system_design`, `mathematics`, `history`, `science`, or `general`;
  `strategy_guidance` returns advisory block-sequence guidance injected into the
  notes user message (`TEACHING STRATEGY: <label> - <guidance>`). The builder
  picks the strategy per topic from the course title.
- `_topic_excerpts` in build delegates per source to
  `LessonExtractor.source_context_text`: books/text (`PDF_TEXT`/`TEXT`) receive
  the full ~50-page/~80k-character extraction chunk(s) overlapping the topic's
  referenced pages (all chunks when no page refs); media receive the complete
  transcript/OCR text (all subtitles). There is no 6000-character truncation.
  Each topic's full context goes in its own note and quiz request; there are no
  multi-topic note/quiz batches.
- Build-time skip: `CourseBuilder._generate_notes` fetches
  `NotesRepository.manual_topic_ids(course_id)` (topics in the course whose note
  has `edited_at` set) and filters those topics out before computing excerpts or
  invoking per-topic LLM calls, logging the skipped count at INFO, so manual
  edits cost zero note-generation tokens (matching the
  `NotesRepository.upsert` guard).
- `NotesSchema` (`llm/schemas.py`): field order `topic` (legacy, default ""),
  `sections` required min_length 1, `examples` optional legacy default [] (aliases
  examples/worked_examples/code_examples/example; title aliases title/heading/name;
  body aliases body/content/text/code/example; bare string coerced to title
  "Example"), `key_points` default [], legacy `diagram` optional `DiagramSchema`,
  legacy `gaps`/`timestamps` accepted/discarded, `summary` last. `NoteSectionSchema`
  has `subtopic` (aliases subtopic/subtopic_text/major_subtopic, default ""),
  `heading` (heading/title/name), optional legacy `body` (body/content/text/
  explanation, default ""), `blocks: list[NoteBlockSchema]` (aliases blocks/
  content_blocks/flow; single dict or string coerced), legacy `visual_html`/
  `visual_caption`/`examples`/`diagram` defaults. `sections` entries must be
  objects: bare string sections are rejected by Pydantic (the old `Overview`
  compatibility coercion was removed so new prompts cannot smuggle them in).
  `NoteBlockSchema` carries
  `type` (aliases type/kind/block_type, default paragraph), `text` (aliases text/
  body/content/markdown/explanation; list coerced to lines), `title`, `variant`
  (aliases variant/callout_type/example_kind), `language`, `code` (aliases code/
  source/snippet), `headers` (aliases headers/columns), `rows` (dict/list rows
  coerced to string lists), `visual_html` (aliases visual_html/html/visual),
  `visual_caption` (aliases visual_caption/caption), `diagram` (validated
  `StructuredDiagramSchema`), `question` (aliases question/prompt/check),
  `answer`, and optional `id` (manual edits preserve stable block ids; generated
  notes assign server-side `b1..bn`).
  Prompt requires: one section for EVERY numbered `MAJOR SUBTOPICS` item in order
  (exact verbatim `subtopic`, no omission/merge/rename/invented extras); each
  section has a clear `heading` and a model-ordered `blocks` list using any of
  `paragraph`, `code`, `output`, `callout` (variants definition/observation/
  common_mistake/tip/note/analogy/counterexample), `table` (optional `title`),
  `example` (variants
  introductory/worked/progressive/counterexample/real_world/predict_result/
  incorrect_vs_corrected), optional `visual` (compact self-contained HTML/CSS +
  caption, same safety contract as below; use only where it genuinely helps, not
  on every section), and `self_check`. The prompt asks for teaching quality
  (terminology introduced before use, outputs explained, concrete examples, no
  generic "Example" titles, no Mermaid/legacy diagram), 3-5 complete takeaways,
  and `summary` written LAST; no citations/timestamps/source ids/gaps;
  existing-note updates return the complete updated note, merging into subtopic
  sections without duplicates.
- Generator block handling (`notes/generator.py::_build_block`): block types
  normalize through `domain.note_blocks.normalize_block_type`; empty/invalid
  blocks are dropped individually (table needs headers+rows, code/output need
  content, self_check needs a question); visual blocks run
  `_validate_visual` (one repair then drop-only); example/callout variants
  normalize to known sets. When blocks are present they are authoritative and
  the generator derives legacy convenience fields (`body` from paragraphs,
  `examples` from example blocks, first visual) for older consumers without
  duplicating rendering. Legacy sections with only body/visual/examples/diagram
  keep their previous path unchanged.
- Strict new-generation validation (`notes/validation.py::validate_generated_note`):
  runs only on final normalized new notes (never on stored legacy rows) before
  persistence or quiz scheduling. Requires a meaningful summary (non-empty,
  >=20 chars and >=3 words, not boilerplate, no known placeholder artifacts), at
  least one meaningful `key_point`, exactly one usable section per intended
  subtopic in planned order (case/whitespace-insensitive label matching; missing,
  duplicate, unexpected, or out-of-order subtopics fail), non-empty valid blocks
  and at least one non-visual teaching block (or legacy body/example) per
  section so visual-only sections fail when a visual is absent/dropped. Known
  sentinel patterns cover `PLACEHOLDER_SUMMARY_WILL_BE_REPLACED`,
  `*placeholder_never*`, `mentioned_placeholder`, `key_pointsshuffle`, and
  U+FFFD while preserving ordinary placeholder discussion in prose/code.
- Per-topic generation path: `CourseBuilder._generate_notes` prepares
  `(topic, excerpts, existing_note, strategy)` on the stage thread and submits
  one `generate_note` task per topic through `run_ordered_parallel(...,
  preserve_order=False, max_workers=_PARALLEL_NOTES=50)`. Workers catch expected
  `CourseGeneratorError` failures and return an outcome; `_commit_note` upserts
  valid notes and emits progress immediately (`Writing notes (n/total)`), or
  records `notes "<title>": <reason>` in `BuildReport.failures`, keeps the last
  good note/quiz, marks both stages pending (`add_pending_work`), and still
  advances progress so valid siblings complete. A topic whose notes failed is
  skipped by the quiz stage this run; stalled/failed requests affect only their
  own topic. Build only schedules topics touched, missing notes, or notes with
  older `prompt_version`, and with subtopics. No multi-topic notes batch API or
  schema exists.
- Visual validation (`notes/visuals.py`): `visual_html_error(html)` enforces the
  contract before persistence/import/API curation: non-empty, <=`MAX_VISUAL_HTML_CHARS`
  (12,000), no doctype, forbidden tags (`script`, `iframe`, `object`, `embed`,
  `link`, `meta`, `base`, `form`, inputs/buttons/selects, media/canvas,
  `html`/`head`/`body`/`foreignObject`), no inline `on*=` event attributes, no
  `@import`/`url(`/`expression(`/`behavior`/`-moz-binding`/`javascript:`/
  `vbscript:`/`data:`, no `http(s)://` URLs or protocol-relative resource attrs.
  Invalid visuals trigger one focused repair call `llm.complete(task="notes",
  messages=visual_repair_messages(label, html, error), schema=VisualSchema)`
  (`{visual_html, visual_caption}`); if still invalid/empty or `ValidationError`,
  only the visual/caption is dropped while validated prose/examples stay verbatim.
  Legacy Mermaid diagrams (`notes/diagrams.py`) keep their structural validation
  (known type, balanced brackets, <=15 nodes, <=60 lines) and one focused
  `DiagramSchema` repair then drop-only behavior; new prompts do not request them.
  `PROMPT_VERSION` is `2026-12-30.1` (ordered content blocks + optional
  theme-aware paired-token visuals + four structured diagram kinds
  (`flow`/`sequence`/`step_trace`/`ring`) with optional semantic `tone` +
  generic teaching-sequence/consistency guidance + strict validation readiness/
  repair feedback while keeping summary-last/per-subtopic structure). Prompt
  visual guidance lists `--diagram-surface/-surface-2/-ink/-ink-2/-muted/-line/
  -accent/-accent-ink`, emphasis/warning/failure/success surface+ink+line pairs
  and helper classes, requires `--diagram-accent-ink` only on accent/emphasis
  fills, forbids light-only literal surfaces with inherited ink, asks for >=12px
  labels, paired SVG text/fills/strokes/markers, non-color cues, preserved
  original node/participant/server/key labels, and the structured
  `flow`/`sequence`/`step_trace`/`ring` payload shapes when they fit. Sequence
  is recommended for request/response interactions; flow nodes/sequence messages
  accept semantic `tone` values (normal/active/success/failure/warning/
  alternative/inactive); custom `visual_html` remains the fallback for shapes
  outside those kinds. Subject-specific examples (hash-ring failure/key movement
  and token-bucket 4-token/15-second trace) moved out of the universal prompt
  into `domain/teaching.py` system-design guidance; visual repair prompt carries
  the token/contrast rules. Stable block ids are assigned by the generator
  (`_assign_block_ids` → `b1..bn` per section after invalid-block filtering);
  serialization includes `id` only when present and manual edits preserve
  supplied ids with deterministic `b{n}` fallback for missing/duplicate ids.
- Persistence: `NotesRepository.upsert(note, overwrite_manual=False)` stores
  summary, key_points_json, diagram_json, gaps_json, timestamps_json ("[]" for
  new notes), sections_json, examples_json, prompt_version, created_at (unique
  topic_id conflict update), and clears `edited_at` on generated writes. Each
  section dict stores `heading`/`body` and adds `id` when present plus `blocks`
  (ordered `block_to_dict` payloads including optional `id` and structured `diagram`)
  plus legacy `subtopic`/`examples`/`diagram`/
  `visual_html`/`visual_caption` only when present, so legacy rows stay
  byte-compatible while new notes persist ordered blocks; deserialization uses
  `block_from_dict` (preserving optional `id`) and defaults missing keys safely.
  `NotesRepository.delete(topic_id)` removes one topic's note for review
  rollback. If the existing row has `edited_at` and `overwrite_manual` is false
  the upsert is skipped so manual edits survive incremental rebuilds. `save_manual(note)` calls the upsert with
  `overwrite_manual=True` then stamps `edited_at`. Curation
  `PUT /api/courses/{id}/topics/{id}/note` merges only provided fields (summary
  required non-empty; sections with blank headings dropped; section body retains
  optional `blocks` with per-block visual validation plus
  `subtopic`/`examples`/`diagram`/`visual_html`/`visual_caption`; preserves
  legacy note-level diagram/gaps/timestamps/prompt_version unless supplied) and
  saves via `save_manual`. `_parse_note_row`/`_dedupe_sections` in curation
  preserve blocks and per-section fields during topic merge (dedupe key includes
  flattened block text), and backup dump/import round-trips them (unsafe visual
  blocks dropped on import).
- UI/API: `_note_json` exposes summary, sections (each includes optional
  `blocks` plus `subtopic`/`visual_html`/`visual_caption`/`examples`/`diagram`
  only when present), legacy top-level examples, key_points, legacy top-level
  diagram, prompt_version, and `edited` bool only (gaps/timestamps stripped).
  SPA `NoteBody` renders `section.blocks` in order when present (`paragraph` via
  `NoteProse`, `code`, `output`, `callout`, `table`, `example`, `visual` via
  `HtmlVisual` inside a scriptless `sandbox="allow-same-origin"` iframe, and
  `self_check` in accessible details/cards), then any legacy section `diagram`;
  legacy sections without blocks keep the old order (body → visual → Mermaid →
  inline examples). `HtmlVisual` uses `components/diagramVisual.ts` to build the
  iframe `srcdoc`: it copies `--accent-contrast` plus `--diagram-*` (and existing
  app vars) from live computed root styles, always supplies opaque light/dark
  fallback variable blocks with `color-scheme` resolved from active
  `data-theme` (System/Dark Glass resolve before render; observes
  `data-theme`/`data-glass`, theme event, and OS `prefers-color-scheme` changes),
  includes the shared diagram base stylesheet (`svg` max-width/auto-height,
  `svg text:not([fill])` currentColor, `.diagram-node` state pairs,
  `.diagram-connector`, labels/captions), and renders a normalized display copy
  of the fragment (stored HTML untouched): accent-background rules get
  `--diagram-accent-ink`; known literal light surfaces/borders/text map to paired
  emphasis/warning/failure/success tokens; SVG fill/stroke/font-size attrs are
  normalized; font sizes below 12px clamp to 12px; low opacity clamps to 0.7;
  literal gold/green chip fills map to accessible `#7a5b00`/`#18754a`;
  literal `\uXXXX` text escapes decode outside code/pre/style. Captions decode
  `\uXXXX` escapes for display. Auto-height measures on iframe load and
  observes body/root resize, window resize, and font `loadingdone`/`ready`.
  Client-side `isUnsafeVisualHtml` remains defense in depth; unsafe non-empty
  HTML renders a figure with its decoded caption or `Visual unavailable.`
  instead of an iframe. Hosted `webui/` carries the same `diagramVisual.ts` /
  `HtmlVisual.tsx`. The standalone HTML export uses the mirror tokens/normalizer
  in `render/diagram.py` (see 7.12). `noteBlocks.ts` provides block type/text helpers
  shared by `NoteBody`, `noteWordCount`, `noteSearchLogic`, `useCourseReader`
  filtering, and `CurationPanel` previews; it includes structured diagram plain
  text from `structuredDiagramModel.ts` (mirroring backend validation/text
  rules) and never raw visual markup. SPA renders `StructuredDiagram` for valid
  structured visual blocks — connected inline SVG flow (`structuredDiagramLayout.ts`
  layered layout, groups, arrow markers, edge labels) and sequence
  (participants/lifelines/dashed response arrows), improved step-trace timeline
  (`structuredDiagramTrace.ts` meters/deltas/outcome badge), and interactive ring
  using original labels, direction arcs, selectable keys/owner highlight,
  unavailable-server styling, before/after ownership and radial label offsets —
  with semantic tone classes, horizontal `.structured-diagram-scroll` on narrow
  screens, `role="img"`/`aria-label`/`<title>`, falling back to `HtmlVisual`
  for legacy/custom visual blocks; the note
  body renders through `NoteBody` in the canonical Course → Learn reading pane
  with `#note-section-{i}` plus stable `#note-section-<id>` anchors for
  sections that have a persisted id, `#note-examples`, and
  `#note-key-takeaways`, without any inline TOC; `TopicReader` renders the
  `N min read` estimate, `ReaderControls` (`Aa` S/M/L size + Sans/Serif persisted
  in `cg-reader-prefs`), the right-rail `ReaderRail` scroll-spy TOC on `xl+`,
  `StructuredDiagram`/`HtmlVisual` for per-section visuals (hosted carries the same
  diagram schema/renderer/layout/trace helpers and tests), legacy `MermaidDiagram` for old
  diagrams, and one lazily loaded
  `TopicReferences` disclosure (`#topic-sources`) backed by
  `/api/courses/{id}/topics/{topic_id}/references`.
  `NoteProse` parses GFM Markdown via react-markdown + remark-gfm + remark-math +
  rehype-katex with curated highlight.js grammars, GitHub-style callouts
  (`[!NOTE]`/`[!TIP]`/`[!IMPORTANT]`/`[!WARNING]`/`[!CAUTION]`), no raw HTML
  (`rehype-raw` absent), URL sanitization (`http`/`https`/`mailto`/in-page
  anchors; external links `target=_blank rel=noreferrer noopener`), and copy
  controls using `useCopyFeedback` ("Copy failed" on rejection). `MermaidDiagram`
  lazy-imports mermaid, initializes with `securityLevel: "strict"` and theme
  variables read from live CSS tokens (re-rendering on `[data-theme]` change via
  MutationObserver), shows raw source + Copy Source on parse error, and offers a
  hover toolbar (Zoom lightbox with +/-/0/keys/wheel/pinch/double-click/Esc
  keyboard behavior, action-only toolbar tooltips, no gesture/key hint row,
  native Fullscreen toggle, Reset, Download SVG, Copy SVG, Copy Source, Toggle
  source). Long fenced code starts collapsed past 12 lines with Show more/less;
  tables scroll horizontally inside `.note-table-wrap` and offer an Expand modal.
  Notes have no timestamps/source chips/gap warnings; build freshness/prompt
  staleness appears only in the Materials Generate dialog/freshness summary.
  Citations/annotations: text selection in the reader opens
  `SelectionPopover` with five color swatches applying a highlight immediately
  (quote/color only via `POST /api/courses/{id}/highlights`; overlapping ranges
  are replaced; no separate Highlight button), a transparent slashed swatch
  posting DOM-range-intersecting `highlight_ids` to
  `POST /api/courses/{id}/highlights/remove`, Note (separate sticky-note form
  via `POST /api/courses/{id}/sticky-notes`), Ask handoff, and Card (custom
  flashcard form via `POST .../flashcards/custom`);
  saved highlights repaint the
  selected note text inline (`noteHighlights.ts` CSS Custom Highlight) and are
  listed/recolored/deleted in `HighlightsPanel` with the same five-color palette;
  sticky-note markers (`StickyNoteAnchors.tsx`) sit as bare note-glyph
  `sticky-note-marker` icons (no surrounding square/background; `--ink` black
  outline + transparent fill in light mode; yellow `--amber-ink` fill with
  warm-white `--ink` outline in dark mode) in
  document-coordinate absolute positioning above the end of matched quotes so
  native scrolling keeps them glued to the text, and open a compact editor
  (hover/focus quote info tooltip,
  icon-only Delete, compact Save); references route keeps source title,
  timestamp/page, and local `#t=`/`#page=` links.

### 7.9 Quiz generation (`quiz/generator.py`)

- `to_question(course_id, topic_id, item, origin)` validates/normalizes one
  `QuestionSchema` item:
  - type aliases normalized to `mcq`/`short`/`truefalse` (spellings like
    true/false, multiple-choice, short_answer etc via validator);
  - prompt/explanation/answer stripped; any empty → drop;
  - MCQ: exactly 4 non-empty, case-insensitively distinct options and answer
    exactly in options; per-option feedback kept keyed by exact option text;
    options rotated deterministically by `balanced_option_order` (SHA-256 of
    prompt) so correct answers are not always first; source_ref always `None`;
  - true/false: answer casefold true/false only, normalized to answer
    `"True"`/`"False"` and options `("True","False")`;
  - short: drops options. Exact grading requires <=`MAX_SHORT_ANSWER_WORDS=8`
    words (descriptive answers are not string-matched), cleans/dedupes
    `accepted_answers` falling back to `[answer]`, truncates answer to 300 chars;
    `grading="rubric"` is accepted only with non-empty `rubric` (answer kept up to
    2000 chars, never auto-graded; sessions mark `pending_self_assessment` and
    skip stats);
  - category normalized to `QUESTION_CATEGORIES` (recall/understanding/
    application/prediction/debugging/comparison/analysis/design/misconception;
    unknown falls back to understanding), objective/section trimmed; when
    `lesson_refs` is supplied, section/objective IDs resolve against the
    finished lesson (exact ID then normalized text fallback; unknown refs
    cleared instead of fabricated);
  - legacy difficulty clamped 1..3 (kept for old payloads, never requested by
    the prompt); `source_ref=None`; returns `Question` with random
    `q_<12hex>` id or None.
- `QuestionSchema` accepts aliases: `answer` aliases answer/correct_answer/
  correct/answer_text default `""`; `options` accepts plain strings or
  `{text, feedback}` objects (alias text/label/option/value); `accepted_answers`
  aliases accepted/alternatives/also_accept; `category` aliases cognitive_category/
  skill; `objective` aliases learning_objective and separate `objective_id`
  aliases objective_id/objectiveId; `section` aliases related_section/
  section_heading/subtopic and separate `section_id` aliases section_id/
  sectionId; `grading` normalized to exact/rubric; `rubric` aliases
  rubric_points/self_assessment; `explanation` default `""`; legacy `difficulty`
  default 2; `type` default `mcq`; no `source_ref` field (stray fields ignored).
- Adaptive target: `question_target(topic, note)` counts concepts as
  `max(1, len(note.sections) or len(topic.subtopics), len(topic.learning_objectives))`
  and returns `max(3, min(20, 3 * concepts))`; `generate_questions(..., count=None)`
  uses it; explicit `CourseBuilder(questions_per_topic=N)` keeps a fixed count.
  `coverage_report(topic, note, questions)` returns uncovered section/objective
  pairs using validated IDs plus legacy textual fallbacks (blank malformed
  sections skipped); `coverage_gaps(note, questions)` remains the section-label
  compatibility wrapper.
- Prompt (`_QUIZ_SYSTEM` in `prompts.py`): lesson-grounded questions (the
  finished `LESSON:` block is authoritative; source evidence supports it),
  mostly 4-option MCQs with comparable-length plausible options, answer-cue
  reduction (shared explanation in feedback, avoid uniquely longest/absolute
  giveaways/no correct option padded with explanation absent from distractors),
  per-option feedback objects, true/false used sparingly and balanced naturally
  without quotas, calculation questions asking for the final result with the
  worked calculation in feedback, objective short answers explicitly encouraged
  for suitable numerical/terminology answers (HTTP statuses, calculated RPS,
  token counts, storage/bit estimates, base conversions, replication factors,
  exact terms; roughly 1 in 10 questions when natural, not a forced quota; ≤8
  words with concise accepted alternatives or rubric grading), stable
  section_id/objective_id metadata copied only from lesson/evidence, explanation
  required, no difficulty/scoring metadata, no citations/timestamps/source ids.
  Deterministic content checks were removed (see `docs/DECISION_HISTORY.md`),
  so this validator keeps only structural/shape/fairness normalization; the AI
  reviewer evaluates quiz correctness/balance. Existing
  questions (prompts/answers, up to 20) passed for revision in touched/stale
  topics.
- Evidence/lesson: `_evidence` = source excerpts (all linked source kinds) +
  major subtopic bullets + learning objectives (with `[objective_id: …]`
  markers) + prerequisites; no source ids/citations.
  `note_to_lesson_text(note)` deterministically renders the finished note's
  summary, sections/blocks (code/output/callouts/tables/examples/structured
  diagram text/visual captions/self-checks) with stable `[section_id: …]`
  markers, key points, and legacy examples for the quiz prompt; optional
  `topic=` adds objective ID markers.
- Per-topic generation: `CourseBuilder._generate_quiz` prepares each topic's
  excerpts/existing questions/count/lesson on the stage thread and submits one
  `generate_questions` call per topic via `run_ordered_parallel(...,
  preserve_order=False, max_workers=_PARALLEL_CALLS=50)`. Each completed topic
  is deduped/committed and emits progress immediately; dedupe/delete/insert
  writes stay sequential on the stage thread. New questions for a touched/stale
  topic first go through `dedupe_against_bank` against the bank without the rows
  being replaced (`QuestionRepository.replaceable_ids`). If none are left, the
  old questions stay.
  Otherwise `delete_for_topic(topic_id, preserve_manual=True)` removes the old rows
  except edited (`edited_at`), flagged, or already answered (`times_seen > 0`)
  questions, then `QuestionRepository.add_many` (exact
  `content_hash` of `course_id|normalized prompt|answer` unique; returns inserted
  count).
- Manual curation (`CurationRepository`): `update_question` patches
  prompt/options/answer/explanation/difficulty (legacy-compatible 1..5)/
  flagged/topic_id/category/objective/objective_id/section/section_id/
  accepted_answers/grading/rubric/option_feedback, enforces MCQ invariants
  (>=2 options, answer in options), validates topic ownership, and stamps
  `edited_at`; SPA curation keeps legacy difficulty values on the backend but
  no longer requests or edits difficulty scores. `update_note` preserves
  section IDs across heading edits/reordering (matching omitted IDs by subtopic/
  heading/position or assigning new `sec_` IDs); topic merge preserves unique
  section IDs. `DELETE /api/questions/{qid}` deletes the question
  (stats cascade) while preserving all sessions (drafts and submitted history
  stay readable from immutable snapshots) and returns the count of active
  unsubmitted sessions referencing it (`affected_sessions`).
  `_question_json` exposes `flagged`/`edited` booleans. Note
  single-topic regeneration preview (`CourseBuilder.preview_topic_regenerate`)
  validates a non-blank rewrite instruction before any LLM call, then generates
  a proposed note via `generate_note` and proposed questions via
  `generate_questions` without writing; accept/apply uses
  `CurationRepository.replace_note_and_questions`, which preserves all sessions,
  deletes the topic's questions, upserts the note with `overwrite_manual=True`,
  then inserts the normalized questions with the note's prompt_version.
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
- Short-answer grading (`web/serializers.py::_answers_match`): exact-graded short
  answers go through `domain/answers.py::short_answer_matches(expected, chosen,
  accepted_answers=())`, which ignores case, spacing, edge punctuation, a leading
  article, letter hyphens, and simple plurals, accepts either half of
  `Long name (ABBR)` plus every stored `accepted_answers` alternative, and treats
  HTTP status wording (`HTTP 429`, `429`, `429 Too Many Requests`) as equivalent
  when any accepted form is a status code. `quizLogic.ts::shortAnswerMatches`
  mirrors this in both root and hosted SPAs (including `answersMatch` passing
  `accepted_answers`); MCQ/truefalse compare exact option text. Rubric-graded
  short answers (`grading="rubric"`) are never auto-graded via string matching:
  snapshot grading records `correct: False` with `pending_self_assessment: True`
  and skips question stats, while ResultsPage shows the model answer + rubric.
- Question snapshots/API: `_question_json` always emits `category`, `objective`,
  `objective_id`, `section`, `section_id`, `accepted_answers`, `grading`,
  `rubric`, and `option_feedback` (safe legacy defaults) so frozen session
  snapshots/historical attempts keep validated section links and option feedback
  attached by exact option text even after option shuffling or note heading
  edits/reordering; ResultsPage/SessionPage `Open notes` append
  `#note-section-<id>` when the snapshot has a section id (text/topic fallback
  otherwise); ResultsPage shows `option_feedback` per option and rubric
  self-check details; SessionPage instant feedback shows the selected/correct
  option feedback when present.

### 7.10 Session assembly, drafts, progress (`web/routers/quiz.py`, `web/progress.py`, `web/routers/sessions.py`)

```python
# web/routers/quiz.py::_create_session (abridged)
selected = list(dict.fromkeys(topic_ids or []))
requested = list(dict.fromkeys(question_ids or []))
merged_topics = course_topics(course_id)
topic_titles = {t.id: t.title for t in merged_topics}
all_topic_ids = set(topic_titles)
all_questions = questions.list_for_course(course_id)
has_unassigned = any(q.topic_id is None for q in all_questions)
if selected and set(selected) == all_topic_ids and not has_unassigned:
    selected = []  # selecting every topic == no topic filter only without unassigned
pool = list(all_questions)
if selected:
    allowed = set(selected)
    include_unassigned = "__unassigned__" in allowed
    pool = [q for q in pool
            if q.topic_id in allowed or (q.topic_id is None and include_unassigned)]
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
if shuffle_questions:
    picked, orders = make_session(pool, len(pool) if count is None else count, seed,
        questions.stats_for_course(course_id),
        recent_ids=sessions.recent_question_ids(no_repeat_sessions))
    if not shuffle_answers:
        orders = identity_option_orders(picked)
else:
    picked = pool[:len(pool) if count is None else min(count, len(pool))]
    orders = shuffled or identity option orders per shuffle_answers
scope_json = {"course_id": course_id}
if selected: scope_json["topic_ids"] = selected
if requested: scope_json["question_ids"] = requested
elif mode != "all": scope_json["mode"] = mode
picked_ids = [q.id for q in picked]
classification_titles = {**topic_titles, **({"__unassigned__": "Unassigned"} if has_unassigned else {})}
classification = classify_session_scope(scope_json, picked_ids, len(all_questions), classification_titles)
timer_expires_at = (datetime.now(UTC) + timedelta(seconds=timer_seconds)).isoformat()
snapshots = {q.id: _question_json(q) for q in picked}
sessions.create(json.dumps(scope_json), seed, picked_ids, orders,
    scope_kind=classification["scope_kind"], scope_label=classification["scope_label"],
    question_bank_size=len(all_questions), timer_expires_at=timer_expires_at,
    question_snapshots=snapshots)
```

- Request body: optional `topic_ids` (empty = whole course bank; explicit topic
  scopes are preserved; selecting every existing course topic is normalized to
  `[]` only when no unassigned questions exist; `__unassigned__` selects
  questions with `topic_id=None`); optional `mode` in
  `all|missed|unseen|due`; optional `question_ids` explicit retry pool
  (validated against the selected/course pool; empty result raises 400 "none of
  the requested questions are available"; takes precedence over `mode`);
  optional `count` 1-100 (omitted = every eligible question; explicit count caps
  draw by pool size); optional `timer_seconds` 1-86400 persisted as an absolute
  UTC `timer_expires_at`; `shuffle_questions`/`shuffle_answers` default `true`
  (false keeps pool order / identity option order). `missed` uses latest-attempt mastery: seen and latest
  attempt wrong (`times_seen > 0 and last_ok == False`), so answering a missed
  question correctly removes it from the pool immediately; `unseen` is
  `times_seen == 0`. Legacy `due` filters to ids returned by
  `ReviewRepository.due_questions(course_id)`, which now means explicitly
  scheduled reviews only (`next_review_at IS NOT NULL AND next_review_at <= now`),
  never unseen questions; the primary UI no longer sends or offers it. Error
  messages distinguish selected-topic-empty, mode-empty (`"no <mode> questions in
  the selected topics"`), requested-missing, and no-questions-yet. The route
  response is `{session_id, seed, question_ids, timer_expires_at}`.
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
  are ignored. On first submit, `_grade_session` opens one
  `Database.transaction()`, atomically claims the unsubmitted row via
  `SessionRepository.claim_submission` (conditional UPDATE; legacy submitted rows
  with non-empty `answers_json` count as claimed), computes
  `fully_mastered_topic_ids` before grading, grades answers against immutable
  question snapshots (legacy rows fall back to live bank), freezes a
  `results_json` snapshot of `{"question": payload, "chosen": chosen, "correct":
  bool}` for every item, updates `question_stats` on the same connection for
  answered live questions only (`times_seen`, `correct`/`wrong`, `last_seen_at`,
  latest-attempt `last_correct` 1/0; skipped answers and deleted source questions
  skip stats), computes `fully_mastered_topic_ids` after grading, and finalizes
  answers/results/`submitted_at`/`last_interacted_at`/`newly_mastered_topic_ids`
  via `SessionRepository.finalize_submission` (clears draft). Concurrent submits
  serialize on the transaction; only the claimer grades, others return the
  stored snapshot with `newly_mastered_topic_ids: []`. Expired timers ignore late
  body answers and grade the persisted draft (empty draft = skipped).
  `newly_mastered_topic_ids` is the sorted after-minus-before set of topics with
  questions that transitioned from not-all-mastered to all questions seen and
  `last_correct=1`; manual reading completion never contributes and resubmissions
  return `[]`. Legacy rows with NULL `last_correct` fall back to
  `wrong == 0 and correct > 0`
  (`QuestionRepository.mastery_details_for_course`). Submission never calls
  `ReviewRepository.apply_review`/`record_activity` and never writes
  `study_activity`; SM-2 columns on the same `question_stats` row remain
  legacy/internal state touched only by explicit `/api/reviews/*` routes or
  `ReviewRepository.save_state`. Later edits or deletions of questions never
  alter frozen snapshots (`_grade_stored_session` returns snapshot rows; only
  legacy submitted rows without a snapshot re-grade stored answers against
  current bank questions). First submit persists `newly_mastered_topic_ids` into
  `quiz_sessions.newly_mastered_topic_ids_json` (migration 027).
  `_serialize_results(results, session)` orders entries by
  `session.question_ids` and applies each question's stored
  `session.option_orders` permutation to its `options` list at response time,
  so both POST and GET review responses replay the exact question sequence and
  option order the learner saw during the quiz without mutating the canonical
  `results_json` snapshot. GET `/api/sessions/{id}/results` returns those
  ordered frozen results plus persisted `newly_mastered_topic_ids` (legacy rows
  with NULL/absent value read as `[]`). Resubmission returns stored results in
  session order with `newly_mastered_topic_ids: []` without clearing the
  persisted ids.
- **Scope classification & honest stats** (`web/progress.py::classify_session_scope`):
  a session's parsed `scope_json` is classified using `valid_question_ids`
  (session question ids, or snapshot ids when present), `question_count`, and
  existing topic titles. Topic ids are de-duplicated, unknown/deleted topic ids
  dropped, and a topic list covering every existing course topic is normalized to
  `[]`. `mode` defaults to `"all"` when absent/blank. Migration `026` sessions
  pass `persisted_kind`/`persisted_label`/`persisted_bank_size`; a valid
  persisted `scope_kind` wins over live classification (with persisted label;
  full_course/mixed_sample/retry clear `topic_ids`), so later bank additions or
  topic renames cannot rewrite history. Persisted `single_topic`/`multi_topic`
  rows preserve historical topic ids (`visible_topics or normalized_topics`,
  single truncated to one) even after topics are deleted or merged; missing
  label falls back to `Topic: Deleted topic` when needed, and
  `_record_session_score` safely skips a single-topic bucket that has no topic
  id instead of crashing. Live rules in priority order:

  | Condition | `scope_kind` | `scope_label` |
  |---|---|---|
  | `question_ids` non-empty | `retry` | `Retry missed` |
  | `mode == "missed"` | `missed` | `Missed practice` |
  | `mode == "unseen"` | `unseen` | `Unseen practice` |
  | `mode == "due"` (legacy) | `due` | `Review practice` |
  | 1 effective topic | `single_topic` | `Topic: <title>` |
  | >1 effective topics | `multi_topic` | `<k> topics` |
  | no topic/question/mode scope, `bank_size > 0`, `total == bank_size` | `full_course` | `Full course` |
  | otherwise (no effective topic/question/mode scope) | `mixed_sample` | `N-question practice` (`total`) |

  `bank_size` uses persisted `question_bank_size` when positive, else the live
  question count. Each classification also returns `topic_ids` (effective topic
  scope list) and `mode`. Session aggregation (`_session_analytics`) runs over
  every session in `sessions.list_for_course`, sorted newest-first by
  `submitted_at` when submitted (fallback `created_at`) and `created_at` for
  unsubmitted rows, so a draft submitted later is the true latest. Submitted rows
  carrying a results snapshot derive question ids/correct/answered from the
  snapshot (`_snapshot_metrics`, preferring snapshot question ids so deleted
  questions still count in the original denominator); legacy rows fall back to
  grading stored answers against current bank questions. It computes:
  - `full_quiz_best_score`, `full_quiz_latest_score`, `full_quiz_count` from
    `full_course` sessions only (newest-submitted rows make the first full score
    latest);
  - `mixed_sample_best_score`, `mixed_sample_latest_score`,
    `mixed_sample_avg_score` (rounded mean), `mixed_sample_count` from
    `mixed_sample` sessions only;
  - per-topic `topic_quiz_best_score`, `topic_quiz_latest_score`,
    `topic_quiz_count`, `topic_quiz_best_correct`/`topic_quiz_best_total`,
    `topic_quiz_latest_correct`/`topic_quiz_latest_total` from `single_topic`
    sessions targeting that topic only (multi-topic, retry, missed/unseen, and
    legacy due sessions never affect topic quiz stats; best tracks highest score
    with latest winning ties);
  - `sessions_submitted` (submitted sessions with question ids) and
    `has_draft_session` (an unsubmitted session with meaningful activity:
    non-empty draft answers, flags, `current_index > 0`, or a persisted timer);
  - `last_studied_at` = max of latest `topic_views.last_viewed_at`
    (`TopicRepository.last_viewed_at`), topic completion timestamps, submitted
    `submitted_at`, and session `last_interacted_at` (never an abandoned
    session's creation alone); `last_studied_topic_id`/`last_studied_topic_title`
    come from the latest viewed/completed topic in outline order (deterministic
    tie-break).
  `_learning_totals` derives `question_count`, `questions_mastered` (`last_ok`
  and seen), `questions_seen` (`times_seen > 0`), `questions_missed`
  (`seen - mastered`), `unassigned_questions` `{total, answered, missed}`,
  `mastery_pct` (`round(100 * mastered / question_count)` or `null` when 0
  questions), `coverage_pct` (`round(100 * seen / question_count)` or `null`),
  and `accuracy_pct` (`round(100 * correct_attempts / (correct_attempts +
  wrong_attempts))` or `null` when no attempts) over every question in the
  course bank, including unassigned ones. `_course_metrics`
  derives `read_topics`, `mastered_topics` (topics with
  `total > 0 and mastered == total`, independent of reading completion),
  `reading_pct` (`round(100 * read_topics / topic_count)` or 0), and
  `weak_topic_count`; coverage/accuracy are NOT recomputed from per-topic rows
  here so unassigned questions stay included. `_remaining_read_minutes` sums
  `max(1, ceil(words / 200))` over notes of
  topics not marked read (word count spans summary, section headings/bodies,
  example titles/bodies, key points); callers with preloaded notes (course
  detail) pass `notes_by_topic` so notes are loaded once. The shared top-level learning stats fields
  are exactly `COURSE_LEARNING_STAT_FIELDS`: `question_count`,
  `questions_mastered`, `questions_seen`, `questions_missed`,
  `unassigned_questions`, `mastery_pct`, `read_topics`, `mastered_topics`,
  `reading_pct`, `coverage_pct`, `accuracy_pct`, `weak_topic_count`,
  `full_quiz_best_score`, `full_quiz_latest_score`, `full_quiz_count`,
  `mixed_sample_best_score`, `mixed_sample_latest_score`,
  `mixed_sample_avg_score`, `mixed_sample_count`, `sessions_submitted`,
  `has_draft_session`, `last_studied_at`, `last_studied_topic_id`,
  `last_studied_topic_title`, `remaining_read_minutes`, and deprecated
  `best_score` (always
  `full_quiz_best_score`, never cross-scope). They appear at the top level of
  `GET /api/courses`, `GET /api/courses/{id}`, and
  `GET /api/courses/{id}/progress`.
- **Topic/reading/practice progress** (`topic_status_data`): per topic,
  question stats come from `mastery_details_for_course` (`last_correct`,
  `times_seen`, `correct`, `wrong`, `last_seen_at`), view stamps from
  `view_timestamps(course_id)` -> `(first_viewed_at, last_viewed_at)`, and
  completion stamps from `completion_timestamps(course_id)`. Each topic returns:
  `status` (`complete` when read via manual Mark as read; else `started` when
  seen > 0; else `not_started`), `reading_status` (`read` when completed row;
  `reading` when viewed; else `not_started`), `accuracy`
  (`round(100 * correct_attempts / (correct_attempts + wrong_attempts))` or
  null; cumulative attempt denominator), `coverage_pct`
  (`round(100 * seen / total)` or null), `answered` (unique attempted = seen),
  `total`, `mastered`, `missed` (`seen - mastered`), `wrong_count` (sum of
  `wrong` attempts), `manually_completed`/`read` (completion row), `completed_at`,
  `first_viewed_at`, `last_viewed_at`, `last_practiced_at` (max question
  `last_seen_at`), and `weak` (true only when `seen > 0`, `missed > 0`, accuracy
  not null, and `accuracy < settings.weak_topic_accuracy_pct`, default 90 /
  env `COURSE_WEAK_TOPIC_THRESHOLD`). Course `status` is `complete` when topics
  exist and every topic is read, `started` when any topic is read or has seen
  questions, else `not_started`; opening a topic alone never changes status.
  `fully_mastered_topic_ids` is the set of topics with questions where every
  question has `times_seen > 0` and `last_correct`; manual completion excluded.
- `GET /api/courses/{id}/progress` returns `course_id`, `status`,
  `completed_topics` (= `read_topics`), `topic_count`, the learning stats above,
  `next_topic_id` (first unread topic id, else first topic, else null), `topics`
  (per-topic progress above + `topic_quiz_*` incl. latest/best correct/total),
  and `sessions` (newest-submitted history capped at 12 after full aggregation;
  meaningful unfinished drafts stay included beyond the cap; each has `id`,
  `created_at`, `started_at`, `last_interacted_at`, `submitted_at`, `submitted`,
  `answered`, `total`, `score`, `has_draft`, `scope_kind`, `scope_label`,
  `topic_ids`, `mode`, `timer_expires_at`; unsubmitted rows without draft
  activity omitted). `POST
  /api/courses/{id}/topics/{topic_id}/view` validates ownership, upserts
  `topic_views` with `viewed_at` preserved on conflict and `last_viewed_at = now`,
  and returns `{ok, topic_id}`; opening never writes stats/sessions or changes
  status beyond `reading_status`. `PUT .../read` and legacy
  `PUT .../complete` toggle `topic_completions` (`INSERT OR IGNORE` keeps first
  `completed_at`, false deletes) and return `{ok, topic_id, completed}`; both are
  reading completion only. Personal notes remain separate:
  `GET/PUT .../topics/{topic_id}/personal-note` read/upsert
  `topic_personal_notes` (content up to 100,000 chars; empty allowed; 400 beyond
  limit; 404 cross-course/missing topic), never overwritten by note generation.
  Generation freshness lives in the Materials Generate dialog (`generation`:
  prompt version, notes total/current/outdated, `manual_notes` = edited notes,
  questions total/current/outdated, sources processed/failed/outdated,
  `needs_rebuild`).
- `GET /api/sessions/{id}` returns questions from immutable creation snapshots
  (legacy rows without snapshots fall back to the live bank and skip removed
  questions) in frozen order with validated option permutations (invalid orders
  fall back to identity) + `draft_answers`, `current_index`, `flags`,
  `submitted`, `timer_expires_at`, and `last_interacted_at`.
  `POST /api/sessions/{id}/draft {answers, current_index?, flags?}` saves
  in-progress answers to `draft_answers_json` and navigator state to
  `current_index`/`flags_json` (`COALESCE` keeps omitted fields) only when
  `submitted_at IS NULL` AND `answers_json` is NULL/empty/`{}` (ignored after
  submission, including legacy rows with answers but NULL `submitted_at`;
  missing session -> 404). Expired timed sessions return `{ok: true, locked:
  true}` without modifying stored state; successful saves stamp
  `last_interacted_at`. SessionPage restores drafts/index/flags and persists
  through `DraftSaveQueue` (choices/flags/nav immediate, short-answer typing
  200 ms debounce, flush on unmount/Exit/pagehide/visibility/submit); Exit
  saves/returns to Practice; submitted session answers + frozen `results_json`
  persist with `submitted_at`. If GET reports `submitted: true`, SessionPage
  redirects (`replace`) to results and skips autosave. Timed sessions return the
  server `timer_expires_at`; `SessionRepository.get_timer_expires_at` reads the
  stored column (legacy null). The SPA computes remaining time from `Date.now()`
  against that absolute deadline every 500 ms, locks inputs/choices at expiry or
  when a draft save reports `locked`, keeps expiry visible until submit
  succeeds, and only falls back to converting an old `cg-session-timer:<id>`
  seconds marker into an absolute deadline when backend expiry is null.
- `GET/POST /api/sessions/{id}/results` grade per frozen order; `is_submitted`
  is true when `submitted_at` is set or legacy `answers_json` is non-empty;
  `GET .../results` returns `{results: [], submitted: false}` until submitted and
  otherwise uses `_grade_stored_session` (snapshot when present, else legacy
  re-grade) plus persisted `newly_mastered_topic_ids` (empty for legacy rows).
  `POST .../results` is atomic and idempotent: one transaction claims the first
  submit, grades against immutable question snapshots (legacy fallback), records
  mastery stats once for answered live questions only (skipped/deleted keep
  previous state), persists answers + snapshot + timestamps +
  `newly_mastered_topic_ids`, and returns sorted newly mastered topic ids from
  the real full-mastery transition; concurrent/later submits return stored
  results with `newly_mastered_topic_ids: []` without mutating answers, clearing
  stored ids, or re-recording stats. Expired timers grade the persisted draft
  instead of late body answers. Deleting a question or accepting/regenerating a
  topic preserves all sessions (drafts and submitted history) from snapshots;
  delete returns `affected_sessions`.
- **Runtime Practice UI flow**: `CoursePracticeTab` inside the course Practice
  tab is the single practice destination; `/courses/:id/quiz` and
  `/courses/:id/flashcards` redirect there (`?tab=practice`, `?area=flashcards`).
  The tab has Quiz/Flashcards segmented area, one active draft row first
  ("Practice quiz · X of Y answered" + Resume ->), two-column desktop builder
  (All/Mistakes/Unseen/Weak topics pool with counts for selected topics,
  10/20/30/50/All/Custom blank-safe count, collapsed searchable topic checkboxes
  incl. Unassigned pseudo-topic with Select all vs Select shown, Shuffle
  questions/answers default on, Instant feedback and Timed test with info
  tooltips, zero-selection recovery actions, full-width Start quiz · N showing
  effective count), then collapsed Unfinished attempts (separate list), Progress
  (coverage/accuracy/mastery, reading count, remaining reading minutes, last
  studied, Full quiz best/latest, Short practice average), submitted Recent
  attempts, and Missed questions sections. Preferences persist in
  `cg-practice:<courseId>` (incl. shuffle flags) and the builder resets from the
  new course's saved/default prefs on course change; only `?weak=1` seeds weak
  topics (reader `?topic=` never seeds the quiz builder); Refresh clears cached
  mistakes and reloads progress. Starting a session posts `timer_seconds` when
  timed plus shuffle flags and explicit topic ids (incl. `__unassigned__`),
  writes `cg-session-mode:<sessionId>`, and still writes the legacy timer marker
  (server `timer_expires_at` stays primary); SessionPage uses server deadline
  and locks inputs after expiry. Flashcards render embedded with controlled
  topic scope seeded only from `?area=flashcards&topic=` and preserved across
  Quiz/Flashcards toggles, hiding Back to course everywhere.
  Dashboard has no due card and never calls `/api/reviews/due` (ContinueCard
  shows one Resume reading row plus one Resume quiz row per unfinished draft;
  Library tabs/folders/Grid-List organize courses). ResultsPage shows animated
  CountUp score/counts, incorrect-skipped first review `<details>` with
  on-demand explanations, `why_wrong` omitted for correct answers,
  `ShortAnswerDiff` only for wrong non-skipped short answers, review toggle
  hidden when all correct, topic performance collapsed, Retry incorrect &
  skipped (`question_ids`), an inline notice for backend
  `newly_mastered_topic_ids` shown once per session (backfilled from GET when
  cache lacks the field, no confetti, no manual-completion trigger).
- `QuizScope` dataclass exists in domain for future/query use; current session
  code filters by course_id, topic_ids, mode, and question_ids directly.
- Mistake notebook: `GET /api/courses/{id}/mistakes` walks
  `questions.list_for_course`, keeps rows with `times_seen > 0` and
  `last_correct` false from mastery details, adds `topic_title` from course
  topics (fallback `"Unassigned"`), `times_seen`, and `wrong_count`
  (`question_stats.wrong`, actual wrong attempts), returning
  `{course:{id,title}, count, questions}` in bank order. The Practice UI shows
  `Missed {wrong_count}x` only when `wrong_count > 1` instead of presenting
  total attempts as misses.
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
  correctly answered questions in both the button row and rendered explanation
  rows and
  renders `ShortAnswerDiff` (matched/missing/extra token highlighting with
  case-insensitive matching, punctuation forgiveness, and missing summary) only
  for wrong, non-skipped typed short answers; correct short answers show plain
  "Your answer".

### 7.12 Rendering, exports, and backup (`render/*.py`, `exporter.py`)

- `render/markdown.py`: pure Markdown renderers. `render_notes`: header
  `# <course_title>`, one section per merged topic `## <n>. <title>`, note
  summary, per-subtopic sections (`### <heading>`, optional `**Subtopic:** <text>`
  line). New sections render ordered `blocks` (`paragraph` prose, fenced `code`,
  labeled `output`, blockquoted `callout` variant/title/text, GFM `table`,
  `#### Example: <title>` + body, validated structured diagram rendered as safe
  HTML/SVG when `diagram` is present (preferred over legacy `visual_html`, else
  raw inert `visual_html`) + italic caption,
  `self_check` question/answer); then any legacy section diagram. Legacy
  sections with no blocks keep the previous body/visual/Mermaid/inline-example
  rendering. Legacy note-level examples (`### Examples`) only when present,
  `**Key points**` bullet list, legacy note-level Mermaid diagram block when
  present. Missing note -> `_No notes yet._`. No timestamps, citations, source
  refs, or gaps printed. `render_quiz`: header `# <course_title> - Quiz`, groups
  by origin headings; prompts/options as before; accepted short answers, rubric,
  and per-option feedback are included where present in the answers section; all
  answers/explanations collapsed in `<details><summary>Reveal answers</summary>`.
- `render/html.py`: `render_html(course_title, topics, notes, questions)` returns
  a complete self-contained printable HTML document (inline CSS, escaped text,
  topic sections with summary, per-subtopic heading + optional `.subtopic` italic
  line). Inline CSS carries `color-scheme` light/dark page variables and opaque
  `--diagram-*` tokens, follows system preference via
  `@media (prefers-color-scheme: dark)`, and forces the light palette in
  `@media print`; app-token aliases (`--surface`, `--ink`, `--line`, `--accent`,
  `--accent-ink`→`--diagram-accent`, etc.) keep stored fragments theme-aware.
  Shared diagram base classes are scoped under `.note-visual`. New sections
  render blocks in order with escaped paragraphs/code/output, styled
  callout/table/example/self-check `<details>` blocks, and each visual in a
  unique `.note-visual#note-visual-N` wrapper containing either the
  `render/structured_diagram.py` connected SVG/HTML output for structured
  diagrams (flow/sequence inline SVG with markers, step-trace timeline,
  interactive-free ring with original labels/direction/owner/unavailable/
  before-after annotations; accessible `role="img"` text; scoped token styles
  above) or a normalized,
  selector-scoped (`#note-visual-N ...`, including `@media` children) copy of
  the fragment; legacy sections keep body paragraphs + `.note-visual` + legacy
  Mermaid `<pre class="mermaid">` + examples. Visual captions decode `\uXXXX`
  escapes for display; unsafe stored fragments emit `Visual unavailable.` plus
  caption instead of raw HTML; code blocks keep literal escapes. Legacy
  note-level examples/diagram fallback, key points, and quiz section with
  answers/accepted answers/feedback/options. All model text is escaped; only
  validated, normalized, scoped inert visual HTML is emitted raw.
- `render/docx.py`: `render_docx(course_title, topics, notes)` builds a minimal
  valid OOXML ZIP with escaped text and Title/Heading1/Heading2/Code styles:
  legacy sections keep Subtopic/body/visual caption+plain text/diagram/examples;
  new sections render blocks in order (paragraphs, code/output in Code style,
  callout/table rows as paragraphs, bold `Example:`/`Self-check:` labels, visual
  caption + structured-diagram plain-language equivalent when present else
  tag-stripped `visual_html` text) without `<w:tbl>` or `python-docx`.
- `render/anki.py`: `render_anki_tsv`/`render_anki` emit `front, back, tags` rows
  for every question (prompt -> answer + explanation + accepted answers when
  present) and note-derived cards (key points and section cards built from
  readable block text, skipping visual-only/empty content) with normalized
  course/topic/origin/flashcard tags; HTML-escaped with `<br>` line breaks.
- `render/obsidian.py`: `render_obsidian_zip` returns a ZIP with `Index.md`,
  one Markdown file per topic (sanitized unique filenames, YAML frontmatter,
  per-section headings + `**Subtopic:**`), ordered blocks (paragraphs, fenced
  code, output, callouts, GFM tables, example headings,
  structured-diagram HTML/SVG or raw visual HTML+caption, self-check details),
  legacy section diagram, legacy note-level
  examples/key points/diagram, `## Related topics` wikilinks; escaped YAML quoting.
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
  topics/subtopics with `learning_objectives`/`learning_objective_ids`/
  `prerequisites` (refs/covered_by),
  notes (sections incl. `id` + ordered `blocks` with optional structured
  `diagram` plus optional per-section `subtopic`/
  `examples`/`visual_html`/`visual_caption`/`diagram` and legacy note-level
  examples/diagram/gaps/timestamps/prompt_version), questions with
  prompt_version, assessment metadata (`category`/`objective`/`objective_id`/
  `section`/`section_id`/`accepted_answers`/`grading`/`rubric`/`option_feedback`)
  and stats (including additive `last_correct` and `last_seen_at` when present),
  `unassigned_questions`,
  this course's sessions only (`scope_json.course_id`; scope, seed, question_ids,
  option_orders, answers, draft_answers, additive `results` frozen snapshot or
  null, `current_index`, `flags`, `newly_mastered_topic_ids`, submitted
  flag/timestamp, exact `created_at`/`submitted_at`/`last_interacted_at`,
  additive `question_snapshots` and column-named `question_snapshots_json`,
  additive `scope_kind`/`scope_label`/`question_bank_size`/`timer_expires_at`),
  playlist_batches, and `bookmarks` rows (`topic_id`, `created_at`). The
  `learner` key (`learner_backup.py`, `dump_learner_data`/`import_learner_data`)
  holds `library`, `highlights` (without note text), `sticky_notes`,
  `personal_notes`, `completions`, `views`
  (including `last_viewed_at`, falling back to `viewed_at` for older backups),
  `edited_notes`, `question_marks` (flagged/edited/`last_correct`),
  `custom_flashcards`, `flashcard_ratings`, and `playlists`; ids are remapped on
  import and a missing key is accepted. Legacy backup highlight entries carrying
  `note_text` restore both the highlight and a separate sticky note so old
  annotations keep their note text. It does not include `build_runs`, Ask
  chats, question reports, or uploaded files, and playlist batches are not
  restored. Legacy `Note.timestamps` are carried only as stored. `import_course`
  accepts `/1` and `/2` snapshots: validates format/title, creates a new course,
  maps old->new source/topic/question ids, restores sources/segments (marking
  metadata-less imported sources extracted with `PROMPT_VERSION`), recreates
  completed `topics_done` jobs, subtopics refs, notes, questions (+stats using
  stored `last_correct`/`last_seen_at` when present, else legacy derivation from
  wrong/correct), sessions (mapping answers/drafts/orders, remapping frozen
  result snapshot question ids/course_id/topic_id, remapping immutable question
  snapshots to new question ids/course_id/topic_id, remapping persisted
  `newly_mastered_topic_ids` via the topic map, preserving exact
  `created_at`/`submitted_at`/`last_interacted_at` and
  `current_index`/flags/submitted state, restoring frozen scope/bank/timer
  fields, and remapping legacy retry `question_ids` and `__unassigned__` in
  `scope_json`), learner data (highlights, sticky notes including legacy
  highlight-note conversion, personal notes, views, completions, cards,
  ratings, library), and bookmarks (string or dict entries; absent in `/1`),
  and deletes the partial
  course on any failure. `POST /api/courses/import` bounds uploads by
  `max_upload_bytes`; CLI `dump` writes `<course_id>.json`. Dashboard exposes
  **Library actions -> Import backup** and per-card overflow-menu Export backup
  (.json); the course overflow **Export** dialog offers `CourseBackupCard` (JSON
  backup, Markdown notes/quiz, printable HTML, DOCX, Anki TSV, Obsidian ZIP).
  No explanation Markdown file/export exists. Stable section IDs, structured
  visual diagrams, objective IDs, and question section/objective IDs round-trip;
  older backups without these keys still import with fresh/derived IDs and empty
  refs, preserving old textual section links as fallback.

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
  `CourseBuilder._topic_excerpts` sends full extraction chunks for `PDF_TEXT`/
  `TEXT` topics and full transcripts for media; `SourceCitation` accepts
  page-based citations for document kinds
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
  SPA `FlashcardsPage` renders embedded in the Practice tab's Flashcards area
  (same self-paced deck): default `All cards`, filters `Needs review`
  (`last_rating` 0/1) and `Unseen` (`last_rating === null`, fallback
  `repetitions === 0`), topic selector seeded from `?topic=<id>`, and
  header/filter counts computed from the selected topic scope; ratings are
  personal self-assessment (Again/Hard/Good/Easy keys 1-4 after reveal without
  visible keycap hints) and never block the deck with "due" wording.
- Persistence: `flashcard_stats` rows keyed by deterministic or `custom:<id>`
  card id with `course_id` FK cascade and ease/interval/repetitions/next-review/
  last-rating/updated_at; `custom_flashcards.topic_id` FK is `ON DELETE SET NULL`
  and rows cascade with course deletion; no LLM calls for decks or ratings.

### 7.15 Highlights, grounded Ask, and coverage

- `storage/repos/annotations.py`: `Highlight` dataclass (id, course/topic ids,
  section_index, quote, color, created_at; no note_text) and
  `HighlightRepository` create (trimmed non-empty quote required -> ValueError,
  id `hl_...`, default color `yellow`; transactionally merges whitespace-
  normalized overlaps in the same topic/section: exact quotes recolor an
  existing row and drop duplicate exact rows, a covered old highlight is deleted,
  an old highlight containing the new quote is split into remaining prefix/
  suffix fragments >= 3 chars, and non-contained suffix/prefix overlaps >= 8
  chars are trimmed from the old row), `remove(course_id, topic_id, quote,
  section_index, highlight_ids=None)` erases a selected range with the same
  transactional split/trim/delete rules without inserting a highlight and
  returns the changed row count (route `POST /api/courses/{id}/highlights/remove`
  returns `{removed}`): when `highlight_ids` is provided (from rendered DOM range
  intersection) only those rows are targeted across sections and any-length
  suffix/prefix edge overlap is trimmed (no 8-char floor), while `[]` is a no-op;
  without ids it falls back to quote/section matching with the conservative
  8-char partial overlap floor, list_for_course(topic filter), get
  (LookupError), update(color/quote with non-empty quote validation), delete.
  Hosted scopes all highlight queries/mutations by `user_id` and declares the
  remove route in its authz policy.
  `StickyNote` dataclass and `StickyNoteRepository` store separate quoted-
  passage notes: create requires trimmed non-empty quote and note_text
  (ValueError otherwise), id `sn_...`, default color-free row with
  section_index/created_at/updated_at; list_for_course(topic filter); get
  (LookupError); update(note_text) replaces text and stamps updated_at
  (non-empty validation); delete. `ChatRepository`: create_thread(course_id, title, topic_id optional;
  id `chat_...`, title fallback `"Course questions"`), get_thread, list_threads
  newest first, add_message (validates thread exists, stores citations JSON),
  list_messages chronological with parsed citations (safe fallback `[]`).
  SPA highlight palette (`components/reader/highlightColors.ts`) offers five
  colors (yellow, green, blue, pink, purple), normalizes legacy aliases
  (`rose`->pink, `violet`->purple, `amber`->yellow, `sky`->blue, unknown->
  yellow), and is shared by `SelectionPopover` and `HighlightsPanel` (color
  editing, delete confirmation, Ask hook; no highlight note editor). Selection
  toolbar offers five color swatches that save a color-only highlight on
  click/tap (replacing overlaps; no separate Highlight button), plus a
  transparent slashed `Remove highlight` swatch that calls `removeHighlight` ->
  `POST /api/courses/{id}/highlights/remove` with DOM-range-intersecting
  `highlight_ids` to erase highlight paint over the selection (returns
  `{removed}`), plus Note
  (separate sticky-note form via `createStickyNote`), Ask handoff, and Card
  (custom flashcard form); no Copy/Explain/Simplify actions or inline grounded
  answer panel exist.
  `noteHighlights.ts` exposes `collectSavedHighlightEntries` and
  `findIntersectingHighlightIds` for DOM-range targeting, registers saved
  highlight ranges per color via CSS Custom
  Highlight (`note-highlight-*`) and refreshes on create/remove/recolor/delete; its
  quote-range matcher is reused by `StickyNoteAnchors` to place bare
  `sticky-note-marker` note-glyph absolute superscript markers (no square/box;
  black outline + transparent fill in light; yellow `--amber-ink` fill with
  warm-white `--ink` outline in dark; document coordinates including scroll
  offset; no scroll listener needed) above the end of matched quotes without
  painting highlight color.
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
  (POST validates topic belongs to course -> 404 and accepts topic_id/quote/
  section_index/color only; returns 201; list returns `{"highlights":
  [asdict...]}`), `PATCH/DELETE /api/highlights/{id}` (PATCH accepts quote/
  color only); `GET/POST /api/courses/{id}/sticky-notes` (POST validates topic
  belongs to course -> 404 and requires quote/note_text; returns 201
  `{sticky_note}`; list returns `{"sticky_notes": [asdict...]}`),
  `PATCH/DELETE /api/sticky-notes/{id}` (PATCH requires note_text);
  `POST /api/courses/{id}/ask {question, topic_id?, thread_id?}` validates course,
  non-empty question (ValueError 400), topic ownership (LookupError 404), optional
  thread belongs to course (404), answers, creates thread if absent (title =
  question[:80]), appends user message and assistant message with citations,
  returns `{course_id, thread_id, thread_title, answer, citations, grounded,
  messages:[user, assistant]}`; `GET /api/courses/{id}/ask/threads` returns
  `{threads}`; `GET /api/ask/threads/{thread_id}` returns `{thread, messages}`
  (LookupError 404).
- Coverage (`courses/coverage.py` + `web/routers/coverage.py`):
  `GET /api/courses/{id}/coverage` returns `{course_id, ...build_coverage_summary}`
  (`topic_count`, `subtopic_count`, `supported_subtopic_count`,
  `unsupported_subtopic_count`, `topics:[{id,title,subtopic_count,source_count,
  question_count,uncited_count}]`; only valid course source ids count toward
  support/source_count; no missing matrix/gaps). `GET
  /api/courses/{id}/coverage/topic/{topic_id}` returns
  `{course_id, topic:{id,title}, sources:[{id,title,kind}], source_ids,
  question_count, subtopics:[{text,covered_by,missing}]}` (404 unknown/
  cross-course topic). The SPA loads the summary only when the Coverage dialog
  opens: counts, unsupported-topic filter, per-topic rows, selected-topic
  summary, and lazily fetches the detailed matrix only while `Detailed matrix`
  is open (8-source window, contained horizontal scroll), with collapsed
  gap-fill/extension generators; no eager full matrix render.
- Duplicate topics (`courses/duplicates.py` + `web/routers/courses.py`):
  `find_duplicate_topics(topics, notes=None, title_threshold=0.84,
  content_threshold=0.45)` normalizes titles with Unicode-aware case-folded
  `[\w+#]+` tokens (preserving `C`/`C++`/`C#` and non-Latin scripts), compares
  SequenceMatcher title similarity and content token Jaccard from
  summary/subtopics plus actual stored note content (summary/key_points/
  sections/examples), and reports reasons `Same normalized title`, `Very similar
  titles`, `Similar titles and content`, or `Similar content with different
  titles` (content-only matches require title similarity >=
  `_CONTENT_TITLE_GUARD=0.45`). Duplicate edges are unioned into connected
  clusters, so 3+ mutually duplicate topics form one group with every id (each
  topic appears at most once); group `title_similarity`/`content_similarity` use
  conservative minimum edge values, representative reason uses priority, and at
  most 10 clusters are returned sorted by strength as `{topic_ids, titles,
  title_similarity, content_similarity, reason}`. `GET
  /api/courses/{id}/duplicate-topics` serves this on demand (course detail no
  longer includes `duplicate_topics`); Materials shows a compact notice opening
  `TopicMergeDialog` (review/preview/content+personal-note modes/confirm/undo).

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
  sticky_notes/bookmarks cascade), renumbers remaining positions; `preview_merge` validates
  both topics and returns read-only per-side counts/note metadata;
  `merge_topics_with_snapshot` rejects self-merge/invalid modes, validates both
  topics, unions subtopics normalized casefold/whitespace with deduped
  coverage/refs, moves questions/stats to target, resolves lesson notes by
  `content_mode` (`combine` dedupes summary/key_points/sections (preserving each
  section's `subtopic`/inline `examples`/`visual_html`/`visual_caption`/legacy
  `diagram`)/legacy examples/gaps/timestamps and keeps manual-edit protection;
  `keep_source`/`keep_target` fall
  back to the other side when chosen is missing), resolves personal notes by
  `personal_notes_mode` (`preserve_both` joins distinct notes with
  `\n\n---\n\n`; keep modes fall back when chosen is blank), moves highlights,
  sticky notes, bookmarks, chat threads, and custom flashcards, merges learner history
  (`topic_views`: earliest `viewed_at` + latest `last_viewed_at`;
  `topic_completions`: earliest completion), deletes source history/source,
  replaces subtopics/positions, and writes a pre-merge snapshot to
  `topic_merge_snapshots` — all in one transaction; `undo_topic_merge` restores
  the snapshot atomically. `update_note` described §7.8;
  `update_question` described §7.9; `delete_question` deletes the question and
  stats while preserving all sessions (drafts and submitted history from
  snapshots) and returns the count of active unsubmitted sessions referencing
  it; `report_question` inserts `question_reports`
  (reason max 500 chars) and flags question in one transaction;
  `replace_note_and_questions` deletes topic questions, upserts note
  `overwrite_manual=True`, inserts questions, and preserves all sessions.
  Route payloads: `PATCH topics/{tid} {title?,summary?}` ->
  `{topic:{id,title,summary}}`; `POST topics/reorder {topic_ids}` ->
  `{topics:[{id,position}]}`; `POST topics/merge/preview {source_topic_id,
  target_topic_id}` -> `{source, target}`; `POST topics/merge {source_topic_id,
  target_topic_id, content_mode?, personal_notes_mode?}` -> `{topic_id,
  merge_id}`; `POST topics/merge/{merge_id}/undo` -> `{ok:true, topic_id}`;
  `DELETE topics/{tid}` -> `{ok:true}`;
  `PUT topics/{tid}/note` uses `model_fields_set` to update only provided fields
  (summary/key_points/sections with optional per-section `id`/`subtopic`/
  `examples`/`visual_html`/`visual_caption`/`diagram`/`blocks` with structured
  `diagram`/legacy examples/legacy diagram/gaps/timestamps, unsafe visual_html
  rejected) -> `{note: _note_json}` (section exports include `id` when present;
  block exports include validated `diagram`); `PATCH /api/questions/{qid}`
  updates provided fields (prompt/options/answer/explanation/legacy difficulty/
  flagged/topic_id/category/objective/objective_id/section/section_id/
  accepted_answers/grading/rubric/option_feedback) -> `{question: _question_json}`
  (question payload includes `section_id`/`objective_id`); `DELETE /api/questions/{qid}` -> `{ok:true,
  affected_sessions}` (404 when missing); `POST /api/questions/{qid}/report {reason?}` -> `{ok:true,
  flagged:true}`; `POST .../topics/{tid}/regenerate?preview=` requires a
  non-blank `{instruction}` (missing/blank -> 400) and calls
  `preview_topic_regenerate`; `preview=true` returns
  `{preview:true, topic:{id, title}, current_note, proposed_note,
  current_questions, proposed_questions}`, otherwise applies proposal
  immediately returning `{note, questions, previous_version}`;
  `POST .../regenerate/accept {note, questions}` validates note summary/non-empty
  question bodies via Pydantic request schemas (origin/type valid, MCQ
  invariants; regenerates `q_` ids when missing/invalid prefix), persists via
  `replace_note_and_questions` (which first snapshots current raw note/question
  rows into `topic_previous_versions`), returns `{note, questions,
  previous_version}`. `GET .../regenerate/previous` returns `{available,
  saved_at}`; `POST .../regenerate/redo` calls `restore_previous_version`, which
  atomically swaps current raw note/question rows with the stored snapshot
  (saving old current as the new single previous snapshot) and returns `{note,
  questions, previous_version}`; 400 when no snapshot exists.
  `CourseRepository.update_metadata`/`update_course` (via `PATCH /api/courses/{id}`)
  patches title/library metadata with omitted-field sentinels, trims/clears
  folder, validates cover colors, and title-cases
  non-empty titles; `CourseRepository.delete` explicitly deletes course-scoped
  `quiz_sessions` before deleting the course.
- Storage (`web/routers/storage.py`): `GET /api/storage` resolves effective
  `data_dir`/`db_path`/`llm_settings_path`/`logs_dir`/`models_dir` (honoring
  `COURSE_ASR_MODEL_DIR`), computes disjoint `database_bytes` (DB + WAL/SHM/
  journal), `media_bytes` (video/audio/PDF suffixes), `models_bytes`,
  `artifacts_bytes`, `logs_bytes`, `total_bytes`, and per-course `bytes`/
  `media_bytes` from source artifact dirs plus referenced uploads (shared blobs
  attributed to each referencing course, counted once globally). `POST
  /api/storage/open` validates `data`/`logs`/`models`/`course` (+ required
  `course_id`; course folder prefers dedicated `data/<course_id>`, else single
  source dir, else data root) and calls injectable `open_in_file_manager`.
  `POST /api/storage/cleanup` supports `logs`, `media` (course-scoped or global;
  preserves uploads referenced by other courses and files outside data root),
  and `artifacts` (course-scoped or global; global skips uploads and removes
  `tmp`), never deletes DB/sidecars/settings/models/learner data, skips
  symlinks/traversal, and returns `{freed_bytes}`.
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
  steps/usage/counts/review_json/finished_at (`review` decoded from nullable
  `review_json` added by migration `035_content_review.sql`, None for legacy/off
  runs), `mark_stale_running_failed(message="Server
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
  (course existence 404; each run includes `review` decoded from
  `build_runs.review_json`) and `GET /api/telemetry/usage`.
- Content-review settings and build integration are documented in §7.17:
  `GET/POST /api/settings` accept/persist `review_mode`/`reviewer_model`/
  `reviewer_thinking`; build requests extend `POST /api/courses/{id}/build` with
  optional per-run review overrides; review-enabled runs add dynamic `review`/
  `repair` stages, route reviewer tasks to an optional distinct adapter, persist
  `review_json`, and append a review summary suffix to completion messages.
  Blocked/failed review attempts persist unpublished `review_drafts`; review
  retry runs synchronously through `BuildManager.retry_review_topic` without
  regenerating sources/notes, and draft list/retry routes expose it.
- BuildManager model validation (`_require_gateway_model`) requires an explicit
  non-empty model (trimmed; empty or literal `"stub"` raises `ConfigError`
  "select a model to build with..."), rejects missing gateway key
  (`ConfigError` naming Settings), and with a real adapter rejects models not in
  the persisted catalog (injected `llm` bypasses only the key/catalog check for
  tests), with available ids in the message. `start_build(course_id, model, ...)`
  uses that explicit model for the run/snapshot and never resolves the saved or
  env default; it begins a persisted run, creates a cancel event, spawns a
  daemon thread; duplicate live thread for the same course returns False.
  `_BuildProgressReporter` forwards 4-arg progress plus cumulative unique
  `report_counts(failed, skipped)`; `_record_build_progress` records per-stage
  completed/total work units (monotonic per stage) and timestamped samples
  (reset when a stage resumes after another stage ran); `_record_build_counts`
  stores `failed_items`/`skipped_items`; `snapshot()` produces
  step states/done/total/percent (complete/failed/cancelled/running/pending;
  failed/cancelled mark only active/completed stages, never a sibling running),
  work-unit totals, overall percent from `work_done/work_total` only once every
  planned stage has a positive total (otherwise monotonic floor; capped at 99
  while non-complete, 100 only when `status == "complete"`), `indeterminate`
  while running with any stage total unknown, `elapsed_seconds`, and
  current-stage `eta_seconds` only after measured positive throughput over >=2
  samples (null otherwise). `_finish_build` publishes
  `build.finished`/`build.failed`/`build.cancelled` and persists finish; complete
  build/regenerate messages append ` Failed topics: <stage "title": reason>...`
  (first 5, then ` (+N more)`) when `BuildReport.failures` is non-empty so failed
  topics and reasons stay visible in the dock/history; cancel sets the event,
  marks `cancel_requested`/"Cancelling build..." snapshot, and publishes it over
  SSE immediately.
  Failure and cancel never clear extraction markers: sources are marked only
  after their topics are merged (`LessonExtractor.mark_sources_saved`), and
  topics whose notes or quiz failed validation/generation stay in
  `topic_pending_work` (both stages for failed notes, quiz stage for failed
  quiz), so the next build resumes only unfinished stages. Mid-build `ConfigError` appends "Pick a current model in Course
  Settings and rebuild." (code string retained for compatibility) and triggers
  catalog sync when using the real gateway.

### 7.17 Content review & repair (`review/`, `courses/build.py`)

> **History note:** an earlier deterministic-correctness checker
> (`notes/correctness.py`) was tried and intentionally removed by developer
> decision; see `docs/DECISION_HISTORY.md` for the false-blocking reasons and
> accepted tradeoff. The review pipeline below is the current contract.

- **Stable references:** `NoteSection.id` (existing) plus `NoteBlock.id` (`b1..bn`
  generated per section after filtering; empty legacy/fallback positional refs
  in reviewer serialization) and `Question.id` let the reviewer/repair target
  individual blocks/questions. Manual note edits (`PUT .../note` and regenerate
  accept) preserve supplied block/section ids and assign deterministic unique
  fallback ids when omitted/duplicate; `block_to_dict` writes `id` only when
  present so legacy payloads stay compact.
- **Structural validation first:** `notes/validation.py::validate_generated_note`
  remains the first gate for fresh notes (meaningful summary/takeaways, one
  usable section per subtopic in order, non-empty teaching blocks, placeholder
  sentinel checks). Structured diagram schema validation also remains in
  `notes/structured_diagram.py`. There is no deterministic content checker.
- **Reviewer prompts/schemas (`llm/prompts.py`, `llm/schemas.py`):**
  `REVIEW_PROMPT_VERSION = "2026-12-30.2"` (content reviewer/repair/verify).
  Reviewer prompts define eight responsibilities (factual correctness,
  beginner understanding, example quality, diagram correctness, educational
  flow, quiz correctness, source consistency, and `source_error`), severity
  behavior, specific-defect-only responses, and private evidence. Source
  material may itself contain factual/mathematical/typographical/conceptual
  errors: the reviewer independently judges correctness, reports those as
  `source_error` with reasoning/proposed correction, and preserves the
  distinction between source fidelity and factual correctness; verification
  independently validates corrections and never rejects them solely because
  they differ from an erroneous source. Issues use a unique stable `issue_id`
  and a structured `targets` array listing every affected location
  (`block` with `section_id`/`id`, `key_point`, `summary`, `question`); one
  logical defect is one issue (legacy singular `section_id`/`block_id`/
  `question_id` fields remain accepted/derived for compatibility; concise
  string target labels are coerced). Builders: `review_messages(topic, lesson,
  quiz, evidence, mode="standard")` (combined), `lesson_review_messages`,
  `quiz_review_messages` (thorough), `repair_messages(topic_title, issue_id,
  issue_json, targets_json, evidence, *, context_text="")` (one atomic
  multi-target repair), `verify_repair_messages(topic_title, issues_json,
  original_targets_json, repair_patches_json, current_lesson, current_quiz,
  evidence, *, verification_round=1)`. Schemas:
  `ReviewTargetSchema`, `ReviewIssueSchema` (issue_id + targets + normalized
  category/severity/confidence + category aliases incl. `source_error`),
  `ContentReviewSchema {status: passed|needs_repair, issues}`,
  `RepairTargetPatchSchema`/`RepairPatchSchema {issue_id, patches, ...legacy
  single-target fields}` (legacy empty-`patches` responses fall back in the
  service; a patch whose schema-defaulted `target_type` is omitted is inferred
  as `summary` or `key_point` when its `target_id` is a `summary`/`key_point:<n>`
  label), `IssueVerdictSchema {issue_id, status:
  resolved|partially_resolved|unresolved|regression|inconclusive,
  remaining_targets, reason}`, and `RepairVerificationSchema {results,
  new_issues}` (no boolean `verified` success path; missing verdicts are never
  success). `NoteBlockSchema.id` preserved. Review lesson serialization
  (`serialize_lesson`) labels `[block_id: summary]`, sections with
  `[section_id: ...]`, blocks with `[block_id: bN]`, and key points as
  `key_point:<1-based index>`; `serialize_quiz` labels each `[question_id: ...]`.
- **Review service (`review/service.py`):**
  `review_topic(topic, note, questions, llm, *, excerpts=None, mode="standard",
  manual_note=False, manual_question_ids=()) -> TopicReviewOutcome(note,
  questions, issues_found, issues_corrected, unresolved, blocked, review_calls,
  repair_calls, verification_calls, skipped_manual)`:
  1. Manual note → returns unchanged with `skipped_manual=True` and no calls.
  2. Calls the AI reviewer only: standard makes 1 combined `review` call;
     thorough makes separate lesson+quiz `review` calls (2). Issues are
     normalized through `ReviewIssueSchema`; same-problem duplicates merge
     targets/evidence, while distinct defects on the same target remain separate.
     Suggestions are discarded (never counted/repaired/reported).
  3. Every target is validated against the current lesson/quiz (blocks require
     section+unique block match; no inference from prose). Invalid target refs
     mark the issue unresolved without repair. Protected questions
     (`manual_question_ids` or flagged/edited) prevent auto-repair of an issue
     targeting them and add a manual-preservation note.
  4. Repair: critical+major logical issues in standard, plus minor in thorough;
     sorted critical first; at most `MAX_TOPIC_REPAIRS=4` logical issues and
     `MAX_TOTAL_TARGET_PATCHES=12` target patches per topic
     (`MAX_REPAIR_ROUNDS=2`). Overlapping target sets reject the later issue as
     a conflict. Each logical issue gets one `review_repair` call covering all
     its targets; all patches are validated atomically on a working copy
     (exact target coverage, block type/fields/visual_html safety, question
     invariants via `to_question`; unchanged valid patches are kept) before
     commit. Repair failures become unresolved; no partial group applies.
  5. Verification: batched `review_verify` call per round receives original
     findings, original target content, proposed corrections, complete current
     lesson and quiz, and source evidence. Results map by explicit `issue_id`;
     missing/duplicate/unknown verdicts are inconclusive, never success.
     `resolved` keeps the group; `partially_resolved` reverts only listed
     remaining targets and queues a follow-up repair; `unresolved` reverts and
     retries the group once; `regression` reverts only that issue’s group;
     inconclusive/missing verdicts re-verify once; final failure reverts only
     that group with `verification_failed` note. `new_issues` are never
     auto-repaired in the run and never revert unrelated verified corrections,
     but non-suggestions are reported (a new critical issue blocks, and a
     repeated issue reopens a previously corrected finding). Maximum
     `MAX_VERIFICATION_ROUNDS=2`. There is no deterministic re-check and no
     prose/reference fallback matching.
  6. Any unresolved critical issue → `blocked=True`, returns original note/
     questions with `issues_corrected=0` and all unresolved issues (critical
     kept; corrected others annotated with blocked note). Otherwise returns
     repaired content, corrected logical issue count, and unresolved issues.
  `build_review_report(mode, reviewer_model, outcomes)` aggregates per-topic
  outcomes into `{mode, reviewer_model, reviewed_topics, skipped_manual_topics,
  issues_found, issues_corrected, unresolved_count, unresolved:[{topic_id,
  topic_title, issue_id, targets, legacy refs..., category, severity, problem,
  observed, expected, confidence?, suggested_action?, note?,
  verification_failed?}], by_severity, by_category (unresolved logical issues),
  review_calls, repair_calls, verification_calls, blocked_topics}`.
- **Routing (`review/routing.py`):** `RoutedReviewLLM(primary, reviewer=None)`
  sends tasks in `REVIEW_TASKS={"review","review_repair","review_verify"}` to
  the optional reviewer adapter (else primary), delegates `embed` to primary,
  resolves model/thinking on the serving adapter, and exposes deep-copied summed
  `usage_by_task` across both adapters.
- **Build orchestration and drafts (`courses/build.py`,
  `storage/repos/review_drafts.py`):** `CourseBuilder` has `review_mode` (`off`
  default; `configure_review(mode, reviewer_model)` / `set_review_mode`),
  optional injected `review_drafts: ReviewDraftRepository`, and
  `BuildReport.review`. With review `off`, stages and behavior are unchanged.
  With review enabled, before notes/quiz generation the builder snapshots
  existing notes/questions in the run context; after quiz it runs
  `_review_content(course_id, touched)` over touched topics with stored
  notes/subtopics: prepares notes/questions/manual flags/excerpts on the main
  thread, runs `review_topic` per topic in parallel workers (`_PARALLEL_CALLS`),
  emits `review` progress (`Reviewing content (n/total)`), catches per-topic
  `CourseGeneratorError` as review failures, then emits `repair` progress
  (`Applying corrections (n/total)` or `No corrections needed`). Commit on the
  main thread: skipped manual topics untouched (and stale drafts deleted);
  blocked topics save the attempted generated note/questions to
  `review_drafts` with `{mode, status:"blocked", issues}` BEFORE rollback,
  restore pre-build note/questions (upsert previous note or
  `NotesRepository.delete`, restore prior questions with old lesson hash),
  record failure `review "<title>": unresolved critical issue(s)`, mark pending;
  per-topic review-stage errors and invalid reviewed output also save a draft
  (`{mode, status:"error", error, issues:[]}`) and roll back/delete published
  generated content, record failure, and mark pending so unverified content is
  never published. Successful changes validate the reviewed note
  (`validate_generated_note`), upsert note, refresh generated question rows/
  lesson hashes (`delete_for_topic preserve_manual=True` then `add_many` with
  new hash) and preserve manual/answered rows, then delete any stale draft.
  `retry_review_topic(course_id, topic_id)` requires review enabled and a saved
  draft, refuses to overwrite a manually edited published note, computes
  protected question ids from `replaceable_ids` (answered/edited/flagged) and
  passes them to `review_topic`; blocked/error retries update draft metadata and
  leave published content untouched; success validates and promotes reviewed
  note/questions (preserving manual/answered rows), deletes the draft, clears
  `notes`+`quiz` pending work, and returns `{ok: True, blocked: False, topic_id,
  note, questions, issues_found, issues_corrected, unresolved}` (or
  `{ok: False, blocked, topic_id, unresolved|error}`).
  Outcomes aggregate across batches in run context and `BuildReport.review` is
  built when review enabled (None when off); `regenerate` reviews all touched
  topics the same way. Completion messages append
  `Review: N topics reviewed, M issues corrected, K require attention.`,
  blocked-topic count, and when blocked topics rolled back content a
  `Saved after rollback: X notes, Y questions (N blocked topics).` suffix so
  generated counts are not confused with persisted totals.
- **Settings/API/build request:** `StoredLLMSettings` adds `review_mode`,
  `reviewer_model`, `reviewer_thinking` in `data/llm_settings.json` (legacy JSON
  loads None; `save_stored_llm(..., review_mode=..., reviewer_model=...,
  reviewer_thinking=...)` with `_KEEP` sentinel preserves omitted/None values,
  empty clears, explicit `off` persists). `GET /api/settings` adds
  `review_mode` (default `standard` when unset so the UI enables review by
  default), `reviewer_model` (nullable), `reviewer_thinking` (default `off`).
  `POST /api/settings` accepts optional same fields: omitted keeps, `review_mode
  ""` stores `off`, valid values `off|standard|thorough`, invalid 400;
  `reviewer_model ""` clears; `reviewer_thinking` valid
  `off|low|medium|high|xhigh` or `""` clears; blank `api_key` keeps key and
  omitted `model`/blank `thinking` keep values so reviewer-only saves work.
  `POST /api/courses/{id}/build` accepts `review_mode`, `reviewer_model`,
  `reviewer_thinking`; `BuildManager.start_build` accepts keyword overrides,
  resolves mode request→explicit stored→off, validates mode/thinking and
  distinct reviewer model against the gateway catalog, and stores the effective
  mode in the live progress entry. When review is enabled and reviewer
  model/thinking differs from the primary build adapter (and no test adapter is
  injected), BuildManager creates a dedicated reviewer adapter via `new_llm` and
  wraps both in `RoutedReviewLLM`; otherwise review shares the primary adapter.
  `BuildManager` configures the builder's review mode/reviewer label, persists
  `report.review` in `build_runs.finish(..., review=...)`, and exposes
  `review` on history rows. Progress plans include `review` (“Reviewing
  content”) and `repair` (“Applying corrections”) only when review is enabled
  (`_BUILD_REVIEW_STAGE_ORDER` = extract/merge/outline/notes/quiz/review/repair;
  `_REGENERATE_REVIEW_STAGE_ORDER` = notes/quiz/review/repair); disabled plans
  keep the existing 5/2 stages.
- **Persistence/report/drafts:** migration `035_content_review.sql` adds
  nullable `build_runs.review_json`; `BuildRunRepository._from_row` returns
  `review` (decoded JSON or None) and `finish(review=...)` writes it. History
  API `/api/courses/{id}/builds` returns each run's compact review report for
  the expandable Build history UI; reviewer token usage is included in
  `usage_json` under review task names via `RoutedReviewLLM.usage_by_task` and
  surfaced by `/api/telemetry/usage` (no separate dollar-cost source exists;
  usage is token based). Migration `036_review_drafts.sql` adds `review_drafts`;
  `ReviewDraftRepository` (`save` upsert preserving `created_at`, `get`,
  `list_for_course` newest-first, `delete`) round-trips full `Note`/`Question`
  JSON losslessly (sections/blocks/diagram/examples/feedback/rubric/provenance/
  manual markers) and cascades on topic/course deletion. `AppContainer`
  exposes `review_drafts`, `new_builder` injects it into `CourseBuilder`, and
  `BuildManager.retry_review_topic(course_id, topic_id, *, model="",
  review_mode="", reviewer_model="", reviewer_thinking="")` resolves stored/
  request config (400 when disabled/invalid), uses `RoutedReviewLLM` for a
  distinct reviewer model/thinking, and delegates synchronously. Routes:
  `GET /api/courses/{id}/review-drafts` and `POST
  /api/courses/{id}/topics/{topic_id}/retry-review` (404 unknown course/topic/
  missing draft; 400 disabled/invalid config; 200 builder result with note/
  questions serialized).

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
| Model source | `/settings` stored model → `COURSE_LLM_MODEL`/default; task overrides `COURSE_MODEL_<TASK>` for segmentation/merge/notes/quiz/validation/explain/embed (plus `task_models["ask"]` if set programmatically); review-enabled builds route `review`/`review_repair`/`review_verify` tasks to an optional distinct reviewer model/thinking adapter via `RoutedReviewLLM`; IDs validated against stored `gateway_models` catalog |
| Session header | `x-opencode-session: ses_course_generator` only when base host is `opencode.ai` or `*.opencode.ai`; omitted otherwise |
| Model discovery | `GET /v1/models` fetched at startup, on settings save (when a key is present), and on explicit `POST /api/settings/models/refresh`; opening Settings/Generate or the course page never triggers a network refresh. Reconciled into `gateway_models` (insert new, delete removed; never wiped on failure). Catalog sync never rewrites `data/llm_settings.json`; an absent saved model is shown as "No model selected" with `configured: false`, the SPA filters it out of pre-selection/fallback prompting, and build requests must send an explicit listed model. Views/validation read SQLite; GatewayLLM falls back to lazy discovery once if no stored catalog; `GET /api/settings` also exposes enriched chat `model_catalog` metadata |
| Usage | Per-task token totals accumulated from chat/embedding response `usage` (`usage_by_task`); `RoutedReviewLLM.usage_by_task` combines primary + reviewer adapters (review/repair/verify tasks under their task names); `BuildManager` copies this on build finish into `build_runs.usage_json` (aggregated by `/api/telemetry/usage`); no `/v1/usage` call exists |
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
  `ConfigError`; exhausted → `TransientError`. Default request timeout 300 s
  (5 min; `COURSE_LLM_TIMEOUT_S`) from the httpx client; `_request` only passes
  a per-request `timeout` when explicitly given (catalog discovery), never
  `timeout=None`, so completion and embedding calls inherit the client timeout
  instead of disabling it. Failed transport attempts report the httpx exception
  class (e.g. `ReadTimeout`), method/path, attempt count, and elapsed time in
  both the retry warning and the final `TransientError`.
- Unknown model check: stored catalog or lazy discovery; unknown id raises
  `ConfigError` listing available ids (discovery failure logs warning and
  proceeds rather than blocking every call).
- Embeddings use same client/key, model resolved from task "embed" override or
  `embed_model` (default `text-embedding-3-small`), returns one vector per input
  (mismatch/malformed → `TransientError`).
- Never logs keys/headers; `x-opencode-session` omitted off OpenCode hosts.

## 9. Prompt contracts

Prompts are versioned code in single module `llm/prompts.py`:
`PROMPT_VERSION = "2026-12-30.1"` (notes/quiz/extraction etc.),
`REVIEW_PROMPT_VERSION = "2026-12-30.2"` (content reviewer/repair/verify);
builders return `Sequence[Message]`: `content_topics_messages`,
`batch_content_topics_messages`, `topic_match_messages`, `merge_messages`,
`merge_batch_messages`, `same_topic_messages`, `notes_messages`,
`quiz_messages`, `outline_messages`, `explain_messages`,
`diagram_repair_messages`, `visual_repair_messages`, `ask_course_messages`,
`review_messages`, `lesson_review_messages`, `quiz_review_messages`,
`repair_messages`, `verify_repair_messages`.
Bump `PROMPT_VERSION` for contract/prompt changes; extraction markers, notes
prompt_version, explanations cache key all use it. `diagram_repair_messages`
(legacy Mermaid, schema `DiagramSchema`), `visual_repair_messages` (HTML visual,
schema `VisualSchema {visual_html, visual_caption}`), and `ask_course_messages`
(`AskCourseSchema`) are focused helpers; the notes prompt now requires one
section per numeric `MAJOR SUBTOPICS` item with a model-chosen ordered `blocks`
array (paragraph/code/output/callout/table/example/optional visual/self_check;
visual HTML obeys the same safety contract and is used only where it genuinely
helps), substantive non-visual teaching content in every section, no placeholder
sentinel text, paired `--diagram-*` token/readability guidance for optional
visuals (accent-contrast ink on filled accents, >=12px labels, SVG pairs,
light/dark-safe surfaces, vertical narrow flows), teaching-quality guidance,
summary last, complete-note updates, versioned structured diagram guidance
(four kinds `flow`/`sequence`/`step_trace`/`ring`, semantic `tone`, preserved
original labels, custom HTML fallback), and generic teaching-sequence rules
(one idea at a time, early concrete examples without quotas, consistent numbers
and scenario values across prose/visual/self-check); subject-specific hash-ring
and token-bucket examples moved to `domain/teaching.py` system-design guidance,
so `PROMPT_VERSION` is `2026-12-30.1`. `_VISUAL_REPAIR_SYSTEM` carries
the same paired token/readability constraints and forbids light-only literal
surfaces/faded essential text. Notes user
messages include a
`TEACHING STRATEGY: <label> - <guidance>` line (from `domain/teaching.py`)
followed by `TOPIC: <title>` + `EVIDENCE:`; evidence starts `SOURCE CONTENT:`
(full transcripts/OCR/chunks), lists numbered `MAJOR SUBTOPICS (create exactly
one section per item in this order, echoing each text verbatim in subtopic):`,
and appends `LEARNING OBJECTIVES:` / `PREREQUISITES:` when present; existing
notes append `EXISTING NOTE:`/`REWRITE INSTRUCTION:` blocks and ask for the
complete updated note, not a diff. On semantic validation retry,
`notes_messages(..., validation_errors=[...])` appends `PREVIOUS ATTEMPT
REJECTED VALIDATION:` with each specific defect and a repair instruction. Each
note is generated with one `notes_messages` call per topic; no multi-topic batch
prompt exists. Each quiz
set is generated with one `quiz_messages` call per topic; the prompt includes a
`LESSON:` block (rendered finished note with stable `[section_id: …]` markers)
before `EVIDENCE:` (learning objectives carry `[objective_id: …]`) and asks for
lesson-grounded questions with 4-option feedback objects, answer-cue reduction,
accepted objective short answers/rubric grading, stable section_id/objective_id
metadata, sparse balanced true/false, and no difficulty scores. Coverage retries
append a `COVERAGE RETRY:` target block listing only uncovered objectives/
sections.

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
      "learning_objectives": ["Explain how modules export packages."],
      "prerequisites": ["Packages and Classpath"],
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
`research_terms` accepts `lookup_terms`/`unknown_terms`/`unclear_terms`;
`learning_objectives` aliases `objectives`/`goals`; `prerequisites` aliases
`prereqs`/`requires`.

Topic merge output (`TopicMergeSchema`):

```json
{
  "title": "Compression basics",
  "summary": "Two or three sentences merging all sources.",
  "learning_objectives": ["Explain dictionary compression."],
  "prerequisites": ["Binary representation"],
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
subtopics `points`/`claims`/`sub_topics`; learning_objectives `objectives`/
`goals`; prerequisites `prereqs`/`requires`; subtopic text `name`/`title`/
`point`/`claim`/`subtopic`; covered_by `src`/`sources`/`source_ids`/`covered`
(string coerced to one-item list); refs `references`/`citations`; batch item key
`key`/`topic_id`/`topic`/`id`; batch topics `items`/`results`; batch schema
requires the exact JSON shape in prompt. `same_topic_messages` returns
`SameTopicSchema {same_topic: bool}`; batch match proposals return
`TopicMatchSchema {matches: [{source_topic_id, course_topic_id}]}`.

Outline output (`OutlineSchema`): `{"topic_ids": [...]}` ordered list; validated
as an exact permutation of course topics (same length and set) AND as respecting
every resolvable prerequisite edge (prerequisite title matched to topic title by
normalized text), else fallback deterministic topological order.

Notes output (`NotesSchema`; `sections` required min_length=1, each section
carries `subtopic` + `heading` + ordered `blocks` (plus legacy `body`/`visual_html`/
`visual_caption`/`examples`/`diagram` accepted for old models/rows and explicit
per-block fields); field order puts `summary` last; legacy top-level `examples`
default [] and `diagram` optional remain accepted for old models/rows; loose
string example/block values are coerced but `sections` entries must be objects
(bare string sections are rejected by Pydantic, no `Overview` coercion);
`topic` optional default ""; `key_points` default []; legacy
`gaps`/`timestamps` accepted but discarded):

```json
{
  "topic": "Compression basics",
  "sections": [
    {
      "subtopic": "Dictionary compression",
      "heading": "How dictionary compression works",
      "blocks": [
        {
          "type": "paragraph",
          "text": "Multi-paragraph explanation in the model's own words..."
        },
        {
          "type": "example",
          "title": "Small payload trade-off",
          "variant": "worked",
          "text": "```python\nzlib.compress(payload, level=6)\n```\nGzip's small dictionary wins on short responses."
        },
        {
          "type": "visual",
          "visual_html": "<div class=\"cmp\"><div class=\"box\">Input</div><div class=\"arrow\">-&gt;</div><div class=\"box\">Dictionary</div></div><style>.cmp{display:flex;gap:8px;align-items:center}.box{padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--surface-2)}</style>",
          "visual_caption": "Input flows through the shared dictionary."
        },
        {
          "type": "self_check",
          "question": "Which payload benefits most from gzip?",
          "answer": "A short response with few repeated phrases."
        }
      ]
    }
  ],
  "key_points": ["..."],
  "summary": "Written last: two or three sentences giving the big picture."
}
```

`NoteBlockSchema` also carries optional `id` (stable block id) and validated
`diagram`; `type` accepts paragraph/code/output/callout/table/example/
visual/self_check and common aliases normalized by `domain.note_blocks`
(definition/analogy/observation/common_mistake/counterexample/tip/note →
callout; worked_example → example; checkpoint/exercise → self_check).
`DiagramSchema` (legacy Mermaid): `{kind: str="flowchart", mermaid: str, caption: str=""}`.
`VisualSchema` (HTML visual repair): `{visual_html: str, visual_caption: str=""}`.
Structured diagram schema: version 1 `flow`/`sequence`/`step_trace`/`ring`
(`notes/structured_diagram.py`, mirrored hosted) with optional semantic `tone`
on flow nodes/sequence messages; content-review schemas are
`ReviewTargetSchema`, `ReviewIssueSchema` (`issue_id`, multi-target `targets`,
normalized category/severity/confidence incl. `source_error`, compatible legacy
refs), `ContentReviewSchema {status, issues}`, `RepairPatchSchema` (multi-target
`patches` + legacy single-target fields), `IssueVerdictSchema`
(`issue_id`, canonical status aliases, structured/string `remaining_targets`),
and `RepairVerificationSchema {results, new_issues}` (no boolean `verified`
path; missing verdicts never succeed).
Validation per section 7.8 (security/size + visual repair retry or legacy Mermaid
structural repair retry; drop only the invalid visual/block if still invalid),
then strict semantic validation of the final normalized note
(`validate_generated_note`) with up to two repair retries before persistence or
quiz scheduling. Legacy stored rows remain readable without the strict gate.

Question output (`QuestionSchema`):

```json
{
  "type": "mcq",
  "prompt": "Why does gzip beat brotli on short responses?",
  "options": [
    {"text": "Lower CPU cost", "feedback": "Correct: gzip's smaller dictionary costs less CPU."},
    {"text": "Higher compression ratio", "feedback": "Brotli usually wins on ratio, not gzip."},
    {"text": "Better dictionary", "feedback": "Brotli has the richer dictionary."},
    {"text": "Smaller window", "feedback": "Both use modest windows; CPU is the deciding factor."}
  ],
  "answer": "Lower CPU cost",
  "accepted_answers": [],
  "explanation": "Brotli's stronger dictionary and window cost more CPU on tiny payloads.",
  "difficulty": 2,
  "category": "analysis",
  "objective": "Choose compression by workload.",
  "section": "Dictionary compression",
  "grading": "exact",
  "rubric": []
}
```

`type` default `"mcq"`; `options` default `[]` accepting plain strings or
`{text, feedback}` objects; `answer` default `""` with aliases `correct_answer`/
`correct`/`answer_text`; `accepted_answers` aliases accepted/alternatives/
also_accept; `category` aliases cognitive_category/skill; `objective` aliases
learning_objective/objective_id; `section` aliases related_section/
section_heading/section_id/subtopic; `grading` exact/rubric; `rubric` aliases
rubric_points/self_assessment; `explanation` default `""`; `difficulty` default
2; unlisted fields (including stray `source_ref`/citations) ignored.
Missing/unmatched answer, MCQ without exactly 4 distinct options, empty prompt
or explanation, or >8-word exact short answer drop only that question; rubric
short answers require a non-empty rubric and are marked for self-assessment
instead of string matching. `QuizSchema {questions: [...]}` is the response
schema; no batch quiz schema exists. Stub LLM (`tests/support/stub_llm.py`)
emits blocks, 4-option feedback MCQs, objectives/prerequisites, and parses
prompt marker tokens for offline tests; production prompts never depend on stub
behavior.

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
  timeout_s: 300                                    # COURSE_LLM_TIMEOUT_S (5 min)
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
  weak_topic_accuracy_pct: 90.0                     # COURSE_WEAK_TOPIC_THRESHOLD (0-100, clamped)
  web_research: false (true from_env)               # COURSE_WEB_RESEARCH
  max_upload_bytes: 536870912                       # COURSE_MAX_UPLOAD_MB (default 512 MB)
```

Model IDs are validated against the persisted `gateway_models` catalog when
available; an unknown ID raises `ConfigError` with available ids. UI settings
precedence: stored `data/llm_settings.json` values override env for key/model/
thinking; saving a new key syncs the model catalog and clears cached
explanations. `data/llm_settings.json` also stores `review_mode`
(`off|standard|thorough`), `reviewer_model` (nullable override), and
`reviewer_thinking` (`off|low|medium|high|xhigh`); `GET /api/settings` defaults
unset `review_mode` to `standard` for the UI while build requests without an
explicit/saved mode stay `off`.

## 11. Caching and persistence boundaries

| Cache/data | Key / behavior |
|---|---|
| LLM responses | none — every gateway call goes live (no response cache; `llm_cache` dropped by 009) |
| Gateway model catalog | `gateway_models` table persisted; reconciled at startup, when Settings are saved with a key, and on explicit Refresh (never on opening Settings/Generate/course pages); failed fetch leaves prior rows |
| Artifact files | `artifacts(source_id, kind)` path+sha256 for captions/audio/video/PDF (keyframes reserved, not persisted); media files re-probed before reuse (uploads' own files exempt) |
| Extracted topics | ephemeral in-memory per build; source `metadata_json` markers store `prompt_version`; markers from any version count as extracted while the course has topics |
| Web subject reference | per `CourseBuilder` dict keyed by meaningful subject or `"__content__"`; model term lookups via `lookup()` uncached |
| Merged topics | stable topic ids; only matched/touched topics regenerate; brand-new topics stored directly; curation edits/reorder/merge persist in DB |
| Topic previous versions | `topic_previous_versions` stores one last-version raw snapshot per topic (notes + questions rows) before accepted regeneration; Redo swaps current and stored snapshot atomically (only current + last kept) |
| Notes | upsert by `topic_id`; regenerated when touched, missing, or prompt_version outdated; manual edits (`edited_at`) excluded before LLM calls, skipped by upsert unless `overwrite_manual=True` (curation `save_manual`, accepted regeneration, or blocked-review rollback), and skipped by content review; block ids persist in sections JSON |
| Questions | exact unique `content_hash` (course-scoped) in DB + best-effort embedding cosine dedupe (>=0.9) against bank; edited/flagged/answered rows preserved by touched-topic deletion and content-review repairs; reviewed note changes refresh lesson hashes for generated questions |
| Review drafts | `review_drafts` stores one unpublished attempted `Note` + `Question` list + review metadata per blocked/failed topic (migration 036); saved before rollback, updated/kept on blocked/error retry, deleted on successful promotion or manual-note skip; cascade-deleted with topic/course; never part of course exports/backups |
| Explanations | `(question_id, style, answer_hash, prompt_version)`; cleared on settings save only when API key or model changes (prompt version constant) |
| Sessions | persisted `scope_json` (course + optional topic_ids/mode/question_ids; legacy `mode:"due"` accepted), frozen `scope_kind`/`scope_label`/`question_bank_size` (026), seed, question ids, option permutations, submitted answers + `submitted_at`, `draft_answers_json`, navigator `current_index`/`flags_json`, server `timer_expires_at` (from `timer_seconds`), immutable `results_json` snapshot `[{question, chosen, correct}]` on first submit, and persisted first-submit `newly_mastered_topic_ids_json` (027; NULL legacy rows = []); submission is answers-only (legacy `confidence`/`ratings` payload fields ignored; mastery lives in `question_stats`, no review state scheduled/stored); resubmission returns stored snapshot + `newly_mastered_topic_ids: []` without clearing stored ids; GET results replays snapshot + persisted newly-mastered ids; legacy rows without snapshot re-grade |
| Spaced repetition / flashcards | SM-2 columns on `question_stats` keyed by `question_id` + daily `study_activity` are retained legacy (written only by explicit `/api/reviews/*` routes, never auto-scheduled on submit); `flashcard_stats` keyed by deterministic or `custom:<id>` card id with course FK holds self-paced self-assessment state (`last_rating`/`repetitions` feed Needs review/Unseen filters); `custom_flashcards` rows persist selection-created cards; no cache of LLM output |
| Annotations / chat | `highlights` per course/topic store quote/color only (five-color SPA palette with legacy alias normalization); overlapping `POST /highlights` ranges replace/trim/split old rows and `POST /highlights/remove` erases a range with the same transactional split/trim/delete rules (targeted `highlight_ids` trim any-length edge overlap across sections; untargeted fallback keeps the 8-char floor) and returns `{removed}`; `sticky_notes` store separate quoted-passage `note_text` with timestamps (migration `034` migrated legacy highlight notes and dropped `highlights.note_text`); `chat_threads` + `chat_messages` persist grounded ask history and citation JSON; no external sync |
| Bookmarks | SQLite `bookmarks` `(course_id, topic_id)`; legacy localStorage `cg-bookmarks:<courseId>` merged once then removed; included in JSON dump `/2` |
| Topic views / completions / personal notes | SQLite `topic_views` (`viewed_at` first + `last_viewed_at` latest via `POST .../view`), `topic_completions` (manual reading completion via `PUT .../read` and legacy `/complete`, no mastery change), `topic_personal_notes` (one up-to-100k note per topic via `GET/PUT .../personal-note`); all cascade on topic/course delete and are part of the JSON backup (`learner`) |
| Library metadata / reports / custom cards | `courses.favorite`/`pinned`/`folder`/`cover_color` via `PATCH /api/courses/{id}` (favorite/pinned/folder/cover_color included in the `/2` `learner.library` backup); `custom_flashcards` via `POST .../flashcards/custom` (included in `/2` `learner.custom_flashcards` with re-keyed ids); `question_reports` + `questions.flagged=1` via `POST /api/questions/{qid}/report` stay local and are not in the dump |
| Global search | SQLite `search_index` FTS5 virtual table kept current by triggers through the indexed `search_index_lookup` rowid map (migration `024`); rebuilt via `SearchRepository.rebuild()`; no separate search cache |
| Build progress | in-memory `BuildManager._progress` keyed by course (mode build/regenerate, effective `review_mode` selecting 5/2 or 7/4 stage plans incl. `review`/`repair`, per-stage `{done,total,samples,message,updated_ts}` + `current_stage`, work-unit `work_done`/`work_total`, monotonic `progress_floor` percent = `work_done/work_total` only when every planned stage total is known and capped 99 until complete (100 only complete), `indeterminate` while running with any stage total unknown, `elapsed_seconds`, sampled current-stage `eta_seconds` reset on stage resume, effective `model`, error, `cancel_requested`, status running/complete/failed/cancelled with terminal sibling stages failed/cancelled, cumulative unique `failed_items`/`skipped_items` from real failures/skips and skipped manual review notes, and complete messages that append `Failed topics: <stage "title": reason>...` and review summary from `BuildReport.failures`/`review`; snapshots returned by `/api/builds/active` for 25 s, pruned after 600 s; cancel events in `_cancel_events`); persisted `build_runs` rows carry status/steps/usage/counts/review_json and history survives restart; stale `running` rows marked failed on boot |
| Live events | in-memory `EventBroker` per-subscriber queues only (default 100, drop-oldest); no replay/persistence; SSE heartbeat 15 s |
| Full-course backup | Study-content JSON dump/import (`export/json` / `POST /api/courses/import`), format `/2` includes bookmarks plus session frozen `results`/`newly_mastered_topic_ids`/`current_index`/`flags`/frozen scope/bank/timer, question stats `last_correct`/`last_seen_at`, and learner view `last_viewed_at`; `/1` supported; restores course/sources/segments/topics/notes/questions/stats/sessions/bookmarks and the `learner` section with re-keyed ids and remapped snapshot question ids, persisted newly-mastered topic ids, and legacy retry `question_ids` in scope; omits build_runs, Ask chats, question_reports, uploaded files, and playlist-batch progress |
| SPA local preferences | `cg-theme-mode` System/Light/Dark/Dark Glass + legacy `cg-theme` theme; `cg-reader-prefs` reader size/font; `cg-library-view` Grid/List library view; `cg-create-prefs` remembered create-course advanced options/last source type; `cg-scroll:<courseId>` per-topic anchored reading position (`{ratio?, sectionId?, sectionIndex?, sectionRatio?}`) with legacy ratio fallback; `cg-topic-groups:<courseId>` collapsed curriculum chapter groups; `cg-source-dock` source player side/bottom dock; `cg-practice:<courseId>` practice pool/size/topic selection/feedback/timed; `cg-session-mode:<sessionId>` sessionStorage feedback mode; `cg-session-timer:<sessionId>` is still written when a timed session starts as a legacy fallback marker/seconds (server `timer_expires_at` is primary); `cg-reported:<questionId>` reported-question marker; `cg-celebrated:<sessionId>` sessionStorage mastery celebration marker; `cg-last-visited:<courseId>` last opened course/topic; `cg-select:<courseId>` playlist items/url/selection in sessionStorage; `results:<sessionId>` sessionStorage result cache `{results,newly_mastered_topic_ids}` (server answers are source of truth); legacy `cg-bookmarks:<courseId>` removed after SQLite migration; legacy `cg-confidence:<sessionId>` / `cg-review-rating:<sessionId>` keys are no longer read or written (old entries remain inert); `cg:new-course`, `cg:open-command`, and `cg-toggle-theme` are window events, not storage |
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
| `LookupError` | missing course/source/session/question/topic/highlight/sticky note/chat thread/flashcard/playlist; cross-course topic for complete/personal-note/custom flashcard; missing question on report | web exception handler returns 404 JSON under `/api/`, redirect SPA otherwise; cross-course ownership checks raise LookupError |
| `StarletteHTTPException` | unknown API route (404), model refresh failure (502), missing refresh key (400), wrong method | `/api/*` returns JSON `{"detail": exc.detail}` preserving real messages (`"Not found."` fallback only when detail empty); unknown non-API 404 serves SPA shell with status 404; legacy `/settings`, `/courses/...`, `/sessions/...` redirect into `/app` with query preserved |
| `ValueError` | domain validation/web bad input (empty title, invalid selection/upload extension/range, bad explanation style, no questions for scope, empty ask question, empty highlight quote, empty sticky-note quote/text, invalid curation title/note summary/MCQ patch/reorder permutation, missing PDF header/invalid export format, invalid cover color/folder type, duplicate YouTube add/select, personal note over 100,000 chars, blank custom flashcard front) | web handler returns 400 `{"detail": ...}` |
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
                           # (incl. legacy diagram repair and HTML visual repair),
                           # prompts (per-subtopic coverage/ordered blocks/optional
                           # visuals/strategies/summary-last + diagram token
                           # guidance + reviewer/repair/verify prompts), visual_html safety/size validator,
                           # stable block ids, structured diagram schema/render, multi-target review
                           # service/routing/prompts/settings (source_error, explicit verdicts, bounded
                           # follow-up rounds, selective revert, legacy compatibility), review_drafts
                           # repository round-trip/upsert/cascade, prompt cleanup (subject examples in
                           # teaching strategy),
                           # test_render_diagram.py (diagram token contrast,
                           # caption decode, render normalization/scoping),
                           # per-subtopic notes schema/legacy fallback tests,
                           # ordered block codec/renderer tests,
                           # prerequisite topology, adaptive quiz/assessment tests
  integration/             # Fake-backed repos/build/worker/web tests (tmp SQLite,
                           # StubLLM/fake YouTube/transcriber/fetcher/clock):
                           # test_learning_flow.py, test_progress_scopes.py (scope
                           # classification, scope-aware stats/topic quiz/all-topic
                           # normalization/history cap, unassigned totals,
                           # persisted single-topic scopes surviving topic delete/merge),
                           # test_progress_v2.py (accuracy/weak/mistakes/views/
                           # submission ordering/frozen scope/timer/newly-mastered
                           # persistence+GET replay, legacy retry import),
                           # test_session_runtime_v2.py (concurrent submit stats-once,
                           # immutable snapshots across edit/delete, server timer lock/
                           # late-draft grading, shuffle flags, unassigned/explicit scope,
                           # exact backup timestamps/snapshots), test_topic_merge_v2.py
                           # (preview contract, combine/keep modes, atomic rollback,
                           # snapshot undo, delete-question affected_sessions),
                           # test_duplicates_coverage_v2.py (Unicode/C++/C# normalization,
                           # note-content reasons, conservative cluster scores, on-demand
                           # duplicate endpoint, coverage summary/topic detail),
                           # test_storage_api.py (paths/breakdown/course usage, open
                           # targets, safe logs/media/artifacts cleanup), test_course_library.py
                           # (library PATCH/list/detail metadata, delete session cleanup,
                           # manual read/complete aliases, merge history transfer,
                           # personal notes, last_studied/reading minutes/manual_notes,
                           # detail notes-once reuse, snapshot progress history),
                           # test_build_progress_v2.py (work-unit percent/cap/indeterminate/
                           # ETA reset/cancel SSE/terminal sibling states/counts + review/repair stages),
                           # test_review_build.py (multi-target review/repair/verify, manual preservation,
                           # blocked rollback, reviewer model routing/usage/report history),
                           # test_review_drafts.py (blocked/error drafts, retry promotion/manual-note/
                           # protected-question guards, draft list/retry-review HTTP routes),
                           # test_stable_block_ids_api.py, test_review_settings.py
                           # (settings store/API review fields), test_notes_validation_build.py,
                           # test_quiz_history.py (immutable snapshots on edit/delete/
                           # regenerate, draft navigator state, question reports,
                           # mistakes endpoint, custom flashcards, build stage/elapsed/
                           # ETA snapshot, duplicate YouTube rejection, dump/import
                           # snapshot+navigator/scope/timer/views remap), test_phase4_features.py
                           # (reviews/flashcards/highlights/sticky notes/ask/coverage/PDF inspect/
                           # Range/playlist sync/exports/bookmarks), test_curation.py,
                           # test_events_history.py, test_build_runs.py, test_search.py,
                           # test_spaced_repetition.py, test_annotations_chat.py,
                           # test_bookmarks.py, test_ask_course.py, test_new_sources.py,
                           # test_pdf_ocr.py, test_notes_sections_api.py (per-section
                           # subtopic/examples/diagram API persistence, manual note edit
                           # preservation, JSON export/import round-trip), plus existing
                           # build/api/repositories/worker/web tests (two live cases
                           # marked integration)
  golden/notes.md|quiz.md  # Markdown snapshots asserted by test_render_markdown
```

Frontend tests (`webui/`, Vitest + jsdom + React Testing Library, `npm test`
-> `vitest run`; config `vitest.config.ts`, setup `src/test/setup.ts`):
They cover:

```
webui/src/
  App.test.tsx                   # header app-header focus-mode marker, narrow compact header, HelpButton beside Settings, no inline shortcut hints, startup appearance prefs/theme mode (including Dark Glass switch)
  theme.test.ts                  # AA contrast, dark palette tokens, accent-contrast, reader width, purposeful motion/reduced-motion, Dark Glass-scoped liquid-glass CSS, focus-mode CSS
  pages/                         # Dashboard (library compact header/menu import/
                                 # tabs/attention tabs/filter dropdown/folders/grid-list/
                                 # continue row/creation modal/update/delete/signals),
                                 # CoursePage (on-demand duplicate notice/TopicMergeDialog,
                                 # focus-mode body class + hidden header), QuizPage legacy
                                 # wrapper tests, SessionPage (draft queue/navigator/flags/
                                 # deadline timer/server lock/expired retry/summary/report/
                                 # hint-free footer/shortcut overlay guard),
                                 # ResultsPage (compact summary/review order/explanation/
                                 # no why_wrong on correct/ShortAnswerDiff wrong-only/retry/
                                 # no confetti/backfill newly mastered), SelectPage
                                 # (handoff/duration totals), FlashcardsPage (embedded
                                 # Back-to-course hidden/filters/flip/rating/hint-free UI/
                                 # topic-scoped counts/controlled topic scope), SettingsPage (local-first,
                                 # single model form, dirty Save, pending edits survive
                                 # Refresh, Appearance prefs, Storage paths/breakdown/
                                 # cleanup, Diagnostics, no Usage, dependencies collapse,
                                 # privacy wording)
  components/BuildDock.test.tsx  # preserved snapshot fields, indeterminate pill, cancel copy, counts
  components/BuildStepper.test.tsx # indeterminate state, percent/ETA, failed/skipped counts
  components/NoteBody.test.tsx   # anchors without duplicate inline TOC, permalinks, reader width,
                                 # per-subtopic labels + inline examples/section HTML visuals,
                                 # legacy fallbacks, word count
  components/diagramVisual.test.ts # diagram tokens/fallbacks, caption decode, stored CSS/SVG normalization
  components/HtmlVisual.test.tsx # sandboxed iframe shell/tokens, normalized srcdoc, decoded captions, dark fallback, unsafe fallback
  components/StructuredDiagram.test.tsx, structuredDiagramModel.test.ts, structuredDiagramLayout.test.ts, structuredDiagramTrace.test.ts, structuredDiagramVisualMatrix.test.tsx # connected flow/sequence/trace/ring SVG, tones, ring interaction/ownership, layout, themes/mobile/long labels
  components/ReaderControls.test.tsx # Normal/Wide width persistence + html[data-reader-width] sync
  components/SetupCard.test.tsx  # missing warning/installed commands/error/embedded collapse
  components/ui.test.tsx         # CollapsibleSection controlled/uncontrolled + InfoHint click/tap/focus/outside/Escape
  components/motion.test.tsx     # panel timing, static PageTransition, reduced motion, modal focus trap/restore/Escape/backdrop, wrapping indicators
  components/dashboard/          # CreateCourseModal; ContinueCard LRU slider; ActiveBuildsStrip legacy test
  components/creation/           # draft.ts helpers (prefs, title heuristics,
# duplicate keys, whole-book PDFs, material adds),
                                 # AddMaterialModal (partial-failure retry, pending-text
                                 # clearing, pasted text upload, busy close guard)
# BuildCard (compact generate/regenerate confirmation + minimal Working/Cancel + Content review controls), CourseDialogs.test.tsx (Generate dialog minimal building state), CoursePage auto-close on build start, ModelCombobox selected/clear rows, BuildHistoryPanel.test.tsx (expandable review report), reviewApi.test.ts (saveReviewSettings/build request payloads),
                                 # buildProgressFormat, CoursePracticeTab (two-column
                                 # builder/Mistakes/Weak/Unassigned/shuffle/blank-safe
                                 # custom/unfinished attempts/timer), courseTabs
                                 # legacy aliases, errorDiagnosis, groupTopics,
                                 # NoteSearch, noteSearchLogic, PersonalNotesPanel,
                                 # readingPosition, TopicReader (visible tests/permalink/
                                 # sticky bar/optimistic read/inline highlights/sticky-note
                                 # marker editor), TopicSidebar (status icons/
                                 # question badge/hint-free rail), TopicMergeDialog (preview/modes/undo),
                                 # CourseHeader, CourseStatusStrip, CoverTiles, ReaderRail,
                                 # MaterialCard, useCourseBuild (stale saved-default filtering),
                                 # useCourseData, useCourseReader, useNoteSelection
  components/features/           # CoveragePanel.test.tsx (summary/unsupported filter/lazy
                                 # detail matrix/reset/focus sync), CurationPanel.test.tsx
                                 # (delete warning/affected sessions, required prompt
                                 # gating/instruction, Redo previous-version swap), HighlightsPanel
                                 # (color/delete/Ask only), SelectionPopover (click-to-apply
                                 # color swatches + transparent remove swatch + Note/Ask/Card
                                 # + sticky-note form), SourcePlayer
  components/quiz/               # quizLogic, draftSaveQueue, QuestionNavigator
  components/                    # MermaidDiagram (+ hint-free lightbox test), NoteProse, NoteBody, CommandPalette (+ test), ShortcutHelp, ModelCombobox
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
  trees, clears localStorage/sessionStorage after each test, polyfills
  `matchMedia`, `IntersectionObserver`, `ResizeObserver`, `scrollIntoView`, and
  `scrollTo`, and promotes unexpected React rendering warnings such as
  `validateDOMNesting` to test failures. Tests mock `api` or exercise pure
  helpers; no backend/network is used. `npm run build` is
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
  quiz payload topic/counts metadata, and store/repository creation responses.
  Build progress tests assert work-unit stage snapshots (`done`/`total`,
  `work_done`/`work_total`), overall percent from completed/total work units
  capped at 99 while running/terminal-noncomplete and 100 only on confirmed
  `complete`, monotonic floor, `indeterminate` for unknown/zero totals and after
  extraction before all totals are known, current-stage sampled
  `eta_seconds` (hidden with fewer than two samples and reset after a stage
  switch), `/api/builds/active` exposing completed/failed snapshots, and
  production-callback values without a false 99 jump; a failing LLM test
  verifies background failure capture (`status=failed`, error/message surfaced)
  and failed/cancelled sibling stages not stuck `running`; a blocking-LLM
  cancellation test verifies `/build/cancel` returns `{cancelling:true}`,
  publishes the cancelling snapshot over SSE events, surfaces
  `cancel_requested`, ends in `status=cancelled`, keeps prior course content,
  and leaves unmerged sources unmarked for a retry; `_record_build_counts` /
  real builder failures cover failed extraction lessons, failed per-topic notes,
  and skipped manually edited notes in snapshots and UI helpers.
  Snapshot assertions cover the build's explicit `model`, `current_stage`,
  `elapsed_seconds`, and `eta_seconds` in course detail and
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
- `tests/integration/test_progress_v2.py` covers progress/history/timer/session
  regressions: cumulative-attempt accuracy, coverage vs accuracy vs mastery
  separation, weak-topic requires currently
  missed question + accuracy below configurable threshold (env override/clamping
  and per-course Settings value), manual read
  completion never grants mastery or triggers `newly_mastered_topic_ids`,
  genuine full-mastery transition celebration once, persisted
  `newly_mastered_topic_ids` replayed by GET results and preserved through backup
  round-trip, `wrong_count` actual wrong
  attempts in `/mistakes`, first/last view timestamps and last-studied recency,
  latest quiz ordered by submission timestamp, frozen session scope/bank size
  after bank changes, server `timer_expires_at` create/fetch, legacy backup/
  import of views and last-viewed, and legacy retry `scope_json.question_ids`
  remapping (older backups without newly-mastered ids import with `[]`).
  `test_session_runtime_v2.py` covers concurrent submit stats-once, immutable
  snapshots across edit/delete, server timer draft lock and late-draft grading,
  shuffle flags, review replay of session question/option order,
  unassigned/explicit topic scope, interaction timestamps, and exact backup
  timestamps/snapshots; `test_topic_merge_v2.py` covers preview
  contract, combine/keep modes, atomic rollback, snapshot undo, and
  delete-question `affected_sessions`; `test_duplicates_coverage_v2.py` covers
  Unicode/C++/C# normalization, note-content reasons, conservative cluster
  scores, on-demand duplicate endpoint, and coverage summary/topic detail;
  `test_storage_api.py` covers resolved paths, disjoint breakdown, course usage,
  open targets, and safe logs/media/artifacts cleanup; `test_build.py` covers
  60-page PDF -> 50+10 page extraction chunks, prompt-size cap on each chunk,
  newline-free text/long media splitting under the content cap, full PDF chunk
  context (>6000 chars) for notes/quizzes, and full video transcript context;
  `test_parallel_build_order.py` covers ordered extraction commits plus
  per-topic note/quiz calls committing/reporting progress without waiting for a
  slow topic, `test_parallel_notes.py` covers per-topic note parallelism and the
  50-call worker cap/cancellation,
  `tests/unit/test_notes_validation.py` covers strict validation (sentinel
  artifacts vs legitimate placeholder discussion, summary/takeaway checks,
  missing/duplicate/out-of-order/extra subtopics, visual-only sections, retry
  feedback, exhaustion and string-section schema rejection),
  `test_note_validation_build.py` covers per-topic retry isolation, valid-sibling
  commits, retained last-good note/quiz, pending retry state, skipped quiz on
  failed notes, and failure reporting; `test_build_progress_v2.py` also covers
  failed-topic reasons in complete build messages, and
  `tests/unit/test_courses_parallel.py` covers ordered and unordered delivery
  plus error propagation in `run_ordered_parallel`.
- `tests/integration/test_progress_scopes.py` covers `classify_session_scope`
  rules (including persisted-kind precedence); a single-topic quiz updating only
  its topic's `topic_quiz_*` and mastery while `full_quiz_best_score` stays
  null; retry sessions never changing full/topic quiz stats; mixed-sample vs
  full-course stats staying separate; selecting every topic matching the
  empty-filter scope; multi-topic scope and draft session progress fields;
  aggregates covering sessions beyond the 12-item history cap and answered
  drafts beyond the submitted cap; unassigned-question course totals staying
  consistent; and persisted single-topic sessions surviving topic deletion,
  merge, or being the sole remaining topic with guarded scoring.
- `tests/integration/test_course_library.py` covers course library metadata
  PATCH validation/round-trip (title casing, favorite/pin/folder/cover
  clearing; no archived field and no `archived_at` column after migration 033),
  list/detail metadata fields (duplicate groups now on-demand only), explicit
  course-scoped quiz-session deletion, topic-open reading state and first/last
  views without starting the course, manual reading completion
  (`/read` + legacy `/complete`) toggling only reading status without changing
  accuracy/mastery/counts, topic merge transferring/combining views, completions,
  personal notes, and repointing custom flashcards, personal-note GET/PUT
  round-trip/100k limit/404s,
  `last_studied_at` from first/last views and session create/submit,
  `remaining_read_minutes` excluding read topics, `generation.manual_notes`, and
  frozen snapshot progress history after question edit/delete.
- `tests/integration/test_learning_flow.py` covers learner progress semantics
  (opening a topic records reading state/first+last viewed without touching
  mastery or status; read completion is manual and independent of quiz mastery;
  100% latest-attempt mastery marks a topic mastered but not read; scope-aware
  fields; cumulative-attempt accuracy/coverage), practice modes missed/unseen
  using latest-attempt mastery and explicit retry `question_ids`, draft
  autosave/restore + session history + ignored post-submit drafts, course detail
  loading notes once, reading
  completion endpoint + legacy `/complete` alias, topic references endpoint
(timestamp links/PDF pages), legacy API PDF page-range filtering and invalid-range 400,
  generation prompt-staleness summary, and full course JSON export/import
  round-trip (content, stats, sessions/drafts, refs, and malformed backup
  rejection).
- `tests/integration/test_quiz_history.py` covers immutable results snapshots
  after question edit/delete and topic regeneration (all sessions retained from
  snapshots), draft `current_index`/flags
  round-trip, question report persistence + flagging, mistakes endpoint
  latest-missed filtering with `wrong_count`, custom flashcard
  creation/deck append/rating/cascade, build snapshot
  `current_stage`/`elapsed_seconds`/`eta_seconds`/`work_done`/`indeterminate`
  fields, duplicate
  YouTube add and selection rejection, and dump/import remapping of snapshots,
  navigator state, frozen scope fields, timer deadline, and first/last views.
- `tests/integration/test_build_progress_v2.py` covers work-unit percentage
  monotonic/cap behavior (99 until complete, 100 only complete), completed-quiz
  vs still-running-notes `current_stage` fallback and running state for started
  0/N stages, production
  callback no-99-jump values, indeterminate snapshots for unknown/zero totals,
  ETA sample reset after stage switch, cancel snapshot SSE publication,
  failed/cancelled sibling stage states, and real tracked failed/skipped item
  counts from builder hooks.
- Frontend specs cover: `Select` native value/change compatibility + animated
  listbox selection/outside close/keyboard/skip-disabled/static downward
  chevron/first-open upward measurement; `ModelCombobox` first-open upward
  measurement/portal close; `DropdownPanel` pre-paint placement re-seed and
  focus-preserving later flips; `AnimatedDetails` native open + delayed
  close/lazy mount/built-in static chevron; `AnimatedModal` shrink-wrapped
  `w-fit` shell + `alertdialog` role; shared `useViewportPlacement`
  pure placement/max-height math (up only when it fits, larger-side capped
  scroll otherwise, sub-view remeasure) and Dashboard opaque CourseMenu +
  alertdialog delete confirmation;
  CollapsibleSection open/close motion and static arrow; ModelCombobox
  portal close; Dashboard compact Library tabs/attention tabs/filter
  dropdown/folder chips/Grid-List persistence/Continue learning LRU slider
  one-slide navigation + move-to-front ordering + touch swipe + mobile dot hit
  areas + In-progress tab `courseHasStarted` decision; mobile shell contract
  (`viewport-fit=cover`, safe-area/16px inputs) + bottom-sheet `AnimatedModal`/
  `AskDrawer` tests; `ModelCombobox` selected/clear rows;
  Library actions menu Escape/outside import/favorite-pin-rename-folder-cover actions/
  processing-failed signals/CreateCourseModal; no Archived tab or Archive menu action; App header/focus-mode marker,
  compact narrow header, startup appearance preferences/theme mode; `creation/
  draft.ts` prefs/title heuristics/duplicate keys/page-range validation/
  pasted-text keys/AddMaterialModal (partial failure retry, pending-text clear,
  pasted text upload, busy close guard); CoursePage tabs/legacy aliases +
  on-demand duplicate notice/TopicMergeDialog + focus mode body class/header
  hide; useCourseData notes error/retry/live throttled refresh; BuildCard
  compact generate + Regenerate confirmation; BuildDock snapshot fields/
  indeterminate pill/cancel copy/counts/ETA wording/completion tick;
  BuildStepper indeterminate/percent+ETA/counts/local elapsed; CourseHeader/
  CourseStatusStrip no duplicate running strip + menu close/failed chips;
  buildProgressFormat mm:ss/short ETA/indeterminate/active step/counts;
  errorDiagnosis grouping, groupTopics collapse storage, NoteSearch/
  noteSearchLogic, PersonalNotesPanel autosave/retry, anchored readingPosition
  restore/save (section + ratio fallback + above-first guard), TopicReader
  visible tests/permalink/sticky bar/optimistic read/selection/personal notes/
  inline highlights/sticky-note marker edit+delete/collapsed panels/More/Sources,
  NoteBody anchors/permalinks/width without
  inline TOC, ReaderControls width, ReaderRail TOC jumps, CoverTiles muted
  fills; TopicSidebar status icons/question badge/groups,
  useCourseReader view recording across re-entry, useNoteSelection touch/pen;
  CoveragePanel summary/unsupported filter/lazy detail matrix/reset/focus sync;
  MaterialCard row menus/pagination/quiet ready icons;
  HighlightsPanel 5 colors with color/delete/Ask and no note editor; SelectionPopover
  click-to-apply color swatches plus transparent remove swatch, Note/Ask/Card,
  sticky-note form, and inline card form (no separate Highlight button, Copy, or
  Explain/Simplify); selection
  focus-endpoint anchoring for multiline/backward ranges; noteHighlights quote matching/section preference/cross-block
  ranges and Custom Highlight registration/cleanup; TopicReader paints saved
  highlight ranges and renders sticky-note markers/editor; StickyNoteAnchors
  save/delete/escape/outside-close behavior;
  SourcePlayer dock
  persistence/modes; MermaidDiagram zoom/fullscreen/reset/download/fallback;
  NoteProse code collapse/table expand/sanitization; ShortcutHelp `?` rules/focus
  and `hasOpenOverlay`; QuestionNavigator compact legend/states/next-unanswered/
  review/mobile collapse; draftSaveQueue serialization/
  debounce/retry/flush/dispose; quizLogic answers/sanitizing/timer/practice prefs;
  CoursePracticeTab two-column builder/Mistakes/Weak topics/Unassigned/shuffle
  flags/blank-safe custom counts/unfinished attempts/topic selection/
  zero-selection recovery/refresh/mobile; SessionPage restore/save/flags/
  deadline timer/server lock/expired Submit now retry/summary/report/clear/
  overlay guard;
  ResultsPage compact summary/review order/why_wrong omitted for correct/
  ShortAnswerDiff wrong-only/review-toggle hidden when all correct/retry-report/
  no confetti/GET newly-mastered backfill/CountUp; SelectPage handoff/duration
  totals; FlashcardsPage embedded Back-to-course hidden/filters/flip/rating/
  topic-scoped counts/controlled topic scope; SettingsPage local-first loading/
  no refresh on open/manual Refresh preserving pending edits/single model form/
  dirty-save/Appearance prefs/Storage paths+breakdown+cleanup/Diagnostics/no
  Usage/dependencies collapse/privacy wording; SetupCard missing-tools expanded
  vs healthy collapsed; `ui` CollapsibleSection/InfoHint; `motion` static
  PageTransition/focus trap/restore/reduced-motion/wrapping; `theme.test` AA
  contrast, dark palette tokens, accent-contrast, reader width, purposeful
  motion/reduced-motion, focus-mode CSS.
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
  + threads, sticky-note CRUD/legacy migration/backup conversion, merge/undo
  sticky-note preservation, coverage matrix, PDF inspect temp cleanup, source-file Range 206,
  playlist sync, exports (HTML/DOCX/Anki/Obsidian), bookmark routes, and clear
  missing-model extension/gapfill errors; curation tests for manual note
  preservation, the `_generate_notes` skip of manually edited notes before LLM
  calls (zero note LLM calls for edited topics), topic
  rename/reorder/merge/delete, question patch/flag/delete, required instruction
  validation (missing/blank 400) and prompt instruction reaching the notes
  prompt, non-mutating regeneration preview followed by accept/apply, single
  stored previous version snapshot, and Redo current/last swap; prompt unit
  tests assert per-subtopic coverage, inline examples/section diagrams,
  summary-last ordering, complete-update wording, rewrite-instruction wording, and
  default extend wording; frontend
  CurationPanel tests cover required instruction gating (preview disabled until
  non-blank), instruction submission, and the Redo previous-version button;
  annotations/chat repo round
  trips including exact-recolor and overlap replace/trim/split highlight
  behavior; bookmarks backup `/2` round-trip and `/1` compatibility; new source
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
| Build progress / live notes | in-memory work-unit stage snapshots with O(steps + samples) serialization, SSE push shared by dock/course/Dashboard; monotonic percent, indeterminate flag, sampled current-stage ETA constant time; live note refreshes throttled to <=1 request per ~2 s while notes are written; no polling while the SSE stream is connected |
| Global search | FTS5 `search_index` ranking/snippet query, limited 1–100 (UI 25); no full-table LIKE scans outside fallback retrieval |
| Self-paced flashcards / legacy review / coverage / duplicates / exports | pure local computation + SQLite queries (including custom cards and mistake notebook reads); coverage summary is cheap per-topic counts and the detailed matrix is fetched only for the selected topic while open; duplicate detection runs only on the on-demand endpoint; zero LLM calls; exports stream in-memory bytes/strings |
| Dashboard / design system | compact Library cards sit above the fold at 1280x720; cool slate light palette and warm charcoal/amber dark palette (`#121212`/`#1c1c1c`/`#252525`/`#2b2b2b`/`#363636`, amber `#f4ba65` with dark text) on a flat background; distinct muted flat course identity palettes/cover presets; Dark Glass theme (`html[data-glass="true"]`) opts every `.panel`, `.reader-paper`, plus `.liquid-glass` surfaces into dark transparent blur/saturation glass with a very light water-like pointer color flow tinted by selected cover color or theme accent, while Light/Dark/System keep solid panels (sticky bar `.liquid-glass-clear` is 50% more transparent in Dark Glass); note words within 72px of the pointer light up with a soft warm color/text-shadow glow via CSS Custom Highlight `::highlight(note-proximity)` (no background box); coarse pointers grow controls to 40px min-height; no document-level horizontal scrolling (coverage matrix scrolls inside its container with an 8-source window) |
| Motion / animation | purposeful local motion (button press, menus, progress fill, details, check pop, course-card hover) with shared `layoutId` indicators; static `PageTransition` (no whole-page navigation animation); portal overlays avoid clipping; OS `prefers-reduced-motion` settles instantly and disables looping/shimmer/motion; toasts skip rAF paint under reduced motion; no confetti celebration |
| Frontend tests | Vitest + jsdom suite runs offline; `npm run build` type-checks with `tsc --noEmit` then Vite build |
| Live notes / draft saves / timer | live notes refresh throttled to <=1 request/~2 s while notes are being generated; draft saves serialized single-flight with immediate choice/flag/nav saves and 200 ms short-answer debounce; timed sessions recompute remaining seconds from server `timer_expires_at` against Date.now() on a 500 ms tick only when timed; server rejects post-expiry drafts (`{ok, locked}`) and late submits grade the persisted draft; expired state remains until submit succeeds |
| Storage inspection / cleanup | `GET /api/storage` walks data/logs/models once per request (no symlink following, unreadable entries skipped); cleanup is best-effort and confined to regenerable files; never touches SQLite/settings/models/learner data |
| Grounded Ask | one retrieval query (+ fallback) + at most one LLM call over <=6 capped chunks; zero LLM calls when no segments match |
| SQLite queries | indexed hot paths (jobs lease/state, segments by source, notes/questions by topic/course, FTS5 search_index + search_index_lookup rowid deletes, build_runs course/started_at, flashcard_stats course) |

## 15. Hosted learner project (`hosted/`)

- **Package layout:** `hosted/src/course_generator/` contains `config.py`,
  `settings_store.py`, `logging_setup.py`, `exporter.py`, `domain/` (with
  `note_blocks.py`, `teaching.py`, `answers.py`, `permissions.py`), `ports/`
  (llm, research, identity), `auth/` (OIDC provider + AuthService), trimmed
  `llm/` (synced prompts/schemas), `research/` (`ask.py`, `retrieval.py`),
  `quiz/` (`sampler.py`, `flashcards.py`, `scheduler.py`), `render/` (block
  renderers synced with root), `storage/` (shared studio migrations including
  `031_learning_blocks_assessment`, plus hosted auth/learner-scope migrations
  `031_auth`/`032_learner_user_scope`, `033_hosted.sql`, `034_stable_lesson_refs.sql`,
  `035_drop_course_archive.sql`, and `036_sticky_notes.sql`; repositories incl.
  `repos/auth.py`), `notes/structured_diagram.py` + `render/structured_diagram.py`
  mirrored with `sequence`/semantic tones/connected SVG renderers, and `web/`
  with `deps.py`, `app.py`, `authz.py`, `progress.py`, `serializers.py`,
  `events.py` and only the hosted routers:
  `spa`, `auth`, `admin`, `courses`, `quiz`, `sessions`, `settings`, `events`,
  `flashcards`, `annotations`, `bookmarks`, `search`, plus `notes/visuals.py`
  (shared HTML visual safety validator used by import). Generation modules
  (`courses/`, the rest of `notes/`, `pipeline/`, `sources/`, `selection/`,
  `quiz/generator.py`, `research/web.py`) are absent.
- **`hosted/pyproject.toml`** declares only web/HTTP deps (httpx, pydantic,
  fastapi, uvicorn, python-multipart); no ML/PDF/media extras. `Settings`
  defaults `auth_mode="oauth"`; the same OIDC env vars, session/CSRF cookie
  handling, and policy engine are used.
- **Hosted routes/policy:**
  - public: `/api/auth/providers`, `/auth/login|callback/{provider}`, SPA/static/health.
  - auth: `/api/me`, `/api/auth/logout`, `/api/events`, `/api/search`, session
    resource routes (with ownership + course-access checks), highlight PATCH/
    DELETE, sticky-note PATCH/DELETE, `/api/ask/threads/{id}` (Ask checked),
    `POST /api/questions/{id}/report`.
  - admin (`manage`): `/api/admin/users*`, `/api/admin/courses/{id}/access*`,
    `GET/POST /api/settings`, `POST /api/settings/models/refresh`,
    `POST /api/courses/import`, `DELETE /api/courses/{id}`.
  - ask: `POST /api/courses/{id}/ask`, `GET /api/courses/{id}/ask/threads`
    (admin or grant with `can_ask`).
  - course read (`read`): `GET /api/courses`, `PATCH /api/courses/{id}`
    (handler restricts title to admins), `GET /api/courses/{id}`, notes, topic
    view/read/complete/personal-note, progress, quiz, mistakes, session create,
    flashcards, highlights, sticky notes, bookmarks, and exports
    `notes|quiz|html|docx|anki|obsidian` (no `export/json`).
- **Import semantics:** `exporter.import_course` creates the course and imports
  sources/segments, topics/subtopics with objectives/prerequisites, notes
  (ordered `blocks`, per-section `subtopic`/`visual_html`/`visual_caption`
  with unsafe visuals/blocks dropped, inline `examples`, and `diagram`
  alongside legacy fields), and questions (including category/objective/
  section/accepted answers/grading/rubric/option feedback); session/bookmark/
  learner import and question-stat import are removed. Imported source rows +
  segments stay internal for `research.retrieval`/Ask; API payloads return
  `sources: []`, and no source/reference/upload routes exist.
- **Course metadata/delete:** `CourseRepository` filters `deleted_at IS NULL`
  in `get`/`list`/`list_for_user`; `soft_delete` sets `deleted_at` and deletes
  `course_access` + `user_course_library` rows in one transaction (content rows
  remain for recovery). `CourseAccessRepository.grant` rejects soft-deleted
  courses. `PATCH /api/courses/{id}` accepts only `favorite` (per-user star)
  and admin-only `title`. Hosted migration `035_drop_course_archive.sql` drops
  `archived_at` from `courses` and `user_course_library`; `036_sticky_notes.sql`
  creates user-scoped `sticky_notes` (`user_id` + user/course/topic index),
  migrates legacy per-user `highlights.note_text` to sticky notes, and drops
  `highlights.note_text`.
- **Hosted SPA (`hosted/webui/`):** trimmed copy of the SPA frontend sharing the
  studio's design system, learner components, mobile bottom-sheet/safe-area
  contract (`mobileContract.test.ts`, `mobileSheets.test.tsx`,
  `hooks/useMediaQuery.ts`, bottom-sheet modals/table modal/AskDrawer, safe-area
  header/toasts/toolbars, touch targets, horizontal library/topic strips,
  `ContinueCard` swipe, `ModelCombobox` selected/clear behavior, shared
  highlight/sticky/selection semantics, and `courseHasStarted` In-progress tab
  filter); it keeps only Learn/Practice course tabs, admin users/access/import/
  rename/soft-delete, per-user star, reader/practice/flashcards/Ask/study
  (including the opaque viewport-capped course menu and modal deep-link delete
  confirmation)
  features (including ordered note blocks, validated structured diagrams
  `flow`/`sequence`/`step_trace`/`ring` with the same connected SVG/timeline/
  interactive ring layout helpers/tests, semantic tones, sandboxed `HtmlVisual`
  fallback with the same `--diagram-*` tokens, render-time normalization, caption
  decode, and legacy Mermaid fallback, per-option feedback, accepted short
  answers, and rubric display), and Appearance + AI settings; generation/materials/
  references/source player/folder/cover UI and content-review generation/report
  settings remain studio-only. Builds
  into `hosted/src/course_generator/web/static/spa/`.
- **Tests:** `hosted/tests/unit/test_auth_oidc.py`,
  `hosted/tests/integration/test_hosted_api.py` (route policy coverage, fake
  OIDC+CSRF, content-only import, role/grant/Ask gates, per-user star/data
  isolation (including sticky notes CRUD/ownership), admin-only rename, soft-delete association cleanup + retained
  rows, per-section `visual_html`/`visual_caption` and block import, no
  generation routes, internal Ask retrieval), plus hosted Vitest suites in
  `hosted/webui/src/**/*.test.tsx` (including `diagramVisual.test.ts`,
  `HtmlVisual.test.tsx`, `theme.test.ts` diagram contrast pairs,
  `mobileContract.test.ts`, `components/mobileSheets.test.tsx`,
  `StructuredDiagram.test.tsx`, `structuredDiagramModel.test.ts`,
  `structuredDiagramLayout.test.ts`, `structuredDiagramRing.test.ts`,
  `structuredDiagramSequence.test.ts`, `structuredDiagramTrace.test.ts`,
  `structuredDiagramVisualMatrix.test.tsx`, and inline visual/search tests). The
  studio Vitest suite mirrors those mobile-contract/diagram tests plus
  `ContinueCard` swipe gestures and `ModelCombobox` selected/clear behavior.
  Hosted has no content-review pipeline/settings/report (studio-only generation
  feature) and does not mirror studio migrations `035_content_review.sql` or
  `036_review_drafts.sql`; its trimmed `llm/prompts.py` and `llm/schemas.py`
  remain byte-identical mirrors of the studio files so shared import/export
  schemas stay aligned.
