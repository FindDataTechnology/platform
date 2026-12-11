#!/usr/bin/env node
// check-skill-pointer-validity — every "file + section/symbol" pointer a skill
// body names must resolve against the source it points at.
//
//   node scripts/check-skill-pointer-validity.mjs [--pack <dir>] [--skill <name>] [--json]
//   node scripts/check-skill-pointer-validity.mjs --self-test
//
// Why a gate and not a review habit: a skill is read verbatim by an agent, so a
// pointer that names a missing file or a renamed symbol is invisible until the
// agent acts on it (openspec: equip-proposer-product-blueprint 3.1). The body is
// read from the pack manifest — the same text the agent receives — not from a
// copy on disk.
//
// Pointer shape: an inline-code span that is exactly
//   path/to/file.ext          → the file must exist under the repo root
//   path/to/file.ext::Symbol  → and the file must contain `Symbol` (a function,
//                               an error code, or a markdown heading)
// Everything else in backticks is deliberately NOT a pointer: commands (spaces),
// templates (`<x>`, `*`, `{}`), directories (no extension), field names, error
// codes, and paths outside this repo (`fleet-packs/`, `finddata/`, absolute).
//
// Exit: 0 every pointer resolves, 1 at least one is broken (each is named),
// 2 the gate itself could not run (pack/skill missing, or zero pointers found —
// a vacuous pass is the failure this gate exists to prevent).
import { existsSync, readFileSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_PACK = path.resolve(REPO, "..", "fleet-packs", "tide", "tide-coding-roles");
export const DEFAULT_SKILL = "tide-product-blueprint";

const FILE_EXT = "js|mjs|cjs|ts|tsx|jsx|json|md|yaml|yml|py";
const POINTER_RE = new RegExp(`^([A-Za-z0-9][A-Za-z0-9._/-]*\\.(?:${FILE_EXT}))(?:::(.+))?$`);

/** Paths that name another repo / the workspace root, not this checkout. */
const OUTSIDE_PREFIXES = ["fleet-packs/", "finddata/", "~/", "/"];

/** Is this backtick span a pointer we can (and must) resolve? */
export function isPointerSpan(span) {
  const raw = String(span ?? "").trim();
  if (!raw || /\s/.test(raw)) return false; // commands and prose
  if (/[<>*{}]/.test(raw)) return false; // templates / placeholders
  if (raw.endsWith("/")) return false; // directory reference
  if (OUTSIDE_PREFIXES.some((p) => raw.startsWith(p))) return false; // other repo / workspace root
  return POINTER_RE.test(raw);
}

/** Every resolvable pointer in a skill body, in reading order, deduplicated. */
export function extractPointers(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text ?? "").matchAll(/`([^`\n]+)`/g)) {
    const raw = m[1].trim();
    if (!isPointerSpan(raw) || seen.has(raw)) continue;
    seen.add(raw);
    const parsed = POINTER_RE.exec(raw);
    out.push({ raw, file: parsed[1], symbol: parsed[2] ? parsed[2].trim() : null });
  }
  return out;
}

/** Resolve one pointer against `root`. Returns {ok, pointer, reason?}. */
export function checkPointer(pointer, { root = REPO } = {}) {
  const abs = path.resolve(root, pointer.file);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { ok: false, pointer: pointer.raw, reason: `路径逃出仓根（${pointer.file}）` };
  }
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    return { ok: false, pointer: pointer.raw, reason: `文件不存在（${pointer.file}）` };
  }
  if (pointer.symbol) {
    const text = readFileSync(abs, "utf8");
    if (!text.includes(pointer.symbol)) {
      return { ok: false, pointer: pointer.raw, reason: `符号/章节不存在（${pointer.file} 里没有「${pointer.symbol}」）` };
    }
  }
  return { ok: true, pointer: pointer.raw };
}

/** The whole check for one skill body. */
export function checkSkillBody(text, { root = REPO } = {}) {
  const pointers = extractPointers(text);
  const results = pointers.map((p) => checkPointer(p, { root }));
  const errors = results.filter((r) => !r.ok);
  return { ok: pointers.length > 0 && errors.length === 0, pointers, results, errors };
}

/** Read one skill's body from a pack manifest. */
export function readSkillBody(packDir, skillName = DEFAULT_SKILL) {
  const file = path.join(packDir, "manifest.json");
  if (!existsSync(file)) return { error: `找不到 pack manifest：${file}` };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    return { error: `pack manifest 不是合法 JSON：${file}（${err?.message ?? err}）` };
  }
  const skill = (Array.isArray(manifest?.skills) ? manifest.skills : []).find((s) => s?.name === skillName);
  if (!skill) return { error: `pack 未声明技能「${skillName}」（${file}）` };
  if (typeof skill.content !== "string" || !skill.content.trim()) {
    return { error: `技能「${skillName}」没有正文（${file}）` };
  }
  return { body: skill.content, file };
}

// ── self-test: the gate's own red/green, no fixture repo needed ─────────────
function selfTest() {
  const cases = [];
  const ok = (name, pass) => cases.push({ name, pass });

  const extracted = extractPointers(
    [
      "见 `lib/x.js::foo`、`missing/y.js`、`product-blueprints/<product>.yaml`、`fleet-packs/blueprints/a.json`、",
      "`node scripts/z.mjs --strict`、`{id, text}`、`lib/x.js`（重复）与 `openspec/specs/a/spec.md::章节名`。",
    ].join(""),
  );
  ok("extract: 4 pointers, placeholders/commands/external skipped",
    extracted.map((p) => p.raw).join(",") === "lib/x.js::foo,missing/y.js,lib/x.js,openspec/specs/a/spec.md::章节名");

  const root = mkdtempSync(path.join(tmpdir(), "skill-pointer-"));
  try {
    mkdirSync(path.join(root, "lib"), { recursive: true });
    mkdirSync(path.join(root, "openspec", "specs", "a"), { recursive: true });
    writeFileSync(path.join(root, "lib", "x.js"), "export function foo() {}\n");
    writeFileSync(path.join(root, "openspec", "specs", "a", "spec.md"), "### Requirement: 章节名\n");

    const green = checkSkillBody("`lib/x.js::foo` 与 `openspec/specs/a/spec.md::章节名`", { root });
    ok("green: file + symbol + heading all resolve", green.ok === true && green.errors.length === 0);

    const missingFile = checkSkillBody("`missing/y.js`", { root });
    ok("red: missing file is named", missingFile.ok === false && missingFile.errors[0].pointer === "missing/y.js");

    const missingSymbol = checkSkillBody("`lib/x.js::bar`", { root });
    ok("red: renamed symbol is named",
      missingSymbol.ok === false && missingSymbol.errors[0].pointer === "lib/x.js::bar");

    const none = checkSkillBody("没有任何指针的正文", { root });
    ok("red: a body with zero pointers is not a vacuous pass", none.ok === false && none.pointers.length === 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const failed = cases.filter((c) => !c.pass);
  for (const c of cases) console.log(`${c.pass ? "✓" : "✘"} ${c.name}`);
  console.log(`self-test: ${cases.length - failed.length}/${cases.length} ${failed.length ? "FAIL" : "OK"}`);
  return failed.length ? 1 : 0;
}

function main(argv = process.argv.slice(2)) {
  if (argv.includes("--self-test")) return selfTest();
  const json = argv.includes("--json");
  const value = (flag, fallback) => {
    const i = argv.indexOf(flag);
    return i === -1 ? fallback : argv[i + 1];
  };
  const packDir = path.resolve(value("--pack", DEFAULT_PACK));
  const skillName = value("--skill", DEFAULT_SKILL);

  const read = readSkillBody(packDir, skillName);
  if (read.error) {
    if (json) console.log(JSON.stringify({ ok: false, error: read.error }, null, 2));
    else console.error(`✘ ${read.error}`);
    return 2;
  }

  const result = checkSkillBody(read.body);
  if (json) {
    console.log(JSON.stringify({ ok: result.ok, skill: skillName, pack: packDir, pointers: result.results }, null, 2));
  } else {
    for (const r of result.results) console.log(`${r.ok ? "✓" : "✘"} ${r.pointer}${r.ok ? "" : ` — ${r.reason}`}`);
    if (result.pointers.length === 0) console.log(`✘ 技能「${skillName}」正文里没有任何可核验指针——检查器拒绝空过`);
    else if (result.ok) console.log(`✔ 指针全部可解析（${result.pointers.length} 处，技能 ${skillName}）`);
    else console.log(`✘ ${result.errors.length} 处指针失效（技能 ${skillName}）`);
  }
  if (result.pointers.length === 0) return 2;
  return result.ok ? 0 : 1;
}

// `node --test` executes this file with argv[1] = itself; without the env
// guard the CLI main() would run and exit 2 wherever no fleet-packs checkout
// exists (CI!), turning the gate's own test red for the wrong reason. Under
// the test runner we only expose functions + run the self-test through the
// dedicated case below.
const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  && !process.env.NODE_TEST_CONTEXT
  && !process.argv.includes("--test");
if (invokedDirectly) process.exitCode = main();
