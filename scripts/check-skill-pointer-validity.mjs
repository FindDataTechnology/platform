#!/usr/bin/env node
// check-skill-pointer-validity — every "file + section/symbol" pointer a skill
// body names must resolve against the source it points at.
//
//   node scripts/check-skill-pointer-validity.mjs [--pack <dir>] [--json] [--strict-orphans]
//   node scripts/check-skill-pointer-validity.mjs [--pack <dir>] --skill <name>
//   node scripts/check-skill-pointer-validity.mjs --self-test
//
// Default scope is the WHOLE pack (every skill declared in skills[]), so a new
// skill is gated the moment it is declared — the same "new file joins the lane
// automatically" direction as `unit-shard.mjs`. `--skill` narrows to one.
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
// Orphans (`equip-tide-implementer-knowledge` 3.3): a skill declared in
// skills[] that NO agent's resources.skills names is printed as a warning.
// Warning, not a hard red — a pack may legitimately stage a skill before a role
// references it (design Open Question, warn-first档). `--strict-orphans` flips
// it to a failure for whoever wants the hard gate later.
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

/**
 * The roots a pointer may resolve against, nearest first: this checkout, then
 * the repo that CONTAINS the pack (a pack-relative path like
 * `blueprints/schema.md` names the pack repo, not this one — the pack's own
 * skills legitimately index their own repo). Deduped; the pack repo is added
 * only when it is a different directory that exists.
 */
export function rootsFor(packDir, { root = REPO } = {}) {
  const out = [root];
  if (packDir) {
    const packRepo = path.resolve(packDir, "..", "..");
    // `.git` (dir or worktree file) is the marker that this really is the pack's
    // own checkout — without it `../..` is just some parent directory.
    if (packRepo !== root && existsSync(path.join(packRepo, ".git"))) out.push(packRepo);
  }
  return out;
}

/**
 * Resolve one pointer against the candidate roots. Returns
 * `{ok, pointer, reason?}` — or `{ok: true, skipped: true}` for a span that is
 * a file NAME rather than a path.
 *
 * Bare basenames (`tasks.md`, `schema.md`, `catalog.json`) are how prose names
 * a FILE TYPE: they carry no directory, so they cannot rot into a wrong file.
 * Such a span counts as a pointer only when it resolves at some root, or when
 * it pins a `::symbol` — a heading assertion about a named doc is always
 * checked. Anything with a directory part (`missing/y.js`) must resolve:
 * it points somewhere specific, so a miss is a real break.
 */
export function checkPointer(pointer, { root = REPO, roots } = {}) {
  const list = roots ?? [root];
  const qualified = pointer.file.includes("/");
  let missing = true;
  let symbolMiss = null;
  for (const base of list) {
    const abs = path.resolve(base, pointer.file);
    const rel = path.relative(base, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue; // escapes this root
    if (!existsSync(abs) || !statSync(abs).isFile()) continue;
    missing = false;
    if (!pointer.symbol) return { ok: true, pointer: pointer.raw };
    const text = readFileSync(abs, "utf8");
    if (text.includes(pointer.symbol)) return { ok: true, pointer: pointer.raw };
    symbolMiss = pointer.symbol;
  }
  if (missing) {
    if (!qualified && !pointer.symbol) {
      return { ok: true, skipped: true, pointer: pointer.raw, reason: "只引用了文件名（无目录，不是路径）" };
    }
    return { ok: false, pointer: pointer.raw, reason: `文件不存在（${pointer.file}）` };
  }
  return { ok: false, pointer: pointer.raw, reason: `符号/章节不存在（${pointer.file} 里没有「${symbolMiss}」）` };
}

/** The whole check for one skill body. */
export function checkSkillBody(text, { root = REPO, roots } = {}) {
  const list = roots ?? [root];
  const pointers = extractPointers(text);
  const results = pointers.map((p) => checkPointer(p, { roots: list }));
  const errors = results.filter((r) => !r.ok);
  const checked = results.filter((r) => !r.skipped);
  const skipped = results.filter((r) => r.skipped);
  return { ok: checked.length > 0 && errors.length === 0, pointers, results, errors, checked, skipped };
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

/** Every skill declared in a pack manifest. */
export function readPack(packDir) {
  const file = path.join(packDir, "manifest.json");
  if (!existsSync(file)) return { error: `找不到 pack manifest：${file}` };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    return { error: `pack manifest 不是合法 JSON：${file}（${err?.message ?? err}）` };
  }
  if (!Array.isArray(manifest?.skills) || manifest.skills.length === 0) {
    return { error: `pack 未声明任何技能（${file}）` };
  }
  return { file, manifest, skills: manifest.skills };
}

/**
 * Declared skill names that NO agent's `resources.skills` references
 * (equip-tide-implementer-knowledge 3.3). A pack may stage a skill before a
 * role names it, so this is a warning — `--strict-orphans` upgrades it.
 */
export function orphanSkills(manifest) {
  const declared = (Array.isArray(manifest?.skills) ? manifest.skills : [])
    // A skills[] entry may also be a bare name string (older manifests); treating
    // one as "not declared" would silently drop it from the orphan census.
    .map((s) => (typeof s === "string" ? s : typeof s?.name === "string" ? s.name : null))
    .filter(Boolean);
  const referenced = new Set();
  for (const agent of Array.isArray(manifest?.agents) ? manifest.agents : []) {
    const list = agent?.resources?.skills;
    if (!Array.isArray(list)) continue;
    for (const name of list) if (typeof name === "string") referenced.add(name);
  }
  return declared.filter((name) => !referenced.has(name));
}

/**
 * Whole-pack check — the default scope, so a newly declared skill is gated the
 * moment it enters `skills[]`. A skill with no resolvable pointer is `n/a`
 * (warn), not a failure: vendored and prose-only skills legitimately carry none.
 * The vacuous-pass guard moves up one level — a pack where NO skill has a
 * single pointer still fails.
 */
export function checkPack(packDir, { root = REPO, roots } = {}) {
  const list = roots ?? rootsFor(packDir, { root });
  const read = readPack(packDir);
  if (read.error) return { error: read.error };
  const results = read.skills.map((skill) => {
    const name = typeof skill?.name === "string" ? skill.name : "<unnamed>";
    if (typeof skill.content !== "string" || !skill.content.trim()) {
      return {
        skill: name,
        ok: false,
        noBody: true,
        pointers: [],
        checked: [],
        skipped: [],
        results: [],
        errors: [{ pointer: "(正文)", reason: `技能「${name}」没有正文` }],
      };
    }
    return { skill: name, ...checkSkillBody(skill.content, { roots: list }) };
  });
  const totalPointers = results.reduce((n, r) => n + r.checked.length, 0);
  // Hard: a broken pointer, or a declared skill with no body at all.
  const broken = results.filter((r) => !r.ok && (r.noBody || r.checked.length > 0));
  // n/a: a real body that simply carries no resolvable pointer.
  const empty = results.filter((r) => !r.ok && !r.noBody && r.checked.length === 0);
  return {
    ok: broken.length === 0 && totalPointers > 0,
    results,
    broken,
    empty,
    totalPointers,
    roots: list,
    orphans: orphanSkills(read.manifest),
    file: read.file,
  };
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

    // ── whole-pack scope + orphan warn (equip-tide-implementer-knowledge 2.1/3.3)
    const writePack = (dir, skills, agents) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ name: "fixture", skills, agents }, null, 2));
    };
    const packA = path.join(root, "pack-green");
    writePack(packA, [
      { name: "alpha", content: "`lib/x.js::foo`" },
      { name: "beta", content: "`openspec/specs/a/spec.md::章节名`" },
      { name: "prose-only", content: "全部是散文，没有任何指针。" },
      { name: "orphan", content: "`lib/x.js`" },
    ], [{ id: "r1", resources: { skills: ["alpha", "beta"] } }, { id: "r2", resources: { skills: ["prose-only"] } }]);

    const pack = checkPack(packA, { root });
    ok("pack: every declared skill is scanned, pointers summed", pack.results.length === 4 && pack.totalPointers === 3);
    ok("pack: a prose-only skill is n/a, not a failure",
      pack.empty.length === 1 && pack.empty[0].skill === "prose-only" && pack.ok === true);
    ok("pack: a declared-but-unreferenced skill is an orphan warning",
      pack.orphans.join(",") === "orphan" && orphanSkills({ skills: [{ name: "a" }], agents: [{ resources: { skills: ["a"] } }] }).length === 0);

    const packRed = path.join(root, "pack-red");
    writePack(packRed, [
      { name: "good", content: "`lib/x.js::foo`" },
      { name: "bad", content: "`missing/y.js`" },
    ], [{ id: "r1", resources: { skills: ["good", "bad"] } }]);
    const red = checkPack(packRed, { root });
    ok("red: pack mode names the skill whose pointer is broken",
      red.ok === false && red.broken.length === 1 && red.broken[0].skill === "bad");

    const packVacuous = path.join(root, "pack-vacuous");
    writePack(packVacuous, [{ name: "p1", content: "无指针。" }, { name: "p2", content: "也无指针。" }], []);
    const vacuous = checkPack(packVacuous, { root });
    ok("red: a pack with zero pointers anywhere is not a vacuous pass",
      vacuous.ok === false && vacuous.totalPointers === 0 && vacuous.broken.length === 0);

    const packNoBody = path.join(root, "pack-nobody");
    writePack(packNoBody, [{ name: "empty", content: "   " }], []);
    ok("red: a declared skill with no body fails even in pack mode", checkPack(packNoBody, { root }).ok === false);

    // ── bare basenames are names, not paths (the pack's own prose style) ──────
    const bare = checkSkillBody("只读本 change 的 `tasks.md`，字段名以 `schema.md` 为准", { root });
    ok("bare basename that resolves nowhere is skipped, not red",
      bare.ok === false && bare.errors.length === 0 && bare.pointers.length === 2 && bare.skipped.length === 2);
    const bareSymbol = checkSkillBody("`tasks.md::不存在的章节`", { root });
    ok("red: a bare basename WITH a heading assertion is still checked",
      bareSymbol.ok === false && bareSymbol.errors[0].pointer === "tasks.md::不存在的章节");

    // ── the pack's own repo is a second root ────────────────────────────────
    const packRepo = path.join(root, "pack-repo");
    mkdirSync(path.join(packRepo, "blueprints"), { recursive: true });
    writeFileSync(path.join(packRepo, ".git"), "gitdir: /nowhere\n");
    writeFileSync(path.join(packRepo, "blueprints", "schema.md"), "# schema\n");
    const nested = path.join(packRepo, "tide", "pack-x");
    writePack(nested, [{ name: "rel", content: "格式权威：`blueprints/schema.md`" }], []);
    ok("pack-relative pointer resolves against the pack's own repo root",
      checkPack(nested).ok === true && checkPack(nested).totalPointers === 1);
    ok("rootsFor adds the pack repo only when it carries .git",
      rootsFor(nested).length === 2 && rootsFor(packA, { root }).length === 1);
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
  const skillName = value("--skill", null);
  const strictOrphans = argv.includes("--strict-orphans");
  const roots = rootsFor(packDir);

  // Single-skill mode: the original CLI, kept for one-skill red/green proof.
  if (skillName) {
    const read = readSkillBody(packDir, skillName);
    if (read.error) {
      if (json) console.log(JSON.stringify({ ok: false, error: read.error }, null, 2));
      else console.error(`✘ ${read.error}`);
      return 2;
    }

    const result = checkSkillBody(read.body, { roots });
    if (json) {
      console.log(JSON.stringify({ ok: result.ok, skill: skillName, pack: packDir, roots, pointers: result.results }, null, 2));
    } else {
      for (const r of result.results) {
        console.log(`${r.skipped ? "·" : r.ok ? "✓" : "✘"} ${r.pointer}${r.ok ? "" : ` — ${r.reason}`}`);
      }
      if (result.checked.length === 0) console.log(`✘ 技能「${skillName}」正文里没有任何可核验指针——检查器拒绝空过`);
      else if (result.ok) console.log(`✔ 指针全部可解析（${result.checked.length} 处，技能 ${skillName}${result.skipped.length ? `，${result.skipped.length} 处只引文件名已跳过` : ""}）`);
      else console.log(`✘ ${result.errors.length} 处指针失效（技能 ${skillName}）`);
    }
    if (result.checked.length === 0) return 2;
    return result.ok ? 0 : 1;
  }

  // Default: the whole pack — a newly declared skill is gated on arrival.
  const pack = checkPack(packDir, { roots });
  if (pack.error) {
    if (json) console.log(JSON.stringify({ ok: false, error: pack.error }, null, 2));
    else console.error(`✘ ${pack.error}`);
    return 2;
  }

  const orphanFails = strictOrphans && pack.orphans.length > 0;
  if (json) {
    console.log(JSON.stringify({
      ok: pack.ok && !orphanFails,
      pack: packDir,
      roots: pack.roots,
      totalPointers: pack.totalPointers,
      skills: pack.results.map((r) => ({ skill: r.skill, ok: r.ok, checked: r.checked.length, pointers: r.results })),
      orphans: pack.orphans,
      strictOrphans,
    }, null, 2));
  } else {
    for (const r of pack.results) {
      if (r.noBody) {
        console.log(`✘ ${r.skill} — ${r.errors[0].reason}`);
      } else if (r.checked.length === 0) {
        console.log(`- ${r.skill} — 无可核验指针（n/a，不判红${r.skipped.length ? `；${r.skipped.length} 处只引文件名` : ""}）`);
      } else if (r.ok) {
        console.log(`✓ ${r.skill}（${r.checked.length} 处）`);
      } else {
        console.log(`✘ ${r.skill}（${r.checked.length} 处，${r.errors.length} 失效）`);
        for (const e of r.errors) console.log(`    ✘ ${e.pointer} — ${e.reason}`);
      }
    }
    for (const name of pack.orphans) {
      console.log(`${orphanFails ? "✘" : "!"} 孤儿技能「${name}」：skills[] 声明了，但没有任何岗位的 resources.skills 引用它${orphanFails ? "（--strict-orphans）" : "（警告，不判红）"}`);
    }
    if (pack.totalPointers === 0) {
      console.log("✘ 整个 pack 没有任何可核验指针——检查器拒绝空过");
    } else if (pack.ok && !orphanFails) {
      console.log(`✔ 指针全部可解析（${pack.totalPointers} 处 / ${pack.results.length} 件技能${pack.orphans.length ? `，${pack.orphans.length} 件孤儿（警告）` : ""}）`);
    } else if (pack.broken.length === 0) {
      console.log(`✘ ${pack.orphans.length} 件孤儿技能（--strict-orphans：skills[] 声明了但无岗位引用）`);
    } else {
      console.log(`✘ ${pack.broken.length} 件技能有失效指针，共 ${pack.broken.reduce((n, r) => n + r.errors.length, 0)} 处`);
    }
  }
  if (pack.totalPointers === 0) return 2;
  return pack.ok && !orphanFails ? 0 : 1;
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
