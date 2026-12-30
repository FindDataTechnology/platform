import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// The thin facet SPA reuses the 壹座 web app's packs surface verbatim — the
// alias points INTO the main app's source tree (web/src), so
// components/packs, the ui kit, i18n resources, and the tailwind tokens stay
// single-sourced. Facet adds only the shell (header, login state).
const WEB_SRC = path.resolve(import.meta.dirname, "../../web/src");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // Both trees ship their own node_modules copies of these (facet/web deps
    // and web deps, installed separately): without dedupe each runtime lands
    // in the bundle twice. Two react-i18next copies silently break the
    // instance registry the shell relies on (useTranslation returns raw
    // keys), and two React copies would break hooks outright. Force one copy
    // — resolved from facet/web's root, which owns this build.
    // react-router(-dom) rides the same rule: the @ alias pulls web/src pages
    // whose 'react-router-dom' imports would otherwise resolve from
    // web/node_modules while StudioView's own import resolves from
    // facet/web/node_modules — two router copies = two Router contexts, and
    // the studio face dies on "useNavigate() may be used only in the context
    // of a <Router>" (2026-11-07 #/studio production incident).
    dedupe: [
      "react",
      "react-dom",
      "react-router",
      "react-router-dom",
      "i18next",
      "react-i18next",
    ],
    alias: {
      "@": WEB_SRC,
      // The shared ui forwarding layer (web/src/components/ui/*) imports the
      // vendored DS atoms/blocks by package specifier — mirror web/vite.config.
      "@ds/atoms": path.resolve(import.meta.dirname, "../../web/src/ds/atoms"),
      "@ds/blocks": path.resolve(import.meta.dirname, "../../web/src/ds/blocks"),
      "@ds/recipes": path.resolve(import.meta.dirname, "../../web/src/components/ui/recipes.ts"),
      // facet/web sits one level deeper than web/: its `file:` dep resolves to
      // facet/packages/core (absent). Point the shared core at the repo root so
      // the build resolves it without changing the install-time lock shape
      // (a ../../ file: dep makes `npm ci` reject the lock).
      "@platform/core": path.resolve(import.meta.dirname, "../../packages/core/src/index.ts"),
      // chat-kit ships source (no prebuilt dist in this checkout); resolve it to
      // src so a local build works without publishing the package first.
      "@finddatatechnology/chat-kit/styles.css": path.resolve(import.meta.dirname, "../../packages/chat-kit/src/styles.css"),
      "@finddatatechnology/chat-kit": path.resolve(import.meta.dirname, "../../packages/chat-kit/src/index.ts"),
      // The `@` alias above pulls web/src pages into THIS build, and the
      // settings sections they import use the paradigm kit. Same pre-publish
      // source resolution as web/vite.config.ts — without it the facet-shell
      // e2e build dies with "Rollup failed to resolve".
      "@finddatatechnology/facet-components/styles.css": path.resolve(import.meta.dirname, "../../packages/facet-components/src/styles.css"),
      // The shared token sheet is imported by web/src/styles/globals.css. The
      // facet shell's shared dependency directory predates the token split and
      // may not contain the workspace package; resolve the source sheet so the
      // runtime build is deterministic and matches chat-kit/facet-components.
      "@finddatatechnology/facet-tokens/tokens.css": path.resolve(import.meta.dirname, "../../packages/facet-tokens/tokens.css"),
      // 指向 src 目录（而非 index.ts），否则 `.../facet-components/adapters/echarts` 子路径会被拼成 `index.ts/adapters/echarts`。
      "@finddatatechnology/facet-components": path.resolve(import.meta.dirname, "../../packages/facet-components/src"),
      // facet-components' source imports @base-ui/react; resolution from that
      // file's tree never reaches this package's node_modules — point the
      // prefix alias there or the build dies "Rollup failed to resolve import"
      // (same 2026-12-22 failure as web/vite.config.ts, fixed the same way).
      "@base-ui/react": path.resolve(import.meta.dirname, "node_modules/@base-ui/react"),
    },
  },
  base: "/",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    // surface budget (scripts/check-surface-budget.mjs) measures the entry graph
    // from the vite manifest instead of summing every chunk.
    manifest: true,
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": "http://localhost:8080",
      "/auth": "http://localhost:8080",
    },
  },
});
