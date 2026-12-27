import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

/* Bundle typography, KaTeX CSS, and app styles locally so the SPA works
 * offline with zero CDN requests. Fonts come from @fontsource-variable
 * packages; each subset is fetched by unicode-range only when needed. */
import "@fontsource-variable/inter";
import "@fontsource-variable/inter/wght-italic.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import "@fontsource-variable/newsreader";
import "@fontsource-variable/newsreader/wght-italic.css";
import "katex/dist/katex.min.css";
import "./index.css";

import App from "./App";
import { applyThemeMode, readThemeMode } from "./themeMode";

/* Theme before first paint: saved choice (including Dark Glass) wins, else
 * system preference. The shared helper also sets the `data-glass` switch. */
try {
  applyThemeMode(readThemeMode(), false);
} catch {
  document.documentElement.dataset.theme = "light";
  document.documentElement.dataset.glass = "false";
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("root element missing");
}

createRoot(rootElement).render(
  <StrictMode>
    <BrowserRouter basename="/app">
      <App />
    </BrowserRouter>
  </StrictMode>,
);
