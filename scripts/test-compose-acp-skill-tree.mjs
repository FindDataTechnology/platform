#!/usr/bin/env node
// ── ACP workspace materializer: full skill package trees ────────────────────
//
// openspec: acp-skill-package-trees 1.1 / 2.2. The ACP half of the pack
// materializer used to write ONLY SKILL.md, so a packaged skill that ships
// scripts/ (or reference/) arrived in the harness workspace as a body telling
// the agent to run a file that was never written. `skillContents` now accepts
// both shapes — the legacy body string AND `{ body, files?, frontmatter? }` —
// and the tree lands through the SAME writer the dsh home uses
// (skill-materialize.writeSkillTree), so both serving planes produce the same
// bytes.
//
// Pinned here: the tree lands, the legacy string stays byte-identical and
// writes no extra files, the auxiliary sweep reconciles stale files away, an
// object with no body fails loud, and the platform-ownership manifest keeps
// agent-authored skills out of the delete set.
//
// Task 1.2 pins seven negative tree shapes. All seven are now refused AT THIS
// LAYER (skip-with-warning naming the path), not merely upstream: the writer
// routes each files entry through safePackagePath / isSkillMdCollision /
// isTextFilePath and caps count (64) and per-file size (512 KiB), so a
// hand-edited DB row or hand-built skillContents that skipped validation still
// cannot land a bad tree.
//
//   node --test scripts/test-compose-acp-skill-tree.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { materializeAcpWorkspace } from "../agent-runner/compose-acp.js";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "acp-skill-tree-"));
test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));
const quiet = { log() {}, warn() {}, error() {} };

function entryFor(skills) {
  return {
    path: "/packs/p1/a1",
    name: "Tree Agent",
    metadata: { packId: "p1", agentId: "a1", persona: "你是树代理。", skills, workspace: { enabled: false } },
  };
}

function materialize(root, skillContents, skills) {
  return materializeAcpWorkspace({
    homeRoot: root,
    agentKey: "packs-p1-a1",
    entry: entryFor(skills),
    skillContents,
    harnessName: "acp-claude-code",
    log: quiet,
  });
}

function skillDirOf(spec, name) {
  return path.join(spec.workspace, ".claude", "skills", name);
}

// ── 1.1 the packaged shape lands SKILL.md + the auxiliary tree ───────────────

test("2.2 a packaged skill lands its whole tree, not just SKILL.md", () => {
  const root = mkdtempSync(path.join(tmpRoot, "tree-"));
  const spec = materialize(
    root,
    {
      "sk/x": {
        body: "# X\n",
        files: { "scripts/run.py": "print(1)\n" },
        frontmatter: { name: "x", description: "d" },
      },
    },
    ["sk/x"],
  );
  const dir = skillDirOf(spec, "x");
  const py = path.join(dir, "scripts", "run.py");
  assert.ok(existsSync(py), "the package's scripts/run.py must land beside SKILL.md");
  assert.equal(readFileSync(py, "utf8"), "print(1)\n");
  // The workspace is read by a harness child that may run under another uid;
  // 0600 here is the EACCES-on-its-own-skills brick ensureHomeOwnership exists
  // for. Both files stay group/other-readable, as writeFileSync produced before.
  assert.equal(statSync(path.join(dir, "SKILL.md")).mode & 0o777, 0o644, "SKILL.md is readable to the harness child");
  assert.equal(statSync(py).mode & 0o777, 0o644, "auxiliary files are readable to the harness child");
  assert.equal(
    readFileSync(path.join(dir, "SKILL.md"), "utf8"),
    // renderSkillMd's shape: frontmatter, blank line, body, terminal newline —
    // the body already ended in one, so the rendered doc ends in two. These are
    // the SAME bytes the dsh materializer writes for a row with this body.
    "---\nname: x\ndescription: d\n---\n\n# X\n\n",
    "the captured frontmatter is re-emitted with the manifest name/description",
  );
  assert.deepEqual(JSON.parse(readFileSync(path.join(spec.workspace, ".claude", "skills", ".facet-skills.json"), "utf8")), ["x"]);
});

// ── 2. the legacy string shape stays byte-identical ─────────────────────────

test("2.2 a legacy body string still writes only SKILL.md, byte-identical", () => {
  const root = mkdtempSync(path.join(tmpRoot, "legacy-"));
  const body = "---\nname: y\n---\n\n# Y\nstep";
  const spec = materialize(root, { "sk/y": body }, ["sk/y"]);
  const dir = skillDirOf(spec, "y");
  assert.equal(readFileSync(path.join(dir, "SKILL.md"), "utf8"), body, "no frontmatter is synthesized over an authored body");
  assert.deepEqual(readdirSync(dir), ["SKILL.md"], "no auxiliary files are invented for a body-only skill");
});

// ── 3. re-materialize reconciles the auxiliary set ──────────────────────────

test("2.2 re-materialization reconciles stale auxiliary files away", () => {
  const root = mkdtempSync(path.join(tmpRoot, "reconcile-"));
  const v1 = { "sk/x": { body: "# V1\n", files: { "scripts/a.py": "a1", "scripts/b.py": "b1" } } };
  const dir = skillDirOf(materialize(root, v1, ["sk/x"]), "x");
  assert.ok(existsSync(path.join(dir, "scripts", "b.py")));
  // The upgraded package dropped b.py and rewrote a.py.
  const v2 = { "sk/x": { body: "# V2\n", files: { "scripts/a.py": "a2" } } };
  materialize(root, v2, ["sk/x"]);
  assert.equal(readFileSync(path.join(dir, "scripts", "a.py"), "utf8"), "a2");
  assert.ok(!existsSync(path.join(dir, "scripts", "b.py")), "a file the new package dropped must not linger");
  assert.equal(readFileSync(path.join(dir, "SKILL.md"), "utf8"), "# V2\n");
});

// ── 4. fail loud on a malformed tree value ──────────────────────────────────

test("2.2 an object body that is missing fails the composition loudly", () => {
  const root = mkdtempSync(path.join(tmpRoot, "missing-"));
  assert.throws(
    () => materialize(root, { "sk/z": { files: { "scripts/run.py": "print(2)" } } }, ["sk/z"]),
    /skill content unavailable for sk\/z/,
    "the refusal names the skill path, exactly as the legacy string check did",
  );
});

// ── 5. ownership discipline is untouched ────────────────────────────────────

test("2.1 only platform-owned dirs are replaced; agent-authored skills survive", () => {
  const root = mkdtempSync(path.join(tmpRoot, "owned-"));
  const spec = materialize(root, { "sk/x": { body: "# X", files: { "scripts/run.py": "print(1)" } } }, ["sk/x"]);
  const ownDir = path.join(spec.workspace, ".claude", "skills", "my-own");
  mkdirSync(ownDir, { recursive: true });
  writeFileSync(path.join(ownDir, "SKILL.md"), "# mine");
  materialize(root, { "sk/x": { body: "# X2", files: { "scripts/run.py": "print(2)" } } }, ["sk/x"]);
  assert.equal(readFileSync(path.join(ownDir, "SKILL.md"), "utf8"), "# mine", "an agent-authored skill is not platform-owned");
  assert.equal(readFileSync(path.join(skillDirOf(spec, "x"), "scripts", "run.py"), "utf8"), "print(2)", "the platform dir was replaced whole");
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(spec.workspace, ".claude", "skills", ".facet-skills.json"), "utf8")),
    ["x"],
    "the manifest records only what the platform wrote",
  );
});

// ── 6. task 1.2: a bad tree must never land silently ────────────────────────
//
// Each case asserts the writer's REAL outcome: skip (no file + a warning that
// names the offending path) or throw. Measured on this checkout: the escape
// guards live in materializeAuxFiles→safeAuxPath (skill-materialize.js:138-157)
// and warn on the GLOBAL console, not the caller's `log`; every other shape is
// accepted silently and is pinned as a skip below.

// The aux-file guard warns on the global console (skill-materialize.js:156), so
// capture that channel — the injected `log` never sees it.
function materializeCapturingWarnings(root, skillContents, skills) {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => { warnings.push(args.map(String).join(" ")); };
  try {
    return { spec: materialize(root, skillContents, skills), warnings };
  } finally {
    console.warn = original;
  }
}

function listFiles(dir) {
  const out = [];
  const walk = (d, prefix) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), rel);
      else out.push(rel);
    }
  };
  if (existsSync(dir)) walk(dir, "");
  return out.sort();
}

// 1.2 #1 — `../escape.py`: skip + warn, nothing lands outside the skill dir.
test("1.2#1 a '../' escape path in files is skipped with a warning naming it", () => {
  const root = mkdtempSync(path.join(tmpRoot, "neg-escape-"));
  const { spec, warnings } = materializeCapturingWarnings(
    root,
    { "sk/x": { body: "# X\n", files: { "../escape.py": "print('escaped')\n" } } },
    ["sk/x"],
  );
  const dir = skillDirOf(spec, "x");
  assert.deepEqual(listFiles(dir), ["SKILL.md"], "the escaping entry must not land in the skill dir");
  assert.ok(
    !existsSync(path.join(spec.workspace, ".claude", "skills", "escape.py")),
    "'../escape.py' resolves one level above the skill dir — nothing may land there",
  );
  assert.equal(warnings.length, 1, "exactly one skip warning");
  assert.match(warnings[0], /skipping unsafe auxiliary path/, "the skip is announced, not silent");
  assert.ok(warnings[0].includes('"../escape.py"'), `the warning names the offending path: ${warnings[0]}`);
});

// 1.2 #2 — absolute path: skip + warn, nothing lands at the absolute target.
// NOTE the Windows form `C:\x` is NOT caught here: safeAuxPath only resolves, so
// on POSIX it lands as a literal file named `C:\x`. Drive letters are rejected
// by safePackagePath (lib/skill-files.js:54), which this writer never calls —
// same gap as case 3, reported there.
test("1.2#2 an absolute path in files is skipped with a warning naming it", () => {
  const root = mkdtempSync(path.join(tmpRoot, "neg-absolute-"));
  const { spec, warnings } = materializeCapturingWarnings(
    root,
    { "sk/x": { body: "# X\n", files: { "/etc/x": "not yours\n" } } },
    ["sk/x"],
  );
  const dir = skillDirOf(spec, "x");
  assert.deepEqual(listFiles(dir), ["SKILL.md"], "the absolute entry must not land");
  assert.ok(!existsSync("/etc/x"), "the absolute target was not created");
  assert.equal(warnings.length, 1, "exactly one skip warning");
  assert.ok(warnings[0].includes('"/etc/x"'), `the warning names the offending path: ${warnings[0]}`);
});

// Case 3: a backslash path. materializeAuxFiles now routes every entry through
// safePackagePath (rejects "\\"), so "scripts\run.py" is skipped with a warning
// instead of landing as a literal filename — the writer no longer trusts an
// upstream validator to have caught it.
test("1.2#3 a backslash path in files is skipped with a warning", () => {
  const root = mkdtempSync(path.join(tmpRoot, "neg-backslash-"));
  const { spec, warnings } = materializeCapturingWarnings(
    root,
    { "sk/x": { body: "# X\n", files: { "scripts\\run.py": "print(1)\n" } } },
    ["sk/x"],
  );
  const dir = skillDirOf(spec, "x");
  assert.deepEqual(listFiles(dir), ["SKILL.md"], "a backslash path must not land as a literal filename");
  assert.ok(warnings.some((w) => w.includes("scripts\\run.py")), "a skip warning names the offending path");
});

// Case 4: a files entry resolving to SKILL.md. materializeAuxFiles now calls
// isSkillMdCollision, so files["SKILL.md"] is skipped instead of clobbering the
// just-rendered doc.
test("1.2#4 a files entry resolving to SKILL.md is skipped, rendered doc survives", () => {
  const root = mkdtempSync(path.join(tmpRoot, "neg-collision-"));
  const { spec, warnings } = materializeCapturingWarnings(
    root,
    { "sk/x": { body: "# X\n", files: { "SKILL.md": "CLOBBERED\n" } } },
    ["sk/x"],
  );
  const dir = skillDirOf(spec, "x");
  assert.equal(readFileSync(path.join(dir, "SKILL.md"), "utf8"), "# X\n", "the rendered SKILL.md must survive");
  assert.deepEqual(listFiles(dir), ["SKILL.md"], "no extra SKILL.md-case file may land either");
  assert.ok(warnings.some((w) => w.toLowerCase().includes("skill.md")), "a skip warning names the offending path");
});

// Case 5: a non-text extension. materializeAuxFiles now calls isTextFilePath,
// so a .png entry is skipped with a warning instead of stored byte-for-byte.
test("1.2#5 a non-text file is skipped with a warning", () => {
  const root = mkdtempSync(path.join(tmpRoot, "neg-binary-"));
  const { spec, warnings } = materializeCapturingWarnings(
    root,
    { "sk/x": { body: "# X\n", files: { "assets/logo.png": "\u0089PNG\r\n\u001a\nbinary" } } },
    ["sk/x"],
  );
  const dir = skillDirOf(spec, "x");
  assert.deepEqual(listFiles(dir), ["SKILL.md"], "a non-text file must not land");
  assert.ok(warnings.some((w) => w.includes("assets/logo.png")), "a skip warning names the offending path");
});

// Case 6: more than 64 files. materializeAuxFiles now caps at MAX_AUX_FILES=64
// (lockstep with PACK_LIMITS.maxSkillAuxFiles) and warns once.
test("1.2#6 more than 64 files is capped with a warning", () => {
  const root = mkdtempSync(path.join(tmpRoot, "neg-count-"));
  const files = {};
  for (let i = 0; i < 65; i += 1) files[`refs/f${i}.md`] = "x";
  const { spec, warnings } = materializeCapturingWarnings(root, { "sk/x": { body: "# X\n", files } }, ["sk/x"]);
  const dir = skillDirOf(spec, "x");
  assert.deepEqual(listFiles(dir), ["SKILL.md"], "an over-cap tree must not land");
  assert.ok(warnings.some((w) => /65|64|entries/.test(w)), "the refusal names the cap it broke");
});

// Case 7: a single file over 512 KiB. materializeAuxFiles now caps at
// MAX_AUX_FILE_CHARS=512KiB (lockstep with PACK_LIMITS.maxSkillFileChars) and
// warns naming the path.
test("1.2#7 an oversized file is skipped with a warning", () => {
  const root = mkdtempSync(path.join(tmpRoot, "neg-size-"));
  const { spec, warnings } = materializeCapturingWarnings(
    root,
    { "sk/x": { body: "# X\n", files: { "refs/big.md": "a".repeat(513 * 1024) } } },
    ["sk/x"],
  );
  const dir = skillDirOf(spec, "x");
  assert.deepEqual(listFiles(dir), ["SKILL.md"], "an oversized file must not land");
  assert.ok(warnings.some((w) => w.includes("refs/big.md")), "a skip/refusal names the offending path");
});
