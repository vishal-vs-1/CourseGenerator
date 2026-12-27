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
| Dark Glass pointer flow | `webui/src/hooks/glassPointer.ts`, `webui/src/index.css` |
| Reader note proximity glow | `webui/src/components/course/noteProximity.ts`, `webui/src/index.css` |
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
  Reduce motion: `cg-reduce-motion` + `html[data-reduce-motion]`. Reader text
  prefs: `cg-reader-prefs` JSON `{ size: "sm" | "md" | "lg", font: "sans" | "serif" }`.
- Contrast is enforced by `theme.test.ts`: text/semantic inks ≥ 4.5:1 on
  canvas/surface/surface-2, and button text ≥ 4.5:1 on accent fills.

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
h5/h6 `0.95em`. NoteBody section headings are `1.25em`; summary is
`1.0625em` with `accent` left border.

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
  `z-[70]`; CommandPalette `z-[80]`; ModelCombobox inline `80`; Select inline
  `100`; Mermaid lightbox `z-80`.
- Coarse pointers: `@media (pointer: coarse)` enforces `min-height: 2.5rem`
  (40px) on buttons/tabs/menus/options/`.touch-target` (quiz pagination dots
  excluded via aria-label prefix). Touch targets use `.touch-target`
  (`touch-action: manipulation`).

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
| `AnimatedModal` | portal; overlay `z-[65]`; backdrop `bg-black/40 backdrop-blur-[2px]`; dialog `bg-surface w-fit shadow-pop` | opacity `0→1`, `scale .96→1` via `panelTransition`; backdrop `0.15s` | reverse | `initial=false`, exit fade duration `0` |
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

Three layers protect accessibility:

1. Framer `<MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>` in
   `App.tsx`; primitives also branch on `useReducedMotion()`.
2. In-app preference `html[data-reduce-motion="true"]` and OS
   `@media (prefers-reduced-motion: reduce)` mirror the same rules in `index.css`.
3. CSS: all transitions/animations collapse to `0.01ms`, iteration count `1`;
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
| `.kbd` | mono 10px, min-w-5, border line, surface bg, ink-0, bottom `0 1px 0 line` | — |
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
| `InfoHint` | trigger `h-5 w-5 rounded-full`; tooltip `w-56 rounded-lg border bg-surface p-2.5 text-xs shadow-lg z-50`; hover/focus + click pin, outside/Escape dismiss | none |
| `SettingRow` | `border-b py-3` last border none; label `text-sm font-medium`, hint `text-xs muted`; control right `shrink-0` | none |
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
  clear row; empty message; option buttons `rounded-md px-2.5 py-2 text-xs`,
  active `bg-hover`, selected `text-accentink font-semibold`, model IDs mono
  truncated. ArrowUp/Down, Enter, Escape; query/active reset on open; focus
  search next tick; outside mousedown closes; resize/scroll reposition.
- Measures before opening (`updateMenuPosition`) and inherits `DropdownPanel`
  upward/downward unfold.

### 9.3 `CommandPalette`

- Overlay `fixed inset-0 z-[80] bg-black/45 p-4 pt-[10vh] backdrop-blur-sm
  sm:pt-[12vh]`; fade `0.15s`.
- Panel `.panel max-h-[min(34rem,calc(100vh-6rem))] w-full max-w-xl flex-col
  overflow-hidden`; enter `opacity 0, scale .97, y -4` → `1,1,0` `0.24s expo`.
- Header `border-b px-3.5 py-3`, search icon `h-4 w-4 muted`, input `text-sm`
  transparent, loading Spinner, clear X, `kbd Esc` hidden below sm.
- States: loading `role=status`; error `tint-rose` with underline Retry; no
  matches status; grouped listbox rows `rounded-lg px-2.5 py-2`, selected
  `bg-accentsoft text-accentink`, idle `hover:bg-hover text-ink`; icon tile
  `h-7 w-7 rounded-md border`, selected accentline/surface/accentink else
  line/surface2/muted; FTS `<mark>` `bg-amberbg text-amberink`.
- Footer `border-t bg-surface2/60 px-3.5 py-2 text-xs` with `.kbd` hints.
- Keyboard: Ctrl/Cmd+K toggles; Arrow wrap; Enter run; Tab trap; 200ms debounce;
  direct non-ref-counted body scroll lock.

### 9.4 `ToastProvider`

- Viewport: `fixed top-4 right-4 z-[70] w-[min(24rem,calc(100vw-2rem))] gap-2`;
  max 3 toasts; defaults duration `4000ms` info, `6000ms` with action, `7000ms`
  error, `<=0` persistent.
- Card `.panel px-3.5 py-3 text-sm shadow-lg` + tone border
  (`greenline`/`roseline`/`line`), dot `h-1.5 w-1.5`, message `text-xs`, action
  `text-accentink`, dismiss `✕`; bottom countdown bar `h-0.5` (`bg-greenink` /
  `bg-roseink` / `bg-accentink`).
- Motion: initial `{ opacity: 0, x: 24, scale: .98 }` → `1,0,1`, `0.24s expo`;
  exit reverse `0.15s expo`; `layout="position"`; reduced instant + no bar.
  Hover/focus pauses timer/countdown via rAF scaleX.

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
- `useViewportPlacement`: gap `8px`; `needed = min(panel.scrollHeight || 320, vh-16)`;
  chooses down when `spaceBelow >= needed || spaceBelow >= spaceAbove`, else up;
  measures on open and window resize. Used by `CourseMenu` (`w-64`, max-height
  `min(34rem, calc(100vh - 5rem))`).
- Menu surfaces generally use `border-line bg-surface` or `.panel`, radius
  `rounded-lg`, `shadow-xl`/`shadow-pop`, `p-1`/`p-1.5`, item rows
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
  muted xs; `Ready to start` `text-ink2 text-xs font-medium`; otherwise
  `ProgressBar` + `N of M topics read` muted xs.
- Footer `border-t pt-3`: `Start`/`Continue` `.btn-primary !h-8 flex-1 text-xs`;
  `Practice` `.btn-ghost !h-8 !px-3 text-xs`.

### 11.2 `ContinueCard`

- Root `.panel liquid-glass overflow-hidden` with active slide cover tint;
  header `border-b px-4 py-2.5`, title `text-sm font-semibold`, counter
  `text-xs tabular-nums`, prev/next square buttons `h-7 w-7 rounded-md border`.
- Slider track `transition-transform duration-300 ease-out`; slide grid
  `auto minmax(0,1fr) [auto]` with `px-4 py-3 gap-x-3 gap-y-2`; icon `h-8 w-8
  rounded-lg`; title `text-sm font-semibold`; subtitle `text-xs muted`;
  CTA reading `.btn-primary`/quiz `.btn-ghost`, `!h-8 text-xs`.
- Dots `h-1.5 w-1.5 rounded-full`, active `bg-accent`, idle `bg-line
  hover:bg-muted`. Inactive slides `aria-hidden` + `inert`.

### 11.3 `CompactCourseRow` and library toolbar

- Row `.panel panel-hover course-card flex flex-wrap items-center gap-x-3
  px-3.5 py-2.5`; icon `h-8 w-8 rounded-lg`; title `text-sm font-semibold`;
  meta/read label `text-xs muted`; inline progress `w-28 hidden sm:block`;
  actions `!h-8 text-xs`; failure 3px rose left border.
- Toolbar tabs `rounded-lg px-2.5 py-1.5 text-xs font-medium`, active
  `bg-accentsoft text-accentink`, idle muted hover; folder chips pill with
  active `.tint-indigo`; search `.input !h-9 !pl-9` with `Search h-4 w-4`;
  view toggle track `bg-surface2 border rounded-lg p-0.5`, active button
  `bg-surface shadow-sm text-ink`; refresh `btn-ghost !h-9 !w-9 !p-0`.

### 11.4 `CourseMenu`, `CreateCourseModal`

- `CourseMenu`: trigger `btn-ghost h-8 w-8`; panel `.panel absolute right-0
  z-30 w-64 p-1.5 shadow-pop`, placement classes `top-full mt-1.5
  origin-top-right` / `bottom-full mb-1.5 origin-bottom-right`, max-height
  `min(34rem, calc(100vh - 5rem))` scroll; items `rounded-lg px-2.5 py-2
  text-xs font-medium`; subviews inline forms/confirms; cover swatches `h-5
  w-5 rounded-full border`, selected `border-accent ring-2 ring-accent
  ring-offset-1`, hover `scale-110`; delete rose hover.
- `CreateCourseModal`: `AnimatedModal` → `.panel max-h-[min(92vh,52rem)]
  max-w-2xl overflow-hidden`; header `border-b px-5 py-4 sm:px-6` title
  `text-xl font-semibold tracking-tight`; scroll body `space-y-5 px-5 py-4`;
  type tabs `grid-cols-3 sm:grid-cols-6`, material rows `border-line bg-surface
  rounded-lg border px-3 py-2`, status colors neutral/accent/green/rose;
  checkbox card `bg-surface2/40 border-line rounded-lg px-3 py-2.5`; advanced
  disclosure `bg-surface2/40 border-line rounded-lg px-3 py-2.5` with
  `Collapse`; footer `border-t px-5 py-3.5` Cancel `.btn-ghost`/Create
  `.btn-primary`.

## 12. Course workspace and reader

### 12.1 `CourseHeader`, tabs, and sidebar

- Header breadcrumb `text-muted text-sm`; monogram `h-7 w-7 rounded-md
  text-[10px]`; title `text-xl sm:text-2xl font-semibold tracking-tight`;
  actions button `btn-ghost !h-8 !w-8 !p-0`; menu panel `bg-surface border-line
  rounded-lg p-1 w-52 shadow-xl`.
- Tabs use `SlidingUnderline` (`Learn / Practice / Materials`); right reading
  progress `h-1.5 w-24 rounded-full bg-track` + accent fill and `text-xs
  tabular-nums`.
- `TopicSidebar`: desktop `lg:sticky lg:top-20`; mobile `AnimatedDetails
  .panel p-4`; search `.input !py-2 !pl-9 text-sm`; bookmark filter pill;
  topic rows `rounded-lg px-2.5 py-2`, active `bg-accentsoft` with accentink
  semibold; status dots `h-5 w-5 rounded-full` (read greenbg/greenink, active
  accent, reading bordered, unread `Circle h-3.5`); long courses grouped in
  `.rounded-lg border-line` cards with `Collapse`; no mastery pills.

### 12.2 `TopicReader`

- Root `.reader-paper animate-rise min-w-0 overflow-hidden transition-colors
  duration-200`; Dark Glass adds transparent glass via `html[data-glass=true]
  .reader-paper` (32% surface, blur 18px/saturate 150%/brightness 1.04).
- Toolbar `border-b px-4 py-2 sm:px-7` right-aligned: Bookmark/Ask/ReaderControls
  Aa/More `.btn-quiet min-h-8 text-xs`; Aa panel `w-56 rounded-xl border
  p-3 shadow-pop`; More panel `w-52`.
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
  hidden while footer visible): `.liquid-glass.liquid-glass-clear fixed bottom-3
  left-1/2 z-20 -translate-x-1/2 rounded-full px-2.5 py-2 gap-1.5
  motion-safe:animate-pop`; buttons `min-h-9 rounded-full px-3 py-1.5 text-xs
  font-semibold` (read toggle green when read; quiz accent-soft; Next primary).
- Note proximity glow (Dark Glass only): CSS Custom Highlight
  `::highlight(note-proximity)` uses color `#fff4dc` + `text-shadow 0 0 4px
  rgb(255 244 220/.85), 0 0 14px rgb(244 186 101/.7)`, radius `72px`, no
  background box; rAF-throttled, touch skipped, clears on leave/exit.
- ReaderPanels (`Personal notes`, `Highlights`, `Sources & references`) use
  `AnimatedDetails border-t py-2`, summary `text-sm font-medium`, lazy mount.
- Example cards `rounded-lg border bg-surface2/40`, header `bg-surface px-4
  py-2.5`; key takeaways `bg-accentsoft rounded-xl px-5 py-5`.

### 12.3 `ReaderControls`

- Trigger `border-line bg-surface/80 text-ink2 hover:bg-hover rounded-lg border
  px-2 py-1 text-xs font-semibold`; popover `w-56 rounded-xl border p-3
  shadow-pop`; options `rounded-md border px-2 py-1.5 text-xs font-semibold`,
  active `border-accentline bg-accentsoft text-accentink`, idle `border-line
  text-ink2 hover:bg-hover`; size grid 3 columns, type/width 2 columns.

### 12.4 `BuildCard`, `GenerateDialog`, `EditCourseDialog`

- `GenerateDialog`: `AnimatedModal` → `.panel max-h-[90vh] w-[min(94vw,36rem)]
  overflow-y-auto p-5`; title `text-lg font-semibold`; while building it hides
  VisualCard/advanced/summary and shows only disabled `Working…` primary button
  with Spinner + Cancel (or `Cancelling…`); detailed progress lives in BuildDock.
- Idle `BuildCard`: `Generate course` `text-base font-semibold`; model+thinking
  grid `sm:grid-cols-[minmax(0,1fr)_10rem]`; action row `.btn-primary !py-2`
  Generate; `Advanced options` quiet toggle; advanced border panel with Save as
  default/Use default/Regenerate; warnings amber/rose border panels.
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
  rounded-xl border px-4 py-3`.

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
  accent/pending faint.
- `AskDrawer`: right drawer max-w-md, backdrop `bg-black/40`, spring
  `320/34/0.9`; header `text-base font-semibold` + muted grounded subtitle;
  bubbles `rounded-2xl px-3.5 py-2.5 text-sm`, user `bg-accentsoft
  border-accentline rounded-br-md`, assistant `border-line bg-surface2
  rounded-bl-md`; citations `rounded-lg border bg-surface px-2.5 py-1.5`;
  composer border-t with `.input` textarea + primary `Send` button.

### 13.3 Settings

- Centered `max-w-3xl space-y-5`; title `text-3xl font-semibold
  tracking-tight`; sections `.panel px-4 py-2 sm:px-6`, headings `text-base
  font-semibold`.
- `SettingRow` label `text-sm font-medium` + hint `text-xs muted` on left,
  control right; select controls `.input !w-auto !py-1.5 text-sm`; reset
  `.btn-quiet text-xs`; Storage path rows use `min-w-0 flex-1 break-all` so long
  Windows paths wrap without horizontal overflow.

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
  `aria-activedescendant` where applicable.
- Focus is always visible and trapped in modals/drawers/command palette; focus
  restores to trigger after close; Escape closes top-level overlays, with
  nested confirms handling capture-phase first.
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
