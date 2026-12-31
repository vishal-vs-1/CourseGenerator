# Course Generator

Turn YouTube videos and playlists, local videos, audio files, PDF books,
Markdown/text files, and public web articles into a personal study course:
deep topic notes, self-paced practice quizzes, and flashcards — served by a
local FastAPI backend and a React single-page app.

Study data — courses, progress, notes, bookmarks, media, and settings — stays
local in SQLite (`data/course.db`) and `data/`. AI operations (generation,
explanations, grounded Ask) send the relevant course text to **OpenCode Zen**
using the API key you configure; local ASR and OCR stay on this machine.

## Highlights

- **Sources**: YouTube video or playlist (pick videos on a selection screen with
  thumbnails, Shorts/long filters, range select, and saved-playlist sync checks
  for newly added videos), local video (+ optional sidecar VTT captions), local
  audio (transcribed by local Parakeet ASR), PDF books (whole-book upload;
  legacy page-range fields stay API-only, scanned-page OCR when **Extract slide
  text** is enabled, and
  ~50-page chunks for long-book topic extraction, with same-title topics from
  different chunks merged into one topic using combined subtopics; notes/quizzes
  receive the full chunk or video transcript context), Markdown/text uploads,
  and public web articles (with an SSRF guard).
- **Notes & reader**: deep, topic-segmented study notes with model-ordered
  teaching blocks (paragraphs, code/output, callouts, tables, worked examples,
  self-checks), key takeaways, and optional visuals. Structured diagrams
  (`flow`, `sequence`, `step_trace`, `ring`) render as connected inline SVG
  diagrams (layered flow with groups/edge labels, sequence lifelines with
  request/response arrows, improved step trace with state meters/outcome badge,
  and interactive ring keeping original labels with direction, owner highlight,
  unavailable-server and before/after ownership cues), using shared light/dark/
  Dark Glass tokens, semantic tones, accessible text equivalents, and mobile
  horizontal scroll. Custom HTML/CSS visuals remain a sandboxed fallback for
  concepts structured diagrams cannot express, and legacy Mermaid diagrams stay
  read-only for old notes. The reader renders GitHub-flavored Markdown, LaTeX
  math (KaTeX), syntax-highlighted code (long blocks collapse after 12 lines),
  callouts, and strict-mode Mermaid with zoom, native fullscreen, reset, and SVG
  download using bundled offline fonts.
  The calm reading layout keeps the lesson heading, "N min read" estimate,
  visible **Test yourself** / **Flashcards** actions and the previous topic quiz
  result (**Retry test** / **Practice again**) near the top, Bookmark, Ask, text
  appearance (size, typeface, Normal/Wide width), and More, with the prose
  immediately below and a bottom **Previous** / **Mark as read** / **Test
  yourself** / **Next** row. Zero-question topics offer **Generate questions**;
  headings carry permalink anchors; long lessons show a sticky liquid-glass
  quick-action bar in Dark Glass mode (50% more transparent than cards) whose
  selected cover color flows very lightly like water inside it as the pointer
  moves, hidden when the footer is visible; in Dark Glass mode the reading paper
  is transparent glass too and words near the pointer in the note text light up
  with a soft glow; marking read is optimistic with an
  animated check and rollback on failure. More opens in-note search, focus mode,
  personal notes, highlights, one lazily loaded **Sources & references**
  disclosure, and extension questions; the right rail is the only table of
  contents. Selecting note text opens a compact toolbar whose five color
  swatches apply a highlight immediately (no separate Highlight button), whose
  transparent slashed swatch removes highlight paint over the selected range,
  and whose Note, Ask, and Card buttons handle the other actions. Highlights
  paint the quote in the chosen color and are listed under Highlights
  (re-highlighting overlapping text replaces the overlapping range), while Note creates a
  separate sticky note whose tiny
  superscript marker above the end of the quoted text opens an
  editable/deletable note card. Reading
  position is stored as section + relative offset
  (whole-document ratio fallback; no anchor above the first section), so
  expanding content or changing fonts does not lose your place. **Mark as read**
  records reading completion independently of quiz mastery. Notes stay
  citation-free; timestamps, PDF pages, and local source links live in the
  collapsible **Sources & references** panel and source player.
- **Progress model**: four independent readings — **Reading** (topics marked
  read / total), **Coverage** (unique attempted questions / total), **Accuracy**
  (cumulative correct attempts / total submitted attempts), and **Mastery**
  (currently mastered / total). Opening a topic records first/last-viewed times
  and a Reading state without marking the course in progress; manual reading
  completion never grants quiz mastery. Weak topics require at least one
  currently missed question and attempt accuracy below the configurable
  threshold (90% by default). Course cards show Reading progress (plus Ready to
  start, last studied topic/time, and unfinished-quiz state), not quiz/mastery
  clutter; detailed Coverage/Accuracy/Mastery and unassigned-question counts
  live inside Practice and course details.
- **Self-paced practice**: one unified **Practice** tab — no separate quiz page,
  forced daily due queue, study streak, or confidence ratings. An active draft
  appears first with one-click **Resume**. The two-column desktop builder
  combines **All / Mistakes / Unseen / Weak topics** pools with **10 / 20 / 30 /
  50 / All / Custom** blank-safe counts, a collapsed searchable topic selector
  (including an **Unassigned** pseudo-topic, **Select all** vs **Select shown**),
  **Shuffle questions** / **Shuffle answers** (default on), **Instant feedback**
  and **Timed test** options with info tooltips, and a full-width **Start quiz ·
  N** button showing the actual count. Timed sessions use a server-enforced
  **1 minute/question** countdown: drafts lock after expiry and a late submit
  grades the persisted draft. Sessions freeze immutable question snapshots at
  creation (display/grading survive later question edits/deletes), have a
  collapsible mobile / sticky desktop question navigator, one question position
  indicator with a separate answered count and progress bar, clear-answer and
  report actions in an overflow menu, autosaved drafts with navigator state and
  flags, and a pre-submit summary. First submit is atomic/idempotent (concurrent
  submits count stats once), keeps an immutable results snapshot, and GET results
  replays persisted first-submit mastery transitions. Results shows an animated
  CountUp score, review questions (incorrect/skipped first, explanations expanded
  on demand), hides the review toggle when all are correct, omits "Why was I
  wrong?" for correct answers, shows a typed-answer diff only for wrong short
  answers, and offers Retry incorrect & skipped. Only genuine new mastery
  transitions are celebrated once (no automatic confetti). Unfinished attempts,
  submitted recent attempts, and lazy-loaded missed questions live in collapsed
  sections. **Flashcards** are part of Practice too (All cards / Needs review /
  Unseen with topic-scoped counts preserved across the Quiz/Flashcards toggle).
- **Library, creation & design**: **Library** header with favorites, pins,
  folders, always-visible search/sort, Grid/List views, distinct muted
  course identity palettes/cover presets, processing/failed signals only when
  attention is needed, and a minimal **Continue learning** LRU slider (liquid
  glass tinted by the active slide's course cover color) with one
  active **Resume reading** / **Resume quiz** target at a time. In **Dark Glass**
  mode, the Continue slider and course cards become dark transparent
  liquid-glass surfaces where the selected cover color flows very lightly like
  water inside the card following the pointer; the same theme switch makes all
  panels, including Settings sections, transparent glass, while other themes
  keep the original solid appearance. Cards show Ready
  to start (pinned above the action row so it aligns across cards), last studied
  topic/time, unfinished-quiz indicator, and reading progress without duplicate
  percentages. **New course** is a simple modal with
  name + material picker (URL auto-detection, file drop type detection, explicit
  paste-text option uploaded as Markdown, PDF page range, optional captions,
  title suggestions, local previews, Add another material), material list only
  after adding, visible **Extract slide text** checkbox above collapsed Advanced
  options, and YouTube playlist handoff to selection. Backup import lives in the
  Library actions menu. The course workspace uses **Learn / Practice /
  Materials** tabs with an overflow menu (Edit course, Generation settings, Edit
  content, Coverage, Build history, Export, Backup). The light palette
  is cool slate; the dark palette is warm charcoal (`#121212`/`#1c1c1c`/
  `#252525`/`#2b2b2b`/`#363636`) with a warm amber accent (`#f4ba65`) and dark
  button text; Inter drives the UI while Newsreader is reserved for reading
  content. Studio and hosted share the same learner UI design system and
  behavior (highlight/sticky-note/selection toolbar decisions, responsive
  mobile bottom sheets with safe-area padding and 16px mobile inputs, 40px
  touch targets, touch-swipe Continue slider, and shared toast/settings
  styling); hosted only omits studio generation/materials/sources/curation
  controls. Motion is purposeful (button press, menus, progress fill, details,
  check pop, course-card hover) with OS `prefers-reduced-motion` support and no
  whole-page navigation animation. One global BuildDock (plus the Generate
  dialog's detailed progress) is the only AI-generation indicator. Settings is
  one screen: Appearance (System/Light/Dark/Dark Glass theme, reading
  size/typeface/width; one card-level hover info tooltip instead of inline
  hints), AI configuration (single form, model picker + manual Refresh
  preserving pending edits, Model and Thinking side-by-side, Save disabled until
  changed; one card-level info tooltip only for useful API-key/thinking notes,
  nothing extra on Save), Speech recognition,
  Storage (real runtime paths with copy/open, size breakdown, per-course usage,
  Manage storage cleanup confirmations), and System (missing tools shown
  prominently with healthy dependencies collapsed behind "All installed",
  Diagnostics details), with accurate local-storage vs external-processing
  wording; no misleading footer. The user-facing Usage section was removed
  (backend token tracking remains for diagnostics/build history).
- **Personal layer**: SQLite bookmarks, five-color quote highlights painted
  inline on note text and listed under Highlights (color/delete/Ask only;
  overlapping selections replace/trim earlier highlights instead of stacking,
  and the selection toolbar's transparent swatch erases highlighted ranges),
  separate sticky notes anchored to quoted passages (private note text stored
  apart from highlights; tiny superscript marker above the quote end opens an
  editable/deletable note card), per-topic personal notes, grounded **Ask this course** chat with
  verified citations, and global `Ctrl+K` full-text search across courses,
  topics/notes, questions, and transcripts.
- **Curation & coverage**: compact coverage summary (topic/subtopic/supported/
  unsupported counts, unsupported-topic filter, per-topic rows) with an
  on-demand per-topic detailed matrix (windowed source columns inside a
  contained horizontal scroll) so large courses stay responsive; gap-fill and
  extension generators sit in a collapsed section. Duplicate-topic clusters are
  detected on demand from Unicode-aware titles (preserving `C`/`C++`/`C#`) and
  actual lesson/note content, with title/content similarity reasons and
  conservative cluster scores (3+ matches grouped). Materials shows a compact
  duplicate notice opening a review/preview/confirm/undo dialog; merges are
  atomic, support combine/keep-source/keep-target lesson content and
  preserve-both/keep-source/keep-target personal notes, preserve/combine notes,
  history, custom flashcards, and chat threads, and can be undone from a
  pre-merge snapshot. Deleting or replacing questions preserves active drafts
  and submitted history from immutable snapshots and reports affected sessions.
  Curation slide-over handles topic edits/reorder/merge/delete, manual note
  editing, question edit/flag/report/delete, and preview-then-accept single-topic
  regeneration requiring a rewrite prompt describing how the note should read
  (e.g. more examples). Accepting snapshots the one
  previous topic version for a **Redo previous version** swap button; only the
  current and last versions are kept. Manual note edits and flagged/edited/answered
  questions survive incremental rebuilds, and edited notes are skipped before
  note-generation LLM calls and reported as skipped items.
- **Materials & generation**: **+ Add material** sits at the top of Materials
  using the same picker as course creation; the source list is paginated with
  search/status filters, checkboxes for bulk delete, one controlled row menu at
  a time, Retry only on failed sources, and type icons. **Generate** opens a
  compact dialog (Model, Thinking, compact Content review controls, Extract
  slide text, Generate, Advanced: Regenerate with an overwrite/preserve
  confirmation dialog, Save as default, Use default) with exact overwrite/
  preserve wording. Content review settings stay minimal: a Review generated
  content checkbox with Standard (combined lesson+quiz) / Thorough (separate
  reviews + focused verification) mode, an optional reviewer model (defaults to
  the build model), and reviewer thinking; the same controls live in Settings
  and changes are sent with each build and persisted best-effort. Source
  readiness/recovery stays separate from AI generation, and failures surface
  only when attention is needed. Once a build starts the Generate dialog shows
  only Working… and Cancel; the global BuildDock owns detailed progress
  including Reviewing content / Applying corrections stages when review is on.
- **Builds, review & exports**: background builds stream SSE progress to the
  global dock and course/dialog views, with fallback polling while disconnected,
  cancel, persisted history, and token telemetry. Progress uses actual completed
  work units per stage (`done`/`total`; including review/repair when enabled),
  stays monotonic, derives overall percent from `work_done/work_total` once all
  stage totals are known, reserves 100% for a confirmed complete status, shows
  an indeterminate indicator when any stage total is unknown, computes
  current-stage ETA only after enough observations (samples reset when a stage
  resumes), and shows tracked failed/skipped item counts when positive (failed
  extraction lessons, failed per-topic notes, skipped manually edited notes).
  Elapsed time ticks locally from `started_at`, ETA is labeled as the current
  stage in short human wording, and completed builds show an animated tick.
  Generated lessons/quizzes pass structural validation and an optional AI
  content reviewer that reports one logical defect with a stable `issue_id`
  and structured targets across affected blocks/key points/summary/questions
  (with severities and source-error awareness: the reviewer independently
  flags demonstrably wrong source math/facts as `source_error` instead of
  copying them). It applies atomic multi-target repair patches (capped at 4
  logical issues / 12 target patches per topic), verifies with explicit
  per-issue verdicts (`resolved`/`partially_resolved`/`unresolved`/
  `regression`/`inconclusive`) over the complete corrected lesson+quiz with one
  bounded follow-up repair/verification round, reverts only failed issue
  groups while keeping unrelated verified fixes, skips manually edited notes
  and never alters manual/flagged/answered questions, and blocks a topic
  (rolling back previous content with saved totals reported) when a critical
  issue remains unresolved. Blocked/errored attempts are kept as unpublished
  review drafts so review can be retried without regeneration; the completion
  message reports rolled-back totals. Deterministic content checks were
  intentionally removed — see `docs/DECISION_HISTORY.md` for the rationale and
  tradeoff. Suggestions are ignored; the same reviewer prompt/schema is
  versioned and exported lesson/quiz prompts moved subject-specific examples
  into teaching strategies. Reviewer calls use a configurable separate
  model/thinking via the gateway and record per-task token usage. Build history
  shows a compact expandable review report (topics reviewed, issues corrected,
  attention counts, unresolved logical issues with `issue_id`, structured
  targets and severity, notes, and blocked topics). JSON backup
  (`course-generator-dump/2`) restores course content, bookmarks, session result
  snapshots, immutable question snapshots, exact created/submitted/interacted
  timestamps, navigator state, frozen session scope and timer deadline,
  persisted newly-mastered ids, and learner
  data (highlights, sticky notes, personal notes, reading completions,
  first/last views, custom flashcards, ratings, saved playlists, library
  settings; legacy highlight notes convert to sticky notes on import),
  while `/1` backups remain importable (preserving remapped retry question ids
  and `__unassigned__` scope). It works alongside printable HTML, Word
  `.docx`, Anki TSV/CSV, Obsidian ZIP, and Markdown exports.
- **LLM**: **OpenCode Zen is the only supported AI provider right now** — bring
  one OpenCode Zen API key and pick a model from its catalog. Direct OpenAI,
  Anthropic, Google, OpenRouter, or local-model keys are not supported. Calls go
  live — there is no cached or offline fallback. Content review is optional and
  disabled for API callers that do not opt in; the Settings UI defaults it to
  Standard while builds without an explicit/saved review mode stay off.

## Tech stack

- **Backend**: Python 3.12+, FastAPI, SQLite (WAL), httpx, Pydantic.
- **Pipeline**: yt-dlp, PyMuPDF, sherpa-onnx Parakeet local ASR, Tesseract OCR
  over fixed-interval ffmpeg frames and scanned PDF pages.
- **Frontend**: React 19, Vite, Tailwind CSS v4, Framer Motion, TypeScript,
  React Router, react-markdown/KaTeX/highlight.js/Mermaid.
- **Tooling**: pytest, Hypothesis, ruff, mypy, Vitest, React Testing Library.

## Requirements

- **Python 3.12+**
- **Node.js 20+** (for building the SPA)
- **Optional system tools** depending on the features you use:
  - `ffmpeg` and `ffprobe` on `PATH` for audio/video transcription and OCR
    frame extraction
  - Tesseract for Extract slide text over video frames and scanned PDF pages
- An **OpenCode Zen API key** (the only supported AI provider) and a model
  selected in Settings — see [AI API key](#ai-api-key-opencode-zen-only)

Settings → **System** → **Dependencies** shows which optional tools are missing
on your computer and the command that installs each one (a healthy list stays
collapsed behind "All installed"). Settings → **Storage** shows the real data,
database, settings, logs, and models paths with copy/open actions, a size
breakdown, per-course usage, and safe cleanup for regenerable logs/artifacts
(never the database, settings, models, or learner data).

Python extras in `pyproject.toml`:

| Extra | Installs | Needed for |
|---|---|---|
| `media` | `yt-dlp` | YouTube videos and playlists |
| `pdf` | `PyMuPDF` | PDF books |
| `ml` | `sherpa-onnx` | Local speech-to-text (Parakeet) |
| `dev` | pytest, Hypothesis, ruff, mypy | Development and tests |

## AI API key: OpenCode Zen only

Course generation, rebuilds/regeneration, explanations, grounded **Ask this
course**, and extension/gap-fill questions require an **OpenCode Zen** API key.
**OpenCode Zen is the only AI provider this app supports right now** — you cannot
paste direct OpenAI, Anthropic, Google, OpenRouter, or other provider keys.

1. Sign in to OpenCode Zen at <https://opencode.ai/auth> (also shown as the
   OpenCode Console at <https://opencode.ai/console>).
2. Add billing/credits to your account and create a personal API key. Copy it
   immediately — the key starts with `oc_sk_...` and is only shown once.
3. Start the app and open <http://127.0.0.1:8081/app/settings> → **AI
   configuration**. Set the key, refresh the model list if needed, choose the
   model you want, and save.
4. Alternatively, set the key in your environment before starting the app:

   ```powershell
   $env:OPENCODE_API_KEY = "oc_sk_..."
   ```

   `OPENCODE_GO_API_KEY` and `OC_API_KEY` are accepted as legacy fallback
   variable names. A key saved in Settings is stored in gitignored
   `data/llm_settings.json` and is never committed or logged.

Local transcription (Parakeet ASR), OCR, PDF/text extraction, notes reading,
bookmarks, and offline exports do not call AI; generation and explanation
features stay disabled until a key and model are configured. If a previously
saved default model is later removed from OpenCode Zen's catalog, the app shows
**No model selected** and will not reuse or offer that stale model — pick a
current model in Settings. Every AI call goes live — there is no cached or
offline fallback.

## Getting started

```powershell
git clone https://github.com/vishal-vs-1/CourseGenerator.git
cd CourseGenerator

python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[media,pdf,ml]"

# The built SPA is generated (not committed), so build it once after cloning.
Push-Location webui
npm ci
npm run build
Pop-Location
```

### Run the app

Double-click **`run.bat`** (Windows), or run **`.\run.ps1`** in PowerShell. The
app starts at **http://127.0.0.1:8081/** and opens your browser. Keep the window
open while using it; close it to stop.

Or start it manually:

```powershell
$env:PYTHONPATH = "src"
$env:COURSE_VISUAL = "1"   # OCR pass over video frames + scanned PDF pages
python -m uvicorn course_generator.web.app:create_app --factory --host 127.0.0.1 --port 8081
```

Then open <http://127.0.0.1:8081/app/settings> to enter your **OpenCode Zen API
key** and pick a model (see [AI API key](#ai-api-key-opencode-zen-only) above).
Builds and explanations require a saved OpenCode Zen key and model; there is no
offline fallback and no support for other AI providers yet. The local ASR model
can be downloaded once from Settings -> **Speech recognition**.

The default `run.bat` enables GPU ASR with a CUDA sherpa-onnx build and expects
the Parakeet model under `data\models\parakeet-tdt-0.6b-v2-fp32`; comment out
`COURSE_ASR_PROVIDER` and `COURSE_ASR_MODEL_DIR` in `run.bat`/`run.ps1` to use
the CPU default, or let the app download the model from Settings.

## Develop & verify

```powershell
python -m pytest                  # offline backend unit + fake-backed integration tests
python -m ruff check src tests
python -m ruff format --check src tests
python -m mypy src

Push-Location webui
npm test                          # Vitest + Testing Library + jsdom
npm run build                     # tsc --noEmit + Vite -> src/course_generator/web/static/spa/
Pop-Location
```

The default backend suite runs offline (no network, ffmpeg, GPU, or yt-dlp);
live cases are marked `integration` and skipped by default. Frontend tests run
in jsdom with no backend or network. All of these must pass before a change is
done. Rebuild the SPA with `npm run build` after any change under `webui/`.
The built SPA is generated locally into `src/course_generator/web/static/spa/`
and is not committed.

## Project layout

```text
src/course_generator/
  sources/      # YouTube, local media, PDF, and web-article fetchers
  pipeline/     # Worker and per-source processors, ASR, OCR
  courses/      # Extraction, merge, outline, build orchestration
  notes/        # Deep-note generation and validation
  quiz/         # Question generation, sampling, flashcards, legacy scheduler
  storage/      # SQLite migrations and repositories
  llm/          # Gateway HTTP adapter, runtime wrapper, versioned prompts
  ports/        # LLMPort, Researcher, and stage-local protocols
  render/       # Markdown, HTML, DOCX, Anki, and Obsidian exports
  web/          # FastAPI app, routers, services, and built SPA host
webui/          # React + Vite + Tailwind SPA source and frontend tests
tests/          # offline unit/integration tests and Markdown golden files
docs/           # HLD, LLD, component design system, and decision history
```

## Hosted learner project (`hosted/`)

`hosted/` is a separate, standalone project for hosting the learner experience
without the local ingestion/generation stack (no yt-dlp, ffmpeg, Tesseract, or
Parakeet). The root app remains the offline studio that creates and exports
courses as JSON; the hosted app lets admins import those JSON files and lets
learners study them:

- OAuth (OIDC) login, admin/member roles, per-course access grants with an Ask
  mode permission, per-user study data, per-user star, admin-only course rename
  and soft delete (removes grants/library associations, keeps rows hidden).
- Reading notes, practice/quizzes, flashcards, mistakes, highlights, sticky
  notes, personal notes, bookmarks, search, exports, and grounded Ask when
  enabled, using the studio's shared learner UI design, responsive mobile
  bottom-sheet/safe-area behavior, and highlight/sticky/selection decisions.
- No course generation, curation, materials/sources UI/API, uploads, pin,
  folders, or cover editing. Imported segment text stays internal only for
  Ask grounding.

It keeps SQLite (see `hosted/README.md` for why and how to run/deploy it) and
has its own `pyproject.toml`, SPA build, and tests.

## Documentation

- [`docs/HLD.md`](docs/HLD.md) — high-level design, components, and decisions.
- [`docs/LLD.md`](docs/LLD.md) — low-level design, schemas, API contracts, and
  testing strategy.
- [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md) — component design values,
  tokens, typography, motion, and interaction conventions.
- [`docs/DECISION_HISTORY.md`](docs/DECISION_HISTORY.md) — local history of
  developer-driven decisions, reversals, and removed approaches; required reading
  while analyzing issues.
- [`AGENTS.md`](AGENTS.md) — engineering rules for agents and humans working in
  this repository.

## License

[MIT](LICENSE) © 2026 vishal-vs-1.

Third-party dependencies keep their own licenses; for example, the optional
`pdf` extra uses PyMuPDF (AGPL-3.0 or commercial).

## Non-goals

- Hosted multi-user service (this is a local personal tool).
- Redistribution of downloaded media.
- Running an OpenCode process inside the app.
- Direct support for other AI providers (only OpenCode Zen API keys are
  supported right now).
