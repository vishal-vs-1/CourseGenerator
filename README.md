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
  audio (transcribed by local Parakeet ASR), PDF books (optional page range, TOC
  chapter picker, and scanned-page OCR when **Extract slide text** is enabled),
  Markdown/text uploads, and public web articles (with an SSRF guard).
- **Notes & reader**: deep, topic-segmented study notes with explained sections,
  worked examples, key takeaways, and optional Mermaid diagrams. The reader
  renders GitHub-flavored Markdown, LaTeX math (KaTeX), syntax-highlighted code
  (long blocks collapse after 12 lines), callouts, and strict-mode Mermaid with
  zoom, native fullscreen, reset, and SVG download using bundled offline fonts.
  The calm reading layout keeps the lesson heading, "N min read" estimate,
  Bookmark, Ask, text appearance, and More near the top with the prose, and a
  bottom **Mark as read** / **Previous** / **Next** row. More opens in-note
  search, focus mode, topic quiz, Flashcards, personal notes, highlights, one
  lazily loaded **Sources & references** disclosure, and extension questions;
  the right rail is the only table of contents. Reading position is stored as
  section + relative offset (whole-document ratio fallback; no anchor above the
  first section), so expanding content or changing fonts does not lose your
  place. **Mark as read** at the bottom records reading completion independently
  of quiz mastery. Notes stay citation-free; timestamps, PDF pages, and local
  source links live in the collapsible **Sources & references** panel and source
  player.
- **Progress model**: four independent readings — **Reading** (topics marked
  read / total), **Coverage** (unique attempted questions / total), **Accuracy**
  (latest correct / attempted; unseen questions never lower it), and **Mastery**
  (currently mastered / total). Opening a topic records first/last-viewed times
  and a Reading state without marking the course in progress; manual reading
  completion never grants quiz mastery. Weak topics require at least one
  currently missed question and attempted accuracy below the configurable
  threshold (90% by default). Course cards show Reading only; detailed
  Coverage/Accuracy/Mastery live inside Practice and course details.
- **Self-paced practice**: one unified **Practice** tab — no separate quiz page,
  forced daily due queue, study streak, or confidence ratings. An active draft
  appears first with one-click **Resume**. The compact builder combines **All /
  Missed / Unseen** pools with **10 / 20 / All / Custom** counts, a collapsed
  searchable topic selector (**Select all** vs **Select shown**), **Weak topics**
  auto-selection, one **Instant feedback** checkbox, and an optional server-timed
  **1 minute/question** countdown (absolute expiry persists across refresh and
  background throttling). The Start button shows the actual count. Sessions have
  a collapsible mobile / sticky desktop question navigator, one question
  position indicator with a separate answered count and progress bar, clear-answer
  and report actions in an overflow menu, autosaved drafts with navigator state
  and flags, and a pre-submit summary. Submitted sessions keep an immutable
  results snapshot, and GET results replays persisted first-submit mastery
  transitions. Results shows a compact score, review questions (incorrect/skipped
  first, explanations expanded on demand), hides the review toggle when all are
  correct, omits "Why was I wrong?" for correct answers, shows a typed-answer
  diff only for wrong short answers, and offers Retry incorrect & skipped.
  Only genuine new mastery transitions are celebrated once (no automatic
  confetti). Recent attempts and lazy-loaded missed questions live in collapsed
  sections. **Flashcards** are part of Practice too (All cards / Needs review /
  Unseen with topic-scoped counts preserved across the Quiz/Flashcards toggle).
- **Library, creation & design**: **Library** header with favorites, pins,
  archive, folders, search/sort (hidden for small libraries until requested),
  Grid/List views, muted course identity icons, processing/failed signals only
  when attention is needed, and a compact **Continue** row. Course cards show
  reading progress and Continue/Practice, not quiz/mastery clutter. **New
  course** is a simple modal with name + material picker (URL auto-detection,
  file drop type detection, explicit paste-text option uploaded as Markdown,
  PDF page range, optional captions, title suggestions, local previews,
  Add another material), material list only after adding, visible **Extract
  slide text** checkbox above collapsed Advanced options, and YouTube playlist
  handoff to selection. Backup import lives in the Library actions menu. The
  course workspace uses **Learn / Practice / Materials** tabs with an overflow
  menu (Edit course, Generation settings, Edit content, Coverage, Build history,
  Export, Backup, Archive). The cool slate palette uses `#F7F8FA` light /
  `#101214` dark with a restrained blue accent and `--color-accent-contrast`
  button labels; Inter drives the UI while Newsreader is reserved for reading
  content. One global BuildDock (plus the Generate dialog's detailed progress)
  is the only AI-generation indicator. Settings is one screen: Model & API
  (single form, model picker + manual Refresh, Save disabled until changed),
  Speech recognition, Reading, and System (missing tools shown prominently with
  healthy dependencies collapsed behind "All installed", collapsible storage,
  and Usage loaded lazily on open with Refresh and model+task rows), with
  accurate local-storage vs external-processing wording; no misleading footer.
- **Personal layer**: SQLite bookmarks, five-color highlights with notes,
  per-topic personal notes, grounded **Ask this course** chat with verified
  citations, and global `Ctrl+K` full-text search across courses, topics/notes,
  questions, and transcripts.
- **Curation & coverage**: compact coverage summary with a topic picker showing
  relevant subtopics, supporting/missing sources, single-source ideas, and an
  optional windowed detailed matrix (contained horizontal scroll) so large
  courses stay responsive; gap-fill and extension generators sit in a collapsed
  section. Duplicate-topic clusters (title-guarded content similarity, 3+
  matches grouped) are flagged with one-click merge preserving references and
  learner history (views, completions, personal notes, custom flashcards) or
  Edit content review. Curation slide-over handles topic edits/reorder/merge/
  delete, manual note
  editing, question edit/flag/report/delete, and preview-then-accept single-topic
  regeneration. Manual note edits and flagged/edited/answered questions survive
  incremental rebuilds, and edited notes are skipped before note-generation LLM
  calls and reported as skipped items.
- **Materials & generation**: **+ Add material** sits at the top of Materials
  using the same picker as course creation; the source list is paginated with
  search/status filters, checkboxes for bulk delete, one controlled row menu at
  a time, Retry only on failed sources, and type icons. **Generate** opens a
  compact dialog (Model, Thinking, Extract slide text, Generate, Advanced:
  Regenerate with an overwrite/preserve confirmation dialog, Save as default, Use
  default) with exact overwrite/preserve wording. Source readiness/recovery
  stays separate from AI generation, and failures surface only when attention is
  needed. One global BuildDock (plus the dialog's detailed BuildCard/stepper) is
  the only AI-generation indicator.
- **Builds & exports**: background builds stream SSE progress to the global dock
  and course/dialog views, with fallback polling while disconnected, cancel,
  persisted history, and token telemetry. Progress uses actual completed work
  units per stage (`done`/`total`), stays monotonic, derives overall percent from
  `work_done/work_total` once all stage totals are known, reserves 100% for a
  confirmed complete status, shows an indeterminate indicator when any stage
  total is unknown, computes current-stage ETA only after enough observations
  (samples reset when a stage resumes), and shows tracked failed/skipped item
  counts when positive (failed extraction lessons, failed per-topic notes,
  skipped manually edited notes). JSON backup
  (`course-generator-dump/2`) restores course content, bookmarks, session result
  snapshots/navigator state, frozen session scope and timer deadline, persisted
  newly-mastered ids, and learner
  data (highlights, personal notes, reading completions, first/last views, custom
  flashcards, ratings, saved playlists, library settings),
  while `/1` backups remain importable (preserving remapped retry question ids).
  It works alongside printable HTML, Word
  `.docx`, Anki TSV/CSV, Obsidian ZIP, and Markdown exports.
- **LLM**: **OpenCode Zen is the only supported AI provider right now** — bring
  one OpenCode Zen API key and pick a model from its catalog. Direct OpenAI,
  Anthropic, Google, OpenRouter, or local-model keys are not supported. Calls go
  live — there is no cached or offline fallback.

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
collapsed behind "All installed").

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
3. Start the app and open <http://127.0.0.1:8081/app/settings> → **Model &
   API**. Set the key, refresh the model list if needed, choose the model you
   want, and save.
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
docs/           # HLD and LLD design documents
```

## Documentation

- [`docs/HLD.md`](docs/HLD.md) — high-level design, components, and decisions.
- [`docs/LLD.md`](docs/LLD.md) — low-level design, schemas, API contracts, and
  testing strategy.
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
