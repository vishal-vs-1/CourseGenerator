/* Pure plain-text helpers for ordered note blocks.
 *
 * Responsibilities:
 * - Normalize block type keys defensively for render/search dispatch.
 * - Flatten one block into searchable/word-countable plain text, mirroring
 *   backend `domain/note_blocks.py::block_plain_text`.
 *
 * Boundaries:
 * - No React, DOM, HTML parsing, or network access. Visual HTML markup is
 *   intentionally excluded; only its caption is searchable/countable. */

import {
  normalizeStructuredDiagram,
  structuredDiagramPlainText,
} from "./structuredDiagramModel";
import type { NoteBlock } from "../types";

/**
 * Return a normalized lowercase block type, tolerating missing/odd values.
 *
 * Args:
 *   block: Note block (or partial block) carrying a type value.
 *
 * Returns:
 *   Trimmed lowercase type string, or an empty string when absent.
 */
export function noteBlockType(block: Pick<NoteBlock, "type">): string {
  return String(block.type ?? "")
    .trim()
    .toLowerCase();
}

/**
 * Flatten one note block into readable plain text.
 *
 * Args:
 *   block: Block to flatten.
 *
 * Returns:
 *   Space-joined text from title, text, code, question, answer, caption,
 *   table headers, and table rows. Visual HTML markup is omitted.
 */
export function blockPlainText(block: NoteBlock): string {
  const parts: string[] = [
    block.title ?? "",
    block.text ?? "",
    block.code ?? "",
    block.question ?? "",
    block.answer ?? "",
    block.visual_caption ?? "",
  ];
  const diagram = block.diagram ? normalizeStructuredDiagram(block.diagram) : null;
  if (diagram) {
    parts.push(structuredDiagramPlainText(diagram));
  }
  if (Array.isArray(block.headers) && block.headers.length > 0) {
    parts.push(block.headers.join(" "));
  }
  for (const row of block.rows ?? []) {
    if (Array.isArray(row)) parts.push(row.join(" "));
  }
  return parts
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join(" ");
}
