/* Optional tools on the Settings page: missing dependencies stay prominent,
 * while a healthy all-installed list collapses behind a compact status line. */

import { useEffect, useState } from "react";
import { Check, Circle } from "lucide-react";

import { api } from "../api";
import type { SetupItem } from "../types";
import { AnimatedDetails } from "./AnimatedDetails";

/**
 * Render optional-tool status.
 *
 * Args:
 *   embedded: When true, render without its own panel/heading for System section.
 */
export function SetupCard({ embedded = false }: { embedded?: boolean }) {
  const [items, setItems] = useState<SetupItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .setupItems()
      .then((payload) => alive && setItems(payload.items))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  if (failed) {
    const message = <p className="text-muted text-sm">Could not check the optional tools.</p>;
    return embedded ? message : <section className="panel p-6">{message}</section>;
  }
  if (!items) return null;
  const missing = items.filter((item) => !item.installed).length;
  const body = (
    <>
      <ul className="divide-line divide-y">
        {items.map((item) => (
          <li key={item.key} className="flex items-start gap-3 py-2.5 text-sm">
            {item.installed ? (
              <Check className="text-greenink mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <Circle className="text-amberink mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-ink font-medium">
                {item.label}{" "}
                <span
                  className={`font-normal ${item.installed ? "text-muted" : "text-amberink"}`}
                >
                  {item.installed ? "Installed" : "Missing"}
                </span>
              </p>
              <p className="text-muted text-xs">{item.needed_for}</p>
              {item.installed ? null : (
                <code className="text-ink2 mt-1 block text-xs break-words select-all">
                  {item.fix}
                </code>
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );

  if (missing === 0) {
    return (
      <AnimatedDetails
        className={embedded ? "" : "panel p-5 sm:p-6"}
        summaryClassName="text-muted flex w-full cursor-pointer items-center gap-1.5 text-xs font-medium"
        summary={
          <>
            <Check className="text-greenink h-3.5 w-3.5" aria-hidden="true" />
            All installed
          </>
        }
      >
        <div className="mt-2">{body}</div>
      </AnimatedDetails>
    );
  }
  const content = (
    <>
      <p role="status" className="text-amberink text-sm font-medium">
        {missing} optional tool{missing === 1 ? " is" : "s are"} missing.
      </p>
      <p className="text-muted mt-1 text-xs">
        Install only what you need, then restart the app. Run pip commands in the project folder
        with its .venv active.
      </p>
      <div className="mt-2">{body}</div>
    </>
  );
  if (embedded) return content;
  return (
    <section className="panel p-5 sm:p-6" aria-labelledby="setup-title">
      <h2 id="setup-title" className="text-ink text-base font-semibold">
        Optional tools
      </h2>
      {content}
    </section>
  );
}
