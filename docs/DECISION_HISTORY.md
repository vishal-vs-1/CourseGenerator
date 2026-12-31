# Decision History

Status: living local log of developer-driven decisions, reversals, and removals.

**Required reading:** read this file while analyzing issues or investigating why
the implementation behaves a certain way, alongside `docs/HLD.md`,
`docs/LLD.md`, and `docs/DESIGN_SYSTEM.md`. It explains the *why* behind choices
that are not obvious from the current code alone — especially removed features
and approaches that were tried and intentionally abandoned. Do not revive removed
behavior or revert a recorded decision without an explicit new developer decision
recorded here.

Append new entries at the bottom with the date, decision, reason/context, what
changed, tradeoffs, and related docs/files. Never rewrite or delete old entries;
mark a superseded entry clearly with a pointer to the newer entry.

---

## 2026-12-30 — Remove deterministic correctness checks from content review

**Decision (developer):** Remove the deterministic correctness-checking layer
(`notes/correctness.py`) from the content-review pipeline. Structural validation
plus the AI content reviewer, targeted repair, and AI verification are enough.

**Why:**
- The deterministic checker produced false **critical** findings that blocked
  topics and caused their generated notes/questions to be deleted on first builds.
  Two concrete causes observed in live builds:
  1. Arithmetic equations written in LaTeX/Markdown (`$11157 = 2 \times 62^2 + ...$`)
     were truncated into fragments like `11157 = 2` and flagged critically.
  2. Step-trace event labels combining actions/timestamps
     (`"Second 15 refill, then second 16 request 6 consumes it"`) were misparsed:
     timestamps/request numbers were read as token counts and `"refilled"` was
     treated as a refill action, producing a false critical state-transition error.
- Diagram/prose exact-label matching also produced large advisory noise (dozens of
  findings and repair calls) despite the AI reviewer already judging diagram
  correctness semantically.
- The developer judged the AI reviewer sufficiently accurate and more capable of
  judging educational correctness without the deterministic layer; the extra
  maintenance and false-blocking risk outweighed its benefits.

**What changed:**
- Deleted `src/course_generator/notes/correctness.py` and
  `tests/unit/test_correctness.py`.
- Removed deterministic issue generation, deterministic/LaTeX/state-transition/
  diagram-prose/quiz-quality checks, deterministic advisory handling, deterministic
  repair re-checks, and deterministic/report category preservation from
  `review/service.py`.
- Review pipeline is now: structural note validation → AI reviewer (combined
  standard or separate thorough lesson/quiz review, with private source evidence)
  → targeted repairs (max 4 targets per topic) → one batched AI verification call
  per topic (failed patches reverted) → publish or block critical failures.
- Kept structural validation/diagram schema validation, AI review/repair/verify
  prompts and schemas, manual-edit protection, critical-issue rollback/pending
  behavior, review progress stages, settings, build-history report, and build
  completion `Saved after rollback` totals.
- Kept quiz/notes prompt guidance for better distractors and objective short
  answers; only the deterministic checker was removed.
- Updated `docs/HLD.md`, `docs/LLD.md`, and `README.md` to match the AI-only
  review pipeline. No design-system/UI layout change.

**Tradeoff accepted:** Without deterministic checks, a wrong calculation or
inconsistent example can pass if the AI reviewer misses it. The reviewer is
another language model and can still make mistakes; this is accepted by the
developer's decision above.

**Related:** Supersedes the deterministic-checks portion of HLD decision 97 and
the deterministic parts of decision 98. Old persisted `build_runs.review_json`
reports may still contain deterministic categories from earlier runs for history;
new runs do not produce them.

**Superseded in part (2026-12-30):** the repair/verification mechanics described
above (single-target repairs, max 4 targets, one batched verification call) were
replaced by the multi-target/verdict redesign in the next entry. The removal of
deterministic checks and the AI-only correctness gate remain in force.

---

## 2026-12-30 — Multi-target AI review/repair/verification redesign, source-error guidance, and recoverable review drafts

**Decision (developer):** Fix the live URL Shortener review failure by
redesigning the reviewer/repair/verification contract instead of relying on
single-target issues or unmatched-verification workarounds; add explicit
source-error guidance to the reviewer prompt; preserve unpublished review
attempts as recoverable drafts with a retry path.

**Why:**
- The live URL Shortener topic failed a critical calculation defect
  (`365 billion × 100 bytes = 36.5 TB`, written as `365 TB` in block `b5`,
  repeated in block `b9` and `key_point:1`; the source PDF itself contained the
  erroneous formula). The reviewer correctly identified the error but could
  only attach one structured target (`b5`), so repair fixed one occurrence and
  verification complained about the unmodeled repeats. The old verifier
  response (`verified` + `remaining_issues` matched by refs or problem text)
  then treated the unmatchable repeat as inconclusive and reverted every repair
  in the topic, blocking it and deleting its generated note/questions.
- The developer explicitly asked for source-error guidance: source material
  may contain factual/mathematical/typographical/conceptual errors; the
  reviewer must evaluate correctness independently, identify `source_error`
  with reasoning and corrected content, preserve the distinction between source
  fidelity and factual correctness, and verification must independently
  validate corrections rather than reject them just because they differ from
  the source.
- The developer also asked to implement the attached review’s Phase
  verification redesign and to retain failed content as an unpublished draft
  so a blocked lesson can be retried without paying for full regeneration.

**What changed:**
- **Schemas/prompts (`REVIEW_PROMPT_VERSION = "2026-12-30.2"`):
  `ReviewIssueSchema` gains `issue_id`, structured `targets` (one logical
  defect = one issue with all affected blocks/summary/key-points/questions;
  legacy singular refs and concise string labels remain compatible), and the
  `source_error` category/aliases. `RepairPatchSchema` supports multi-target
  `patches` per issue (legacy single-target responses still accepted).
  `RepairVerificationSchema` replaces the global boolean with explicit
  per-issue `results` (`resolved`/`partially_resolved`/`unresolved`/
  `regression`/`inconclusive`, `remaining_targets`, `reason`) plus
  `new_issues`; a missing verdict is never success. `_REVIEW_SYSTEM`,
  `_REPAIR_SYSTEM`, and `_VERIFY_SYSTEM` document multi-target grouping,
  source-error independence, and verification of the complete corrected
  lesson/quiz. Prompts/schemas stay mirrored in `hosted/`.
- **Service (`review/service.py`):** one focused repair call per logical issue
  repairs all its targets atomically (validated before commit; caps
  `MAX_TOPIC_REPAIRS=4`, `MAX_TOTAL_TARGET_PATCHES=12`, `MAX_REPAIR_ROUNDS=2`,
  `MAX_VERIFICATION_ROUNDS=2`); at most two verification rounds receive the
  complete current lesson+quiz and allow one bounded follow-up repair for
  partial/unresolved targets. Only matched issue groups are reverted on
  failure/regression/inconclusive; unrelated verified corrections are kept;
  no prose-based target matching; `new_issues` are reported separately and
  critical ones block. Distinct defects on the same target are no longer merged
  as duplicates; a repeated new issue reopens a corrected issue. Source errors
  are preserved as a category; deterministic factual checks are not
  reintroduced.
- **Drafts/retry (`036_review_drafts.sql`, `ReviewDraftRepository`,
  `courses/build.py`, `web/routers/builds.py`):** blocked, errored, or rejected
  reviewed topics save attempted `Note`/`Question` content as an unpublished
  `review_drafts` row before restoring/deleting published content (so
  unverified content is never published); retry-review re-reviews the draft,
  preserves manually edited notes (refuses retry promotion) and
  manual/flagged/answered questions, promotes on pass, clears pending work,
  and deletes the draft. Routes: `GET /api/courses/{id}/review-drafts`,
  `POST /api/courses/{id}/topics/{topic_id}/retry-review`.
- **UI/report:** Build history unresolved rows show `issue_id`, all structured
  targets (`section/block`, `key_point:N`, question id, `summary`) or legacy
  refs, and review notes; layout/styling unchanged. `docs/HLD.md`,
  `docs/LLD.md`, `docs/DESIGN_SYSTEM.md`, and `README.md` synced.

**Tradeoff accepted:** Review now makes more structured model calls with
explicit per-issue verdicts and bounded retry rounds; worst-case calls per
topic can exceed the single-call design, and repair/verification quality still
depends on the AI model. In exchange, repeated occurrences are repaired
consistently, verification failures are attributable and selective,
inconclusive/missing verdicts cannot silently publish content, and failed
attempts are recoverable without regeneration. Drafts are local SQLite data
(not exported/backed up) and persist until promoted, superseded, or cascaded
with topic/course deletion.
