/* Behavior tests for ToastProvider: plain/error toasts auto-dismiss quickly
 * without a close button and ignore hover pauses; actionable toasts keep their
 * action, pause while hovered, and run the action before dismissing. */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider, useToast } from "./ToastProvider";

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  motion: {
    div: ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) => {
      const rest = { ...props };
      delete rest.initial;
      delete rest.animate;
      delete rest.exit;
      delete rest.transition;
      delete rest.layout;
      return createElement("div", rest, children);
    },
  },
  useReducedMotion: () => true,
}));

/** Harness exposing plain, error, and actionable toast triggers. */
function Harness({ onUndo }: { onUndo: () => void }) {
  const { pushToast } = useToast();
  return (
    <div>
      <button
        type="button"
        onClick={() =>
          pushToast({ message: "Reader preferences reset.", tone: "success" })
        }
      >
        plain
      </button>
      <button
        type="button"
        onClick={() => pushToast({ message: "Could not copy path.", tone: "error" })}
      >
        error
      </button>
      <button
        type="button"
        onClick={() =>
          pushToast({
            message: "Question deleted",
            tone: "success",
            action: { label: "Undo", onClick: onUndo },
          })
        }
      >
        action
      </button>
    </div>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ToastProvider", () => {
  it("auto-dismisses plain toasts in 1s with no close button even while hovered", () => {
    render(
      <ToastProvider>
        <Harness onUndo={vi.fn()} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "plain" }));
    const toast = screen.getByRole("status");
    expect(toast).toHaveTextContent("Reader preferences reset.");
    expect(
      screen.queryByRole("button", { name: "Dismiss notification" }),
    ).not.toBeInTheDocument();

    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("auto-dismisses error toasts after 2s without a close button", () => {
    render(
      <ToastProvider>
        <Harness onUndo={vi.fn()} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "error" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not copy path.");
    expect(
      screen.queryByRole("button", { name: "Dismiss notification" }),
    ).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("auto-dismisses actionable toasts after 2s when not hovered", () => {
    const onUndo = vi.fn();
    render(
      <ToastProvider>
        <Harness onUndo={onUndo} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "action" }));
    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("keeps actionable toasts paused while hovered and runs the action", () => {
    const onUndo = vi.fn();
    render(
      <ToastProvider>
        <Harness onUndo={onUndo} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "action" }));
    const toast = screen.getByRole("status");
    expect(toast).toHaveTextContent("Question deleted");
    expect(
      screen.queryByRole("button", { name: "Dismiss notification" }),
    ).not.toBeInTheDocument();

    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
