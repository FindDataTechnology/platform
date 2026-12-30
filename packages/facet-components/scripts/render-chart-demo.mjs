#!/usr/bin/env node
/**
 * Build the chart adapter render page — the visual check the type system cannot do.
 *
 *   node packages/facet-components/scripts/render-chart-demo.mjs --deps <node_modules dir> [--out <dir>] [--entry <tsx>]
 *
 * The package itself ships no dependencies (that is the point of the kernel
 * boundary), so this script borrows a `node_modules` that has react, react-dom and
 * echarts and bundles an entry against it with esbuild (`--entry` picks
 * `test/render/entry.tsx` by default; pass `test/render/surface.tsx` for the spec page). Everything it
 * writes goes to `--out` (default: a fresh directory under the OS temp dir) — no
 * build output is committed.
 *
 * Steps:
 *   1. `node ... --deps /path/to/node_modules`
 *   2. serve the printed directory over http (`python3 -m http.server` is enough;
 *      the page is ESM, so `file://` will not work)
 *   3. screenshot it, ideally once in light and once with `?scheme=dark`
 *
 * A page that renders is the only proof that a theme shape is valid, that
 * `light-dark()/oklch()` tokens reach the engine as real colours, and that the lazy
 * heatmap chunk actually loads.
 */

import { createRequire } from "node:module";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const readFlag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};

const deps = readFlag("deps", null);
const entry = path.resolve(readFlag("entry", path.join(packageDir, "test/render/entry.tsx")));
if (!deps) {
  console.error("usage: node scripts/render-chart-demo.mjs --deps <node_modules dir> [--out <dir>]");
  process.exit(2);
}
const outDir = path.resolve(readFlag("out", mkdtempSync(path.join(tmpdir(), "facet-chart-render-"))));
mkdirSync(outDir, { recursive: true });

const require = createRequire(path.join(path.resolve(deps), "noop.js"));
const esbuild = require("esbuild");

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  outfile: path.join(outDir, "entry.js"),
  format: "esm",
  splitting: false,
  target: "chrome120",
  jsx: "automatic",
  loader: { ".tsx": "tsx", ".ts": "ts" },
  define: { "process.env.NODE_ENV": '"production"' },
  nodePaths: [path.resolve(deps)],
  logLevel: "warning",
});

copyFileSync(path.join(packageDir, "../facet-tokens/tokens.css"), path.join(outDir, "tokens.css"));
writeFileSync(
  path.join(outDir, "index.html"),
  `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>facet-components chart adapter · host render</title>
    <link rel="stylesheet" href="./tokens.css" />
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, "PingFang SC", sans-serif; background: var(--background); color: var(--foreground); }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./entry.js"></script>
  </body>
</html>
`
);

console.log(`built: ${outDir}`);
console.log(`serve:  cd ${outDir} && python3 -m http.server 4399`);
console.log("open:   http://127.0.0.1:4399/index.html  (add ?scheme=dark for the dark token set)");
