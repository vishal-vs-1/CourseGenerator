/* Right-hand "Ask this course" grounded chat drawer (P4-03).
 *
 * Sends questions through `api.askCourse`, keeps the server thread id across
 * follow-ups so the backend can continue the conversation, and renders
 * verified citations as clickable chips with timestamp/page labels. Plain
 * text rendering preserves line breaks without injecting raw HTML. The
 * slide-over panel and backdrop animate through AnimatePresence in a portal. */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, MessageCircle, Plus, Quote, Send, Settings, X } from "lucide-react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import type { AskCitation, AskResponse } from "../../types";
import { DURATION_MICRO, DURATION_PANEL, EASE_OUT_EXPO } from "../motion";
import { ErrorBanner, Spinner } from "../ui";

type ToastTone = "success" | "info" | "error";

/** Props for {@link AskDrawer}. */
export interface AskDrawerProps {
  /** Course whose sources ground the answers. */
  courseId: string;
  /** Optional current topic scope for retrieval. */
  topicId?: string | null;
  /** Whether the drawer is visible. State is preserved while closed. */
  open: boolean;
  /** Close the drawer (backdrop click, X button, or Escape). */
  onClose: () => void;
  /** Optional one-shot question prefill applied when the drawer opens. */
  initialQuestion?: string;
  /** Optional selected quote; prefilled as an "Explain this passage" ask. */
  initialQuote?: string;
  /** Called when a citation chip is clicked; when omitted chips are static. */
  onOpenCitation?: (citation: AskCitation) => void;
  /** Optional transient feedback callback. */
  onToast?: (message: string, tone?: ToastTone) => void;
}

interface AskMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: AskCitation[];
  /** Only meaningful for assistant messages; false flags general knowledge. */
  grounded?: boolean;
}

/** Convert an unknown failure into display text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Recognize backend configuration/key/model errors actionable in Settings. */
function isActionableConfigError(message: string): boolean {
  return /(gateway|api[\s_-]?key|key\/model|no key|model|settings)/i.test(message);
}

/** Flatten the echoed turn from `/ask` into local chat messages. */
function messagesFromResponse(response: AskResponse): AskMessage[] {
  const echoed = response.messages ?? [];
  const mapped: AskMessage[] = [];
  for (const message of echoed) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    mapped.push({
      id: message.id,
      role: message.role,
      content: message.content,
      citations: message.role === "assistant" ? (message.citations ?? []) : [],
      grounded: message.role === "assistant" ? response.grounded : undefined,
    });
  }
  if (mapped.length > 0) return mapped;
  // Defensive fallback if a future server response omits the echoed messages.
  return [
    {
      id: `assistant-${response.thread_id}`,
      role: "assistant",
      content: response.answer,
      citations: response.citations ?? [],
      grounded: response.grounded,
    },
  ];
}

/** Format the human part of a citation: timestamp or page, never raw ids. */
function citationLocation(citation: AskCitation): string {
  if (citation.ts) return citation.ts;
  if (citation.page !== null && citation.page !== undefined) return `p. ${citation.page}`;
  return "";
}

/** Clickable (or static) citation chip with a one-line excerpt preview. */
function CitationChip({
  citation,
  onOpenCitation,
}: {
  citation: AskCitation;
  onOpenCitation?: (citation: AskCitation) => void;
}) {
  const location = citationLocation(citation);
  const label = location ? `${citation.title} · ${location}` : citation.title;
  const excerpt = citation.excerpt?.trim() ?? "";
  const inner = (
    <>
      <span className="text-accentink flex items-center gap-1 text-xs font-medium">
        <Quote className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span className="max-w-[14rem] truncate" title={label}>
          {label}
        </span>
      </span>
      {excerpt ? (
        <span
          className="text-muted mt-0.5 block max-w-[16rem] truncate text-xs leading-snug"
          title={excerpt}
        >
          {excerpt}
        </span>
      ) : null}
    </>
  );
  const base =
    "border-line bg-surface hover:bg-hover block max-w-full rounded-lg border px-2.5 py-1.5 text-left transition";
  return (
    <li>
      {onOpenCitation ? (
        <button
          type="button"
          className={base}
          onClick={() => onOpenCitation(citation)}
          title={`Open citation: ${label}`}
        >
          {inner}
        </button>
      ) : (
        <span className={base} title={excerpt || label}>
          {inner}
        </span>
      )}
    </li>
  );
}

/** Inline actionable error with a Settings route. */
function ConfigErrorCard({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="tint-amber space-y-2 rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <p className="min-w-0 flex-1 break-words">{message}</p>
      </div>
      <Link to="/settings" className="btn-ghost !px-2.5 !py-1.5 text-xs">
        <Settings className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
        Open Settings
      </Link>
    </div>
  );
}

/**
 * Collapsible grounded chat drawer for one course.
 *
 * Args:
 *   courseId: Owning course id (changing it clears the local conversation).
 *   topicId: Optional topic scope sent with each question.
 *   open: Controls visibility; closing preserves conversation state.
 *   onClose: Invoked by backdrop click, close button, or Escape.
 *   initialQuestion: Prefill text used only when transitioning to open.
 *   initialQuote: Selected text prefilled as an explanation request on open.
 *   onOpenCitation: Optional citation click handler.
 *   onToast: Optional toast callback for transient events.
 *
 * Returns:
 *   A portal-rendered drawer when `open` is true, otherwise null.
 */
export function AskDrawer({
  courseId,
  topicId,
  open,
  onClose,
  initialQuestion,
  initialQuote,
  onOpenCitation,
  onToast,
}: AskDrawerProps) {
  const [messages, setMessages] = useState<AskMessage[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reduce = useReducedMotion();
  const isMobileSheet = useMediaQuery("(max-width: 639px)");

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  /** Monotonic token so stale course/reset responses are ignored. */
  const requestSeq = useRef(0);
  const wasOpenRef = useRef(false);

  // Switching courses starts a fresh local conversation.
  useEffect(() => {
    requestSeq.current += 1;
    setMessages([]);
    setThreadId(null);
    setQuestion("");
    setError(null);
    setAsking(false);
  }, [courseId]);

  // Prefill only on the closed -> open transition, and never overwrite a
  // draft the learner already typed.
  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open || wasOpen) return;
    const preset = initialQuestion?.trim();
    const quote = initialQuote?.trim();
    if (!preset && !quote) return;
    setQuestion((prev) => {
      if (prev.trim()) return prev;
      if (preset) return preset;
      return `Explain this passage: "${quote}"`;
    });
  }, [open, initialQuestion, initialQuote]);

  // Escape closes the drawer.
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  // Focus the composer shortly after opening; the delay lets the portal mount.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Keep the newest turn in view while the conversation grows.
  useEffect(() => {
    if (!open) return;
    const node = bottomRef.current;
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "end" });
    }
  }, [open, messages, asking]);

  async function submitQuestion() {
    const trimmed = question.trim();
    if (!trimmed || asking) return;
    setAsking(true);
    setError(null);
    const seq = ++requestSeq.current;
    try {
      const response = await api.askCourse(courseId, {
        question: trimmed,
        topic_id: topicId ?? undefined,
        thread_id: threadId ?? undefined,
      });
      if (seq !== requestSeq.current) return;
      setThreadId(response.thread_id);
      setMessages((prev) => [...prev, ...messagesFromResponse(response)]);
      setQuestion("");
    } catch (err: unknown) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(err));
    } finally {
      if (seq === requestSeq.current) setAsking(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitQuestion();
  }

  function handleComposerKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submitQuestion();
    }
  }

  function startNewChat() {
    requestSeq.current += 1;
    setMessages([]);
    setThreadId(null);
    setQuestion("");
    setError(null);
    setAsking(false);
    inputRef.current?.focus();
    onToast?.("Started a new chat", "info");
  }

  const canReset = messages.length > 0 || threadId !== null;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <div
          className={`fixed inset-0 z-[70] flex ${isMobileSheet ? "items-end justify-center" : "justify-end"}`}
          role="presentation"
        >
          <motion.div
            className="absolute inset-0 bg-black/40"
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={
              reduce
                ? { opacity: 0, transition: { duration: 0 } }
                : { opacity: 0, transition: { duration: DURATION_MICRO } }
            }
            transition={{ duration: reduce ? 0 : DURATION_MICRO }}
            onClick={onClose}
            aria-hidden="true"
          />
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-labelledby="ask-drawer-title"
            className={`border-line bg-surface shadow-pop relative flex w-full flex-col ${
              isMobileSheet
                ? "max-h-[85dvh] rounded-t-2xl border-t"
                : "h-full max-w-md border-l"
            }`}
            onClick={(event) => event.stopPropagation()}
            initial={reduce ? false : isMobileSheet ? { y: "100%" } : { x: "100%" }}
            animate={{ x: 0, y: 0 }}
            exit={
              reduce
                ? { opacity: 0, transition: { duration: 0 } }
                : isMobileSheet
                  ? {
                      y: "100%",
                      transition: { duration: DURATION_PANEL, ease: EASE_OUT_EXPO },
                    }
                  : {
                      x: "100%",
                      transition: { duration: DURATION_PANEL, ease: EASE_OUT_EXPO },
                    }
            }
            transition={
              reduce
                ? { duration: 0 }
                : { type: "spring", stiffness: 320, damping: 34, mass: 0.9 }
            }
          >
        <header className="border-line flex items-start gap-2 border-b px-4 py-3.5 sm:px-5">
          <div className="min-w-0 flex-1">
            <h2
              id="ask-drawer-title"
              className="text-ink mt-0.5 flex items-center gap-1.5 text-base font-semibold"
            >
              <MessageCircle
                className="text-accentink h-4 w-4 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              Ask this course
            </h2>
            <p className="text-muted mt-0.5 text-xs leading-relaxed">
              Answers are grounded in this course's sources
              {topicId ? " for the selected topic" : ""}.
            </p>
          </div>
          <button
            type="button"
            className="btn-quiet shrink-0 !px-2 !py-1.5 text-xs"
            onClick={startNewChat}
            disabled={asking || !canReset}
            title="Start a new chat thread"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            New chat
          </button>
          <button
            type="button"
            className="btn-quiet shrink-0 !px-2 !py-1.5"
            onClick={onClose}
            aria-label="Close Ask this course"
            title="Close"
          >
            <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 sm:px-5">
          {messages.length === 0 && !asking ? (
            <div className="border-line bg-surface2 rounded-xl border border-dashed px-4 py-6 text-center">
              <MessageCircle
                className="text-faint mx-auto h-6 w-6"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="text-ink mt-2 text-sm font-medium">Ask a question about this course</p>
              <p className="text-muted mx-auto mt-1 max-w-xs text-xs leading-relaxed">
                Answers cite the exact source moments or pages they come from. Try “What is the
                main idea of this topic?”
              </p>
            </div>
          ) : null}

          <ol className="space-y-3" aria-label="Conversation">
            {messages.map((message) => (
              <li
                key={message.id}
                className={message.role === "user" ? "flex justify-end" : "flex justify-start"}
              >
                <div className="max-w-[92%] space-y-2">
                  <div
                    className={
                      message.role === "user"
                        ? "bg-accentsoft border-accentline text-ink rounded-2xl rounded-br-md border px-3.5 py-2.5"
                        : "border-line bg-surface2 text-ink rounded-2xl rounded-bl-md border px-3.5 py-2.5"
                    }
                  >
                    <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                      {message.content}
                    </p>
                  </div>
                  {message.role === "assistant" && message.grounded === false ? (
                    <p
                      role="note"
                      className="tint-amber flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs leading-relaxed"
                    >
                      <AlertTriangle
                        className="mt-0.5 h-3.5 w-3.5 shrink-0"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      Not grounded in this course's sources — treat this answer as general model
                      knowledge.
                    </p>
                  ) : null}
                  {message.role === "assistant" && message.citations.length > 0 ? (
                    <ul className="flex flex-wrap gap-1.5" aria-label="Citations">
                      {message.citations.map((citation, index) => (
                        <CitationChip
                          key={`${message.id}-${citation.segment_id}-${index}`}
                          citation={citation}
                          onOpenCitation={onOpenCitation}
                        />
                      ))}
                    </ul>
                  ) : null}
                </div>
              </li>
            ))}
            {asking ? (
              <li className="flex justify-start">
                <div
                  className="border-line bg-surface2 text-muted inline-flex items-center gap-2 rounded-2xl rounded-bl-md border px-3.5 py-2.5 text-sm"
                  role="status"
                >
                  <Spinner className="h-3.5 w-3.5" />
                  Thinking…
                </div>
              </li>
            ) : null}
          </ol>
          <div ref={bottomRef} />
        </div>

        <div className="border-line bg-surface space-y-2 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:pb-3">
          {error ? (
            isActionableConfigError(error) ? (
              <ConfigErrorCard message={error} />
            ) : (
              <ErrorBanner message={error} />
            )
          ) : null}
          <form onSubmit={handleSubmit} className="flex items-end gap-2">
            <label htmlFor="ask-drawer-input" className="sr-only">
              Question about this course
            </label>
            <textarea
              id="ask-drawer-input"
              ref={inputRef}
              className="input max-h-36 min-h-[2.75rem] flex-1 resize-y text-sm"
              rows={1}
              placeholder="Ask about this course…"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={handleComposerKeyDown}
              disabled={asking}
            />
            <button
              type="submit"
              className="btn-primary shrink-0 !px-3 !py-2.5 text-xs"
              disabled={asking || !question.trim()}
              aria-label="Ask question"
            >
              {asking ? (
                <Spinner className="h-4 w-4" />
              ) : (
                <Send className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              )}
              <span className="hidden sm:inline">Ask</span>
            </button>
          </form>
          <p className="text-faint text-xs">Enter to ask · Shift+Enter for a new line</p>
        </div>
          </motion.aside>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

export default AskDrawer;
