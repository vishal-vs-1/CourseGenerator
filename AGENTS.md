# AGENTS.md

Operating rules for AI agents and humans working in this repository.
Read this file, `docs/HLD.md`, `docs/LLD.md`, `docs/DESIGN_SYSTEM.md`, and
`docs/DECISION_HISTORY.md` before changing anything. **While analyzing issues or
investigating behavior, read `docs/DECISION_HISTORY.md` first** — it records why
developer-driven decisions were made, including features/approaches intentionally
removed; do not revive removed behavior without a new decision recorded there.

## Project

Personal tool that turns a YouTube video, YouTube playlist, local video file, or
PDF book into clean study notes and quizzes. Pipeline: ingest → transcript/PDF
text (+ optional fixed-interval OCR) → segments timeline → extraction/merge →
outline → notes → quiz. LLM calls go through the OpenCode gateway over plain HTTP;
no OpenCode process runs inside this application.

Stack: Python 3.12+, SQLite, yt-dlp, PyMuPDF, sherpa-onnx Parakeet local ASR,
Tesseract OCR over fixed-interval ffmpeg frames, httpx. Frontend: React + Vite
(`webui/`). Tooling: pytest, ruff, mypy. Platform: Windows first, but code must
stay portable.

Layout: `sources/` (yt-dlp/local/PDF fetchers), `storage/` (SQLite, migrations,
repositories, playlist batches), `pipeline/` (worker + per-source processing,
ASR, OCR), `courses/build.py` (extraction/merge/outline/notes/quiz
orchestration), `llm/gateway.py` (HTTP adapter) and `llm/runtime.py`
(runtime-switchable wrapper), `ports/` (`LLMPort`, `Researcher`), `web/app.py`
(FastAPI JSON API + SPA serving), `webui/` (SPA source).

## Permission and interaction rules

1. **Do not edit files without explicit user permission.** Answering a question,
   reviewing code, or diagnosing an issue never authorizes changes. Do not start
   fixing, refactoring, or implementing anything until the user explicitly asks
   for that change.
2. **Questions get answers only.** If the user asks a question — including
   whether something was implemented correctly, what was changed, or whether an
   issue was caused — answer the question directly. Do not start editing or
   fixing issues you mention unless the user asks you to fix them.
3. **Do not commit or push without explicit permission.** Never run `git commit`
   or `git push` unless the user explicitly grants permission for that commit/
   push. Leave changes uncommitted and report the working-tree status instead.
4. **Report issues, then wait for direction.** If you discover a problem while
   answering a question, explain what is wrong and wait for the user to decide
   whether and how it should be fixed.

## Non-negotiable rules

1. **Follow SOLID.** Every module has one reason to change, depends on ports rather
   than concrete adapters, and extends behavior by adding implementations, not by
   editing shared branches.
2. **Every piece of functionality ships with tests.** No behavior is "done" without
   a test that would fail if it broke.
3. **Keep the blast radius minimal.** The smallest diff that fully solves the task.
   No drive-by refactors, renames, formatting churn, or dependency upgrades.
4. **Comment all code that is written.** Docstrings on every module, class, and
   public function; inline comments explain *why*, not *what*.
5. **Keep HLD, LLD, and Design System in sync in the same change — mandatory gate.**
   `docs/HLD.md`, `docs/LLD.md`, and `docs/DESIGN_SYSTEM.md` are living
   documents. Every change must update every affected doc to match the code
   (or explicitly record why none were affected) before the change is
   considered complete. Any statement in any of these docs that contradicts
   the code is a defect. `docs/DESIGN_SYSTEM.md` must be updated whenever UI
   layout, components, visual styling, tokens, typography, motion,
   responsive/mobile behavior, or accessibility conventions change. See
   "HLD / LLD / Design System sync gate" below.
   **Record developer-driven decisions and removals in
   `docs/DECISION_HISTORY.md` in the same change** (reason, what changed,
   tradeoffs), and treat it as required reading while analyzing issues.
6. **Leave the repo better than you found it**, without expanding scope.

## SOLID in this repo

- **S**ingle responsibility: `sources/` only fetches media/text, `storage/` only
  persists, `llm/` only talks to the gateway, `pipeline/` only processes source
  jobs, `courses/build.py` orchestrates one build, `web/app.py` only serves HTTP.
- **O**pen/closed: new sources, LLM providers, or quiz modes are new adapters or
  strategies behind an existing port, not new `if` branches in a stage.
- **L**iskov: every `LLMPort`, `Researcher`, and stage-local port implementation
  (`Processor`, `PdfReader`, `KeyframeExtractor`, `OcrEngine`, ...) must be
  interchangeable with its fake used in tests (`StubLLM` for `LLMPort`).
- **I**nterface segregation: small ports (`LLMPort`, `Researcher`, plus the
  stage-local protocols) instead of one god interface.
- **D**ependency inversion: `domain/` and `pipeline/` depend on protocols/ports;
  concrete libraries live in `sources/`, `storage/`, `llm/`, `render/`, and `web/`.

## Blast radius rules

- One concern per change. Never mix a refactor with a behavior change.
- Prefer additive changes (new module, new strategy) over editing shared code.
- Do not rename or move files unless the task requires it.
- Do not reformat or "clean up" files you did not need to touch.
- Never delete `data/`, generated artifacts, or files you did not create; inspect
  unfamiliar files first.
- Public interface changes require updating every call site, tests, and docs in the
  same change.
- If a change would ripple through many modules, introduce a port or adapter
  instead of editing them all.
- Risky stage changes go behind a config flag until the tests prove them.

## Tests

- Unit tests for all pure logic (parsing, sampling, validation, prompt builders).
- Integration tests for the pipeline and API using fakes (`StubLLM` in
  `tests/support/stub_llm.py`, fake runners/providers, temporary SQLite
  databases). **No network, ffmpeg, GPU, or yt-dlp in the default suite.**
- Slow/network/GPU tests are marked (`@pytest.mark.integration`,
  `@pytest.mark.slow`) and skipped by default.
- Golden files for rendered Markdown (notes, quiz).
- Property-based tests (Hypothesis) for invariants: sampling without replacement,
  option shuffling preserves the correct answer, selection ranges round-trip.
- Every bug fix starts with a regression test that reproduces it.
- Coverage target: domain + application logic ≥ 90%; do not chase 100% on glue.

## Comments

- Every module: docstring with purpose, responsibilities, and boundaries.
- Every public class/function: Google-style docstring with Args/Returns/Raises.
- Inline comments for invariants, tradeoffs, workarounds, and non-obvious *why*.
- No commented-out code, no stale comments, no noise that restates the code.
- `TODO(owner): reason` for deferred work; never leave an unexplained TODO.

## HLD / LLD / Design System sync gate (mandatory)

Run this gate before finishing **every** change. Missing or stale docs make the
change incomplete; do not report success until it passes.

1. **Diff-driven updates:** list every file, route, payload, schema, field,
   constant, config/env var, prompt, state, and UI flow changed. Update every
   affected section of `docs/HLD.md`, `docs/LLD.md`, and
   `docs/DESIGN_SYSTEM.md` in the same change. Any UI/component/style/token/
   typography/motion/responsive/accessibility change requires a
   `docs/DESIGN_SYSTEM.md` update (or an explicit "No design-system impact"
   reason in the final response).
2. **Reality check:** re-read the touched doc sections and verify each named file,
   module, route, table, column, env var, constant, schema field, and behavior
   exists and matches the code. Remove or rewrite stale claims — never leave
   outdated "target design" text beside current behavior.
3. **Same-change rule:** never defer documentation to a follow-up turn or commit,
   never write "docs later"/TODO docs, and never assume small edits (UI copy,
   payload trimming, defaults, endpoint behavior, visual tweaks) are exempt. If
   behavior or implementation changed, the docs change in the same diff.
4. **When unsure, update:** update all three docs if a change touches
   architecture, components, design tokens/visuals, data flow, concurrency,
   storage, external systems, non-functional requirements, interfaces, schemas,
   algorithms, prompts, error handling, config, dependencies, tests, API payloads,
   or SPA behavior.
5. **Drift discovered = fix now:** if you find existing doc/code drift while
   working, correct it in the same change before claiming completion.
6. **Final evidence:** in the final response, state which docs were updated and
   what was verified, or explicitly state "No doc impact: <reason>" when no
   documentation change was needed. Also record any developer decision/reversal
   in `docs/DECISION_HISTORY.md` and mention it in the final evidence.

## LLM rules

- All LLM calls go through `llm/gateway.py` behind `LLMPort` (`llm/runtime.py`
  swaps the active adapter after settings changes). No provider SDK usage anywhere
  else.
- Prompts are versioned code in `llm/prompts.py`; no ad-hoc prompts in business logic.
- Every response is schema-validated. Invalid output is retried with the validation
  error (max 2), then the stage fails with a clear error.
- No response cache: every LLM call goes live; never persist or replay model output.
- No hardcoded model IDs; resolve them from config and the gateway model list.
- Track tokens/cost per task. Never log API keys or full secrets.

## Data and secrets

- `OPENCODE_API_KEY` comes from the environment (`.env` is gitignored).
- `data/` is gitignored; downloaded media and generated artifacts never enter git.
- SQLite is the source of truth; files under `data/<video_id>/` are cacheable
  artifacts that can be regenerated.
- Don't log personal content at INFO level; debug logs are opt-in.

## Windows notes

- Use `pathlib.Path`; never hardcode separators.
- `multiprocessing` uses spawn: guard entrypoints with `if __name__ == "__main__"`,
  keep worker payloads picklable, never pass model objects between processes.
- Don't assume `fork` or Unix signals.

## Code style

- Type hints on all public functions; mypy strict for `src/`.
- Small functions with one reason to change; prefer composition over inheritance.
- Explicit exception types; no bare `except`.
- Structured logging with context (`video_id`, `job_id`, `stage`).
- Config is injected, never read from globals inside domain code.

## Definition of done

- [ ] Behavior is covered by tests and the suite is green.
- [ ] `ruff check` and `ruff format --check` are clean.
- [ ] `mypy` is clean.
- [ ] Docstrings/comments updated for everything written.
- [ ] `docs/HLD.md`, `docs/LLD.md`, and `docs/DESIGN_SYSTEM.md` updated in the same diff (or explicit "No doc impact" reason recorded) and verified against the changed code — **hard gate: not done until docs match code**.
- [ ] Developer decisions/reversals recorded in `docs/DECISION_HISTORY.md` when made.
- [ ] No secrets or generated data staged.
- [ ] The diff is small enough to review in one sitting.
