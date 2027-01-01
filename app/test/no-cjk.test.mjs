// The i18n lint gate (task 5.3): no CJK literals in app source — every
// user-visible string resolves through the i18n bundles. Scans src/ minus
// the i18n directory itself; fails naming file and line.

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../src");
const CJK = /[\u4e00-\u9fff]/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "i18n") continue; // the bundles themselves
      // vendor/ holds third-party sources verbatim (echarts ships its own
      // zh labels) — not our copy, never rewritten.
      if (name === "vendor") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

// Strip // and /* */ comments while leaving string literals alone and keeping
// every newline, so reported line numbers still match the source file. Code
// comments follow the house style and may stay Chinese; only real code counts.
function stripComments(src) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += src[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

test("stripComments drops line and block comments, keeps strings and line numbers", () => {
  const src = 'const a = 1; // 行注释\n/* 块注释\n   还有一行 */\nconst b = "中文";\n';
  const lines = stripComments(src).split("\n");
  assert.equal(lines.length, 5);
  assert.equal(lines[0].includes("行注释"), false);
  assert.equal(lines[1].trim(), "");
  assert.equal(lines[2].trim(), "");
  assert.equal(lines[3].includes("中文"), true, "string literals survive");
});

test("no hardcoded CJK copy outside the i18n bundles", () => {
  const offenders = [];
  for (const file of walk(ROOT)) {
    const raw = readFileSync(file, "utf8").split("\n");
    const code = stripComments(raw.join("\n")).split("\n");
    code.forEach((line, i) => {
      if (CJK.test(line)) offenders.push(`${path.relative(ROOT, file)}:${i + 1}: ${(raw[i] ?? "").trim().slice(0, 80)}`);
    });
  }
  assert.deepEqual(offenders, [], "user-visible copy must ride the i18n bundles");
});
