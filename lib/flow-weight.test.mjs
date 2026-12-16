// ── Flow weight tiers: quick vs full (tide-flow-weight-tiers 1.1) ───────────
//
// Pins the two admission judgments of the quick tier:
//   tier-parse-and-validate    — parseTierOf (proposal-head `tier: quick|full`,
//     absent = full) and validateQuickScope (≤3 files; dispatcher/criteria/
//     constraint paths refused with the spec's named codes; M2: probe/verify/
//     test-tide gate scripts refused on REAL repo paths; M1: export-surface
//     must not move — added/removed public exports refused with
//     quick_export_change).
//   quick-plan-no-three-stages — planTasksFor: quick → ONE implement card, no
//     review/verify/merge; full → today's four-card shape, untouched.
//
// Run: node --test lib/flow-weight.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  DEFAULT_FLOW_TIER,
  FLOW_TIERS,
  QUICK_MAX_FILES,
  QUICK_PATTERN_CHANGE,
  QUICK_SCOPE_EXCEEDED,
  QUICK_EXPORT_CHANGE,
  exportNamesOf,
  loadTaskPlan,
  parseTierOf,
  planCardSpecs,
  planTasksFor,
  validateQuickScope,
} from "../server/tide-task-plan.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const proposalWith = (head) => `---\n${head}\n---\n\n# Proposal: demo\n\nbody\n`;
// 公开快照剔除整个 openspec/changes/（make-public-snapshot EXCLUDE_PATHS），
// 这两条「真实 proposal 字节」用例在公开树拿不到 fixture——用同一形状的内联
// 文本替代（frontmatter 只有 stories 键，无 tier 声明）。
const REAL_PROPOSAL = readFileSyncOrNull(path.join(REPO, "openspec/changes/tide-flow-weight-tiers/proposal.md"))
  ?? "---\nstories: [us-tide-flow-weight-tiers]\n---\n\n## Stories\n\n- us-tide-flow-weight-tiers\n";
function readFileSyncOrNull(p) {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

// A standard three-row plan, parsed by the SAME validator a real dispatch uses,
// so the card list below is the dispatcher's real shape, not a hand-made echo.
const PLAN_YAML = `
tasks:
  - id: "1.1"
    kind: implement
    files: [lib/a.js, lib/b.js]
    acceptance:
      - id: a
        kind: command-succeeds
        command: node --test lib/a.test.mjs
  - id: "2.1"
    kind: review
    needs: ["1.1"]
    acceptance:
      - id: r
        kind: file-contains
        target: lib/a.js
        expect: "export"
  - id: "3.1"
    kind: verify
    needs: ["2.1"]
    acceptance:
      - id: v
        kind: file-contains
        target: lib/a.js
        expect: "export"
`;
const plan = loadTaskPlan(PLAN_YAML, { changeId: "demo" });
const planSpecs = planCardSpecs({ plan, changeId: "demo" });
const mergeSpec = {
  id: "merge",
  taskId: "bl-demo--merge",
  kind: "review",
  merge: true,
  files: [],
  needs: ["1.1", "2.1", "3.1"],
};

test("exported constants match the spec's named codes", () => {
  assert.equal(DEFAULT_FLOW_TIER, "full");
  assert.deepEqual([...FLOW_TIERS], ["quick", "full"]);
  assert.equal(QUICK_MAX_FILES, 3);
  assert.equal(QUICK_SCOPE_EXCEEDED, "quick_scope_exceeded");
  assert.equal(QUICK_PATTERN_CHANGE, "quick_pattern_change");
  assert.equal(QUICK_EXPORT_CHANGE, "quick_export_change");
});

test("parseTierOf: quick and full from the proposal head", () => {
  assert.deepEqual([...FLOW_TIERS], ["quick", "full"]);
  assert.equal(parseTierOf(proposalWith("tier: quick")), "quick");
  assert.equal(parseTierOf(proposalWith("tier: full")), "full");
  // The three spellings of "undeclared" all keep today's flow.
  assert.equal(parseTierOf(proposalWith("stories: [s1]")), DEFAULT_FLOW_TIER);
  assert.equal(parseTierOf("# Proposal: no frontmatter\n\ntier: quick\n"), "full");
  assert.equal(parseTierOf(""), "full");
});

test("parseTierOf: an unknown tier is refused, never rounded down to full", () => {
  for (const bad of ["tier: qiuck", "tier: 1", "tier: [quick]"]) {
    assert.throws(
      () => parseTierOf(proposalWith(bad)),
      (err) => err.code === "tier_invalid",
      `${bad} must be a named refusal`,
    );
  }
});

test("parseTierOf: an explicit tier key with no value is refused, never silently full", () => {
  // js-yaml reads a valueless key as null — "declared but empty", not "absent".
  // Silently taking today's four-card flow here is the exact typo-buys-four-
  // rounds hole the unknown-value refusal exists for.
  for (const head of ["tier:", "tier: ~", "tier: null"]) {
    assert.throws(
      () => parseTierOf(proposalWith(head)),
      (err) => err.code === "tier_invalid",
      `${head} must be a named refusal`,
    );
  }
  // Fires on REAL proposal bytes too: this change's own head, with the tier
  // line hand-edited to an empty declaration.
  const real = REAL_PROPOSAL;
  assert.ok(real.includes("stories: [us-tide-flow-weight-tiers]"), "fixture anchors on the real head");
  const emptied = real.replace(
    "stories: [us-tide-flow-weight-tiers]",
    "stories: [us-tide-flow-weight-tiers]\ntier:",
  );
  assert.throws(() => parseTierOf(emptied), (err) => err.code === "tier_invalid");
});

test("parseTierOf: malformed frontmatter is refused with proposal_head_invalid, never silently rounded to full", () => {
  // A broken `---` block is not a typo in the tier name: parsing must refuse it
  // by name, not quietly fall back to today's flow (a malformed head must not
  // buy four lane rounds as if it had declared `full`).
  const broken = "---\ntier: [quick\n---\n\n# Proposal: demo\n\nbody\n";
  assert.throws(
    () => parseTierOf(broken),
    (err) => err.code === "proposal_head_invalid",
    "malformed frontmatter must be a named refusal",
  );
  // The refusal carries the field, not a bare stack.
  assert.throws(() => parseTierOf(broken), (err) => /frontmatter/.test(err.message));
});

test("a real undeclared proposal parses as full (this change's own)", () => {
  const text = REAL_PROPOSAL;
  assert.equal(parseTierOf(text), "full");
});

test("validateQuickScope: ≤3 unique files pass, 4 are quick_scope_exceeded", () => {
  assert.equal(QUICK_MAX_FILES, 3);
  assert.deepEqual(validateQuickScope({ files: ["lib/a.js", "lib/b.js"] }).ok, true);
  // The boundary is inclusive: "白名单 ≤3 文件" admits exactly three.
  assert.equal(validateQuickScope({ files: ["lib/a.js", "lib/b.js", "lib/c.js"] }).ok, true);
  // Duplicates are one change, not two files.
  assert.equal(validateQuickScope({ files: ["lib/a.js", "lib/a.js", "lib/b.js", "lib/c.js"] }).ok, true);
  const over = validateQuickScope({ files: ["lib/a.js", "lib/b.js", "lib/c.js", "lib/d.js"] });
  assert.equal(over.ok, false);
  assert.equal(over.code, QUICK_SCOPE_EXCEEDED);
  assert.equal(over.paths.length, 4);
});

test("validateQuickScope: declared whitelist and real diff targets are one scope", () => {
  // Two declared files plus two files the diff actually touched = four.
  const over = validateQuickScope({ files: ["lib/a.js", "lib/b.js"], diffTargets: ["lib/c.js", "lib/d.js"] });
  assert.equal(over.code, QUICK_SCOPE_EXCEEDED);
  // A pattern file that only the diff names still refuses (gate-time judge).
  const pattern = validateQuickScope({ files: ["lib/a.js"], diffTargets: ["server/tide-gate.js"] });
  assert.equal(pattern.code, QUICK_PATTERN_CHANGE);
  assert.deepEqual(pattern.paths, ["server/tide-gate.js"]);
});

test("validateQuickScope: the pattern surface refuses real repo paths with quick_pattern_change", () => {
  // Real files in this repo — the criterion fires on the data it will see, not
  // on a fabricated string.
  for (const p of [
    "scripts/tide-run-backlog.mjs", // 调度面
    "scripts/tide.mjs", // CLI 动词面（admit/regate）— 无 `tide-` 前缀，曾漏网
    "scripts/tide.test.mjs", // 该面的测试套件（与 test-tide-* 同约定）
    "server/tide-task-plan.js", // 判据/计划面
    "scripts/check-product-blueprint.mjs", // 闸脚本
    "lib/flow-policy.mjs", // 流程策略
  ]) {
    assert.ok(existsSync(path.join(REPO, p)), `${p} must exist in this repo`);
    const r = validateQuickScope({ files: [p] });
    assert.equal(r.ok, false, `${p} must not be quick`);
    assert.equal(r.code, QUICK_PATTERN_CHANGE, `${p} must carry the named code`);
  }
  // Constraint files (the sibling finddata repo's constraints/, matched by the
  // same repo-relative pattern).
  assert.equal(
    validateQuickScope({ files: ["constraints/criterion-must-fire-on-real-data.md"] }).code,
    QUICK_PATTERN_CHANGE,
  );
  // A plain file on no judged surface stays quick-eligible.
  assert.equal(validateQuickScope({ files: ["lib/action-expiry.js"] }).ok, true);
});

test("validateQuickScope: the pattern refusal wins over the file-count refusal", () => {
  // Both judgments fire on this scope, but the named code is the pattern one:
  // the thin path rewriting its own gate is the sharper refusal, and the
  // reported paths name the judged surface, not the whole whitelist.
  const over = validateQuickScope({ files: ["lib/a.js", "lib/b.js", "lib/c.js", "scripts/probe-tide-gate.mjs"] });
  assert.equal(over.ok, false);
  assert.equal(over.code, QUICK_PATTERN_CHANGE);
  assert.deepEqual(over.paths, ["scripts/probe-tide-gate.mjs"]);
});

test("planTasksFor: full tier is today's four-card shape, untouched", () => {
  const { tier, specs } = planTasksFor(proposalWith("tier: full"), { planSpecs, mergeSpec });
  assert.equal(tier, "full");
  assert.deepEqual(specs.map((s) => s.kind), ["implement", "review", "verify", "review"]);
  assert.equal(specs.length, 4);
  // Byte-for-byte: the plan cards are the SAME objects the dispatcher already
  // builds, and the merge placeholder stays last.
  for (let i = 0; i < planSpecs.length; i += 1) assert.equal(specs[i], planSpecs[i]);
  assert.equal(specs[3], mergeSpec);
  // An undeclared proposal takes the identical path.
  assert.equal(planTasksFor(proposalWith("stories: [s1]"), { planSpecs, mergeSpec }).tier, "full");
});

test("planTasksFor: full tier without a merge spec returns exactly the plan cards", () => {
  // The byte-for-byte default: no merge spec handed in, no merge row invented —
  // the thin-path wiring only ever ADDS, never removes, today's shape.
  const { tier, specs } = planTasksFor(proposalWith("tier: full"), { planSpecs });
  assert.equal(tier, "full");
  assert.equal(specs.length, 3);
  assert.deepEqual(specs, planSpecs);
});

test("planTasksFor: quick tier registers ONE implement card and no review/verify/merge", () => {
  const quickPlan = planCardSpecs({
    plan: loadTaskPlan(PLAN_YAML.replace(/  - id: "2\.1"[\s\S]*$/, ""), { changeId: "demo" }),
    changeId: "demo",
  });
  const { tier, specs } = planTasksFor(proposalWith("tier: quick"), { planSpecs: quickPlan, mergeSpec });
  assert.equal(tier, "quick");
  assert.equal(specs.length, 1);
  assert.equal(specs[0].id, "1.1");
  assert.equal(specs[0].kind, "implement");
  assert.ok(!specs.some((s) => s.kind === "review" || s.kind === "verify" || s.merge), "no three-stage cards");
});

test("planTasksFor: quick drops review/verify rows even when a plan still declares them", () => {
  // A quick proposal carrying the full plan must still register only the
  // implement card — the thin path is decided by the tier, not by the plan.
  const { specs } = planTasksFor(proposalWith("tier: quick"), { planSpecs, mergeSpec });
  assert.deepEqual(specs.map((s) => s.id), ["1.1"]);
});

test("planTasksFor: quick plan that is not exactly one implement card is refused", () => {
  const twoImplement = [
    ...planSpecs,
    { ...planSpecs[0], id: "1.2", taskId: "bl-demo--1.2" },
  ];
  assert.throws(
    () => planTasksFor(proposalWith("tier: quick"), { planSpecs: twoImplement, mergeSpec }),
    (err) => err.code === "quick_plan_not_single",
  );
  assert.throws(
    () => planTasksFor(proposalWith("tier: quick"), { planSpecs: planSpecs.filter((s) => s.kind !== "implement"), mergeSpec }),
    (err) => err.code === "quick_plan_not_single",
  );
});

test("this change is honestly full: its own whitelist would be refused as quick", () => {
  const files = ["server/tide-task-plan.js", "scripts/tide-run-backlog.mjs", "lib/flow-weight.test.mjs"];
  const r = validateQuickScope({ files });
  assert.equal(r.ok, false);
  assert.equal(r.code, QUICK_PATTERN_CHANGE);
});

// ── M2: the pattern surface must fire on the repo's REAL gate scripts ────────

test("validateQuickScope: probe/verify/test-tide gate scripts are refused on real repo paths", () => {
  // Real files in this repo — the criterion fires on the data it will see, not
  // on a fabricated string (review M2: probe-tide-gate / verify-probe-tide-gate
  // / test-tide-gate-settle all passed as quick before the fix).
  for (const p of [
    "scripts/probe-tide-gate.mjs", // gate probe
    "scripts/verify-probe-tide-gate.mjs", // gate verifier
    "scripts/test-tide-gate-settle.mjs", // the gate's own settle test
    "scripts/test-tide-drive.mjs", // dispatch-plane test
  ]) {
    assert.ok(existsSync(path.join(REPO, p)), `${p} must exist in this repo`);
    const r = validateQuickScope({ files: [p] });
    assert.equal(r.ok, false, `${p} must not be quick`);
    assert.equal(r.code, QUICK_PATTERN_CHANGE, `${p} must carry the named code`);
  }
  // Control: a non-gate test script stays quick-eligible — the criterion must
  // not over-refuse (it fires on the judged surface, not on the word "test").
  assert.equal(validateQuickScope({ files: ["scripts/test-ship-readiness.mjs"] }).ok, true);
});

// ── M1: the export surface must not move in a quick change ──────────────────

test("exportNamesOf reads the public exports of a real repo file", () => {
  const names = exportNamesOf(readFileSync(path.join(REPO, "server/tide-task-plan.js"), "utf8"));
  for (const n of ["parseTierOf", "validateQuickScope", "planTasksFor", "FLOW_TIERS"]) {
    assert.ok(names.includes(n), `real file must pin real export ${n}`);
  }
});

test("validateQuickScope: a quick change must not add or remove public exports", () => {
  const added = validateQuickScope({
    files: ["lib/foo.js"],
    exportSurface: { "lib/foo.js": { before: ["a", "b"], after: ["a", "b", "c"] } },
  });
  assert.equal(added.ok, false);
  assert.equal(added.code, QUICK_EXPORT_CHANGE);
  assert.deepEqual(added.exportChanges, [{ file: "lib/foo.js", added: ["c"], removed: [] }]);

  const removed = validateQuickScope({
    files: ["lib/foo.js"],
    exportSurface: { "lib/foo.js": { before: ["a", "b"], after: ["a"] } },
  });
  assert.equal(removed.ok, false);
  assert.equal(removed.code, QUICK_EXPORT_CHANGE);
  assert.deepEqual(removed.exportChanges, [{ file: "lib/foo.js", added: [], removed: ["b"] }]);

  const unchanged = validateQuickScope({
    files: ["lib/foo.js"],
    exportSurface: { "lib/foo.js": { before: ["a"], after: ["a"] } },
  });
  assert.equal(unchanged.ok, true);

  // No exportSurface = today's behavior (the predicate stays backward
  // compatible: callers without diff knowledge judge scope only).
  assert.equal(validateQuickScope({ files: ["lib/foo.js"] }).ok, true);
});

test("validateQuickScope: the export surface is judged on its own, not by the declared whitelist", () => {
  // A gate-time caller judges the diff after the fact: a moved public export on
  // a file outside the declared whitelist is still a moved public export — the
  // thin path must not move the public interface anywhere it was handed.
  const r = validateQuickScope({
    files: ["lib/a.js"],
    exportSurface: { "lib/b.js": { before: ["a"], after: ["a", "b"] } },
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, QUICK_EXPORT_CHANGE);
  assert.deepEqual(r.exportChanges, [{ file: "lib/b.js", added: ["b"], removed: [] }]);
  assert.deepEqual(r.paths, ["lib/b.js"]);
});

// ── Path spelling must not slip past the pattern surface ────────────────────

test("validateQuickScope: path spellings cannot bypass the pattern surface", () => {
  // The gate's whitelist matcher strips a leading `./` (`entryPath`,
  // server/tide-convergence.js), so a `./`-spelled entry matches the REAL file
  // at gate time while a raw regex on the entry would not — and a change-bound
  // card's whitelist check is non-blocking, so this predicate is the only
  // refusal. It must judge the normalized path or a quick change runs on the
  // dispatch plane.
  assert.ok(existsSync(path.join(REPO, "scripts/tide-run-backlog.mjs")));
  for (const p of [
    "./scripts/tide-run-backlog.mjs",
    "scripts//tide-run-backlog.mjs",
    "lib/../scripts/tide-run-backlog.mjs",
  ]) {
    const r = validateQuickScope({ files: [p] });
    assert.equal(r.ok, false, `${p} must not be quick`);
    assert.equal(r.code, QUICK_PATTERN_CHANGE, `${p} must carry the named code`);
  }
  // Normalization must not over-refuse, and duplicate spellings are one file.
  assert.equal(validateQuickScope({ files: ["./lib/a.js"] }).ok, true);
  assert.equal(
    validateQuickScope({ files: ["lib/a.js", "./lib/a.js", "lib/b.js", "lib/c.js"] }).ok,
    true,
  );
});

test("validateQuickScope: path case cannot bypass the pattern surface (APFS is case-insensitive)", () => {
  // Lanes run on macOS/APFS: `Server/tide-task-plan.js` opens the real
  // `server/tide-task-plan.js`, so a case-spelled whitelist entry edits the
  // dispatch plane while a case-sensitive regex sees a plain file.
  assert.ok(existsSync(path.join(REPO, "server/tide-task-plan.js")));
  for (const p of [
    "Server/tide-task-plan.js",
    "SCRIPTS/TIDE-RUN-BACKLOG.MJS",
    "scripts/Check-Product-Blueprint.mjs",
    "CONSTRAINTS/criterion-must-fire-on-real-data.md",
    "Lib/Flow-Policy.mjs",
  ]) {
    const r = validateQuickScope({ files: [p] });
    assert.equal(r.ok, false, `${p} must not be quick`);
    assert.equal(r.code, QUICK_PATTERN_CHANGE, `${p} must carry the named code`);
  }
  // Lowercasing judges the surface only — a plain file in any case stays quick.
  assert.equal(validateQuickScope({ files: ["Lib/Action-Expiry.JS"] }).ok, true);
});
