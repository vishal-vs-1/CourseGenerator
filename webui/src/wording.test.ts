/* The interface uses plain words, not the names of internal steps. */

import { expect, it } from "vitest";

const files = import.meta.glob<string>(["./**/*.tsx", "!./**/*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Source text without comments, so developers can still use internal names. */
function visible(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

it.each(["AI generation", "Source processing", "gateway model configured"])(
  "never shows %j",
  (phrase) => {
    expect(Object.keys(files).length).toBeGreaterThan(20);
    const found = Object.entries(files)
      .filter(([, source]) => visible(source).toLowerCase().includes(phrase.toLowerCase()))
      .map(([path]) => path);
    expect(found).toEqual([]);
  },
);
