import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * DOM tests only. Pure logic is covered by `node --test` (test/logic), which
 * needs no jsdom and runs about 5× faster.
 */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["test/dom/**/*.test.tsx"],
    setupFiles: ["test/dom/setup.ts"],
    css: false,
    restoreMocks: true,
    globals: false,
  },
});
