/**
 * The appearance contract, enforced.
 *
 * The change's hard rule is: hosts theme through CSS variables, never by
 * forking a component. That only holds if (a) every variable a component reads
 * is actually declared, and (b) `styles.css` contains declarations, not
 * component selectors. Both are cheap to check mechanically, so they are.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const styles = readFileSync(join(root, "src/styles.css"), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

const defined = new Set(
  [...styles.matchAll(/(--fc-[a-z0-9-]+)\s*:/g)].map((match) => match[1] as string)
);

const sources = walk(join(root, "src"));
const used = new Set<string>();
for (const file of sources) {
  const text = readFileSync(file, "utf8");
  // v("name") and v("name", fallback)
  for (const match of text.matchAll(/\bv\(\s*"([a-z0-9-]+)"/g)) used.add(`--fc-${match[1]}`);
  // raw var(--fc-name) references (motion, inline templates)
  for (const match of text.matchAll(/var\((--fc-[a-z0-9-]+)/g)) used.add(match[1] as string);
}

test("styles.css declares a substantial variable set", () => {
  assert.ok(defined.size > 120, `expected >120 variables, found ${defined.size}`);
});

test("every variable a component reads is declared in styles.css", () => {
  const missing = [...used].filter((name) => !defined.has(name)).sort();
  assert.deepEqual(missing, [], `undeclared variables: ${missing.join(", ")}`);
});

test("styles.css ships declarations only — no component selectors", () => {
  // The only selectors allowed are the theme scopes; components style inline.
  const selectorLines = styles
    .split("\n")
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter(({ line }) => /[{}]/.test(line) || /^[.:#[a-z@]/.test(line))
    .filter(({ line }) => !line.startsWith("/*") && !line.startsWith("*") && !line.startsWith("--fc-"))
    .map(({ line, number }) => `${number}: ${line}`)
    .filter((entry) => !/^\d+: (:root,|\.fc-theme,|\[data-fc-theme\] \{|\}|@media \(prefers-reduced-motion: reduce\) \{)$/.test(entry));
  assert.deepEqual(selectorLines, [], `unexpected selectors: ${selectorLines.join(" | ")}`);
});

test("the spec's named variables exist", () => {
  // Exactly the names the change's specs enumerate — a drift here means a host
  // following the spec would theme against a variable that does not exist.
  const required = [
    "--fc-primary",
    "--fc-radius",
    // DataTable
    "--fc-table-border",
    "--fc-table-header-bg",
    "--fc-row-hover-bg",
    "--fc-selected-bg",
    // States
    "--fc-empty-title-color",
    "--fc-empty-illustration-color",
    "--fc-skeleton-bg",
    "--fc-skeleton-highlight",
    "--fc-error-color",
    "--fc-error-bg",
    "--fc-error-border",
    "--fc-confirm-bg",
    "--fc-confirm-destructive-bg",
    "--fc-bulk-bar-bg",
    "--fc-bulk-bar-border",
    // FilterBar
    "--fc-filter-gap",
    "--fc-filter-input-bg",
    "--fc-filter-pill-bg",
    "--fc-filter-pill-hover",
    "--fc-filter-advanced-border",
    // FormDialog
    "--fc-form-gap",
    "--fc-field-gap",
    "--fc-input-bg",
    "--fc-input-border",
    "--fc-input-focus-ring",
    "--fc-label-color",
    "--fc-help-color",
    // MasterDetail
    "--fc-md-gap",
    "--fc-md-drawer-width",
    "--fc-md-panel-bg",
    "--fc-md-divider",
    // Dashboard
    "--fc-dashboard-bg",
    "--fc-dashboard-gap",
    "--fc-kpi-card-bg",
    "--fc-kpi-card-border",
    "--fc-kpi-value-color",
    "--fc-kpi-label-color",
    "--fc-kpi-trend-up-color",
    "--fc-kpi-trend-down-color",
    "--fc-kpi-sparkline-color",
    "--fc-widget-bg",
    "--fc-widget-border",
  ];
  const missing = required.filter((name) => !defined.has(name));
  assert.deepEqual(missing, [], `missing spec variables: ${missing.join(", ")}`);
});

test("reduced motion is a variable change, not a separate stylesheet", () => {
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(styles, /--fc-motion-duration:\s*0ms/);
});
