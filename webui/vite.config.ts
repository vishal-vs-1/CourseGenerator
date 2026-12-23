import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));

// The built SPA is served by FastAPI from web/static/spa/, so asset URLs are
// rooted there; in dev, /api and /static proxy to the Python app on 8081.
export default defineConfig({
  base: "/static/spa/",
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8081",
      "/static": "http://127.0.0.1:8081",
      "/healthz": "http://127.0.0.1:8081",
    },
  },
  build: {
    outDir: resolve(here, "../src/course_generator/web/static/spa"),
    emptyOutDir: true,
  },
});
