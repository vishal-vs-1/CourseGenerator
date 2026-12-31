/* Full GFM Markdown renderer for generated note bodies.
 *
 * Supports paragraphs, headings, lists, GFM task lists, tables, blockquotes,
 * GitHub-style callouts ([!NOTE], [!TIP], [!IMPORTANT], [!WARNING],
 * [!CAUTION]), links, fenced code with highlight.js colouring, and LaTeX math
 * through remark-math + rehype-katex. Raw HTML is never enabled (no
 * rehype-raw); links are restricted to http/https/mailto plus in-page
 * #anchors, and unsafe URLs degrade to plain text. Legacy fence-free code
 * bodies still render as code through the looksLikeCode heuristic. */

import { isValidElement, useEffect, useId, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { createPortal } from "react-dom";
import { Maximize2, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import type { Components, UrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

import { useCopyFeedback } from "./clipboard";

/* Register only the grammars notes realistically use so the highlight.js
 * core bundle stays small; unknown languages fall back to escaped plain text. */
const HIGHLIGHT_LANGUAGES = {
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  go,
  java,
  javascript,
  json,
  kotlin,
  markdown,
  php,
  powershell,
  python,
  ruby,
  rust,
  sql,
  typescript,
  xml,
  yaml,
} as const;
for (const [name, grammar] of Object.entries(HIGHLIGHT_LANGUAGES)) {
  hljs.registerLanguage(name, grammar);
}

/* Model-written systems often use shorter fence labels or language synonyms. */
const LANGUAGE_ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  node: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  py: "python",
  python3: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  shellsession: "bash",
  html: "xml",
  htm: "xml",
  xhtml: "xml",
  svg: "xml",
  vue: "xml",
  h: "cpp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  "c#": "csharp",
  yml: "yaml",
  md: "markdown",
  mdx: "markdown",
  ps1: "powershell",
  pwsh: "powershell",
  jsonc: "json",
  json5: "json",
  golang: "go",
  rs: "rust",
  kt: "kotlin",
  kts: "kotlin",
  rb: "ruby",
  patch: "diff",
  text: "plaintext",
  txt: "plaintext",
  plain: "plaintext",
  plaintext: "plaintext",
};

// Model-written worked examples often arrive as raw code without ``` fences.
// These heuristics recognise such bodies so they still render as code blocks,
// while technical prose (words like "class" or "package" mid-sentence) stays prose.
const CODE_START =
  /^(\/\/|\/\*|\*|\.\w+|package\s|import\s|public\s|private\s|protected\s|class\s|interface\s|enum\s|record\s|module\s|requires\s|exports\s|opens\s|uses\s|provides\s|return\b|if\s*\(|for\s*\(|while\s*\(|try\b|catch\s*\(|throw\s|new\s|var\s|let\s|const\s|function\s|def\s|SELECT\b|INSERT\b|UPDATE\b|DELETE\b|CREATE\b|<\/?[A-Za-z]|[A-Za-z_]\w*\(|[A-Za-z_][\w.<>,\[\]?]*\s+[A-Za-z_]\w*\s*=\s*)/;
const ANNOTATION_ONLY = /^@\w+(\s*\(.*\))?$/;
const CODE_END = /[;{}]\s*(\/\/.*)?$/;
const PUNCT_ONLY = /^[\s{}()[\];,]+$/;

function isCodeLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (
    ANNOTATION_ONLY.test(trimmed) ||
    CODE_START.test(trimmed) ||
    CODE_END.test(trimmed) ||
    PUNCT_ONLY.test(trimmed)
  ) {
    return true;
  }
  return /[{}]/.test(trimmed) && /[=;()]/.test(trimmed);
}

/** True when a fence-free body is clearly source code / markup rather than prose. */
function looksLikeCode(text: string): boolean {
  if (text.includes("```")) return false;
  const lines = text.split("\n").filter((line) => line.trim());
  if (lines.length === 0) return false;
  if (lines.length === 1) {
    const line = lines[0].trim();
    return isCodeLine(line) && line.split(/\s+/).length <= 18;
  }
  const codeLines = lines.filter(isCodeLine).length;
  return codeLines >= 2 && codeLines / lines.length >= 0.5;
}

/** Best-effort language label for an unfenced code example. */
function detectLanguage(text: string): string {
  if (/<\/?[A-Za-z][\w:-]*[\s>]/.test(text) && /<dependency|<\?xml|<bean|<project/i.test(text)) {
    return "xml";
  }
  if (/\b(SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE)\b/i.test(text)) return "sql";
  if (/\b(def |import |from .+ import )\b/.test(text)) return "python";
  if (
    /\b(public|private|class|interface|void|package|import java|module|requires|exports|System\.out|@\w+)\b/.test(
      text,
    )
  ) {
    return "java";
  }
  return "";
}

/** Map a fence language label or alias to a registered highlight.js name. */
function normalizeLanguage(language: string): string {
  const token = language.trim().toLowerCase().replace(/^language-/, "");
  if (!token) return "";
  return LANGUAGE_ALIASES[token] ?? token;
}

/** Highlight code to escaped HTML, or return null to render plain text. */
function highlightCode(code: string, language: string): string | null {
  const normalized = normalizeLanguage(language);
  if (!normalized || !hljs.getLanguage(normalized)) return null;
  try {
    return hljs.highlight(code, { language: normalized, ignoreIllegals: true }).value;
  } catch {
    // A grammar failure must never break the reading pane; fall back to text.
    return null;
  }
}

export type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

interface MarkdownSegment {
  type: "markdown";
  text: string;
}

interface CalloutSegment {
  type: "callout";
  kind: CalloutKind;
  text: string;
}

type ProseSegment = MarkdownSegment | CalloutSegment;

const CALLOUT_OPEN = /^\s{0,3}>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i;
const QUOTE_LINE = /^\s{0,3}>\s?(.*)$/;
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/;

const CALLOUT_LABELS: Record<CalloutKind, string> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

/**
 * Split markdown into plain markdown chunks and GitHub-style alert blocks.
 * Fenced code is skipped so literal `> [!NOTE]` examples stay inside code.
 *
 * Args:
 *   text: Raw markdown body.
 *
 * Returns:
 *   Ordered markdown and callout segments.
 */
export function splitCallouts(text: string): ProseSegment[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const segments: ProseSegment[] = [];
  let buffer: string[] = [];
  let fenceChar = "";
  let fenceLength = 0;

  const flushMarkdown = () => {
    const chunk = buffer.join("\n");
    if (chunk.trim()) segments.push({ type: "markdown", text: chunk });
    buffer = [];
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    if (fenceChar) {
      buffer.push(line);
      const close = line.match(FENCE_CLOSE);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLength) {
        fenceChar = "";
        fenceLength = 0;
      }
      continue;
    }

    const fence = line.match(FENCE_OPEN);
    if (fence) {
      fenceChar = fence[1][0];
      fenceLength = fence[1].length;
      buffer.push(line);
      continue;
    }

    const open = line.match(CALLOUT_OPEN);
    if (!open) {
      buffer.push(line);
      continue;
    }

    flushMarkdown();
    const kind = open[1].toLowerCase() as CalloutKind;
    const content: string[] = [];
    if (open[2].trim()) content.push(open[2].trim());

    let cursor = index + 1;
    while (cursor < lines.length) {
      const quoted = lines[cursor].match(QUOTE_LINE);
      if (!quoted) break; // A blank or unquoted line ends the blockquote alert.
      content.push(quoted[1]);
      cursor += 1;
    }
    while (content.length > 0 && content[content.length - 1].trim() === "") {
      content.pop();
    }
    segments.push({ type: "callout", kind, text: content.join("\n").trim() });
    index = cursor - 1;
  }

  flushMarkdown();
  return segments;
}

/**
 * Validate and clean a link/image URL. Only http:, https:, mailto:, and
 * in-page #anchors are allowed; everything else returns null.
 *
 * Args:
 *   raw: Candidate URL from markdown.
 *
 * Returns:
 *   Safe URL string, or null when the URL must not be rendered as clickable.
 */
export function sanitizeHref(raw: string | undefined | null): string | null {
  if (!raw) return null;
  // Strip control characters (including newlines/tabs) before probing the scheme.
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!cleaned) return null;
  if (cleaned.startsWith("#")) return cleaned;
  // Whitespace inside a scheme ("java script:") must not smuggle a bad protocol.
  const probe = cleaned.replace(/\s+/g, "").toLowerCase();
  if (/^(https?:|mailto:)/.test(probe)) return cleaned;
  return null;
}

/** URL transform handed to react-markdown so unsafe URLs are blanked early. */
const safeUrlTransform: UrlTransform = (url) => sanitizeHref(url) ?? "";

/** Flatten rendered code children back to plain text for copy/highlighting. */
function textFromChildren(children: ReactNode): string {
  if (children == null || typeof children === "boolean") return "";
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(textFromChildren).join("");
  if (isValidElement<{ children?: ReactNode }>(children)) {
    return textFromChildren(children.props.children);
  }
  return "";
}

/** Number of lines shown in a collapsed long code block. */
export const CODE_COLLAPSE_LINE_LIMIT = 12;

/** Visible slice metadata for a code block in collapsed or expanded state. */
export interface CodeCollapseView {
  /** Code text to render/highlight for the current state. */
  visibleCode: string;
  /** Total number of lines in the full code block. */
  totalLines: number;
  /** Lines hidden while collapsed (0 when expanded or short enough). */
  hiddenLines: number;
  /** True when the block exceeds the collapse limit and needs a toggle. */
  collapsible: boolean;
}

/**
 * Compute which lines of a code block are visible for its current state.
 *
 * Args:
 *   code: Full code text (without trailing fence newline).
 *   collapsed: True while the block is collapsed.
 *   maxLines: Maximum visible lines in the collapsed state.
 *
 * Returns:
 *   The visible code slice plus line counts used by the toggle button.
 */
export function collapseCodeLines(
  code: string,
  collapsed: boolean,
  maxLines = CODE_COLLAPSE_LINE_LIMIT,
): CodeCollapseView {
  const lines = code.split("\n");
  const totalLines = lines.length;
  const limit = Math.max(1, Math.floor(maxLines));
  const collapsible = totalLines > limit;
  if (!collapsible || !collapsed) {
    return { visibleCode: code, totalLines, hiddenLines: 0, collapsible };
  }
  return {
    visibleCode: lines.slice(0, limit).join("\n"),
    totalLines,
    hiddenLines: totalLines - limit,
    collapsible,
  };
}

/** Code block with language label, highlight.js colours, copy, and line collapse. */
function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copyState, copy] = useCopyFeedback();
  // Long snippets start collapsed so one example cannot dominate the note.
  const [collapsed, setCollapsed] = useState(true);
  const { visibleCode, totalLines, hiddenLines, collapsible } = collapseCodeLines(
    code,
    collapsed,
  );
  // highlight.js escapes the source before wrapping tokens, so its HTML string
  // is safe to inject; unknown languages render as plain React text instead.
  // Only the visible slice is highlighted so collapsed markup never splits a
  // highlight.js token across the cut.
  const highlighted = highlightCode(visibleCode, lang);

  return (
    <div className="code-block border-line my-4 overflow-hidden rounded-xl border">
      <div className="code-block-bar border-line flex items-center justify-between gap-2 border-b px-3.5 py-2">
        <span className="text-xs font-semibold">
          {lang.trim() || "code"}
        </span>
        <div className="flex items-center gap-1.5">
          {collapsible ? (
            <span className="text-xs tabular-nums opacity-80">{totalLines} lines</span>
          ) : null}
          <button
            type="button"
            className="code-copy min-h-8 rounded-md px-2 py-0.5 text-xs font-medium transition"
            onClick={() => copy(code)}
          >
            {copyState === "copied" ? "Copied ✓" : copyState === "failed" ? "Copy failed" : "Copy"}
          </button>
        </div>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[0.8125em] leading-relaxed">
        {highlighted !== null ? (
          <code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} />
        ) : (
          <code>{visibleCode}</code>
        )}
      </pre>
      {collapsible ? (
        <div className="code-block-bar border-line flex items-center justify-center gap-2 border-t px-3 py-1.5">
          <button
            type="button"
            className="code-copy min-h-9 rounded-md px-3 py-1 text-xs font-medium transition"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? "Show more" : "Show less"}
          </button>
          {collapsed ? (
            <span className="text-xs opacity-75">
              {hiddenLines} more {hiddenLines === 1 ? "line" : "lines"}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Custom link renderer: safe protocols only, external links open in a new tab. */
function MarkdownLink({ href, children, title }: ComponentProps<"a">) {
  const safe = sanitizeHref(href);
  if (!safe) {
    // javascript:/data:/relative links degrade to their text instead of a link.
    return <span className="note-link-unsafe">{children}</span>;
  }
  const isAnchor = safe.startsWith("#");
  const external = /^https?:/i.test(safe);
  return (
    <a
      href={safe}
      title={title}
      {...(isAnchor ? {} : { rel: "noreferrer noopener" })}
      {...(external ? { target: "_blank" } : {})}
    >
      {children}
    </a>
  );
}

/** Custom image renderer: remote http/https images only, lazy and no referrer. */
function MarkdownImage({ src, alt, title }: ComponentProps<"img">) {
  const safe = sanitizeHref(typeof src === "string" ? src : undefined);
  if (!safe || safe.startsWith("#") || safe.toLowerCase().startsWith("mailto:")) return null;
  return (
    <img
      src={safe}
      alt={alt ?? ""}
      title={title}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="note-image"
    />
  );
}

/**
 * Wrap GFM tables in a horizontal scroll container for narrow screens and
 * offer an Expand action that opens a wide, scrollable modal table (portal).
 */
function MarkdownTable({ children }: ComponentProps<"table">) {
  const [expanded, setExpanded] = useState(false);
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement | null>(null);

  // While expanded: lock page scroll, focus Close, and close on Escape.
  useEffect(() => {
    if (!expanded) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setExpanded(false);
    }
    document.addEventListener("keydown", onKeyDown);
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [expanded]);

  return (
    <>
      <div className="note-table-wrap" role="region" aria-label="Table, scroll horizontally" tabIndex={0}>
        <table>{children}</table>
      </div>
      <div className="-mt-2 mb-3 flex justify-end">
        <button
          type="button"
          className="btn-quiet min-h-9 !px-2.5 !py-1 text-xs"
          onClick={() => setExpanded(true)}
          aria-label="Expand table"
          title="Open a larger scrollable view of this table"
        >
          <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Expand
        </button>
      </div>
      {expanded
        ? createPortal(
            <div
              className="fixed inset-0 z-[85] flex items-end justify-center sm:items-center sm:p-6"
              role="presentation"
            >
              <div
                className="absolute inset-0 bg-black/50"
                aria-hidden="true"
                onClick={() => setExpanded(false)}
              />
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className="border-line bg-surface shadow-[var(--shadow-pop)] relative z-10 flex max-h-[85dvh] w-full max-w-6xl flex-col overflow-hidden rounded-t-2xl border sm:max-h-[88dvh] sm:rounded-xl sm:border"
              >
                <div className="border-line flex items-center justify-between gap-2 border-b px-4 py-2.5">
                  <h3 id={titleId} className="text-ink text-sm font-semibold">
                    Table
                  </h3>
                  <button
                    ref={closeRef}
                    type="button"
                    className="btn-ghost min-h-9 !px-3 !py-1.5 text-xs"
                    onClick={() => setExpanded(false)}
                    aria-label="Close expanded table"
                    title="Close"
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    Close
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-5">
                  <div className="note-table-wrap !m-0">
                    <table>{children}</table>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/** Replace `<pre><code class="language-x">` with the highlighted CodeBlock. */
function MarkdownPre({ children }: ComponentProps<"pre">) {
  const codeChild = Array.isArray(children)
    ? children.find((child) => isValidElement(child))
    : children;
  if (isValidElement<{ className?: string; children?: ReactNode }>(codeChild)) {
    const className = typeof codeChild.props.className === "string" ? codeChild.props.className : "";
    // Fence info can carry extra metadata ("language-ts title=..."); take the first token.
    const language = /(?:^|\s)language-([^\s]+)/.exec(className)?.[1] ?? "";
    const code = textFromChildren(codeChild.props.children).replace(/\n$/, "");
    return <CodeBlock code={code} lang={language} />;
  }
  return <pre>{children}</pre>;
}

/** Components mapping shared by every markdown segment. */
const MARKDOWN_COMPONENTS: Components = {
  pre: MarkdownPre,
  a: MarkdownLink,
  img: MarkdownImage,
  table: MarkdownTable,
};

type MarkdownProps = ComponentProps<typeof ReactMarkdown>;
const REMARK_PLUGINS: NonNullable<MarkdownProps["remarkPlugins"]> = [remarkGfm, remarkMath];
const REHYPE_PLUGINS: NonNullable<MarkdownProps["rehypePlugins"]> = [
  [rehypeKatex, { throwOnError: false, strict: "ignore" }],
];

/** Render one markdown chunk with GFM, math, safe links, and code blocks. */
function MarkdownContent({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      components={MARKDOWN_COMPONENTS}
      urlTransform={safeUrlTransform}
    >
      {text}
    </ReactMarkdown>
  );
}

/** Render a GitHub-style alert block with its themed title and markdown body. */
function Callout({ kind, text }: { kind: CalloutKind; text: string }) {
  return (
    <aside className={`note-callout note-callout-${kind}`} role="note">
      <p className="note-callout-title">
        <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
        {CALLOUT_LABELS[kind]}
      </p>
      <div className="note-callout-body">
        <MarkdownContent text={text} />
      </div>
    </aside>
  );
}

/** Render a note body (section or example) as readable GFM prose. */
export function NoteProse({ text, className = "" }: { text: string; className?: string }) {
  if (looksLikeCode(text)) {
    return (
      <div className={`note-prose ${className}`.trim()}>
        <CodeBlock code={text.trim()} lang={detectLanguage(text)} />
      </div>
    );
  }
  const segments = splitCallouts(text);
  return (
    <div className={`note-prose ${className}`.trim()}>
      {segments.map((segment, index) =>
        segment.type === "callout" ? (
          <Callout key={index} kind={segment.kind} text={segment.text} />
        ) : (
          <MarkdownContent key={index} text={segment.text} />
        ),
      )}
    </div>
  );
}

/**
 * Present legacy/model claims as prose: trimmed, capitalised, ending in a
 * period. Kept for key takeaways from older notes that came back as clipped
 * fragments or semicolon chains.
 */
export function readable(text: string): string {
  const sentences = text
    .split(/;\s*|\n+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const capped = part.charAt(0).toUpperCase() + part.slice(1);
      return /[.!?]$/.test(capped) ? capped : `${capped}.`;
    });
  return sentences.join(" ");
}
