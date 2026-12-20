#!/usr/bin/env node
// Fixtures for the skill-pointer validity gate (equip-tide-implementer-knowledge
// 2.3 / 3.3).
//
// Why fixtures and not the real pack: the pack lives in ANOTHER repo
// (`fleet-packs/tide/tide-coding-roles`), so a runner has no checkout to judge —
// `node scripts/check-skill-pointer-validity.mjs` there exits 2 on
// 「找不到 pack manifest」. These cases pin the gate's verdicts on throwaway
// packs, so the CI unit lane still exercises the judgement and the two
// behaviours this change owns cannot regress silently:
//
//   · 3.3 — a skill declared in `skills[]` that NO role's `resources.skills`
//     names is a WARNING (exit 0), not a hard red: a pack may legitimately
//     stage a skill before a role references it (design Open Question,
//     warn-first档). `--strict-orphans` is the future hard gate and must flip
//     the same fixture to rc=1.
//   · the gate must never pass vacuously: zero resolvable pointers anywhere is
//     rc=2, and a missing pack manifest is rc=2 — 「判不出」 is not 「绿」.
//
// The symptoms these prevent: a skill body is read VERBATIM by an agent, so a
// pointer to a renamed section is invisible until the agent acts on it; and a
// declared-but-unreferenced skill is a skill nobody ever loads.
//
// Every fixture path is namespaced (`fixture-*`) so a file that later lands in
// this repo (`lib/x.js` today, anything tomorrow) can never make a case pass or
// fail for the wrong reason — resolution walks the fixture root AND this
// checkout, so a colliding path would be judged against the wrong file.
//
// Run: node --test scripts/test-skill-pointer-validity.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkPack, checkSkillBody, orphanSkills, rootsFor } from "./check-skill-pointer-validity.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(HERE, "check-skill-pointer-validity.mjs");

/**
 * A throwaway pack at `<root>/tide/pack` — two levels below the root, like the
 * real `fleet-packs/tide/tide-coding-roles` — with a `.git` marker at `<root>`.
 * That marker is what makes `rootsFor()` treat `<root>` as the pack's own repo,
 * so a pack-relative pointer resolves the same way it does against the real
 * pack instead of only against this checkout.
 */
function fixture(t, { skills, agents = [], files = {} }) {
  const root = mkdtempSync(path.join(tmpdir(), "skill-pointer-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, ".git"), "gitdir: /nowhere\n");
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
  const pack = path.join(root, "tide", "pack");
  mkdirSync(pack, { recursive: true });
  writeFileSync(
    path.join(pack, "manifest.json"),
    JSON.stringify({ name: "fixture", skills, agents }, null, 2),
  );
  return { root, pack };
}

/**
 * Run the gate the way a user (or a CI step) would. `NODE_TEST_CONTEXT` is
 * stripped: the gate uses it to refuse to run its CLI under `node --test`, and
 * an inherited copy would make the spawned child print nothing and exit 0 —
 * a green-looking run that judged nothing.
 */
function runGate(args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const res = spawnSync(process.execPath, [GATE, ...args], { encoding: "utf8", env });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}

// ── 3.3: orphan skills are a warning, not a red ─────────────────────────────

test("a skill declared in skills[] that no role references is an ORPHAN WARNING (rc=0)", (t) => {
  const { root, pack } = fixture(t, {
    skills: [
      { name: "alpha", content: "见 `fixture-src/point.js::foo`" },
      { name: "beta", content: "全是散文，没有指针。" },
      { name: "orphan", content: "见 `fixture-src/point.js`" },
    ],
    agents: [{ id: "r1", resources: { skills: ["alpha", "beta"] } }],
    files: { "fixture-src/point.js": "export function foo() {}\n" },
  });

  // The pure judgement: names the orphan, leaves the pointers verdict alone.
  const manifest = { skills: [{ name: "alpha" }, { name: "orphan" }], agents: [{ resources: { skills: ["alpha"] } }] };
  assert.deepEqual(orphanSkills(manifest), ["orphan"]);
  assert.deepEqual(checkPack(pack, { root }).orphans, ["orphan"]);

  const run = runGate(["--pack", pack]);
  assert.equal(run.code, 0, `orphan must not be a hard red — got rc=${run.code}\n${run.out}`);
  assert.match(run.out, /! 孤儿技能「orphan」/, "the warning names the skill");
  assert.match(run.out, /警告，不判红/, "the warning says it is warn-only");
  assert.match(run.out, /1 件孤儿（警告）/, "the summary counts it without failing");
});

test("--strict-orphans upgrades the same fixture to rc=1 (the future hard gate)", (t) => {
  const { root, pack } = fixture(t, {
    skills: [
      { name: "alpha", content: "见 `fixture-src/point.js::foo`" },
      { name: "orphan", content: "见 `fixture-src/point.js`" },
    ],
    agents: [{ id: "r1", resources: { skills: ["alpha"] } }],
    files: { "fixture-src/point.js": "export function foo() {}\n" },
  });
  assert.equal(checkPack(pack, { root }).ok, true, "pointers are green; only the orphan is at issue");

  const run = runGate(["--pack", pack, "--strict-orphans"]);
  assert.equal(run.code, 1, `--strict-orphans must fail an orphan — got rc=${run.code}\n${run.out}`);
  assert.match(run.out, /✘ 孤儿技能「orphan」/);
});

test("no orphan warning when every declared skill is referenced", (t) => {
  const { root, pack } = fixture(t, {
    skills: [
      { name: "alpha", content: "见 `fixture-src/point.js::foo`" },
      { name: "beta", content: "见 `fixture-src/point.js`" },
    ],
    agents: [{ id: "r1", resources: { skills: ["alpha", "beta"] } }],
    files: { "fixture-src/point.js": "export function foo() {}\n" },
  });
  assert.deepEqual(checkPack(pack, { root }).orphans, []);
  const run = runGate(["--pack", pack]);
  assert.equal(run.code, 0);
  assert.doesNotMatch(run.out, /孤儿技能/, "a fully referenced pack gets no orphan line");
});

test("the orphan scan tolerates roles without resources / malformed skill lists", () => {
  const manifest = {
    skills: [{ name: "a" }, { name: "b" }, { name: "c" }],
    agents: [
      {},
      { resources: {} },
      { resources: { skills: "a" } }, // not an array — a manifest shape error is the validator's red, not a crash here
      { resources: { skills: ["a", 7, null] } },
    ],
  };
  assert.deepEqual(orphanSkills(manifest), ["b", "c"]);
  assert.deepEqual(orphanSkills({}), []);
  assert.deepEqual(orphanSkills(null), []);
  // A bare-name entry is still a declaration: dropping it would hide the skill
  // from the census entirely.
  assert.deepEqual(orphanSkills({ skills: ["d", { name: "e" }], agents: [] }), ["d", "e"]);
});

// ── pointer red/green: the gate can fire, and names what fired ──────────────

test("a broken pointer is red and named (file missing)", (t) => {
  const { pack } = fixture(t, {
    skills: [
      { name: "good", content: "见 `fixture-src/point.js::foo`" },
      { name: "bad", content: "见 `fixture-missing/y.js`" },
    ],
    agents: [{ id: "r1", resources: { skills: ["good", "bad"] } }],
    files: { "fixture-src/point.js": "export function foo() {}\n" },
  });
  const run = runGate(["--pack", pack]);
  assert.equal(run.code, 1);
  assert.match(run.out, /✘ bad（1 处，1 失效）/);
  assert.match(run.out, /fixture-missing\/y\.js — 文件不存在/);
});

test("a renamed section is caught — pointer rot, not just a missing file", (t) => {
  const { pack } = fixture(t, {
    skills: [{ name: "rot", content: "判据见 `fixture-doc.md::不存在的章节`" }],
    agents: [{ id: "r1", resources: { skills: ["rot"] } }],
    files: { "fixture-doc.md": "# 换了个标题\n" },
  });
  const run = runGate(["--pack", pack]);
  assert.equal(run.code, 1);
  assert.match(run.out, /fixture-doc\.md::不存在的章节 — 符号\/章节不存在/);
});

test("a declared skill with no body is red even in pack mode", (t) => {
  const { root, pack } = fixture(t, { skills: [{ name: "empty", content: "   " }], agents: [] });
  const verdict = checkPack(pack, { root });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.results[0].noBody, true);
});

// ── 「判不出」 is not 「绿」 ──────────────────────────────────────────────────

test("a pack whose skills carry zero pointers refuses to pass (rc=2, no vacuous green)", (t) => {
  const { root, pack } = fixture(t, { skills: [{ name: "p1", content: "无指针。" }], agents: [] });
  assert.equal(checkPack(pack, { root }).ok, false);

  const run = runGate(["--pack", pack]);
  assert.equal(run.code, 2);
  assert.match(run.out, /没有任何可核验指针——检查器拒绝空过/);
});

test("a missing pack manifest is rc=2 with the path, never a silent pass", () => {
  const run = runGate(["--pack", path.join(tmpdir(), "no-such-skill-pack")]);
  assert.equal(run.code, 2);
  assert.match(run.out, /找不到 pack manifest/);
});

// ── pointer shape: what counts as a pointer ────────────────────────────────

test("a bare file name in prose is skipped, but the same name WITH a section is checked", (t) => {
  const { root } = fixture(t, {
    skills: [{ name: "x", content: "noop" }],
    files: { "fixture-doc.md": "# 别的\n" },
  });
  const bare = checkSkillBody("只读本 change 的 `tasks.md`，字段见 `schema.md`", { root });
  assert.equal(bare.pointers.length, 2);
  assert.equal(bare.skipped.length, 2, "no directory = a file TYPE, not a path");
  assert.equal(bare.errors.length, 0);

  const pinned = checkSkillBody("`fixture-doc.md::不存在的章节`", { root });
  assert.equal(pinned.errors.length, 1, "a heading assertion about a named doc is always checked");
});

test("pack-relative pointers resolve against the pack's own repo root", (t) => {
  const { pack } = fixture(t, {
    skills: [{ name: "rel", content: "格式权威：`fixture-blueprints/schema.md`" }],
    files: { "fixture-blueprints/schema.md": "# schema\n" },
  });
  // Second root only exists because of the `.git` marker; this is the same
  // mechanism the real pack uses to index its own repo.
  assert.equal(rootsFor(pack).length, 2);
  const verdict = checkPack(pack, { roots: rootsFor(pack) });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.totalPointers, 1);
});
