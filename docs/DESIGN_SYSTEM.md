# Component Design System

Status: living reference for the SPA's visual values, component anatomy, and motion.
Update it in the same change that alters design tokens, reusable component styling,
or animations. Architecture lives in [`HLD.md`](HLD.md), implementation contracts
in [`LLD.md`](LLD.md), and engineering rules in [`AGENTS.md`](../AGENTS.md).

## 1. Source of truth

| Area | Source files |
|---|---|
| Color tokens, surfaces, typography, CSS classes, keyframes | `webui/src/index.css` |
| Theme mode persistence and `data-theme` / `data-glass` switches | `webui/src/themeMode.ts`, `webui/src/main.tsx`, `webui/src/App.tsx` |
| Framer Motion primitives and easing constants | `webui/src/components/motion.tsx` |
| Reusable presentational primitives | `webui/src/components/ui.tsx` |
| Anchored menu placement | `webui/src/hooks/useViewportPlacement.ts`, `Select.tsx`, `ModelCombobox.tsx` |
| Responsive/mobile behavior | `webui/src/hooks/useMediaQuery.ts`, `mobileContract.test.ts`, `components/mobileSheets.test.tsx`, `index.css` |
| Dark Glass pointer flow | `webui/src/hooks/glassPointer.ts`, `webui/src/index.css` |
| Reader note proximity glow | `webui/src/components/course/noteProximity.ts`, `webui/src/index.css` |
| Structured diagram viewer geometry/rendering | `webui/src/components/StructuredDiagram.tsx`, `structuredDiagramModel.ts`, `structuredDiagramLayout.ts`, `structuredDiagramTrace.ts`, `webui/src/index.css` |
| Contrast/style contracts | `webui/src/theme.test.ts` |

Everything visual is CSS-first (Tailwind v4 `@theme` plus `@layer components`);
there is no separate `tailwind.config`. Component callers may add Tailwind
utility overrides; when a one-off class conflicts with a shared token, the
shared token remains the baseline.

## 2. Design principles

- **Calm study surface:** muted surfaces, one primary accent per region, hairline
  borders, restrained shadows, and reading-oriented typography.
- **One obvious primary action per region:** `.btn-primary` is the only filled
  accent action; everything else steps down to ghost/quiet/danger variants.
- **Purposeful local motion:** crisp exponential settles, no rubbery bounce, no
  whole-page route animation; every effect has a reduced-motion fallback.
- **Reusable primitives first:** prefer `motion.tsx`, `ui.tsx`, shared button /
  chip / input classes, and CSS appearance switches over per-screen one-offs.
- **Themes are switches, not forks:** Light / Dark / System keep original solid
  surfaces; **Dark Glass** toggles transparent glass styling through
  `html[data-glass="true"]`.
- **Studio and hosted share one learner UI:** the hosted SPA reuses the studio's
  shared components, tokens, responsive rules, toast/selection/highlight/sticky
  decisions, and mobile bottom-sheet behavior; hosted only removes studio-only
  generation/materials/sources/curation features and adds auth/admin screens.
  It is a feature-light variant, not a visual fork.

## 3. Themes and color tokens

### 3.1 Theme modes

`ThemeMode = "system" | "light" | "dark" | "dark-glass"` (`themeMode.ts`).

- Storage: `cg-theme-mode`; legacy `cg-theme` is kept in sync (`light`/`dark`,
  removed for `system`). Theme change event: `cg-theme-change`.
- Applied attributes on `<html>`: `data-theme="light" | "dark"` and
  `data-glass="true" | "false"` (`dark-glass` resolves to dark + glass true).
- `main.tsx` applies the stored theme before first paint; `App.tsx` re-applies at
  startup and follows OS `prefers-color-scheme` while in System mode.
- Settings → Appearance offers **System / Light / Dark / Dark Glass**.
- Reader width: `cg-reader-width` (`normal`/`wide`) + `html[data-reader-width]`.
  Reader text prefs: `cg-reader-prefs` JSON `{ size: "sm" | "md" | "lg", font: "sans" | "serif" }`.
  Motion has no in-app preference or stored key; it follows OS
  `prefers-reduced-motion` only.
- Saved text highlights use `--highlight-yellow` / `--highlight-green` /
  `--highlight-blue` / `--highlight-pink` / `--highlight-purple` translucent
  fills (light and dark tuned) painted via CSS Custom Highlight
  `::highlight(note-highlight-<color>)`; DOM text stays untouched.
- Sticky notes are visually separate from highlight colors: the marker is a bare
  StickyNote glyph with no surrounding square/background — black outline
  (`--ink`) in light mode with transparent fill, and yellow/amber fill
  (`--amber-ink`) with warm-white outline (`--ink`) in dark mode
  (`sticky-note-marker` + child `svg` fill rules) — while the expanded editor uses
  subtle amber accents (`border-amberline`, amber icon chip); it adds no color
  highlight to the quoted text.
- Contrast is enforced by `theme.test.ts`: text/semantic inks ≥ 4.5:1 on
  canvas/surface/surface-2, button text ≥ 4.5:1 on accent fills, and every
  paired `--diagram-*` ink/surface combination ≥ 4.5:1.

### 3.2 Surface and ink tokens

| Token | Light | Dark | Role |
|---|---|---|---|
| `--canvas` | `#f7f8fa` | `#121212` | Page background |
| `--surface` | `#ffffff` | `#1c1c1c` | Controls/inputs/cards |
| `--surface-2` | `#f0f2f5` | `#252525` | Subtle fill / raised step |
| `--surface-elevated` | `#ffffff` | `#252525` | `.panel` background |
| `--hover` | `#e8ebf0` | `#2b2b2b` | Hover fill |
| `--line` | `#e2e5ea` | `#363636` | Hairline border |
| `--line-strong` | `#cdd2da` | `#4a4a4a` | Hover border |
| `--ink` | `#171a20` | `#f4f2ee` | Primary text |
| `--ink-2` | `#2b303a` | `#b8b5af` | Secondary text |
| `--ink-0` | `#454c58` | `#a6a39e` | Supporting text |
| `--muted` | `#586170` | `#969696` | Muted text/icons |
| `--faint` | `#626b79` | `#8f8c87` | Decorative/least prominent (still AA) |
| `--track` | `#e2e5ea` | `#363636` | Progress track |
| `--track-2` | `#cdd2da` | `#4a4a4a` | Scrollbar thumb |

### 3.3 Accent, semantic, and code tokens

| Token group | Light | Dark |
|---|---|---|
| `--accent` | `#285ab5` | `#f4ba65` |
| `--accent-2` (hover) | `#1f4692` | `#e0a550` |
| `--accent-ink` | `#1f4692` | `#f4ba65` |
| `--accent-contrast` | `#ffffff` | `#121212` |
| `--accent-soft` | `#eaf0fb` | `rgb(244 186 101 / 0.14)` |
| `--accent-line` | `#c5d6f2` | `rgb(244 186 101 / 0.34)` |
| `--ring` | `rgb(40 90 181 / 0.24)` | `rgb(244 186 101 / 0.35)` |
| `--success` / `--error` | `#18754a` / `#c33232` | `#67d6a0` / `#f08080` |
| `--danger` / hover | `#c33232` / `#a52828` | `#b83c3c` / `#9f3030` |
| `--danger-contrast` | `#ffffff` | `#ffffff` |
| `--code-bg` / `--code-bar` | `#16181d` / `#1e2128` | `#0b0b0b` / `#171717` |
| `--code-ink` / `--code-muted` | `#e7e7ea` / `#9b9ba3` | `#f4f2ee` / `#a39f99` |

Semantic tint tokens (paired bg / ink / line) are applied with `.tint-green`,
`.tint-amber`, `.tint-rose`, `.tint-sky`, `.tint-cyan`, `.tint-violet`,
`.tint-fuchsia`; `.tint-indigo` aliases accent soft/ink/line and `.tint-neutral`
uses `surface-2 / ink-0 / line`.

| Tint | Light bg / ink / line | Dark bg / ink / line |
|---|---|---|
| green | `#edf7f1` / `#18754a` / `#c9e4d5` | `rgb(103 214 160 / .12)` / `#67d6a0` / `rgb(103 214 160 / .3)` |
| amber | `#fdf5e8` / `#945c0b` / `#eed8b0` | `rgb(244 186 101 / .12)` / `#f4ba65` / `rgb(244 186 101 / .3)` |
| rose | `#fdf0f0` / `#b22d2d` / `#f1cccc` | `rgb(240 128 128 / .12)` / `#f08080` / `rgb(240 128 128 / .32)` |
| sky | `#eef3fa` / `#3d5f8f` / `#d3deec` | `rgb(146 183 245 / .12)` / `#92b7f5` / `rgb(146 183 245 / .28)` |
| cyan | `#eef4f6` / `#3e6470` / `#d2e1e6` | `rgb(143 208 199 / .12)` / `#8fd0c7` / `rgb(143 208 199 / .28)` |
| violet | `#f1f2f6` / `#4d5a7a` / `#d9ddea` | `rgb(182 160 245 / .12)` / `#b6a0f5` / `rgb(182 160 245 / .3)` |
| fuchsia | `#f4f1f6` / `#655075` / `#e1d9e8` | `rgb(224 166 219 / .12)` / `#e0a6db` / `rgb(224 166 219 / .28)` |

Badge semantics: neutral = routine/processing/queued; green = done/read/correct;
amber = warning/bookmarked/ungrounded; rose = error/failed/delete; indigo =
active accent selection. Code syntax colors stay fixed in both themes (keyword
`#c4b5fd`, string `#86efac`, comment `#94a3b8` italic, number `#fdba74`,
title `#7dd3fc`, type `#fde68a`).

### 3.4 Diagram tokens (HTML/CSS visuals and standalone export)

Opaque paired tokens for sandboxed visual fragments; replicated in
`render/diagram.py` and `webui/src/components/diagramVisual.ts`. Pair each
surface with its own ink/line token; `--diagram-accent-ink` is reserved for
text/icons on `--diagram-accent` fills (never use `--accent-ink` on accent
fills). All values are six-digit hex so iframe/export fallbacks stay opaque.

| Token | Light | Dark |
|---|---|---|
| `--diagram-surface` / `-surface-2` | `#ffffff` / `#f0f2f5` | `#1c1c1c` / `#252525` |
| `--diagram-ink` / `-ink-2` | `#171a20` / `#2b303a` | `#f4f2ee` / `#b8b5af` |
| `--diagram-muted` / `-line` | `#586170` / `#cdd2da` | `#969696` / `#4a4a4a` |
| `--diagram-accent` / `-accent-ink` | `#285ab5` / `#ffffff` | `#f4ba65` / `#121212` |
| `--diagram-emphasis-surface/-ink/-line` | `#eaf0fb` / `#1f4692` / `#c5d6f2` | `#2a2f36` / `#92b7f5` / `#4b5a6e` |
| `--diagram-warning-surface/-ink/-line` | `#fdf5e8` / `#7a4a08` / `#eed8b0` | `#362f25` / `#f4ba65` / `#6b5524` |
| `--diagram-failure-surface/-ink/-line` | `#fdf0f0` / `#b22d2d` / `#f1cccc` | `#352828` / `#f08080` / `#7a3a3a` |
| `--diagram-success-surface/-ink/-line` | `#edf7f1` / `#18754a` / `#c9e4d5` | `#25322c` / `#67d6a0` / `#2e5e43` |

Shared low-specificity helper classes live in the iframe/export diagram base
stylesheet: `.diagram-node` plus `--emphasis`/`--warning`/`--failure`/`--success`
modifiers, `.diagram-connector`, `.diagram-label`, `.diagram-muted`,
`.diagram-caption`. SVG defaults: `svg { max-width:100%; height:auto }` and
`svg text:not([fill]) { fill: currentColor }` so older inline SVGs pick up the
active ink token; generated visuals must also apply paired tokens to SVG text,
fills, strokes, and markers.

Structured diagrams (`StructuredDiagram.tsx`/`structuredDiagramModel.ts`,
`structuredDiagramLayout.ts`/`structuredDiagramTrace.ts` and the mirrored
`render/structured_diagram.py`) support four validated kinds — `flow`,
`sequence`, `step_trace`, and `ring` — and use only these opaque paired tokens.
All kinds render inside `.structured-diagram-visual` with a responsive
`.structured-diagram-scroll` wrapper (readable SVG minimum widths with contained
horizontal scrolling on narrow/mobile viewports) and keep accessible
`role="img"`/`aria-label`/`<title>` text derived from the same data.

- **Flow**: connected inline SVG (`.structured-flow-svg`) with deterministic
  layered layout (`structuredDiagramLayout.ts` mirrors the server layout),
  rounded node cards (`.structured-flow-node-box`), wrapped labels/descriptions,
  optional group frames (`.structured-group-box`/label), directed edges as paths
  with arrow markers (`marker-end`), and pill-backed edge labels. Node fill/ink/
  line default to `--diagram-surface-2`/`--diagram-ink`/`--diagram-line`;
  connectors/markers use `--diagram-accent`.
- **Sequence**: inline SVG (`.structured-sequence-svg`) with participant headers,
  dashed lifelines, numbered message arrows in order, dashed `response` arrows,
  wrapped labels, and arrow markers colored by semantic tone.
- **Step trace**: timeline with initial/final state cards, per-event rows showing
  the previous state → new state, a bounded state dot meter and delta arrow when
  numeric state text parses, and an outcome badge whose tone is inferred from
  success/failure wording.
- **Ring**: interactive inline SVG plus legend using the **original** server/key
  labels where they fit (and original labels/ids in the legend), direction arcs
  for clockwise/counterclockwise, selectable keys (click or Enter/Space with
  visible focus; first key selected by default) highlighting the owner server
  and ownership arc, unavailable server styled with dashed
  `--diagram-failure-surface/-line/-ink` + slash/"unavailable" annotation,
  before/after ownership annotations when a key moves off an unavailable server,
  and radial label offsets when marker angles are close.

Semantic tones use `.tone-active` (`--diagram-emphasis-*`/accent),
`.tone-success` (`--diagram-success-*`), `.tone-failure`
(`--diagram-failure-*`), `.tone-warning` (`--diagram-warning-*`), and
`.tone-alternative`/`.tone-inactive` (muted neutral, dashed for inactive);
normal nodes/messages stay neutral. Ring available servers use
`--diagram-emphasis-*`, key markers use `--diagram-accent`/`--diagram-accent-ink`,
and tracks/labels use `--diagram-line`/`--diagram-muted`. Flow/sequence/trace/
ring CSS lives in the structured-diagram section of `index.css` and in the shared
`DIAGRAM_BASE_CSS` (`render/diagram.py`) for standalone exports, so light, dark,
and Dark Glass themes all resolve through the same tokens.

The component wrapper mirrors `.note-visual` figure chrome (`rounded-xl border
bg-surface`) and uses the shared caption style; structured data is preferred
over legacy visual HTML, with custom `HtmlVisual` (sandboxed iframe with paired
tokens) as the fallback for concepts structured kinds cannot express, and legacy
Mermaid for old notes.

### 3.4 Course identity colors

Course icons/palettes use `coverSolidFor(title, cover_color)` / `coverPaletteFor`
(`components/dashboard/coverPresets.ts`, `courseTheme.ts`). Presets (from / mid /
to; mid is also swatch/icon fill, all pass AA with white glyphs):

| Preset | from | mid | to |
|---|---|---|---|
| indigo | `#41456f` | `#505584` | `#5f6494` |
| emerald (Sage) | `#486450` | `#527659` | `#587d5e` |
| rose | `#7a3f4d` | `#8e4b5a` | `#a15b6b` |
| amber | `#7a5920` | `#876526` | `#92702a` |
| violet | `#5e4478` | `#70528c` | `#8262a0` |
| teal | `#2f5559` | `#3c686d` | `#4b7c82` |
| slate | `#46536b` | `#55647e` | `#64738d` |

`Auto` falls back to the deterministic title hash palette in `courseTheme.ts`
(8 muted palettes). Dark Glass uses `palette.mid` / `palette.to` as
`--glass-tint` / `--glass-tint-2`.

## 4. Typography

- **Sans:** `Inter Variable`, `Inter`, `Segoe UI Variable Text`, `Segoe UI`,
  system fallback. Body/app chrome/headings/buttons use Inter with
  `font-feature-settings: "cv11", "ss01"`; `h1-h4` letter-spacing `-0.012em`,
  `text-wrap: balance`; `p` uses `text-wrap: pretty`.
- **Mono:** `JetBrains Mono Variable`, `JetBrains Mono`, `Cascadia Code`,
  ui-monospace fallback. Code blocks, paths, key caps, model IDs.
- **Serif:** `Newsreader Variable`, `Newsreader`, `Iowan Old Style`, Palatino,
  Georgia fallback. Reserved for reading content (`.reader-title`,
  `.reader-serif`), letter-spacing `0.003em`; code inside serif switches back to
  mono.
- Bundled offline via `@fontsource-variable` imports in `main.tsx`; KaTeX CSS is
  bundled too (no CDN).
- Numeric data uses `tabular-nums lining-nums` (`code`, `kbd`, `time`,
  `[data-numeric]`, `.stat-figure`).

Reader scale (`NoteBody` root class `note-body reader-measure reader-{size} reader-{font}`):

| Class | Value |
|---|---|
| `.reader-sm` | `0.9375rem` (15px) |
| `.reader-md` (default) | `1.1875rem` (19px) |
| `.reader-lg` | `1.3125rem` (21px) |
| `.reader-measure` | max-width `68ch` (normal) |
| Wide reading width | CSS `88ch` for `.reader-measure`/note body/note prose; NoteBody inline caps the body at `82ch` |

Note prose: color `--ink-2`, line-height `1.75`, paragraph margin `0.9em 0`,
inline code `0.86em` mono with surface-2 pill, blockquote accent-line left
border, callout radius `.75rem` with `3px` left tint, KaTeX `1.08em`. Heading
sizes in `.note-prose`: h1 `1.4em`, h2 `1.25em`, h3 `1.125em`, h4 `1.02em`,
h5/h6 `0.95em`. NoteBody section headings are `1.25em`; each new-format section
adds a muted `.eyebrow` subtopic label at `0.6875em` with `mb-1.5` above its
heading; summary is `1.0625em` with `accent` left border and is rendered first
even though the model writes it last.

## 5. Shape, elevation, and layout conventions

### 5.1 Radius and spacing scale

No custom CSS radius scale; Tailwind utilities plus component values:

| Size | Value | Use |
|---|---|---|
| `rounded` | `0.25rem` | checkboxes/kbd |
| `rounded-md` | `0.375rem` | quiet buttons/compact menu rows |
| `rounded-lg` | `0.5rem` | standard buttons, inputs, icons, rows |
| `rounded-xl` | `0.75rem` | inner cards/banners/dialogs |
| `.panel` | `0.875rem` (14px) | panels/cards/settings sections |
| `.reader-paper` | `1rem` (16px) | lesson reading paper |
| `rounded-2xl` | `1rem` | chat bubbles |
| `rounded-full` | pill | chips, pills, progress bars, avatars, quick actions |

Component padding baseline: panels `p-4`/`p-5` (Settings `px-4 py-2 sm:px-6`);
modal headers `px-5 py-4 sm:px-6`; buttons `px-4 py-2.5`; compact buttons
`!h-8 !py-0 text-xs`; inputs `px-3.5 py-2.5 text-sm`.

### 5.2 Borders, elevation, and focus

- `.panel`: `1px solid var(--line)`, radius `0.875rem`, shadow
  `var(--panel-sheen), var(--shadow-panel)`.
- `--shadow-panel`: light `0 1px 2px rgb(24 24 27/.04), 0 1px 3px rgb(24 24 27/.03), 0 8px 20px -16px rgb(24 24 27/.14)`; dark `0 1px 2px rgb(0 0 0/.38), 0 8px 24px -18px rgb(0 0 0/.55)`.
- `--shadow-pop`: light `0 1px 2px rgb(24 24 27/.05), 0 4px 12px -6px rgb(24 24 27/.08), 0 20px 40px -24px rgb(24 24 27/.2)`; dark `0 1px 2px rgb(0 0 0/.42), 0 18px 44px -22px rgb(0 0 0/.7)`.
- `--panel-sheen`: `inset 0 1px 0 rgb(255 255 255/.8)` light;
  `rgb(255 255 255/.04)` dark. `--glass-edge`: `rgb(255 255 255/.25)` light;
  `rgb(255 255 255/.05)` dark.
- Focus: global `:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }`;
  `.focus-ring` repeats it; inputs use `outline: none` + focus border accent +
  `0 0 0 3px var(--ring)`.
- Hover lift: `.panel-hover:hover` `translateY(-1px)` + line-strong + pop shadow
  (160ms); `.course-card:hover` `translateY(-2px)` + pop shadow (160ms).
- Z-index ladder: sticky reader quick bar `z-20`; dropdowns `z-30` (course header
  `z-40`); `.app-header` `z-40`; build dock `z-50`; InfoHint tooltip `z-50`;
  SlideOver `z-[60]`; AnimatedModal `z-[65]`; Curation/Ask drawers + toasts
  `z-[70]`; sticky-note marker `z-[75]`; SelectionPopover `z-[80]`;
  CommandPalette `z-[80]`; ModelCombobox inline `80`; sticky-note editor
  `z-[85]`; sticky-note quote tooltip `z-[90]`; Select inline `100`; Mermaid
  lightbox `z-80`.
- Coarse pointers: `@media (pointer: coarse)` enforces `min-height: 2.5rem`
  (40px) on buttons/tabs/menus/options/`.touch-target` (quiz pagination dots
  excluded via aria-label prefix). Touch targets use `.touch-target`
  (`touch-action: manipulation`).
- Mobile shell (`viewport-fit=cover`): safe-area helpers `.pb-safe`/`.pt-safe`/
  `.px-safe`/`.bottom-safe`; sticky app header adds
  `pt-[env(safe-area-inset-top)]`; main content uses
  `pb-[max(2rem,env(safe-area-inset-bottom))]`; sheets/drawers/composers use
  `max(...)` bottom insets. Below `sm`, dialogs and the table-expand modal
  become full-width bottom sheets capped at `85dvh` with `rounded-t-2xl`;
  `useMediaQuery("(max-width: 639px)")` switches AskDrawer to a vertical
  bottom-sheet transition. Mobile form controls (`<=639px`) render at `16px`
  to prevent iOS focus zoom; horizontal action/tab strips use `.no-scrollbar`
  overflow scrolling with safe-area-aware modal footers.

## 6. Motion system

### 6.1 Tokens and easing

| Token / helper | Value |
|---|---|
| `--ease-out` / `EASE_OUT_EXPO` | `cubic-bezier(0.16, 1, 0.3, 1)` / `[0.16, 1, 0.3, 1]` |
| `EASE_OUT_SOFT` | `[0.22, 0.61, 0.36, 1]` (dropdown open travel) |
| `EASE_IN_FAST` | `[0.4, 0, 1, 1]` (dropdown close travel) |
| `--motion-base` | `240ms` |
| `DURATION_MICRO` | `0.15s` (150ms) |
| `DURATION_PANEL` | `0.24s` (240ms) |
| `panelTransition(reduce)` | `{ duration: 0.24, ease: EASE_OUT_EXPO }`; `{ duration: 0 }` when reduced |
| Nav pill spring | `{ type: "spring", stiffness: 420, damping: 34 }` |
| Drawer spring | `{ type: "spring", stiffness: 320, damping: 34, mass: 0.9 }` |

### 6.2 CSS keyframes

| Class | Keyframe | Duration / easing | Values | Reduced motion |
|---|---|---|---|---|
| `.animate-rise` | `rise` | `240ms var(--ease-out) both` | opacity `0→1`, translateY `6px→0` | animation none |
| `.animate-pop` | `pop` | `240ms var(--ease-out) both` | `scale .82→1.06→1`, opacity 0→1 | animation none |
| `.animate-nudge` | `nudge` | `280ms var(--ease-out)` | translateX `-4px` at 25%, `+3px` at 60% | animation none |
| `.tick-draw` | `tick-draw` | `320ms var(--ease-out) 90ms both` | `stroke-dashoffset 1→0` (`dasharray:1`) | animation none |
| `.animate-bar` | `bar-grow` | `420ms var(--ease-out) both` | origin left, `scaleX(0→1)` | animation none |
| `.check-pop` | `check-pop` | `160ms var(--ease-out)` | `scale .88→1.06→1` | animation none |
| `.skeleton` | `shimmer` | `1.8s var(--ease-out) infinite` | background-position `180%→-80%`, size `240% 100%` | animation none, static position `50% 0` |
| `.slideover-panel` (legacy CSS) | `slideover-in` | `220ms var(--ease-out) both` | opacity `.4→1`, translateX `28px→0` | animation none |

### 6.3 Interaction timing

- Global button press: transform/bg/border/color/shadow/opacity `110ms var(--ease-out)`,
  active `scale(0.97)` (`aria-disabled` buttons stay flat). Primary hover
  `translateY(-1px)`.
- `.panel-hover`: border/shadow/transform/bg `160ms ease`; hover `-1px`.
- `.course-card`: transform `160ms var(--ease-out)`, color/shadow `160ms ease`;
  hover `-2px`.
- `.progress-fill` / `[role=progressbar] > *`: width `300ms var(--ease-out)`,
  background-color `160ms ease`.
- Checkbox/radio: press `scale(0.9)` `110ms`; checked plays `check-pop 160ms`.
- `.tooltip::after`: opacity/transform `120ms ease`; `2px` slide on show.
- `.toc-link`: `150ms ease`; `.toc-jump`: `150ms ease`.
- `.sources-chevron`: `transform 240ms var(--ease-out)`; open rotates `180deg`.
- Glass pointer wash: `opacity 220ms ease`.
- Theme/color transitions: reader paper `transition-colors 200ms`.

### 6.4 Framer Motion primitives (`motion.tsx`)

| Component | Anatomy / values | Enter | Exit | Reduced motion |
|---|---|---|---|---|
| `PageTransition` | plain `div`; no page-level motion | — | — | — |
| `StaggerGrid` | `motion.div`; `staggerDelay=0.035`, `delayChildren 0.02` | children stagger | — | `initial=false`, stagger/delay `0` |
| `StaggerItem` | `y: 6→0`, opacity `0→1` | `0.24s EASE_OUT_EXPO` | — | static opacity `1` |
| `SlideOver` | portal; overlay `z-[60]`; backdrop `bg-black/35 backdrop-blur-[2px]`; panel `bg-surface shadow-pop` | right `x:104%→0` or bottom `y:104%→0`, panel `0.2s EASE_OUT_EXPO`; backdrop `0.15s` | reverse | panel `initial=false`, duration `0`; exit opacity |
| `AnimatedModal` | portal; overlay `z-[65]`; backdrop `bg-black/40 backdrop-blur-[2px]`; dialog `bg-surface w-fit shadow-pop`; below `sm` full-width bottom sheet (`items-end`, `max-sm:!w-[100%] max-sm:!max-h-[85dvh] max-sm:!rounded-t-2xl`); optional `ariaRole="dialog"` default or `"alertdialog"` for destructive confirms | opacity `0→1`, `scale .96→1` via `panelTransition`; backdrop `0.15s` | reverse | `initial=false`, exit fade duration `0` |
| `DropdownPanel` | `AnimatePresence`; `placement: "bottom" | "top"`; opacity + y + clipPath; removes roles while exiting | enter `0.3s EASE_OUT_SOFT`: bottom `y -12`, clip `inset(0 0 100% 0)`; top `y +10`, clip `inset(100% 0 0 0)` → open `y 0`, clip `inset(0 0 0% 0)` | `0.22s EASE_IN_FAST` reverse | `initial=false`, duration `0`, exit opacity |
| `Collapse` | `overflow-hidden` height auto | `0.24s EASE_OUT_EXPO` height `0→auto`, opacity `0→1` | `0.15s EASE_OUT_EXPO` height `auto→0`, opacity `0` | duration `0` |
| `CountUp` | rAF number counter, `aria-hidden` rolling + sr-only final | default `600ms`, quartic ease-out `1-(1-p)^4` | — | instant snap |
| `SlidingPill` | `LayoutGroup`; track `bg-surface2 border-line rounded-lg border p-0.5`; active pill `bg-surface rounded-md shadow-sm` via `layoutId` | indicator `0.18s EASE_OUT_EXPO` | — | duration `0` |
| `SlidingUnderline` | `LayoutGroup`; tab `text-sm font-medium pb-2.5`, active underline `bg-accent h-0.5 rounded-full` via `layoutId` | indicator `0.18s EASE_OUT_EXPO` | — | duration `0` |

`DropdownPanel` detail: entrance y/clip state is seeded from the measured
placement during the first pre-paint layout-effect flip, then frozen once the
open settles. A first open near the viewport bottom therefore starts with the
upward entrance (`y: +10`, clip `inset(100% 0 0 0)`), while later scroll/resize
placement flips update positioning/exit direction without remounting children or
dropping focus. `Select` and `ModelCombobox` also measure before setting
`open=true`; `CourseMenu` uses `useViewportPlacement`.

### 6.5 Reduced motion

Two layers protect accessibility:

1. Framer `<MotionConfig reducedMotion="user">` in `App.tsx`; primitives also
   branch on `useReducedMotion()`.
2. CSS: OS `@media (prefers-reduced-motion: reduce)` mirrors the same rules in
   `index.css`. There is no in-app toggle, stored key, or data-attribute
   override.

The CSS rules: all transitions/animations collapse to `0.01ms`, iteration count `1`;
   named animations are set to `none`; hover/press transforms removed; `.skeleton`
   becomes static; `.tooltip::after` pinned; confetti hidden; `.sources-chevron`
   loses its transition.

## 7. Shared CSS components and interaction classes

| Class | Values | States / motion |
|---|---|---|
| `.panel` | `surface-elevated`, `1px line`, radius `.875rem`, `panel-sheen + shadow-panel` | — |
| `.panel-hover` | adds hover border `line-strong`, `shadow-pop`, `translateY(-1px)` | `160ms` |
| `.course-card` | hover `translateY(-2px)`, `line-strong`, `panel-sheen + shadow-pop` | `160ms` |
| `.eyebrow` | `text-xs font-medium`, `muted`, line-height `1.4` | — |
| `.input` | `rounded-lg px-3.5 py-2.5 text-sm`, surface bg, `1px line`, ink; placeholder `faint`; focus accent border + `0 0 0 3px ring` | hover line-strong |
| `.btn-primary` | `rounded-lg px-4 py-2.5 text-sm font-semibold gap-2`, accent bg/contrast text, `shadow-accent`; disabled surface-2/faint/inset line | hover accent-2 + `-1px`; active `.97` |
| `.btn-ghost` | `rounded-lg px-4 py-2.5 text-sm font-medium`, surface bg, line border, ink-2; disabled opacity 45 | hover `--hover`/line-strong/ink |
| `.btn-quiet` | `rounded-md px-2 py-1 text-sm font-medium gap-1.5`, muted; disabled opacity 50 | hover ink + `--hover` |
| `.btn-danger-ghost` | `rounded-lg px-3 py-1.5 text-xs font-semibold`, transparent, line border, ink-0 | hover rose-line/rose-ink/rose-bg |
| `.btn-danger` | `rounded-lg px-4 py-2.5 text-sm font-semibold`, danger bg/contrast; disabled same as primary | hover danger-hover |
| `.chip` | pill, border line, surface-2, ink-0, `px-2.5 py-0.5 text-xs font-medium` | combine with `.tint-*` |
| `.kbd` | mono 10px, min-w-5, border line, surface bg, ink-0, bottom `0 1px 0 line`; only rendered inside `ShortcutHelp` reference | - |
| `.progress-fill` | width transition | `300ms var(--ease-out)` |
| `.tooltip` | `::after` tooltip: `0.3rem 0.5rem` padding, radius `.375rem`, surface-elevated, ink-2, `shadow-panel`, 11px/500 | opacity/transform `120ms ease` |
| `.touch-target` | `touch-action: manipulation` | coarse pointers 40px min-height |

No-wrap is enforced on buttons, tabs, menu items, options. `ConfirmButton`
defaults to `.btn-danger-ghost`, swaps to rose-tinted confirm + cancel icon while
armed, and shows a spinner during async confirmation.

## 8. Shared UI primitives (`components/ui.tsx`)

| Component | Design values / behavior | Motion |
|---|---|---|
| `JobBadge` | `.chip`; neutral for pending/queued/ingested/etc; green `topics_done`→“done”; rose `dead`→“failed” | none |
| `OriginBadge` | `.chip tint-neutral`; video→“From course”, extension→“Extension”, gapfill→“Gap-fill” | none |
| `Spinner` | 24×24 SVG, track `opacity-25`, arc `opacity-90`, default `h-5 w-5` | `animate-spin` |
| `Skeleton` | `.skeleton` gradient shimmer, radius `.5rem`; caller sizes | `1.8s` infinite, reduced static |
| `SourceKindIcon` | `h-8 w-8 rounded-lg bg-surface2 text-muted`, icon `h-4 w-4` 1.75 | none |
| `ErrorBanner` | `role="alert"`, `.tint-rose rounded-lg border px-4 py-3 text-sm` | none |
| `NoticeBanner` | `tint-green rounded-lg border px-4 py-3 text-sm`; optional X `h-6 w-6`; auto-dismiss default `2000ms` | none |
| `EmptyState` | dashed `rounded-xl border-line bg-surface px-8 py-12 text-center`; title `text-base font-semibold`; hint `max-w-md text-sm muted`; action row gap-2 | none |
| `ProgressBar` | track `h-1.5 rounded-full bg-track`; fill `bg-accent`; ARIA progressbar 0..100 | width `300ms` |
| `MetricProgress` | labelled 12px header + value; bar `h-1.5`; reading/coverage fill `bg-accent`, accuracy/mastery `bg-greenink` | width `300ms` |
| `InfoHint` | trigger `h-5 w-5 rounded-full`; tooltip `w-56 max-w-[calc(100vw-1rem)] rounded-lg border bg-surface p-2.5 text-xs shadow-lg z-50`; hover/focus + click pin, outside/Escape dismiss | none |
| `SettingRow` | `border-b py-3` last border none; label container `min-w-0 flex-1 basis-48`, `text-sm font-medium`, optional `info` `InfoHint` icon beside label (section-level info preferred); control right `flex max-w-full min-w-0 flex-wrap ... sm:shrink-0 sm:flex-nowrap` | none |
| `CheckboxRow` | native `h-4 w-4 accent-accent`; label `text-sm`, description `text-xs muted` | `check-pop 160ms`, press `.9` |
| `ConfirmButton` | arm/confirm/cancel flow; default `btn-danger-ghost`, armed rose tint | Spinner + press |
| `CollapsibleSection` | trigger `hover:bg-hover rounded-lg px-1 py-1.5`, chevron `h-4 w-4`, title `text-sm font-medium`, muted summary; body via `Collapse` | height `0.24s/0.15s` |
| `AnimatedDetails` | native `<details>`; summary chevron `ChevronDown h-4 w-4 text-muted`; body height/opacity animation, lazy mount; close waits for animation with 180ms fallback | open `0.24s`, close `0.15s` expo |

## 9. Navigation, selection, and overlay components

### 9.1 `Select`

- Real native `<select>` retained for semantics; `appearance-none pr-8`, caller
  `.input` usually supplies surface/border/radius; static `ChevronDown`
  `h-4 w-4 text-muted` at `right-2.5` (never rotates).
- Wrapper sizing: `relative block w-full`; with `!w-auto`/`!inline-flex` →
  inline-flex; with `block` → block full.
- Portaled `DropdownPanel` `role=listbox`, classes `border-line bg-surface fixed
  overflow-y-auto rounded-lg border p-1 shadow-xl origin-top|bottom`.
- Geometry: viewport margin `8px`, gap `6px`, min width `140px` (viewport cap
  `max(160, vw-16)`), left clamped, flips up when `spaceBelow < 180 &&
  spaceAbove > spaceBelow`, max height `min(320, max(120, chosen space))`,
  z-index `100`.
- Option buttons: `rounded-md px-2.5 py-1.5 text-left text-xs`, selected
  `text-accentink bg-accentsoft font-semibold`, active `bg-hover text-ink`.
- Keyboard: Arrow/Home/End/Enter/Space/Escape/Tab; disabled skipped; repositions
  on resize/scroll; active option `scrollIntoView nearest`.
- Measure runs before opening so the first open animates from the correct edge;
  animation inherited from `DropdownPanel`.

### 9.2 `ModelCombobox`

- Trigger uses `.input` + `!py-2 text-sm`, flex with truncated label and static
  `▾`; placeholder muted, selected ink.
- Menu: `model-combobox-menu border-line bg-surface flex flex-col rounded-lg
  border p-2 shadow-xl`; `MENU_MIN_WIDTH=480px`, margin `8`, gap `6`, opens up
  when `spaceBelow < 230 && spaceAbove > spaceBelow`; max height
  `max(140, chosen space)`; list max height `max(96, available-64)`; z-index `80`.
- Search input `.input !py-1.5 text-xs`; filter matches ID + label lowercase;
  the empty placeholder row renders only when no value is set (a selected value
  shows a bottom `Clear selection` row instead); the selected option is
  highlighted and is the initial active option; empty message; option buttons
  `rounded-md px-2.5 py-2 text-xs` active `bg-hover`, selected
  `text-accentink font-semibold`, model IDs mono truncated. ArrowUp/Down,
  Enter, Escape; query/active reset on open; focus search next tick; outside
  mousedown closes; resize/scroll reposition. Studio and hosted use the same
  selection/clear behavior.
- Measures before opening (`updateMenuPosition`) and inherits `DropdownPanel`
  upward/downward unfold.

### 9.3 `CommandPalette`

- Overlay `fixed inset-0 z-[80] bg-black/45 p-2 pt-[max(0.75rem,env(safe-area-inset-top))]
  backdrop-blur-sm sm:p-4 sm:pt-[10vh]`; fade `0.15s`.
- Panel `.panel max-h-[calc(100dvh-1.5rem)] w-full max-w-xl flex-col
  overflow-hidden sm:max-h-[min(34rem,calc(100dvh-6rem))]`; enter
  `opacity 0, scale .97, y -4` → `1,1,0` `0.24s expo`.
- Header `border-b px-3.5 py-3`, search icon `h-4 w-4 muted`, input `text-sm`
  transparent, loading Spinner, 32px clear X, and a mobile-only 32px Close
  button (`sm:hidden`); no inline `Esc` keycap.
- States: loading `role=status`; error `tint-rose` with underline Retry; no
  matches status; grouped listbox rows `rounded-lg px-2.5 py-2`, selected
  `bg-accentsoft text-accentink`, idle `hover:bg-hover text-ink`; icon tile
  `h-7 w-7 rounded-md border`, selected accentline/surface/accentink else
  line/surface2/muted; FTS `<mark>` `bg-amberbg text-amberink`.
- No footer or inline shortcut hint strip; the scrollable list owns the
  remaining height. Shortcut reference lives in `ShortcutHelp` via the header
  help button.
- Keyboard: Ctrl/Cmd+K toggles; Arrow wrap; Enter run; Escape close; Tab trap;
  200ms debounce; direct non-ref-counted body scroll lock.

### 9.4 `ToastProvider`

- Viewport: mobile `fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))]
  z-[70] flex-col gap-2`; desktop `sm:inset-x-auto sm:top-4 sm:right-4
  sm:w-[min(24rem,calc(100vw-2rem))]`; max 3 toasts; defaults duration `1000ms`
  for plain success/info confirmations, `2000ms` with an action or error,
  `<=0` persistent.
- Card `.panel px-3.5 py-3 text-sm shadow-lg` + tone border
  (`greenline`/`roseline`/`line`), dot `h-1.5 w-1.5`, message `text-xs`, optional
  action `text-accentink`; no close/dismiss button (toasts disappear on their
  own); bottom countdown bar `h-0.5` (`bg-greenink` / `bg-roseink` /
  `bg-accentink`).
- Motion: initial `{ opacity: 0, x: 24, scale: .98 }` → `1,0,1`, `0.24s expo`;
  exit reverse `0.15s expo`; `layout="position"`; reduced instant + no bar.
  Only actionable toasts pause timer/countdown on hover/focus; plain/error
  toasts keep counting down regardless of pointer position.

### 9.5 `AnimatedDetails`

- Native `<details>` + static chevron `ChevronDown h-4 w-4 text-muted`; summary
  class from caller (`text-ink2 hover:text-ink flex items-center gap-2 py-2
  text-sm font-medium` in reader panels).
- Body height/opacity: open `0.24s EASE_OUT_EXPO`, close `0.15s EASE_OUT_EXPO`;
  reduced instant; lazy children mount on first open; close fallback timer
  `180ms` if animation callback misses.

### 9.6 Dropdown/menu placement rules

- `DropdownPanel`: `bottom` opens downward from top edge (`y -12` →
  `clip inset(0 0 100% 0)`); `top` opens upward from bottom edge (`y +10` →
  `clip inset(100% 0 0 0)`); both settle to `clip inset(0 0 0% 0)`.
  Inner surface keyed by `placement` so first measurement flip animates
  correctly from the measured edge; exit reverses with `EASE_IN_FAST 0.22s`.
- `useViewportPlacement`: gap/margin `8px`; returns `{placement, maxHeight}`.
  A side is chosen only when it fully fits (`panel.scrollHeight <= side
  space`); if neither fits, the side with more room (ties keep the preferred
  side) wins and `maxHeight` caps the panel so it scrolls internally instead of
  overflowing the viewport. Measures on open, resize, captured scroll,
  `ResizeObserver`, and a sub-view content key. Used by `CourseMenu`
  (`w-[min(16rem,calc(100vw-1rem))]`, `maxHeight: min(available, 34rem)`).
- Menu surfaces use opaque `border-line bg-surface` (never the Dark Glass
  `.panel` / `.liquid-glass` translucent styling), radius `rounded-lg`/`xl`,
  `shadow-xl`/`shadow-pop`, `p-1`/`p-1.5`, item rows
  `rounded-md`/`rounded-lg px-2.5 py-1.5–2 text-xs`.

## 10. Build feedback components

### 10.1 `BuildStepper`

- Root `space-y-1.5` compact / `space-y-2.5`; header row `flex flex-wrap
  justify-between gap-x-3 text-xs`: “Generating · {current label}: {stage}” on
  left, percent/`Working…` right `font-semibold tabular-nums`.
- Detail line `text-muted truncate text-xs`; indeterminate `role=status`
  Spinner `h-3.5 w-3.5` “Estimating progress on the current stage…”; determinate
  `ProgressBar`.
- Timing row `flex flex-wrap gap-x-2 text-xs tabular-nums`: Elapsed `mm:ss`,
  optional current-stage ETA, step `done/total`, failed/skipped counts (rose
  when failed, amber otherwise).
- Stage list `flex flex-wrap gap-x-3 gap-y-1.5 text-xs`; markers `h-4 w-4
  rounded-full border border-current`: check green complete, spinner accent
  running with `bg-accentsoft`, `!` rose failure, numbered faint pending.
- Updates via 1s `setInterval` while running; motion via Spinner + progress fill.

### 10.2 `BuildDock`

- Fixed dock `fixed right-4 bottom-20 z-50 w-[min(22rem,calc(100vw-2rem))] gap-2
  sm:bottom-4`, region `Build activity` `aria-live=polite`.
- Collapsed running pill: `border-accentline bg-surface rounded-full border
  px-3.5 py-2 text-xs shadow-lg`, Spinner + label
  (`Working…`/`Building N`/`Regenerating N`/`Cancelling…`) + `ChevronDown
  h-3.5 w-3.5`; spring `stiffness 420, damping 34` (initial `opacity 0, scale
  .92, y 8`), exit `0.15s expo`.
- Running card: `.panel w-full p-4 shadow-lg` + tone border
  (`accentline`/`greenline`/`amberline`/`roseline`); `motion.div` initial
  `opacity 0, y 10, scale .98` → `1,0,1`, `0.24s EASE_OUT_EXPO`; exit `0.15s`.
- Status circle `h-6 w-6 rounded-full`: running `bg-accentsoft text-accentink`
  + Spinner; failed `bg-rosebg text-roseink !`; cancelled `bg-amberbg
  text-amberink –`; complete `bg-greenbg text-greenink animate-pop` with
  `tick-draw` check (`320ms` + `90ms` delay).
- Footer links `View details` accentink, Settings on failure, dismiss `✕`;
  `AnimatePresence initial={false} mode="popLayout"` + `layout="position"`.

- Complete build/regenerate messages may append `Failed topics: <stage> "<title>":
  <reason>...` (first 5 then `(+N more)`) when per-topic generation failed; the
  existing wrap-safe message paragraph (`text-xs leading-relaxed break-words`)
  renders it and the timing row/dock still shows the failed count. No new
  component, layout, or token is introduced.

## 11. Library and dashboard components

### 11.1 `CourseCard`

- Root `.panel liquid-glass panel-hover course-card flex h-full flex-col p-4`
  with `--glass-tint`/`--glass-tint-2` from cover palette; failure state adds
  `3px` rose left border; pointer flow handlers attached.
- Identity icon `h-9 w-9 rounded-lg text-xs font-semibold text-white`
  (palette mid); title `text-[15px] leading-snug font-semibold` line-clamp-2;
  favorite/pin icons `h-3.5 w-3.5` amber/accent; `CourseMenu`.
- Meta `text-muted mt-0.5 text-xs tabular-nums`; last studied block `mt-3`,
  topic line `text-ink2 text-xs` with `BookOpen h-3.5 w-3.5`, time
  `text-faint text-[11px]`.
- Attention chips `chip !px-2 !py-0 text-xs`: Processing neutral with spinning
  `LoaderCircle`, `N failed` rose, `Unfinished quiz` amber.
- Bottom progress block is pinned after `min-h-3 flex-1` spacer: `No topics yet`
  muted xs; `Ready to start` `text-ink2 text-xs font-medium` only for untouched
  courses (`topic_count > 0` with no status/read/draft/quiz/last-studied
  activity); otherwise `ProgressBar` + `N of M topics read` muted xs (started
  zero-read courses show `0 of M topics read`).
- Footer `border-t pt-3`: `Start` for untouched courses / `Continue` for any
  started course `.btn-primary !h-8 flex-1 text-xs`; `Practice`
  `.btn-ghost !h-8 !px-3 text-xs`.

### 11.2 `ContinueCard`

- Root `.panel liquid-glass overflow-hidden` with active slide cover tint;
  header `border-b px-4 py-2.5`, title `text-sm font-semibold`, counter
  `text-xs tabular-nums`, prev/next square buttons `h-10 w-10 rounded-md border
  sm:h-7 sm:w-7`.
- Slider track `touch-pan-y overflow-hidden transition-transform duration-300
  ease-out` with horizontal touch swipe navigation (threshold `40px`, ignored
  when mostly vertical); slide grid `auto minmax(0,1fr) [auto]` with
  `px-4 py-3 gap-x-3 gap-y-2`; icon `h-8 w-8 rounded-lg`; title
  `text-sm font-semibold`; subtitle `text-xs muted`; CTA reading
  `.btn-primary`/quiz `.btn-ghost`, `!h-8 text-xs`.
- Dots are 40px hit-area buttons on mobile (`h-10 w-10`, `sm:h-6 sm:w-6`)
  containing an `h-1.5 w-1.5 rounded-full` dot (active `bg-accent`, idle
  `bg-line hover:bg-muted`). Inactive slides `aria-hidden` + `inert`.

### 11.3 `CompactCourseRow` and library toolbar

- Row `.panel panel-hover course-card flex flex-wrap items-center gap-x-3
  px-3.5 py-2.5`; icon `h-8 w-8 rounded-lg`; title `text-sm font-semibold`;
  meta/read label `text-xs muted` (same activity-aware Ready to start vs
  `N of M topics read` wording as cards); inline progress `w-28 hidden sm:block`
  shown once started; actions `!h-8 text-xs`; failure 3px rose left border.
- Toolbar tabs `rounded-lg px-2.5 py-1.5 text-xs font-medium`, active
  `bg-accentsoft text-accentink`, idle muted hover; tab/folder rows use
  `.no-scrollbar` horizontal overflow below `sm` and wrap from `sm`; tabs are
  All courses / In progress / Completed plus Processing/Failed only while
  relevant (no Archived tab); **In progress = `status != complete` and
  `librarySignals.courseHasStarted(course)`** in both apps (same decision as
  cards/rows); folder chips pill with active `.tint-indigo`; search `.input !h-9 !pl-9`
  with `Search h-4 w-4`; view toggle track `bg-surface2 border rounded-lg p-0.5`,
  active button `bg-surface shadow-sm text-ink`; refresh `btn-ghost !h-9 !w-9 !p-0`.

### 11.4 `CourseMenu`, `CreateCourseModal`

- `CourseMenu`: trigger `btn-ghost touch-target !h-10 !w-10 !p-0 sm:!h-8
  sm:!w-8`; opaque panel `border-line
  bg-surface absolute right-0 z-30 w-[min(16rem,calc(100vw-1rem))]
  rounded-xl border p-1.5 shadow-pop`, placement classes `top-full mt-2
  origin-top-right` / `bottom-full mb-2 origin-bottom-right`, max-height capped
  to viewport space (`min(available, 34rem)`) with internal scroll; items
  `rounded-lg px-2.5 py-2 text-xs font-medium`; menu actions are Flashcards,
  JSON backup export, Favorite/Unfavorite, Pin/Unpin, Rename, Move to folder,
  cover-color swatches, and Delete (no Archive/Unarchive action); rename/move-folder
  subviews stay inline forms; Delete opens an opaque `AnimatedModal` `alertdialog`
  (`w-[min(calc(100vw-2rem),26rem)] rounded-2xl border p-5 sm:p-6`, rose icon
  badge, Cancel `.btn-ghost` focused first, destructive `.btn-danger` confirm,
  disabled while deleting); cover swatches `h-5 w-5 rounded-full border`,
  selected `border-accent ring-2 ring-accent ring-offset-1`, hover `scale-110`.
- `CreateCourseModal`: `AnimatedModal` class `.panel flex max-h-[min(92vh,52rem)] !w-[min(94vw,42rem)] flex-col overflow-hidden` (fixed responsive width so uploads never resize it); header `border-b px-5 py-4 sm:px-6` title
  `text-xl font-semibold tracking-tight`; scroll body `space-y-5 px-5 py-4`;
  type tabs `grid-cols-3 sm:grid-cols-6`, material rows `border-line bg-surface
  rounded-lg border px-3 py-2`, status colors neutral/accent/green/rose;
  checkbox card `bg-surface2/40 border-line rounded-lg px-3 py-2.5`; advanced
  disclosure `bg-surface2/40 border-line rounded-lg px-3 py-2.5` with
  `Collapse`; footer `border-t px-5 py-3.5` Cancel `.btn-ghost`/Create
  `.btn-primary`.

## 12. Course workspace and reader

### 12.1 `CourseHeader`, tabs, and sidebar

- Header breadcrumb `text-muted text-sm` with `touch-target` Library link,
  container `gap-2 sm:gap-3`; monogram `h-7 w-7 rounded-md text-[10px]`; title
  `text-lg sm:text-2xl font-semibold tracking-tight`; actions button
  `btn-ghost touch-target !h-10 !w-10 !p-0 sm:!h-8 sm:!w-8`; menu panel
  `bg-surface border-line rounded-lg p-1 w-[min(13rem,calc(100vw-1rem))]
  max-w-[calc(100vw-1rem)] shadow-xl`; studio menu actions Edit course, Generation settings,
  Edit content, Coverage, Build history, Export, Backup, and Refresh (no
  Archive action).
- Tabs use `SlidingUnderline` (`Learn / Practice / Materials`); right reading
  progress `h-1.5 w-24 rounded-full bg-track` + accent fill and `text-xs
  tabular-nums`.
- `TopicSidebar`: desktop `lg:sticky lg:top-20`; mobile `AnimatedDetails
  .panel p-4`; search `.input !py-2 !pl-9 text-sm`; bookmark filter pill;
  topic rows `rounded-lg px-2.5 py-2`, active `bg-accentsoft` with accentink
  semibold; status dots `h-5 w-5 rounded-full` (read greenbg/greenink, active
  accent, reading bordered, unread `Circle h-3.5`); long courses grouped in
  `.rounded-lg border-line` cards with `Collapse`; no mastery pills and no
  keyboard-shortcut hint footer under the rail.

### 12.2 `TopicReader`

- Root `.reader-paper animate-rise min-w-0 overflow-hidden transition-colors
  duration-200 pb-[env(safe-area-inset-bottom)]`; Dark Glass adds transparent
  glass via `html[data-glass=true] .reader-paper` (32% surface, blur
  18px/saturate 150%/brightness 1.04).
- Toolbar `border-b px-3 py-2 sm:px-7`; right-side action strip `no-scrollbar
  ml-auto inline-flex min-w-0 flex-nowrap items-center justify-end gap-1
  overflow-x-auto`; Bookmark/Ask `btn-quiet min-h-8 shrink-0 text-xs`, Aa
  ReaderControls `touch-target` trigger (panel `w-[min(14rem,calc(100vw-1rem))]
  max-w-[calc(100vw-1rem)] rounded-xl border p-3 shadow-pop`), More wrapper
  `shrink-0` (panel `w-[min(13rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)]`).
- Content column `max-w-[46rem]` normal / `max-w-[58rem]` wide, `px-4 py-5
  sm:px-8 sm:py-7`; lesson h2 `.reader-title text-2xl sm:text-[1.75rem]
  leading-tight font-semibold tracking-tight`; `N min read` `text-xs muted`.
- Heading CTAs `min-h-8 rounded-lg px-3 text-xs font-semibold`; quiz
  `border-accentline bg-accentsoft text-accentink`; Flashcards `border-line
  text-ink2`; previous result green checkline + underlined quiet retry.
- Bottom actions `border-t pt-4`; Previous `.btn-quiet min-h-9`; Mark as read
  toggle `min-h-9 rounded-lg border px-3 text-sm` with `h-4 w-4` check square
  (`greenline/greenbg` read); Quiz/Generate accent-soft; Next `.btn-primary
  ml-auto min-h-9`.
- Long lesson sticky quick bar (portal to body, `>2 sections` or `>700 words`,
  hidden while footer visible): `.liquid-glass.liquid-glass-clear fixed
  bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-20
  -translate-x-1/2 rounded-full px-2.5 py-2 gap-1.5 motion-safe:animate-pop`;
  buttons `min-h-9 rounded-full px-3 py-1.5 text-xs font-semibold` (read toggle
  green when read; quiz accent-soft; Next primary); footer adds
  `pb-[max(0.5rem,env(safe-area-inset-bottom))]`.
- Note proximity glow (Dark Glass only): CSS Custom Highlight
  `::highlight(note-proximity)` uses color `#fff4dc` + `text-shadow 0 0 4px
  rgb(255 244 220/.85), 0 0 14px rgb(244 186 101/.7)`, radius `72px`, no
  background box; rAF-throttled, touch skipped, clears on leave/exit.
- Saved highlights: CSS Custom Highlight names `note-highlight-yellow/green/
  blue/pink/purple` paint `background-color: var(--highlight-*)` (translucent
  theme-tuned fills) over matched note ranges; create/recolor/delete repaints
  the inline text and the saved-highlights list below offers only color swatches,
  delete, and Ask (no note field/editor).
- Selection toolbar (`SelectionPopover`): popover `max-h-[calc(100dvh-1rem)]
  touch-manipulation overflow-y-auto overscroll-contain`; close and six swatch
  buttons `h-10 w-10 sm:h-9 sm:w-9` (40px touch targets on mobile); five color
  swatches (`aria-label="Highlight <Color>"`) apply the chosen highlight
  immediately on click/tap (no separate Highlight button) and replace
  overlapping highlight ranges instead of stacking colors; a transparent swatch (`bg-transparent`, hairline border + rose slash,
  `aria-label="Remove highlight"`) posts `highlight_ids` of rendered highlights
  intersecting the selection range to `POST /api/courses/{id}/highlights/remove`
  to erase highlights over the selected range (exact/covered rows deleted,
  overlapping rows split/trimmed, any-length edge overlap trimmed for targeted
  ids) and refreshes the note paint; the right-side
  indicator shows `Highlight` or `Saving…`. Below are
  touch-friendly `min-h-9` action buttons Note, Ask, and Card. Note expands an
  inline `border-amberline bg-amberbg rounded-lg p-2.5` form with eyebrow `New
  sticky note`, textarea, Cancel, and `Save note`. Copy and Explain/Simplify
  actions are absent.
- Sticky notes (`StickyNoteAnchors`): a portal renders a bare `h-3 w-3`
  `sticky-note-marker absolute z-[75]` superscript button (no surrounding square,
  background, border, or shadow) containing an `h-3 w-3` StickyNote glyph tucked
  above the end of each matched quote; the glyph outline uses `--ink` (black in
  light mode, warm white in dark mode), its child `svg` fill is transparent in
  light mode and yellow/amber (`--amber-ink`) in dark mode.
  Document-coordinate placement (`left = quote end + scrollX - 2px`, `top = line
  top + scrollY - 3px`) keeps the marker glued to its text during fast scrolling
  natively (no per-scroll JS), re-measured on resize, ResizeObserver, and note
  mutations without mutating the note DOM (`aria-label="Open sticky note for
  ..."`, `aria-expanded`, hover scale). Opening a marker renders
  `role="dialog" aria-label="Sticky note"` fixed
  `z-[85]` `border-line bg-surface shadow-pop w-[min(19rem,calc(100vw-1rem))]
  rounded-xl border p-2.5`: the header holds an amber `h-5 w-5 rounded-md`
  StickyNote icon chip, `Sticky note` title, a `btn-quiet h-6 w-6` info button
  (`aria-label="Show quoted passage"`) whose `role="tooltip"` panel
  (`bg-surface2 border-line z-[90] w-60`) reveals the quoted passage on
  hover/focus-within instead of showing a quote line, and a `h-6 w-6` Close
  button. The form has an sr-only `Sticky note` label, `input bg-surface2/50
  min-h-20 resize-y !px-2.5 !py-2 text-sm` textarea, inline `tint-rose` error
  alert, and a compact footer with icon-only Delete `btn-danger-ghost h-7 w-7
  !p-0` (`aria-label="Delete"`, title `Delete sticky note`) and compact Save
  `btn-primary h-7 !gap-1.5 !px-2.5 !py-0 text-xs` (`aria-label="Save note"`,
  visible `Save` + Check/Spinner). Escape or outside pointer press closes it.
- ReaderPanels (`Personal notes`, `Highlights`, `Sources & references`) use
  `AnimatedDetails border-t py-2`, summary `text-sm font-medium`, lazy mount.
- Per-subtopic sections (`NoteBody`): summary first, then each `#note-section-{i}`
  (plus a zero-height stable `#note-section-<id>` anchor and data attribute
  when the section has a persisted id; permalink uses the stable anchor) with
  optional `.eyebrow` subtopic label above the numbered/secondary heading.
  New notes render ordered `blocks` in model-chosen order (`mb-4`/`space-y-4`
  stack); legacy sections without blocks keep the prior order (body Markdown →
  per-section `HtmlVisual` in `mt-5` `.note-visual border-line bg-surface
  overflow-hidden rounded-xl border` with sandboxed iframe `block w-full
  border-0 bg-transparent`, auto height (load/resize/font-ready/theme switch),
  opaque light/dark fallback tokens plus live app/diagram CSS variables
  (`--accent-contrast` included, color-scheme resolved from active
  `data-theme`), shared diagram base classes, caption
  `border-line text-muted border-t px-4 py-2 text-xs leading-relaxed` with
  literal `\uXXXX` caption arrows decoded for display → legacy
  `MermaidDiagram` → inline example cards). `HtmlVisual` normalizes a display
  copy of stored fragments without mutating stored HTML: accent-background rules
  use `--diagram-accent-ink`, known light-only literals map to paired
  emphasis/warning/failure/success tokens, SVG fill/stroke/font-size and CSS
  font sizes below 12px/low opacity are repaired, and code/pre/style text escapes
  stay unchanged. Unsafe non-empty HTML renders a figure with its decoded caption
  or `Visual unavailable.` (no iframe); empty HTML omits the wrapper. The
  standalone HTML export mirrors these tokens/normalizations with a
  light/dark/print palette and per-visual `#note-visual-N` CSS scoping. Block
  presentation:
  - paragraph → `NoteProse`; code → `NoteProse` with a markdown fence whose
    backtick run cannot collide with the code; output → bordered card
    `border-line bg-surface2/50 rounded-lg` with `Output` header
    (`border-b px-3.5 py-1.5 text-xs font-semibold`) and `pre` monospace body.
  - callout → `aside.note-callout.note-callout-<tone>` with variant label
    (definition/analogy→important, observation/note→note, common_mistake→warning,
    counterexample→caution, tip→tip), optional semibold title, and Markdown body.
  - table → optional semibold caption + `.note-table-wrap` semantic table
    (`role="region"`, keyboard focus, horizontal scroll).
  - example → shared worked-example card with optional outlined variant pill
    (`border-line text-muted ml-auto rounded-full border px-2 py-0.5
    text-[0.6875em]`), numbering restarts per section (`aria-label="Examples for
    <heading>"`).
  - visual → `HtmlVisual` only when `visual_html` is non-empty; a missing visual
    omits the wrapper entirely (no empty spacer). Captions and fallback figures
    use the same muted small type; unsafe non-empty diagrams keep the caption or
    equivalent fallback text instead of an iframe.
  - self_check → native `<details>` card (`border-line bg-surface2/40
    rounded-lg border`) with summary accent `?` badge, question, muted `Reveal`
    hint when an answer exists, and `Answer` eyebrow + Markdown body in the
    opened panel.
  Structured visual blocks (`diagram`) render through `StructuredDiagram`
  (connected flow/sequence SVG, step-trace timeline, and interactive ring with
  original labels, semantic tones, keyboard-selectable keys, accessible
  `role="img"`/`aria-label`, and horizontal scroll on mobile; preferred over
  legacy `HtmlVisual`; malformed structured data falls back to legacy HTML or
  the caption/`Visual unavailable.` fallback). Any legacy section `diagram` renders
  after blocks; legacy note-level examples
  render in the `mt-11` `#note-examples` fallback section and legacy top-level
  diagrams at the end only when present. `HtmlVisual` rejects unsafe/external/
  oversized HTML on the client as defense in depth; the iframe uses
  `sandbox="allow-same-origin"` (no scripts) only so the parent can measure
  content height, and re-renders its theme variables when `data-theme`/
  `data-glass`, `cg-theme-change`, or OS `prefers-color-scheme` changes. Hosted
  readers carry the same shell and normalization module.
- Example cards `rounded-lg border bg-surface2/40`, header `bg-surface px-4
  py-2.5`; key takeaways `bg-accentsoft rounded-xl px-5 py-5`.
- Quiz feedback presentation (`SessionPage`/`ResultsPage`): with instant feedback
  or review, each revealed option shows its `option_feedback` text as a muted
  `mt-0.5 text-xs leading-relaxed font-normal` line under the option label; the
  results review keeps the correct-answer check/wrong-answer marker beside it.
  `Open notes` links append `#note-section-<section_id>` when the question or
  historical snapshot carries a validated section id (otherwise the topic link
  remains the textual/legacy fallback).
  Rubric-graded short answers show a bordered `border-line bg-surface2/50
  rounded-lg border p-3` card with `Model answer` and `Rubric` eyebrows, the
  model answer in `text-ink2 text-sm whitespace-pre-line`, and rubric points as
  a compact `text-xs` bullet list instead of a word diff.

### 12.3 `ReaderControls`

- Trigger `border-line bg-surface/80 text-ink2 hover:bg-hover rounded-lg border
  px-2 py-1 text-xs font-semibold`; popover `w-56 rounded-xl border p-3
  shadow-pop`; options `rounded-md border px-2 py-1.5 text-xs font-semibold`,
  active `border-accentline bg-accentsoft text-accentink`, idle `border-line
  text-ink2 hover:bg-hover`; size grid 3 columns, type/width 2 columns.

### 12.4 `BuildCard`, `GenerateDialog`, `EditCourseDialog`

- `GenerateDialog`: `AnimatedModal` ? `.panel max-h-[90vh] w-[min(94vw,36rem)]
  overflow-y-auto p-5`; title `text-lg font-semibold`. The parent closes it
  automatically as soon as a build starts (progress lives in BuildDock);
  reopening it while a build runs hides VisualCard/advanced/summary and shows
  only a disabled `Working?` primary button with Spinner + Cancel (or
  `Cancelling?`).
- Idle `BuildCard`: `Generate course` `text-base font-semibold`; model+thinking
  grid `sm:grid-cols-[minmax(0,1fr)_10rem]`; compact **Content review** panel
  below it with a `Review generated content` checkbox, and when enabled a
  responsive row with Mode (`Standard`/`Thorough`), Reviewer model
  `ModelCombobox` (placeholder `Same as build model`), and Reviewer thinking
  select (`Off`/`Low`/`Medium`/`High`/`Max`) plus one `InfoHint`; toggling off
  stores `off`, toggling on restores the last enabled mode, review controls are
  disabled/hidden while a build is progressing, and changes persist
  best-effort through `POST /api/settings` while also being sent in the build
  request. Action row `.btn-primary !py-2` Generate; `Advanced options` quiet
  toggle; advanced border panel with Save as default/Use default/Regenerate;
  warnings amber/rose border panels.
- Regenerate confirmation: `AnimatedModal` + `.panel w-[min(94vw,28rem)]
  space-y-4 p-5`; title `text-base font-semibold`, muted copy, Cancel autoFocus
  + Regenerate primary; escape closes capture-phase first.
- `EditCourseDialog`: `.panel w-[min(94vw,28rem)] space-y-4 p-5`; title
  `text-lg font-semibold`; labels `text-muted text-xs font-medium`; footer
  Cancel `.btn-ghost` + Save `.btn-primary`.

## 13. Feature panels and Settings

### 13.1 `CurationPanel`

- Right slide-over portal, wrapper `fixed inset-0 z-[70] flex justify-end`;
  backdrop `bg-black/45` fade `0.15s`; panel `border-line bg-surface shadow-pop
  flex h-full w-[min(66rem,100vw)] flex-col border-l` slide `x:100%→0` with
  spring `320/34/0.9`, exit `x:100%` `0.24s expo`.
- Header `border-b px-4 py-4 sm:px-6`: title `text-lg font-semibold`, muted
  description; topic selector `Select .input !py-2 text-sm`; tab strip
  `bg-surface2 border-b px-4 py-3` with `rounded-lg border px-2.5 py-1.5
  text-xs font-medium` tabs (active `tint-indigo`).
- Cards `border-line bg-surface rounded-xl border p-4`; inline confirmations
  use amber/rose tint boxes; Regenerate preview side-by-side Current/Proposed
  `rounded-xl border p-3.5 bg-surface`; accept bar `border-line bg-surface
  rounded-xl border px-4 py-3`. Question cards edit prompt/options/answer/
  explanation and flag/save/delete; arbitrary difficulty selectors are removed
  from the editor (existing stored/API difficulty values stay compatible and
  unchanged on save). Note editing passes persisted section `id`s so heading
  edits/reordering keep stable section anchors.

### 13.2 `CoveragePanel`, `BuildHistoryPanel`, `AskDrawer`

- `CoveragePanel`: `.panel space-y-4 p-4 sm:p-5`; summary stat cards
  `border-line bg-surface2/40 rounded-lg border px-3 py-2 text-xs
  font-medium`; topic rows `rounded-md px-2.5 py-2` active `bg-accentsoft`;
  detail matrix `table w-max min-w-full text-xs`, sticky first column
  `bg-surface`, covered `Check` green, missing `bg-rosebg/50` + `Minus`, 8-source
  window.
- `BuildHistoryPanel`: `.panel overflow-hidden`; header `px-4 py-3 sm:px-5`;
  status/mode/count chips; run rows `px-4 py-3 sm:px-5`, model mono `break-all`,
  times `text-faint text-xs`, steps colored failed rose/complete green/running
  accent/pending faint. Runs with a review report (mode not `off`) show a
  compact summary line (`Review complete` / reviewed topics / issues corrected /
  require attention, plus skipped manually edited count when positive) and an
  `aria-expanded` disclosure (`Review remaining issues`/`View review report`)
  opening a compact unresolved-issue list: severity chips (critical rose, major
  amber, minor neutral), category with underscores shown as spaces, topic title,
  problem, observed/expected, logical `issue_id` (when present) plus compact
  structured `Targets:` refs (`section/block`, `key_point:N`, question id, or
  `summary`) or legacy section/block/question refs when `targets` is absent,
  review note (e.g. verification/repair limitation), suggested action,
  blocked-topic warning, or `No unresolved review issues.` when clean; legacy
  runs and `mode: "off"` omit the review block.
- `AskDrawer`: desktop right drawer `h-full max-w-md border-l`, backdrop
  `bg-black/40`, spring `320/34/0.9`; below `sm` (`useMediaQuery`) becomes a
  bottom sheet `max-h-[85dvh] rounded-t-2xl border-t` with `x`→`y` vertical
  motion; header `text-base font-semibold` + muted grounded subtitle;
  bubbles `rounded-2xl px-3.5 py-2.5 text-sm`, user `bg-accentsoft
  border-accentline rounded-br-md`, assistant `border-line bg-surface2
  rounded-bl-md`; citations `rounded-lg border bg-surface px-2.5 py-1.5`
  (studio clickable, hosted read-only); composer border-t with safe-area bottom
  padding `.input` textarea + primary `Send` button.

### 13.3 Settings

- Centered `max-w-3xl space-y-5`; title `text-2xl sm:text-3xl font-semibold
  tracking-tight`; sections `.panel px-4 py-2 sm:px-6`, headings `text-base
  font-semibold`; shared Appearance/AI markup is identical in studio and hosted
  (studio appends Speech/Storage/System, hosted stays Appearance + AI).
- `SettingRow` label `text-sm font-medium` on left, control right; no inline
  helper paragraphs in Settings sections. Each card has one section-level
  `InfoHint` beside its heading: `About Appearance` (reading-preference notes
  only — theme modes are self-explanatory) and `About AI configuration`
  (environment-key precedence when `env_key` plus the Thinking reasoning note);
  obvious rows/actions such as Save carry no info icon. AI configuration puts
  Model and Thinking side by side in a
  responsive grid (`sm:grid-cols-[minmax(0,1fr)_11rem]`, aligned `h-7` label
  rows, ModelCombobox width flexible, Thinking select `w-full !py-2`); the same
  card includes a compact **Content review** block (checkbox `Review generated
  content` with `InfoHint`, Mode select `Off`/`Standard`/`Thorough`, Reviewer
  model `ModelCombobox` with placeholder `Same as build model`/clear, Reviewer
  thinking select `Off`/`Low`/`Medium`/`High`/`Max`; reviewer controls disabled
  when off, toggling on restores the last enabled mode, all fields participate
  in dirty tracking and Save). Select
  controls `.input !w-auto !py-1.5 text-sm`; reset `.btn-quiet text-xs`;
  Storage path rows use `min-w-0 flex-1 break-all` so long Windows paths wrap
  without horizontal overflow.

## 14. Dark Glass and glass surface details

- Opt-in only via `html[data-glass="true"]` (set by theme mode `dark-glass`);
  Light/Dark/System keep solid `.panel`/cards/quick pill/reader paper.
- Shared surfaces (`html[data-glass="true"] .liquid-glass, .panel,
  .reader-paper`): `background: color-mix(surface 32%, transparent)`,
  `border: 1px solid color-mix(line 75%, transparent)`,
  `box-shadow: inset 0 -1px 0 var(--glass-edge), 0 16px 38px -24px
  rgb(0 0 0/.65), var(--shadow-panel)`,
  `backdrop-filter: blur(18px) saturate(150%) brightness(1.04)`; no top white
  sheen.
- Floating quick action uses `.liquid-glass-clear`: surface alpha 16% (50%
  more transparent than cards); non-glass fallback `.liquid-glass:not(.panel)`
  = surface 95%, line border, pop shadow, blur 8px.
- Header `.glass`: normal `canvas 86%` + blur 12px/saturate 120%; Dark Glass
  `surface 28%` + blur 18px/saturate 150%.
- Pointer flow (`glassPointer.ts`): pointer offsets map to `-10%..10%`
  (`--glass-x`, `--glass-y`), `--glass-glow 1/0`; 3 radial gradients (tint
  opacity 15%, 12%, 8%) transition opacity `220ms ease`; `--glass-tint`/`-2`
  from selected cover palette (fallback accent); touch skipped; document
  delegation applies to closest `.liquid-glass, .panel` only when glass mode is
  true.
- Reader `.reader-paper` itself has no pointer flow (no `.panel`/`.liquid-glass`
  class), but is transparent glass in Dark Glass mode; note words within 72px
  light up via `::highlight(note-proximity)` as above.

## 15. Accessibility and interaction conventions

- Every interactive control has an accessible name (`aria-label` or visible
  label); icon-only buttons include `title`/`aria-label`; menus use
  `role=menu`/`menuitem`, listboxes `role=listbox`/`option` with
  `aria-activedescendant` where applicable. Structured diagram rings expose
  keyboard-focusable key controls (Enter/Space select) with `focus-visible`
  styling; the build-history review disclosure uses `aria-expanded`/`aria-controls`.
- Shortcut presentation is centralized: the header HelpButton (`HelpCircle`,
  right of Settings/nav) opens `ShortcutHelp`, the only surface containing
  `.kbd` keycaps and shortcut lists. Inline shortcut hints and key-suffix
  tooltips (`Close (Esc)`, `Clear search (Esc)`, `Zoom out (-)`, `Search course
  content (Ctrl+K)`, quiz/flashcard/command hint strips, sidebar hints, and
  lightbox gesture copy) are omitted; keyboard handlers remain active and
  tooltips describe actions only.
- Focus is always visible and trapped in modals/drawers/command palette; focus
  restores to trigger after close; Escape closes top-level overlays, with
  nested confirms handling capture-phase first. Destructive Library deletion
  uses an `alertdialog` with the least-destructive Cancel action focused first
  and the danger confirm disabled while in flight.
- Body scroll locks use ref-counted helper in `motion.tsx` for SlideOver/Modal;
  Curation/Ask custom drawers and CommandPalette use their own lock.
- Reduced motion preference is stored and mirrored to CSS; motion components
  also respect `useReducedMotion`.
- Contrast checks live in `theme.test.ts`; style contract checks cover focus-
  mode CSS, reader widths, Dark Glass scoping, note glow, and reduced-motion
  selectors.
- `white-space: nowrap` on all buttons/tabs/menu items/options; long values
  (paths, model ids, errors) use `min-w-0` + `break-all`/`break-words`.

## 16. Change checklist

When changing component design or animation:

1. Update the token/class in `webui/src/index.css` (or motion primitive in
   `motion.tsx`) rather than styling one call site inconsistently.
2. Update/ add a component behavior test and, for style contracts, update
   `webui/src/theme.test.ts` assertions.
3. Keep Light/Dark/System original appearance; put new global glass behavior
   behind the `data-glass="true"` switch and reuse shared classes/primitives.
4. Verify reduced-motion behavior (OS media query and in-app toggle) plus
   keyboard/Escape/focus behavior.
5. Sync this document, `docs/HLD.md`, `docs/LLD.md`, and `README.md` in the same
   change.
6. Run `npm test`, `npm run build`, `ruff check`, `ruff format --check`, and
   `mypy src`.

## 17. Known implementation notes

- Wide reader width is specified as `88ch` in CSS while `NoteBody` also sets an
  inline `maxWidth: 82ch`; the effective note-body measure is `82ch`.
- `StaggerGrid`'s comment mentions a cap of 6, but the component itself does not
  enforce a cap; Dashboard only applies stagger wrappers to the first 6 cards.
- `CollapsibleSection` and `AnimatedDetails` use static downward chevrons (no
  rotation class/CSS); `.section-expand` is referenced in `ui.tsx` but has no
  CSS rule.
- `Select`/`ModelCombobox` retain `origin-top`/`origin-bottom` classes; the
  actual entrance motion is `DropdownPanel`'s y + clipPath unfold.
- `--glass-edge` is used only by the Dark Glass surface shadow; the pointer
  delegation selector is `.liquid-glass, .panel` (reader paper has glass
  styling without the axial wash).
