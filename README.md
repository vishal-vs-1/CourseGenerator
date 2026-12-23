# Course Generator

Turn YouTube videos and playlists, local videos, audio files, PDF books,
Markdown/text files, and public web articles into a personal study course:
deep topic notes, self-paced practice quizzes, and flashcards — served by a
local FastAPI backend and a React single-page app.

Everything runs locally. Your courses, progress, notes, bookmarks, and settings
stay in a local SQLite database and `data/` directory; only LLM calls go to the
gateway you configure.

## Highlights

- **Sources**: YouTube video or playlist (pick videos on a selection screen with
  thumbnails, Shorts/long filters, range select, and saved-playlist sync checks
  for newly added videos), local video (+ optional sidecar VTT captions), local
  audio (transcribed by local Parakeet ASR), PDF books (optional page range, TOC
  chapter picker, and scanned-page OCR when Visual OCR is enabled), Markdown/text
  uploads, and public web articles (with an SSRF guard).
- **Notes**: deep, topic-segmented study notes with explained sections, worked
  examples, key takeaways, and optional Mermaid diagrams. The reader renders
  GitHub-flavored Markdown, LaTeX math (KaTeX), syntax-highlighted code,
  callouts, and strict-mode Mermaid with a zoom lightbox using bundled offline
  fonts. Notes stay citation-free; timestamps, PDF pages, and local source links
  live in a collapsible **Where this topic came from** panel and a dockable
  source player.
- **Self-paced practice**: calm, on-demand practice — no forced daily due queue,
  study streak, or confidence ratings. The reusable quiz bank offers **All**,
  **Missed only** (currently missed on the latest attempt), and **Unseen only**
  pools, a **Weak topics** quick-select (answered topics below 90% accuracy),
  **Exam** or **Instant feedback** delivery, short **Quick 10** / Standard 20 /
  All eligible sessions, autosaved drafts, and resumable recent sessions.
  Opening a topic marks it and its course **Started** without counting questions
  as answered; a topic is **Complete** only once every question has been
  answered correctly on its latest attempt (100%). Course stats stay
  scope-honest: full-course quiz best, mixed-sample quick quizzes, and
  single-topic quiz scores are tracked separately and never mixed.
- **Flashcards**: deterministic cards derived from notes and questions with
  **All cards** / **Needs review** / **Unseen** filters, topic scoping, personal
  Again/Hard/Good/Easy self-assessment, and a 3D flip. Legacy SM-2 spaced-review
  tables and `/api/reviews/*` routes remain internal for compatibility only;
  normal quiz submission never schedules reviews or streaks.
- **Dashboard & design**: a compact course library keeps course cards above the
  fold with status/draft pills, mastery %, full-quiz best, conditional
  missed/unseen counts, and an overflow menu. Framer Motion powers shared
  page/stagger/slide-over/modal/count-up/mastery-ring/sliding-tab primitives,
  the collapsible build dock, pause-aware toasts, animated question transitions,
  and the flashcard flip; every animation honors `prefers-reduced-motion`.
- **Personal layer**: SQLite bookmarks, highlights with personal notes, grounded
  **Ask this course** chat with verified citations, and global `Ctrl+K`
  full-text search across courses, topics/notes, questions, and transcripts.
- **Curation & coverage**: cross-source coverage matrix with gap-fill and
  extension question generation; curation slide-over for topic edits/reorder/
  merge/delete, manual note editing, question edit/flag/delete, and
  preview-then-accept single-topic regeneration. Manual note edits and flagged/
  edited questions survive incremental rebuilds, and edited notes are skipped
  before note-generation LLM calls.
- **Builds & exports**: background builds with live SSE progress (with fallback
  polling), cancel, persisted build history, and token usage telemetry; JSON
  backup (`course-generator-dump/2`, includes bookmarks) plus printable HTML,
  Word `.docx`, Anki TSV/CSV, Obsidian ZIP, and Markdown exports.
- **LLM**: any OpenAI-compatible gateway; first-class support for the OpenCode
  gateway (Go subscription or pay-as-you-go key). Calls go live — there is no
  cached or offline fallback.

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
- An **OpenAI-compatible gateway API key and model** configured in Settings

Python extras in `pyproject.toml`:

| Extra | Installs | Needed for |
|---|---|---|
| `media` | `yt-dlp` | YouTube videos and playlists |
| `pdf` | `PyMuPDF` | PDF books |
| `ml` | `sherpa-onnx` | Local speech-to-text (Parakeet) |
| `dev` | pytest, Hypothesis, ruff, mypy | Development and tests |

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

Then open <http://127.0.0.1:8081/app/settings> to enter your gateway API key and
pick a model. Builds and explanations require a saved key and model; there is no
offline fallback. The local ASR model can be downloaded once from the
**Speech-to-Text** settings tab.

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
in jsdom with no backend or network. Rebuild the SPA with `npm run build` after
any change under `webui/`.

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

## Non-goals

- Hosted multi-user service (this is a local personal tool).
- Redistribution of downloaded media.
- Running an OpenCode process inside the app.
