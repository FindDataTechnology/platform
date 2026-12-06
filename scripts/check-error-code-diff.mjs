#!/usr/bin/env node
// Diff-based gate: a *newly added* server-side error code that reaches the
// redaction path (publicError / publicErrorFor / publicCode) must be in
// lib/error-redaction.js SAFE_CODES or scripts/error-code-allowlist.json, or
// publicCode flattens it to internal_error and the client branch keying on it
// dies (the `script-confirm-required` bug).
//
// Domain (SAFE_CODES only governs the redaction path, not every error exit):
//   IN_DOMAIN  a code on an Error object or inside a redaction call — one that
//              flows through publicErrorFor via a catch. Detected by source
//              offset landing in: a publicError/publicErrorFor/publicCode call,
//              an `Object.assign(new Error(...), {code})`, a `throw ...` span,
//              or a `code = "x"` assignment. The literal is often built far
//              from the call site (e.g. pack-store.js throws; the route catches
//              and calls publicErrorFor), so call-site alone is not enough.
//   OUT_DOMAIN everything else: `res.json({ code })` / `res.status().json({code})`
//              direct returns and plain `{ ok:false, code }` result objects,
//              which never touch redaction. Reported only with
//              --report-out-of-domain; never fails.
//
// Modes:
//   (default)   check codes added by `git diff HEAD` (uncommitted changes)
//   --staged    check `git diff --cached`
//   --base REF  check `git diff REF...HEAD` (three-dot; use in CI PR job)
//   --range A..B  check `git diff A..B`
//   --full      report every current server code by domain, exit 0 (baseline)
//   --report-out-of-domain  also print OUT_DOMAIN added codes (never fails)
//   --self-test  parse fixture diffs, assert three-state + domain behaviour
//
// Exit: 0 = clean / report mode, 1 = new in-domain unregistered code(s), 2 = config error.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = process.cwd();
const REDACTION_FILE = path.join(ROOT, "lib/error-redaction.js");
const ALLOWLIST_FILE = path.join(ROOT, "scripts/error-code-allowlist.json");
// Server-side code: root-level core modules + server/ + lib/. Client (web/),
// tests, tooling and packaged apps are excluded on purpose.
const SOURCE_DIRS = ["server/", "lib/"];
const SAFE_RE = /const SAFE_CODES\s*=\s*new Set\(\[([\s\S]*?)\]\);/;
// `code: "x"` / `code: 'x'` / `code: `x`` object keys.
const CODE_KEY_RE = /\bcode\s*:\s*(?:"([^"]+)"|'([^']+)'|`([^`$]+)`)/;
// `err.code = "x"` / `code = "x"` (assignment, not `===`/`!=`).
const CODE_ASSIGN_RE = /\bcode\s*=(?!=)\s*(?:"([^"]+)"|'([^']+)'|`([^`$]+)`)/;
// `publicCode(err, "x")` explicit second argument.
const PUBLIC_CODE_RE = /\bpublicCode\([^,)]*,\s*(?:"([^"]+)"|'([^']+)'|`([^`$]+)`)/;
const CALL_START_RE = /\b(?:publicErrorFor|publicError|publicCode)\s*\(/g;
const OBJECT_ASSIGN_ERROR_RE = /\bObject\.assign\(\s*new\s+Error\b/g;
const THROW_RE = /\bthrow\b/g;

function readSafeCodes() {
  const src = fs.readFileSync(REDACTION_FILE, "utf8");
  const m = src.match(SAFE_RE);
  if (!m) throw new Error(`${path.relative(ROOT, REDACTION_FILE)}: SAFE_CODES block not found`);
  return new Set([...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]));
}

function readAllowlist(file = ALLOWLIST_FILE) {
  if (!fs.existsSync(file)) return new Map();
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(raw)) throw new Error("allowlist must be a JSON array of {code, reason}");
  const map = new Map();
  for (const [i, entry] of raw.entries()) {
    const code = entry?.code;
    const reason = entry?.reason;
    if (typeof code !== "string" || !code) throw new Error(`allowlist[${i}] missing string "code"`);
    if (typeof reason !== "string" || !reason.trim()) throw new Error(`allowlist[${i}] (${code}) missing non-empty "reason"`);
    map.set(code, reason);
  }
  return map;
}

// Root-level core modules (pack-store.js, skill-package-upload.js, …) live
// beside server/ and lib/; everything under other dirs is out of scope.
function isProdSource(file) {
  if (!file || file.startsWith("../")) return false;
  return !file.includes("/") || SOURCE_DIRS.some((d) => file.startsWith(d));
}

// Walk a JS file once, collecting IN_DOMAIN spans: redaction-call args,
// `Object.assign(new Error(...), …)` calls, and `throw …;` statements. A code
// literal whose offset lands in any span reaches publicErrorFor.
function domainSpans(text) {
  const spans = [];
  const addCallSpan = (startReg) => {
    const re = new RegExp(startReg.source, "g");
    let m = re.exec(text);
    while (m) {
      const open = text.indexOf("(", m.index);
      const end = matchParen(text, open);
      if (end > open) spans.push([open, end]);
      re.lastIndex = (end > open ? end : m.index) + 1;
      m = re.exec(text);
    }
  };
  addCallSpan(CALL_START_RE);
  addCallSpan(OBJECT_ASSIGN_ERROR_RE);
  const re = new RegExp(THROW_RE.source, "g");
  let m = re.exec(text);
  while (m) {
    // Skip `throw` mentioned inside a line comment.
    const lineStart = text.lastIndexOf("\n", m.index) + 1;
    if (!text.slice(lineStart, m.index).includes("//")) {
      const end = statementEnd(text, m.index + m[0].length);
      spans.push([m.index, end]);
    }
    re.lastIndex = m.index + m[0].length;
    m = re.exec(text);
  }
  return spans;
}

// Position of the `)` matching the `(` at `open`, skipping strings/comments.
function matchParen(text, open) {
  let depth = 0;
  let quote = null;
  let esc = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
    } else if (ch === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      i = e < 0 ? text.length : e + 1;
    } else if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// End of a `throw …;` statement: first `;` at bracket depth 0, else newline, capped.
function statementEnd(text, from) {
  let depth = 0;
  let quote = null;
  let esc = false;
  const cap = Math.min(text.length, from + 4000);
  for (let i = from; i < cap; i++) {
    const ch = text[i];
    if (quote) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
    } else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === ";" && depth <= 0) return i;
    else if (ch === "\n" && depth <= 0 && /[)}\]]/.test(text[i - 1] || "")) return i;
  }
  return cap;
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

// Extract code literals from added lines of a unified diff.
// Returns { code, file, line, col, assign }. Pure (self-test drives it).
export function parseAddedCodes(diffText) {
  const out = [];
  let file = null;
  let lineNo = 0;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line.slice(4).replace(/^b\//, "").trim();
      lineNo = 0;
      continue;
    }
    if (line.startsWith("@@")) {
      const m = line.match(/\+(\d+)/);
      lineNo = m ? Number(m[1]) - 1 : lineNo;
      continue;
    }
    if (line.startsWith("-") || line.startsWith("\\")) continue;
    if (line.startsWith(" ")) {
      lineNo += 1; // context line: advances the new-file line counter
      continue;
    }
    if (!line.startsWith("+")) continue;
    lineNo += 1;
    if (!isProdSource(file)) continue;
    const body = line.slice(1);
    for (const [re, assign] of [
      [CODE_KEY_RE, false],
      [CODE_ASSIGN_RE, true],
      [PUBLIC_CODE_RE, false],
    ]) {
      const m = body.match(re);
      if (!m) continue;
      const code = m[1] ?? m[2] ?? m[3];
      if (code) out.push({ code, file, line: lineNo, col: m.index, assign });
    }
  }
  return out;
}

// Decide IN_DOMAIN/OUT_DOMAIN for each found literal against its file's spans.
function classify(found, readFile = (f) => fs.readFileSync(path.join(ROOT, f), "utf8")) {
  const cache = new Map();
  const info = (file) => {
    if (!cache.has(file)) {
      let text = null;
      try {
        text = readFile(file);
      } catch {
        text = null;
      }
      cache.set(file, text && { starts: lineStarts(text), spans: domainSpans(text) });
    }
    return cache.get(file);
  };
  for (const item of found) {
    if (item.assign) {
      item.domain = "in"; // `code = "x"` on an error object always reaches redaction
      continue;
    }
    const f = info(item.file);
    if (!f) {
      item.domain = "out";
      continue;
    }
    const offset = (f.starts[item.line - 1] ?? 0) + item.col;
    item.domain = f.spans.some(([a, b]) => offset >= a && offset <= b) ? "in" : "out";
  }
  return found;
}

function unregistered(items, safe, allow) {
  const map = new Map();
  for (const { code, file, line } of items) {
    if (safe.has(code) || allow.has(code)) continue;
    if (!map.has(code)) map.set(code, []);
    map.get(code).push(`${file}:${line}`);
  }
  return [...map.entries()].map(([code, sites]) => ({ code, sites })).sort((a, b) => a.code.localeCompare(b.code));
}

function gitDiff(args) {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    if (err.stdout) return String(err.stdout); // git diff exits 1 with output on differences
    throw err;
  }
}

function sourceFiles() {
  const files = [];
  for (const ent of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (ent.isFile() && /\.(?:js|mjs|cjs)$/.test(ent.name)) files.push(ent.name);
  }
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(?:js|mjs|cjs|ts)$/.test(ent.name)) files.push(path.relative(ROOT, full));
    }
  };
  for (const d of SOURCE_DIRS) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));
  return files;
}

function fullReport() {
  const safe = readSafeCodes();
  const allow = readAllowlist();
  const found = [];
  for (const file of sourceFiles()) {
    const lines = fs.readFileSync(path.join(ROOT, file), "utf8").split("\n");
    lines.forEach((line, i) => {
      for (const [re, assign] of [
        [CODE_KEY_RE, false],
        [CODE_ASSIGN_RE, true],
        [PUBLIC_CODE_RE, false],
      ]) {
        const m = line.match(re);
        const code = m && (m[1] ?? m[2] ?? m[3]);
        if (code) found.push({ code, file, line: i + 1, col: m.index, assign });
      }
    });
  }
  classify(found);
  const inItems = found.filter((f) => f.domain === "in");
  const bad = unregistered(inItems, safe, allow);
  const inUniq = new Set(inItems.map((f) => f.code));
  console.log(
    `[full] total-literals=${found.length} in-domain=${inItems.length} (unique=${inUniq.size}) ` +
      `out-of-domain=${found.length - inItems.length} SAFE_CODES=${safe.size} allowlist=${allow.size}`,
  );
  console.log(`[full] in-domain unregistered=${bad.length}`);
  for (const { code, sites } of bad) console.log(`  ${code} (${sites.length})  ${sites[0]}`);
  return 0;
}

function selfTest() {
  const safe = new Set(["safe_code"]);
  const allow = new Map([["registered_code", "self-test waiver"]]);
  const interp = "const c = `zzz_interp_$" + "{x}`;"; // no literal ${ in source
  const added = [
    'return publicError(err, { code: "zzz_inline_new" });',
    "return publicErrorFor(err, {",
    '  code: "zzz_multiline_new",',
    "  status: 400,",
    "});",
    "throw Object.assign(new Error('x'), {",
    '  code: "zzz_thrown_new",',
    "});",
    'err.code = "zzz_assign_new";',
    'if (!x) return res.json({ code: "zzz_direct_new" });',
    'const r = check(); return { ok: false, code: "zzz_result_new" };',
    'return publicError(err, { code: "registered_code" });',
    'return publicError(err, { code: "safe_code" });',
    interp,
  ];
  // A pre-existing first line rendered as diff context — proves line numbering
  // accounts for context lines (a bug here silently shifts every offset).
  const text = ["export function existing() {}", ...added].join("\n");
  const diff = [
    "diff --git a/pack-store.js b/pack-store.js",
    "--- a/pack-store.js",
    "+++ b/pack-store.js",
    "@@ -1,1 +1,15 @@",
    " export function existing() {}",
    ...added.map((l) => "+" + l),
    "diff --git a/web/src/c.ts b/web/src/c.ts",
    "--- a/web/src/c.ts",
    "+++ b/web/src/c.ts",
    "@@ -0,0 +1,1 @@",
    '+if (code === "zzz_client_only") return 1;',
  ].join("\n");

  const found = classify(parseAddedCodes(diff), () => text);
  const inCodes = found
    .filter((f) => f.domain === "in")
    .map((f) => f.code)
    .sort();
  const outCodes = found
    .filter((f) => f.domain === "out")
    .map((f) => f.code)
    .sort();
  const expectIn = ["registered_code", "safe_code", "zzz_assign_new", "zzz_inline_new", "zzz_multiline_new", "zzz_thrown_new"];
  const expectOut = ["zzz_direct_new", "zzz_result_new"]; // client code=== and interp filtered out entirely
  if (JSON.stringify(inCodes) !== JSON.stringify(expectIn))
    throw new Error(`self-test in-domain mismatch: got ${JSON.stringify(inCodes)} want ${JSON.stringify(expectIn)}`);
  if (JSON.stringify(outCodes) !== JSON.stringify(expectOut))
    throw new Error(`self-test out-domain mismatch: got ${JSON.stringify(outCodes)} want ${JSON.stringify(expectOut)}`);

  const bad = unregistered(
    found.filter((f) => f.domain === "in"),
    safe,
    allow,
  ).map((x) => x.code);
  const expectBad = ["zzz_assign_new", "zzz_inline_new", "zzz_multiline_new", "zzz_thrown_new"];
  if (JSON.stringify(bad) !== JSON.stringify(expectBad))
    throw new Error(`self-test should flag only new in-domain codes, got ${JSON.stringify(bad)}`);

  console.log(
    `self-test: ok  in-domain=${inCodes.length} out-of-domain=${outCodes.length} ` +
      `(new unregistered in-domain flagged=${bad.length}; direct res.json + result obj + client + interp ignored)`,
  );
  return 0;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) return selfTest();
  if (argv.includes("--full")) return fullReport();
  const reportOut = argv.includes("--report-out-of-domain");

  let diff;
  if (argv.includes("--staged")) diff = gitDiff(["diff", "--cached"]);
  else {
    const base = valueAfter(argv, "--base");
    const range = valueAfter(argv, "--range");
    if (base) diff = gitDiff(["diff", `${base}...HEAD`]);
    else if (range) diff = gitDiff(["diff", range]);
    else diff = gitDiff(["diff", "HEAD"]);
  }

  const found = classify(parseAddedCodes(diff));
  // Always self-report what was actually scanned: an empty result must never
  // read as "all clear" without saying how much went through the scanner.
  const diffLines = diff?.trim() ? diff.trimEnd().split("\n").length : 0;
  console.log(`[scan] error-code-diff: ${diffLines} diff lines, ${found.length} added error-code candidates`);
  if (diffLines === 0 || found.length === 0) {
    // Nothing went through the scanner (empty diff) or no candidates were
    // found. An empty diff is indistinguishable from a bad base ref, so rc=2:
    // "can't judge" is not "pass". A non-empty diff with zero candidates is a
    // normal no-op PR and still passes.
    console.log("[diff] no added server-side error code in this change; nothing to check");
    return diffLines === 0 ? 2 : 0;
  }
  const inItems = found.filter((f) => f.domain === "in");
  const outItems = found.filter((f) => f.domain === "out");
  const safe = readSafeCodes();
  const allow = readAllowlist();
  const bad = unregistered(inItems, safe, allow);

  console.log(
    `[diff] added codes: in-domain=${new Set(inItems.map((f) => f.code)).size} (literals ${inItems.length}) ` +
      `out-of-domain=${new Set(outItems.map((f) => f.code)).size} (literals ${outItems.length}); in-domain unregistered=${bad.length}`,
  );
  if (reportOut) for (const { code, file, line } of outItems) console.log(`  [out-of-domain] ${code}  ${file}:${line}`);
  if (bad.length === 0) return 0;
  for (const { code, sites } of bad) {
    console.log(`  MISSING ${code}`);
    for (const s of sites) console.log(`    at ${s}`);
  }
  console.error(
    `\n${bad.length} new in-domain error code(s) not in SAFE_CODES or scripts/error-code-allowlist.json.\n` +
      `Add to SAFE_CODES (lib/error-redaction.js) if client-facing, or to the allowlist with a reason.`,
  );
  return 1;
}

function valueAfter(argv, flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`error-code-diff gate: ${err.message}`);
  process.exitCode = 2;
}
