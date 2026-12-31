/* Behavior tests for ShortcutHelp: pure "?" key-detection helpers, dialog
 * rendering/accessibility, focus handoff, Tab containment, and close paths
 * (close button, Escape, backdrop). jsdom only; no network or backend. */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import ShortcutHelp, {
  hasOpenOverlay,
  isShortcutHelpKey,
  isTypingTarget,
  shouldToggleShortcutHelp,
} from "./ShortcutHelp";

interface FakeKeyEvent {
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  target?: EventTarget | null;
}

/** Build a minimal keyboard-event double accepted by the detection helpers. */
function makeKeyEvent(overrides: FakeKeyEvent = {}): KeyboardEvent {
  return {
    key: "?",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: true,
    repeat: false,
    defaultPrevented: false,
    target: null,
    ...overrides,
  } as unknown as KeyboardEvent;
}

describe("isShortcutHelpKey", () => {
  it("matches bare ? and Shift+/ without Ctrl/Cmd/Alt", () => {
    expect(isShortcutHelpKey(makeKeyEvent({ key: "?" }))).toBe(true);
    expect(isShortcutHelpKey(makeKeyEvent({ key: "/", shiftKey: true }))).toBe(true);
  });

  it("ignores other keys, unshifted slash, and modifier chords", () => {
    expect(isShortcutHelpKey(makeKeyEvent({ key: "k" }))).toBe(false);
    expect(isShortcutHelpKey(makeKeyEvent({ key: "/", shiftKey: false }))).toBe(false);
    expect(isShortcutHelpKey(makeKeyEvent({ key: "?", ctrlKey: true }))).toBe(false);
    expect(isShortcutHelpKey(makeKeyEvent({ key: "?", metaKey: true }))).toBe(false);
    expect(isShortcutHelpKey(makeKeyEvent({ key: "?", altKey: true }))).toBe(false);
  });
});

describe("isTypingTarget", () => {
  it("flags form fields and contentEditable nodes, not buttons or plain divs", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const select = document.createElement("select");
    const editable = document.createElement("div");
    // jsdom does not derive isContentEditable from the attribute; mirror browsers.
    Object.defineProperty(editable, "isContentEditable", { value: true, configurable: true });

    for (const element of [input, textarea, select, editable]) {
      expect(isTypingTarget(element)).toBe(true);
    }
    expect(isTypingTarget(document.createElement("button"))).toBe(false);
    expect(isTypingTarget(document.createElement("div"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("shouldToggleShortcutHelp", () => {
  it("opens on bare ? when nothing owns the keyboard", () => {
    expect(shouldToggleShortcutHelp(makeKeyEvent(), false, false)).toBe(true);
  });

  it("toggles closed with ? while help is open even though its dialog is mounted", () => {
    expect(shouldToggleShortcutHelp(makeKeyEvent(), true, true)).toBe(true);
  });

  it("ignores typing targets, other open overlays, repeats, modifiers, and handled events", () => {
    const input = document.createElement("input");
    expect(shouldToggleShortcutHelp(makeKeyEvent({ target: input }), false, false)).toBe(false);
    expect(shouldToggleShortcutHelp(makeKeyEvent(), false, true)).toBe(false);
    expect(shouldToggleShortcutHelp(makeKeyEvent({ repeat: true }), false, false)).toBe(false);
    expect(
      shouldToggleShortcutHelp(makeKeyEvent({ defaultPrevented: true }), false, false),
    ).toBe(false);
    expect(shouldToggleShortcutHelp(makeKeyEvent({ ctrlKey: true }), false, false)).toBe(false);
  });
});

describe("hasOpenOverlay", () => {
  it("detects dialogs, menus, and aria-modal surfaces in the supplied root", () => {
    const root = document.createElement("div");
    expect(hasOpenOverlay(root)).toBe(false);

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    root.appendChild(dialog);
    expect(hasOpenOverlay(root)).toBe(true);
    dialog.remove();
    expect(hasOpenOverlay(root)).toBe(false);

    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    root.appendChild(menu);
    expect(hasOpenOverlay(root)).toBe(true);
    menu.remove();

    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    root.appendChild(modal);
    expect(hasOpenOverlay(root)).toBe(true);
    modal.remove();
  });
});

describe("ShortcutHelp dialog", () => {
  it("renders nothing while closed", () => {
    render(<ShortcutHelp open={false} onClose={() => undefined} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders an accessible dialog titled Keyboard shortcuts with every group", () => {
    render(<ShortcutHelp open onClose={() => undefined} />);

    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Keyboard shortcuts" })).toBeInTheDocument();

    for (const group of ["Global", "Reader", "Flashcards", "Quiz"]) {
      expect(screen.getByRole("region", { name: group })).toBeInTheDocument();
    }

    // Core shortcuts from the spec are listed with plain-language actions.
    expect(screen.getByText("Open global search and commands")).toBeInTheDocument();
    expect(screen.getByText("Open this keyboard shortcut reference")).toBeInTheDocument();
    expect(screen.getByText("Close dialogs, menus, and overlays")).toBeInTheDocument();
    expect(screen.getByText("Toggle focus mode")).toBeInTheDocument();
    expect(screen.getByText("Next topic")).toBeInTheDocument();
    expect(screen.getByText("Previous topic")).toBeInTheDocument();
    expect(screen.getByText("Reveal or flip the flashcard")).toBeInTheDocument();
    expect(screen.getByText(/Rate the revealed card/)).toBeInTheDocument();
    expect(screen.getByText(/Quiz navigator:/)).toBeInTheDocument();
    expect(screen.getByText(/numbered question button/i)).toBeInTheDocument();
    expect(screen.queryByText(/\bdot\b/i)).not.toBeInTheDocument();
  });

  it("calls onClose from the close button, Escape, and the backdrop", () => {
    const onClose = vi.fn();
    render(<ShortcutHelp open onClose={onClose} />);

    const close = screen.getByRole("button", { name: "Close keyboard shortcuts" });
    expect(close).toHaveAttribute("title", "Close");
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);

    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    const backdrop = dialog.previousElementSibling;
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as Element);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("moves focus into the dialog on open, traps Tab, and restores focus on close", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open help";
    document.body.appendChild(trigger);
    trigger.focus();

    try {
      const { rerender } = render(<ShortcutHelp open={false} onClose={() => undefined} />);
      rerender(<ShortcutHelp open onClose={() => undefined} />);

      const closeButton = screen.getByRole("button", { name: "Close keyboard shortcuts" });
      expect(closeButton).toHaveFocus();

      // Only one focusable control exists, so Tab and Shift+Tab wrap to it.
      fireEvent.keyDown(closeButton, { key: "Tab" });
      expect(closeButton).toHaveFocus();
      fireEvent.keyDown(closeButton, { key: "Tab", shiftKey: true });
      expect(closeButton).toHaveFocus();

      rerender(<ShortcutHelp open={false} onClose={() => undefined} />);
      expect(trigger).toHaveFocus();
    } finally {
      trigger.remove();
    }
  });
});
