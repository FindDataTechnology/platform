#!/usr/bin/env node
/**
 * Token usage gate.
 *
 *   node scripts/check-token-usage.mjs [--json] [--strict]
 *
 * The component layer names its styles as tokens (`v("kpi-card-bg")` in TS,
 * `var(--fc-widget-border)` in CSS). Until this gate existed nothing compared
 * those names with `packages/facet-tokens/tokens.css`: 218 names were referenced
 * and 28 declared, so 191 paddings, borders, radii and shadows silently fell
 * back to the browser default and every surface rendered flat and borderless —
 * and no test noticed.
 *
 * The rule is one-way and absolute: a `--fc-*` name referenced by
 * `packages/facet-components/src` must be declared in the token package. Declared
 * but unreferenced names are reported as UNUSED warnings (a curated token may
 * legitimately be waiting for its component) and only fail under `--strict`.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const strict = args.includes("--strict");

const TOKENS_CSS = "packages/facet-tokens/tokens.css";
const SRC_DIR = "packages/facet-components/src";
const SCAN_EXT = /\.(tsx?|mjs|css)$/;

/** Every `--fc-*` name the token package declares. */
const declaredTokens = (css) =>
  new Set([...css.matchAll(/--fc-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));

/** Every `--fc-*` name a source file references, in either dialect. */
const referencedTokens = (text) => {
  const names = [];
  for (const m of text.matchAll(/\bv\(\s*["'`]([a-z0-9-]+)["'`]/g)) names.push(m[1]);
  for (const m of text.matchAll(/var\(\s*--fc-([a-z0-9-]+)/g)) names.push(m[1]);
  return names;
};

const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (SCAN_EXT.test(full)) out.push(full);
  }
  return out;
};

const tokensCss = readFileSync(path.join(repoRoot, TOKENS_CSS), "utf8");
const declared = declaredTokens(tokensCss);

const used = new Map(); // name → [{ file, line }]
for (const file of walk(path.join(repoRoot, SRC_DIR))) {
  const text = readFileSync(file, "utf8");
  const rel = path.relative(repoRoot, file);
  text.split("\n").forEach((line, i) => {
    for (const name of referencedTokens(line)) {
      if (!used.has(name)) used.set(name, []);
      used.get(name).push({ file: rel, line: i + 1 });
    }
  });
}

const missing = [...used.entries()]
  .filter(([name]) => !declared.has(name))
  .sort((a, b) => a[0].localeCompare(b[0]))
  .map(([name, sites]) => ({ name, sites: sites.slice(0, 3), count: sites.length }));

const unused = [...declared].filter((name) => !used.has(name)).sort();

const result = {
  tokens: { declared: declared.size, referenced: used.size, missing: missing.length, unused: unused.length },
  missing,
  unused,
};

if (asJson) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  console.log(
    `token-usage: 声明 ${declared.size} / 引用 ${used.size} / 缺失 ${missing.length} / 未引用 ${unused.length}`
  );
  for (const item of missing) {
    const where = item.sites.map((s) => `${s.file}:${s.line}`).join(", ");
    console.log(`MISSING_TOKEN  --fc-${item.name}  (${item.count} 处; ${where})`);
  }
  if (unused.length) {
    console.log(`UNUSED_TOKEN   ${unused.slice(0, 12).map((n) => `--fc-${n}`).join(", ")}${unused.length > 12 ? ` … (+${unused.length - 12})` : ""}`);
  }
}

if (missing.length) {
  console.error(`token-usage 红：${missing.length} 个 --fc-* 名在 ${TOKENS_CSS} 里没有声明`);
  process.exit(1);
}
if (strict && unused.length) {
  console.error(`token-usage 红（--strict）：${unused.length} 个已声明 token 无任何组件引用`);
  process.exit(1);
}
console.log("token-usage 绿：组件层引用的每个 --fc-* 都已声明，暗色/对比度由设计令牌闸门兜底");
