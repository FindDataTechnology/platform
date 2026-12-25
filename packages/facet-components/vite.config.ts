import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * Library-mode build: one ES entry per subpath export, React external.
 *
 * `styles.css` is a plain declaration file (variables, keyframes) — it is not
 * imported by the TS entries, so it is copied rather than bundled. That keeps
 * `import "@finddatatechnology/facet-components/styles.css"` a pure CSS asset
 * with no runtime import of the component code.
 */
function copyStyles() {
  return {
    name: "fc-copy-styles",
    closeBundle() {
      const root = process.cwd();
      const from = resolve(root, "src/styles.css");
      const to = resolve(root, "dist/styles.css");
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
    },
  };
}

export default defineConfig({
  plugins: [react(), copyStyles()],
  build: {
    target: "es2020",
    minify: "esbuild",
    sourcemap: false,
    lib: {
      formats: ["es"],
      entry: {
        index: "src/index.ts",
        "data-table/index": "src/data-table/index.tsx",
        "master-detail/index": "src/master-detail/index.tsx",
        "form-dialog/index": "src/form-dialog/index.tsx",
        "filter-bar/index": "src/filter-bar/index.tsx",
        "dashboard-grid/index": "src/dashboard-grid/index.tsx",
        "ui-states/index": "src/ui-states/index.tsx",
        "data-hooks/index": "src/data-hooks/index.ts",
        "adapters/tanstack-query": "src/adapters/tanstack-query.ts",
      },
    },
    rollupOptions: {
      external: [/^react($|\/)/, /^react-dom($|\/)/, /^@base-ui\/react($|\/)/],
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
});
