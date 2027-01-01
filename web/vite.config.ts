import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// Dev: Vite serves on :5173; API requests are proxied to the Node backend on :3000.
// WebSocket URL is chosen by the client at runtime (see src/hooks/useWebSocket.ts) —
// in dev it connects directly to ws://localhost:3000/, avoiding a proxy that would
// collide with the SPA's own root path.
//
// Prod: `vite build` emits to `dist/`. server.js serves that at `/` (the React SPA
// is the sole frontend). `base: "/"` makes asset URLs `/assets/...`.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // E2E-only test seam (window.__chatStore): set VITE_E2E_SEAM=1 for the
  // Playwright dist build; release/prod builds never set it.
  define: {
    "import.meta.env.VITE_E2E_SEAM": JSON.stringify(process.env.VITE_E2E_SEAM ?? "0"),
  },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      // The monorepo is the source of truth for the shared layer: FACET surfaces
      // and 壹座 both compile `packages/facet-components/src`, never a stale npm copy.
      "@finddatatechnology/facet-components": path.resolve(import.meta.dirname, "../packages/facet-components/src"),
      "@finddatatechnology/facet-tokens": path.resolve(import.meta.dirname, "../packages/facet-tokens"),
      "@platform/lib": path.resolve(import.meta.dirname, "../lib"),
      "@ds/atoms": path.resolve(import.meta.dirname, "src/ds/atoms"),
      "@ds/blocks": path.resolve(import.meta.dirname, "src/ds/blocks"),
      "@ds/recipes": path.resolve(import.meta.dirname, "src/components/ui/recipes.ts"),
      "@": path.resolve(import.meta.dirname, "src"),
      "@abilities": path.resolve(import.meta.dirname, "../abilities"),
    },
  },
  base: "/",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // The surface-budget gate measures first paint from this manifest; without it
    // the gate can only sum every lazy chunk and reports a meaningless total.
    manifest: true,
    // Release/debug builds may opt into hidden maps (uploaded for crash
    // reporting, never referenced by the served HTML); the default serves
    // nothing — maps are not downloadable from the server.
    sourcemap: process.env.VITE_SOURCEMAP === "hidden" ? "hidden" : false,
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": "http://localhost:3000",
      "/external": "http://localhost:3000",
    },
  },
});
