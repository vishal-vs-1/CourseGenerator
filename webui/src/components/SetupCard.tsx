/* Optional tools on the Settings page: what works now, what is missing, and
 * the command that installs it. Only shows information; installs nothing. */

import { useEffect, useState } from "react";
import { Check, Circle } from "lucide-react";

import { api } from "../api";
import type { SetupItem } from "../types";

/** List of optional tools with their install commands. */
export function SetupCard() {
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
    return <p className="text-muted text-sm">Could not check the optional tools.</p>;
  }
  if (!items) return null;
  const missing = items.filter((item) => !item.installed).length;

  return (
    <section className="panel p-6" aria-labelledby="setup-title">
      <h2 id="setup-title" className="text-ink text-base font-semibold">
        Optional tools
      </h2>
      <p className="text-muted mt-1 text-sm">
        {missing === 0
          ? "Everything is installed."
          : "Install only what you need, then restart the app. Run pip commands in the project folder with its .venv active."}
      </p>
      <ul className="divide-line mt-4 divide-y">
        {items.map((item) => (
          <li key={item.key} className="flex items-start gap-3 py-3 text-sm">
            {item.installed ? (
              <Check className="text-greenink mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <Circle className="text-faint mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-ink font-medium">
                {item.label}{" "}
                <span className="text-muted font-normal">
                  {item.installed ? "Installed" : "Not installed"}
                </span>
              </p>
              <p className="text-muted">{item.needed_for}</p>
              {item.installed ? null : (
                <code className="text-ink2 mt-1 block text-xs break-words select-all">
                  {item.fix}
                </code>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
