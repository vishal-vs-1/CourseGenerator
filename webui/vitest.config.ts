import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Frontend unit/component tests run in a lightweight jsdom environment with
// explicit imports from vitest (no ambient globals). No network or backend is
// used; tests mock `api` or render pure components.
export default defineConfig({
  plugins: [react()],
  test: {
    // Vitest replaces CSS with an empty file; theme.test.ts reads the real one.
    css: { include: /index\.css/ },
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    clearMocks: true,
    restoreMocks: true,
  },
});
