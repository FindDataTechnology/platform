#!/usr/bin/env node
// ── Locale placeholder syntax gate ──────────────────────────────────────────
//
// i18next interpolates `{{var}}`. A key spelled `{var}` renders literally
// ("波次 {wave} · 容量 {capacity}"), which is what the #/fleets wave block did
// in production. Six keys per locale had drifted to single braces; this pins
// that every placeholder is double-braced so the drift cannot silently return.
//
// Run: node --test scripts/test-locale-placeholders.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCALES = ["en", "zh-CN", "es", "fr", "ja"];
// `{name}` not preceded by `{` and not followed by `}`.
const SINGLE_BRACE = /(?<!\{)\{[A-Za-z_][A-Za-z0-9_]*\}(?!\})/;

function walk(node, prefix = "", out = []) {
  if (node && typeof node === "object" && !Array.isArray(node)) {
    for (const [k, v] of Object.entries(node)) walk(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (typeof node === "string") {
    out.push([prefix, node]);
  }
  return out;
}

for (const locale of LOCALES) {
  test(`${locale}: no single-brace placeholders`, () => {
    const file = path.join(REPO, "web", "src", "locales", locale, "common.json");
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const offenders = walk(data)
      .filter(([, v]) => SINGLE_BRACE.test(v))
      .map(([k, v]) => `${k} = ${v}`);
    assert.deepEqual(offenders, [], `single-brace placeholder(s) in ${locale}`);
  });
}
