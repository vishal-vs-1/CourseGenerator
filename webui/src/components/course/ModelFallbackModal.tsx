/* Modal dialog shown when a build fails because the selected model vanished
 * from the gateway catalog (or no model was selected). Offers an explicit
 * retry with the saved global default model. Purely presentational: the
 * CoursePage build hook owns the prompt state, Escape handling, and retry.
 * Backdrop fade and dialog scale/opacity animate via AnimatePresence in a
 * body portal; reduced motion settles instantly. */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { createPortal } from "react-dom";

import { DURATION_MICRO, DURATION_PANEL, EASE_OUT_EXPO } from "../motion";
import { Spinner } from "../ui";

/** Pending fallback offer: which model failed and which default to try. */
export interface FallbackPrompt {
  failedModel: string | null;
  defaultModel: string;
  mode: "build" | "regenerate";
}

export interface ModelFallbackModalProps {
  /** Active fallback offer; null hides the modal. */
  prompt: FallbackPrompt | null;
  /** True while a build request is in flight; disables both actions. */
  buildingBusy: boolean;
  /** Dismiss the modal without rebuilding. */
  onCancel: () => void;
  /** Retry the failed build/regenerate with the saved default model. */
  onTryDefault: () => void | Promise<void>;
}

/**
 * Portal dialog asking whether to retry a build with the default model.
 *
 * Args:
 *   prompt: Fallback details, or null when no dialog should render.
 *   buildingBusy: Disables actions and shows a spinner while retrying.
 *   onCancel: Called on backdrop click or the Cancel button.
 *   onTryDefault: Called on "Yes, use default".
 *
 * Returns:
 *   A portal into document.body, or null when `prompt` is null.
 */
export function ModelFallbackModal({
  prompt,
  buildingBusy,
  onCancel,
  onTryDefault,
}: ModelFallbackModalProps) {
  const reduce = useReducedMotion();
  return createPortal(
    <AnimatePresence>
      {prompt ? (
        <div
          key="fallback-modal"
          className="fixed inset-0 z-[60] flex items-center justify-center p-4"
          role="presentation"
        >
          <motion.div
            className="absolute inset-0 bg-black/45"
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={
              reduce
                ? { opacity: 0, transition: { duration: 0 } }
                : { opacity: 0, transition: { duration: DURATION_MICRO } }
            }
            transition={{ duration: reduce ? 0 : DURATION_MICRO }}
            onClick={onCancel}
            aria-hidden="true"
          />
          <motion.div
            className="panel relative w-full max-w-md p-5 shadow-xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="fallback-model-title"
            onClick={(event) => event.stopPropagation()}
            initial={reduce ? false : { opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={
              reduce
                ? { opacity: 0, transition: { duration: 0 } }
                : {
                    opacity: 0,
                    scale: 0.96,
                    transition: { duration: DURATION_MICRO, ease: EASE_OUT_EXPO },
                  }
            }
            transition={
              reduce ? { duration: 0 } : { duration: DURATION_PANEL, ease: EASE_OUT_EXPO }
            }
          >
            <p className="eyebrow">Model not found</p>
            <h3 id="fallback-model-title" className="text-ink mt-1 text-base font-semibold">
              Cannot find model
            </h3>
            <p className="text-muted mt-2 text-xs leading-relaxed">
              {prompt.failedModel ? (
                <>
                  Model <span className="text-ink font-medium">{prompt.failedModel}</span> is not
                  available on the gateway.{" "}
                </>
              ) : (
                "No model is selected. "
              )}
              Want to try rebuilding with the default global model{" "}
              <span className="text-ink font-medium">{prompt.defaultModel}</span>?
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                className="btn-ghost !py-2"
                disabled={buildingBusy}
                onClick={onCancel}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !py-2"
                disabled={buildingBusy}
                onClick={() => void onTryDefault()}
              >
                {buildingBusy ? <Spinner className="h-4 w-4" /> : null}
                Yes, use default
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
