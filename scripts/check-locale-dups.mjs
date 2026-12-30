#!/usr/bin/env node
// check-locale-dups: fail on duplicate keys inside one JSON object scope.
// JSON.parse silently keeps the LAST duplicate, so the file parses clean and
// every downstream parity gate stays green. Scan the raw text instead.
// String-aware: a `"k":` inside a string value is not a key; only structural
// context (top of brace stack + next non-space char `:`) makes a key.
// rc 0 = clean, rc 1 = duplicates found, rc 2 = error (bad args / IO / JSON).
// Run: node scripts/check-locale-dups.mjs [--self-test] [file...]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Returns [{ key, line }] in document order.
export function findDuplicateKeys(text) {
  const dups = [];
  const stack = []; // per open object: Set of seen keys; null marks an array
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") { stack.push(new Set()); continue; }
    if (c === "[") { stack.push(null); continue; }
    if (c === "}" || c === "]") { stack.pop(); continue; }
    if (c !== '"') continue;
    let j = i + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    let key;
    try { key = JSON.parse(text.slice(i, j + 1)); } catch { i = j; continue; }
    i = j;
    let k = j + 1;
    while (k < text.length && /\s/.test(text[k])) k++;
    if (text[k] !== ":") continue; // a string value, not a key
    const seen = stack[stack.length - 1];
    if (!seen) continue;
    if (seen.has(key)) {
      const line = 1 + (text.slice(0, i).match(/\n/g) || []).length;
      dups.push({ key, line });
    } else {
      seen.add(key);
    }
  }
  return dups;
}

function scanFile(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (e) { console.error(`[check-locale-dups] cannot read ${file}: ${e.message}`); return 2; }
  try { JSON.parse(text); }
  catch (e) { console.error(`[check-locale-dups] invalid JSON ${file}: ${e.message}`); return 2; }
  const dups = findDuplicateKeys(text);
  if (dups.length) {
    for (const d of dups) {
      console.error(`[check-locale-dups] duplicate key "${d.key}" at ${path.relative(root, file)}:${d.line}`);
    }
    return 1;
  }
  return 0;
}

function selfTest() {
  const cases = [
    ["clean", '{"a":1,"b":{"c":2}}', 0, 0],
    ["same-scope dup", '{"a":1,"a":2}', 1, 1],
    ["string value is not a key", '{"a":"{\\"b\\":1}","b":2}', 0, 0],
    ["same key different scope", '{"a":{"x":1},"b":{"x":2}}', 0, 0],
  ];
  let bad = 0;
  for (const [name, text, wantCount, wantRc] of cases) {
    const got = findDuplicateKeys(text);
    const ok = got.length === wantCount && (got.length ? 1 : 0) === wantRc;
    console.log(`${ok ? "ok" : "FAIL"} ${name}: found=${got.length} expected=${wantCount}`);
    if (!ok) bad++;
  }
  return bad ? 1 : 0;
}

const args = process.argv.slice(2);
if (args.includes("--self-test")) {
  process.exit(selfTest());
}
const files = args.length
  ? args
  : ["en", "es", "fr", "ja", "zh-CN"].map((l) => path.join(root, "web", "src", "locales", l, "common.json"));
let rc = 0;
for (const file of files) {
  const r = scanFile(file);
  if (r === 2) rc = 2;
  else if (r === 1 && rc === 0) rc = 1;
}
if (rc === 0) console.log(`[check-locale-dups] ${files.length} file(s) clean`);
process.exit(rc);
