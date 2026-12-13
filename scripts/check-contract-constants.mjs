#!/usr/bin/env node
// Contract-constant gate: contract-bearing Set/array constants (ownership,
// permission scope, error pass-list, SSRF blocklist) decide behaviour from a
// literal member list. A mechanical merge can silently duplicate a definition
// or drop/add a member — no other test reads these lists — so this gate pins
// them. See scripts/contract-constants.json for the registry.
//
// rc=0 all pass · rc=1 a contract violated (named) · rc=2 could not parse
// (file or constant missing / unparseable — the gate's own failure, never a
// silent pass).
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const REGISTRY = path.join(HERE, "contract-constants.json");
const VERBOSE = process.argv.includes("--verbose");

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Strip line and block comments, preserving string/template bodies (a `/*`
// inside a `//` comment, or `//` inside a string, must not swallow code).
// shortcut: not a full JS lexer — a regex literal containing `//` or `/*`
// would confuse it; the pinned constants carry none (upgrade if one does).
function stripComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === "/" && c2 === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
    } else if (c === "/" && c2 === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
    } else if (c === '"' || c === "'" || c === "`") {
      out += c;
      i++;
      while (i < n) {
        out += src[i];
        if (src[i] === "\\") {
          out += src[i + 1] ?? "";
          i += 2;
        } else if (src[i] === c) {
          i++;
          break;
        } else i++;
      }
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

// Find the single declaration of `name`; return { count, rhs } where rhs is the
// text after the assignment `=` (skipping a `=>` in a type annotation).
function locate(src, name) {
  const re = new RegExp(`(^|[^\\w$])const\\s+${esc(name)}\\s*([:=])`, "g");
  const hits = [...src.matchAll(re)];
  if (hits.length !== 1) return { count: hits.length };
  const rest = src.slice(hits[0].index + hits[0][0].length);
  if (hits[0][2] === "=") return { count: 1, rhs: rest.trimStart() };
  const eq = rest.search(/=(?!>)/); // a TS type annotation precedes the `=`
  return eq < 0 ? { count: 1, rhs: null } : { count: 1, rhs: rest.slice(eq + 1).trimStart() };
}

// Balanced `[ ... ]` starting at src[0] === "[".
function arrayBody(src) {
  if (src[0] !== "[") return null;
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "[") depth++;
    else if (src[i] === "]" && --depth === 0) return src.slice(1, i);
  }
  return null;
}

// Balanced `{ ... }` starting at src[0] === "{".
function objectBody(src) {
  if (src[0] !== "{") return null;
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(1, i);
  }
  return null;
}

// Members of a `[...]` body. A body that contains `{` is an array of objects:
// take each `slug: "x"` (the member that names the surface). Otherwise take the
// bare string literals (dropping any that are object KEYS, i.e. followed by `:`),
// plus spreads `...IDENT` / `...IDENT.map((e) => e.FIELD)` / `...Object.keys(X)`
// resolved in-file. An UNRECOGNISED spread is skipped with a warning (never a
// hard rc=2) so a novel derivation form reds on the member check, not the parser.
function membersOf(src, body, depth) {
  if (body.includes("{")) {
    return { list: [...body.matchAll(/\bslug\s*:\s*"([^"]*)"/g)].map((m) => m[1]), warnings: [] };
  }
  const list = [];
  const warnings = [];
  let rest = body;
  // `...IDENT`, `...IDENT.map((e) => e.FIELD)`, and `...Object.keys(IDENT)`.
  const spreadRe =
    /\.\.\.\s*(?:Object\.keys\(\s*([A-Za-z_$][\w$]*)\s*\)|([A-Za-z_$][\w$]*)(?:\.map\(\s*\(?[\w$]+\)?\s*=>\s*[\w$]+\.(\w+)\s*\))?)/g;
  for (const m of [...body.matchAll(spreadRe)]) {
    // `.map((e) => e.slug)` on an object array resolves to that array's `slug`s;
    // membersOf already returns slugs for a `{...}` body, so plain resolve works
    // for both `...IDENT` and `...IDENT.map((e) => e.slug)`. `...Object.keys(X)`
    // resolves to X's top-level keys.
    const sub = depth > 6 ? { error: "spread depth exceeded" } : m[1] ? objectKeys(src, m[1]) : extract(src, m[2], depth + 1);
    if (sub.error) {
      warnings.push(`skipped spread ${m[0].trim()}: ${sub.error}`);
      continue;
    }
    list.push(...sub.list);
  }
  rest = rest.replace(spreadRe, " ");
  for (const m of rest.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g)) {
    const after = rest.slice(m.index + m[0].length).trimStart();
    if (after[0] === ":") continue; // object key, not a member
    list.push(m[0].slice(1, -1));
  }
  return { list, warnings };
}

// Object-literal keys at brace depth 1 (for `Object.keys(SURFACE_MERGERS)`).
function objectKeys(src, name) {
  const loc = locate(src, name);
  if (loc.count !== 1 || !loc.rhs) return { error: `cannot resolve ${name}` };
  const body = objectBody(loc.rhs);
  if (body == null) return { error: `${name} is not an object literal` };
  const keys = [];
  let d = 0;
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === "{" || c === "(" || c === "[") d++;
    else if (c === "}" || c === ")" || c === "]") d--;
    if (d === 0) {
      const km = /^([A-Za-z_$][\w$]*|"[^"]*"|'[^']*')\s*:/.exec(body.slice(i));
      if (km) {
        keys.push(km[1].replace(/^["']|["']$/g, ""));
        i += km[0].length;
        continue;
      }
    }
    i++;
  }
  return { list: keys };
}

// Top-level extractor: returns { list } or { error }.
function extract(src, name, depth = 0) {
  const loc = locate(src, name);
  if (loc.count === 0) return { error: `constant ${name} not found` };
  if (loc.count > 1) return { error: `constant ${name} defined ${loc.count} times` };
  if (!loc.rhs) return { error: `cannot locate assignment of ${name}` };
  const keysCall = /^Object\.keys\(\s*([A-Za-z_$][\w$]*)\s*\)/.exec(loc.rhs);
  if (keysCall) return objectKeys(src, keysCall[1]);
  if (loc.rhs[0] === "{") return objectKeys(src, name); // object-literal constant → keys
  const setLit = /^new\s+Set\(\s*(\[)/.exec(loc.rhs);
  const body = setLit
    ? arrayBody(loc.rhs.slice(setLit.index + setLit[0].length - 1))
    : /^\[/.test(loc.rhs)
      ? arrayBody(loc.rhs)
      : null;
  if (body == null) return { error: `cannot parse the literal of ${name}` };
  return membersOf(src, body, depth);
}

function checkEntry(root, entry) {
  const file = path.join(root, entry.file);
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return { rc: 2, msg: `${entry.file}: file not found` };
  }
  const src = stripComments(raw);
  const got = extract(src, entry.name);
  if (got.error) return { rc: 2, msg: `${entry.file} ${entry.name}: ${got.error}` };
  if (VERBOSE) for (const w of got.warnings ?? []) console.log(`warn ${entry.file} ${entry.name}: ${w}`);
  const set = new Set(got.list);
  const problems = [];
  for (const r of entry.required ?? []) if (!set.has(r)) problems.push(`missing "${r}"`);
  for (const f of entry.forbidden ?? []) if (set.has(f)) problems.push(`forbidden "${f}" present`);
  if (entry.exact) {
    const want = new Set(entry.required ?? []);
    const extra = [...set].filter((x) => !want.has(x));
    if (extra.length) problems.push(`unexpected [${extra.map((x) => `"${x}"`).join(", ")}]`);
  }
  if (problems.length) return { rc: 1, msg: `${entry.file} ${entry.name}: ${problems.join("; ")}` };
  return { rc: 0, msg: `${entry.file} ${entry.name}: ok (${set.size})` };
}

function run(root, entries) {
  let rc = 0;
  let scanned = 0;
  for (const e of entries) {
    const r = checkEntry(root, e);
    if (r.rc > rc) rc = r.rc;
    scanned++;
    console.log(`${r.rc === 0 ? "ok  " : r.rc === 1 ? "FAIL" : "ERR "} ${r.msg}`);
  }
  console.log(`[scan] contract-constants: ${scanned} constants across ${new Set(entries.map((e) => e.file)).size} files`);
  if (scanned === 0 && rc === 0) {
    console.error("contract-constants: 0 constants scanned — cannot judge (rc=2)");
    return 2;
  }
  return rc;
}

// ── self-test: valid / missing-member / duplicate-definition ─────────────────
function selfTest() {
  const dir = mkdtempSync(path.join(tmpdir(), "o397-cc-"));
  const valid = `export const OWNED = new Set(["a", "b"]);\n`;
  const missing = `export const OWNED = new Set(["a"]);\n`;
  const dup = `export const OWNED = new Set(["a", "b"]);\nconst OWNED = new Set(["a", "b"]);\n`;
  writeFileSync(path.join(dir, "valid.js"), valid);
  writeFileSync(path.join(dir, "missing.js"), missing);
  writeFileSync(path.join(dir, "dup.js"), dup);
  const entry = (file) => ({ file, name: "OWNED", required: ["a", "b"], forbidden: ["z"], exact: true });
  const cases = [
    ["valid", 0],
    ["missing", 1],
    ["dup", 2],
  ];
  let bad = 0;
  for (const [name, want] of cases) {
    const got = checkEntry(dir, entry(`${name}.js`)).rc;
    const ok = got === want;
    if (!ok) bad++;
    console.log(`${ok ? "ok  " : "FAIL"} self-test ${name}: rc=${got} (want ${want})`);
  }
  // Baseline run against the real tree — must be ruling-clean (rc !== 2).
  const entries = JSON.parse(readFileSync(REGISTRY, "utf8"));
  const real = run(ROOT, entries);
  if (bad || real === 2) {
    console.error(`\nself-test failed (fixtures=${bad}, real-tree rc=${real})`);
    return 1;
  }
  console.log("\nself-test passed (3 fixtures + real tree parsed)");
  return 0;
}

if (process.argv.includes("--self-test")) process.exit(selfTest());

const entries = JSON.parse(readFileSync(REGISTRY, "utf8"));
if (process.argv.includes("--dump")) {
  for (const e of entries) {
    const src = stripComments(readFileSync(path.join(ROOT, e.file), "utf8"));
    const got = extract(src, e.name);
    console.log(`${e.file} ${e.name}:`, JSON.stringify(got.list ?? got.error));
  }
  process.exit(0);
}
process.exit(run(ROOT, entries));
