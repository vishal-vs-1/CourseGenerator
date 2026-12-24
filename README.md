# Course Generator

Turn YouTube videos and playlists, local videos, audio files, PDF books,
Markdown/text files, and public web articles into a personal study course:
deep topic notes, self-paced practice quizzes, and flashcards — served by a
local FastAPI backend and a React single-page app.

Everything runs locally. Your courses, progress, notes, bookmarks, and settings
stay in a local SQLite database and `data/` directory; only LLM calls go to
**OpenCode Zen** using the API key you configure.

## Highlights

- **Sources**: YouTube video or playlist (pick videos on a selection screen with
  thumbnails, Shorts/long filters, range select, and saved-playlist sync checks
  for newly added videos), local video (+ optional sidecar VTT captions), local
  audio (transcribed by local Parakeet ASR), PDF books (optional page range, TOC
  chapter picker, and scanned-page OCR when Visual OCR is enabled), Markdown/text
  uploads, and public web articles (with an SSRF guard).
- **Notes & reader**: deep, topic-segmented study notes with explained sections,
  worked examples, key takeaways, and optional Mermaid diagrams. The reader
  renders GitHub-flavored Markdown, LaTeX math (KaTeX), syntax-highlighted code
  (long blocks collapse after 12 lines), callouts, and strict-mode Mermaid with
  zoom, native fullscreen, reset, and SVG download using bundled offline fonts.
  Reader tools include in-note search, saved scroll position, per-topic personal
  notes, manual **Mark complete**, collapsible curriculum chapters on long
  courses, and a text-selection toolbar (five-color highlights with notes,
  Explain/Simplify, Ask, create flashcard, Copy). Notes stay citation-free;
  timestamps, PDF pages, and local source links live in a collapsible **Where
  this topic came from** panel and a side-by-side/bottom-docked source player.
- **Self-paced practice**: calm, on-demand practice — no forced daily due queue,
  study streak, or confidence ratings. The reusable quiz bank offers **All**,
  **Missed only** (currently missed on the latest attempt), and **Unseen only**
  pools, a **Weak topics** quick-select (answered topics below 90% accuracy),
  **Exam** or **Instant feedback** delivery, short **Quick 10** / Standard 20 /
  All eligible sessions, optional **60 s/question timer**, autosaved drafts with
  question navigator position and flags, and resumable recent sessions. A
  numbered **Question navigator** works for any length with next-unanswered and
  Review & Submit, plus clear-answer, a pre-submit summary, and question
  reporting. Submitted sessions keep an immutable results snapshot; Results show
  **Correct / Incorrect / Skipped**, per-topic performance bars, recommended
  revision, and skipped-aware missed review. The course **Practice** tab adds
  recent attempts and a **mistake notebook**. Opening a topic marks it and its
  course **Started** without counting questions as answered; a topic is
  **Complete** at 100% latest-attempt mastery or manually marked complete
  (accuracy/mastery stay unchanged). Course stats stay scope-honest: full-course
  quiz best, mixed-sample quick quizzes, and single-topic quiz scores are tracked
  separately and never mixed.
- **Flashcards**: deterministic cards derived from notes and questions plus
  custom cards saved from note selections, with **All cards** / **Needs review**
  / **Unseen** filters, topic scoping, personal Again/Hard/Good/Easy
  self-assessment, and a 3D flip. Legacy SM-2 spaced-review tables and
  `/api/reviews/*` routes remain internal for compatibility only; normal quiz
  submission never schedules reviews or streaks.
- **Library, creation & design**: **My Library** adds favorites, pins, archive,
  folders, search/sort, Grid/List views, seven cover presets, processing/failed
  signals, and a **Continue learning** banner. **New course** opens a unified
  modal that stages mixed materials (YouTube, PDF, video, website, audio,
  text/Markdown) with drag-drop auto-detection, title suggestions, duplicate
  detection, PDF page ranges, optional video captions, local previews, and
  YouTube playlist handoff to the selection screen (which shows total and
  selected duration). Warm paper light and warm-black dark themes with ink-blue accents pair shared
  Framer Motion primitives with semantic/danger tokens, touch-sized controls,
  reduced-motion support, and a `?` keyboard shortcut reference. The course
  workspace uses **Learn / Materials / Generate / Practice / More** tabs, while
  **Global Settings** groups Gateway & Models, Speech-to-Text, Defaults & Data,
  and Usage. The **More** tab also holds course details, backup/export links,
  coverage, and build history.
- **Personal layer**: SQLite bookmarks, five-color highlights with notes,
  per-topic personal notes, grounded **Ask this course** chat with verified
  citations, and global `Ctrl+K` full-text search across courses, topics/notes,
  questions, and transcripts.
- **Curation & coverage**: cross-source coverage matrix with gap-fill and
  extension question generation; curation slide-over for topic edits/reorder/
  merge/delete, manual note editing, question edit/flag/report/delete, and
  preview-then-accept single-topic regeneration. Manual note edits and flagged/
  edited questions survive incremental rebuilds, and edited notes are skipped
  before note-generation LLM calls.
- **Builds & exports**: source processing is separated from AI generation in the
  **Generate** tab and status strip, which show failed source titles/errors with
  targeted retry, current stage, elapsed/ETA timing, and live notes refresh while
  a build runs. Background builds stream SSE progress (with fallback polling),
  support cancel, persist history, and track token usage. Regenerate keeps edited
  notes and answered questions. JSON backup
  (`course-generator-dump/2`) restores course content, bookmarks, session result
  snapshots/navigator state, and learner data (highlights, personal notes,
  completions, custom flashcards, ratings, saved playlists, library settings),
  while `/1` backups remain importable. It works alongside printable HTML, Word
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
  - Tesseract for Visual OCR over video frames and scanned PDF pages
- An **OpenCode Zen API key** (the only supported AI provider) and a model
  selected in Global Settings — see [AI API key](#ai-api-key-opencode-zen-only)

Settings → **Gateway & Models** → **Optional tools** shows which of these are
missing on your computer and the command that installs each one.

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
3. Start the app and open <http://127.0.0.1:8081/app/settings> → **Gateway &
   Models**. Paste the key into **Gateway API key**, save, refresh the model list
   if needed, then choose the model you want and save again.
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
can be downloaded once from the **Speech-to-Text** settings tab.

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
