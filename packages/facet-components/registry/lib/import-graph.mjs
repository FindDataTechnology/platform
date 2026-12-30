#!/usr/bin/env node
/**
 * Static import graph — which files a surface actually downloads before it paints.
 *
 * The heavy-dependency rule only makes sense on the *sync* graph: a canvas that is
 * already behind `lazy(() => import(...))` costs nothing until the user opens it,
 * even though its own module imports @xyflow/react at the top. Judging those files
 * as if they were in the entry chunk is how a ratchet turns into noise that people
 * learn to ignore.
 *
 * So: walk static (`import x from`) and side-effect edges from the entry, stop at
 * dynamic `import()` edges, and return the set of files reached. Type-only imports
 * and dynamic edges are not followed — they carry no runtime weight here.
 *
 * Resolution is deliberately local and explicit: relative paths, or a prefix from
 * the alias table the caller passes (mirroring that app's vite config). Anything
 * else is a package and ends the walk.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SOURCE_EXT = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs"];

/** Map a bare/relative specifier to an absolute file on disk, or null. */
export function resolveSpecifier(fromAbs, specifier, aliases = {}) {
  let base = null;
  if (typeof specifier !== "string" || !specifier) return null;
  if (specifier.startsWith(".")) {
    base = resolve(dirname(fromAbs), specifier);
  } else {
    // Longest prefix wins: "@ds/atoms" must not be read as "@" + "ds/atoms".
    const prefixes = Object.keys(aliases).sort((a, b) => b.length - a.length);
    for (const prefix of prefixes) {
      if (specifier === prefix || specifier.startsWith(`${prefix}/`)) {
        const rest = specifier.slice(prefix.length).replace(/^\//, "");
        base = rest ? resolve(aliases[prefix], rest) : resolve(aliases[prefix]);
        break;
      }
    }
  }
  if (!base) return null;
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const ext of SOURCE_EXT) {
    if (existsSync(base + ext)) return base + ext;
  }
  for (const ext of SOURCE_EXT) {
    const index = join(base, `index${ext}`);
    if (existsSync(index)) return index;
  }
  return null;
}

/**
 * Files reachable from `entries` without crossing a dynamic import.
 *
 * @param {object} input
 * @param {string} input.root      app root (absolute); `imports[].file` is relative to it
 * @param {Array}  input.imports   output of `scanImports`
 * @param {string[]} input.entries entry files relative to root, e.g. ["src/main.tsx"]
 * @param {Record<string,string>} [input.aliases] prefix → absolute directory
 * @returns {Set<string>} absolute file paths in the surface's sync graph
 */
export function syncGraphFiles({ root, imports, entries = [], aliases = {} }) {
  const byFile = new Map();
  for (const item of imports) {
    const abs = resolve(root, item.file);
    const bucket = byFile.get(abs);
    if (bucket) bucket.push(item);
    else byFile.set(abs, [item]);
  }
  const reached = new Set();
  const queue = [];
  for (const entry of entries) {
    const abs = resolve(root, entry);
    if (existsSync(abs) && !reached.has(abs)) {
      reached.add(abs);
      queue.push(abs);
    }
  }
  while (queue.length > 0) {
    const file = queue.shift();
    for (const item of byFile.get(file) ?? []) {
      if (item.dynamic || item.typeOnly) continue;
      const target = resolveSpecifier(file, item.specifier, aliases);
      if (!target || reached.has(target)) continue;
      reached.add(target);
      queue.push(target);
    }
  }
  return reached;
}

/** Absolute path of an import site, for membership tests against the graph. */
export function importSite({ root, item }) {
  return resolve(root, item.file);
}

const SOURCE_FILE = /\.(tsx|ts|jsx|js|mjs|cjs)$/;
const LOCAL_IMPORT_RE =
  /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']/g;
const DYNAMIC_IMPORT_RE = /import\s*\(\s*["']([^"']+)["']\s*\)/g;

/**
 * Parse every module edge in one source file, relative or bare.
 *
 * `registry/lib/gate.mjs` intentionally only reports package specifiers (that is
 * what the registry cares about), so it drops "./App" — which is exactly the edge a
 * reachability walk needs. This is the complementary reader: all specifiers, with
 * a dynamic flag, no package filtering.
 */
export function parseModuleEdges(source) {
  const edges = [];
  for (const match of source.matchAll(LOCAL_IMPORT_RE)) {
    if (match[1]) edges.push({ specifier: match[1], dynamic: false });
  }
  for (const match of source.matchAll(DYNAMIC_IMPORT_RE)) {
    if (match[1]) edges.push({ specifier: match[1], dynamic: true });
  }
  return edges;
}

/** Every module edge under `dirs`, each tagged with its file (relative to root). */
export function scanModuleEdges(root, dirs = ["src"], options = {}) {
  const skip = new Set(["node_modules", "dist", ".git", ...(options.skip ?? [])]);
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skip.has(entry)) continue;
      const path = join(dir, entry);
      let stat;
      try {
        stat = statSync(path);
      } catch {
        continue;
      }
      if (stat.isDirectory()) walk(path);
      else if (SOURCE_FILE.test(entry) && !entry.endsWith(".d.ts")) {
        const rel = path.slice(root.length + 1);
        for (const edge of parseModuleEdges(readFileSync(path, "utf8"))) {
          out.push({ file: rel, ...edge });
        }
      }
    }
  };
  for (const dir of dirs) walk(join(root, dir));
  return out;
}
