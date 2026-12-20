// tidE-ci-reader tiering — story us-tide-reader-judges-what-matters, scenario A2.
//
// The card's `ci` check claims "THIS card's delivered CI is green", but the
// reader judged "every workflow on the snapshot is green" — a 38-minute iOS
// build held the whole repo hostage (user 2026-12-14: 「为什么不同模块的 ci
// 快照可以卡到所有的模块，这个模式设计我觉得有点问题」). These cases pin the
// tiered judge: the gate suite (ci.yml) still blocks every card, a product
// suite only blocks the cards whose delivery touches its build surface, and a
// red snapshot never disappears from the ledger.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import {
  changedFilesOf,
  chooseJudgeSnapshot,
  ciRedDetailOf,
  deliveredFilesOf,
  mergeCardRow,
  parseChangedFiles,
  quickGreenOf,
  snapshotTierOf,
  workflowKeyOf,
} from "./tide-ci-reader.mjs";

// workspace-only: 两个 git-history 形状测试依赖私有仓历史（commit 只动 change
// 目录的 verifier-notes 提交）。公开快照仓是 snapshot 提交堆叠，历史里不存在
// 这种形状——make-public-snapshot 剪枝后这两个测试结构性不可满足。
const HAS_PRIVATE_HISTORY = (() => {
  try {
    const trail = execFileSync("git", ["log", "--format=%H", "-40", "--", "openspec/changes/"], { encoding: "utf8" })
      .trim().split("\n").filter(Boolean);
    return trail.some((sha) => {
      const files = changedFilesOf(sha);
      return files.length > 0 && files.every((f) => f.startsWith("openspec/changes/"));
    });
  } catch { return false; }
})();

const run = (name, conclusion, path, status = "completed") => ({ name, conclusion, path, status, runId: `r-${name}` });
const snapshot = (runs) => ({
  runs,
  failed: runs.filter((r) => r.status === "completed" && !["success", "skipped", "neutral", "cancelled"].includes(r.conclusion)),
});

// 51439b6f8 shape: every ci.yml job green, app-build's iOS job red, image green.
const mixed = snapshot([
  run("CI / lint", "success", ".github/workflows/ci.yml"),
  run("CI / unit (shard 3/8)", "success", ".github/workflows/ci.yml"),
  run("Generate resources", "failure", ".github/workflows/app-build.yml"),
  run("build image", "success", ".github/workflows/image.yml"),
]);

test("workflowKeyOf: workflow path wins over the job name; ci aliases normalize", () => {
  // Check-run names are job-level ("unit (shard 3/8)"), so attribution must
  // come from the workflow path, never from the job name.
  assert.equal(workflowKeyOf(run("unit (shard 3/8)", "success", ".github/workflows/ci.yml")), "ci.yml");
  assert.equal(workflowKeyOf({ name: "CI / lint", workflowName: "CI" }), "ci.yml");
  assert.equal(workflowKeyOf(run("iOS", "failure", ".github/workflows/app-build.yml")), "app-build");
  assert.equal(workflowKeyOf({ workflowName: "Image Build", name: "docker" }), "image build");
  // A bare JOB name is not an attribution: "Generate resources" could belong to
  // any workflow, and filing it under a made-up key would make a gate red block
  // nobody. It must stay unattributable.
  assert.equal(workflowKeyOf({ name: "Generate resources" }), "unknown");
  assert.equal(workflowKeyOf({ name: "" }), "unknown");
});

test("snapshotTierOf: job-level runs aggregate per workflow, worst status wins", () => {
  const tier = snapshotTierOf(mixed);
  assert.equal(tier.gateTier, "green");
  assert.equal(tier.productTier["app-build"], "red");
  assert.equal(tier.productTier.image, "green");
  // A green job of the same workflow must not erase the red one (push + nightly
  // lanes land on one commit), and neither must a later green run.
  const redThenGreen = snapshotTierOf(snapshot([
    run("iOS", "failure", ".github/workflows/app-build.yml"),
    run("iOS (retry)", "success", ".github/workflows/app-build.yml"),
  ]));
  assert.equal(redThenGreen.productTier["app-build"], "red");
});

test("snapshotTierOf + quickGreenOf: one red ci.yml job is a gate red that blocks every card", () => {
  const checks = snapshot([
    run("CI / lint", "success", ".github/workflows/ci.yml"),
    run("CI / unit (shard 2/8)", "failure", ".github/workflows/ci.yml"),
    run("app", "success", ".github/workflows/app-build.yml"),
  ]);
  assert.equal(snapshotTierOf(checks).gateTier, "red");
  // The gate is the common floor: no product-tier green can buy a card out of it.
  const verdict = quickGreenOf(checks, ["lib/ci-tiering.mjs"]);
  assert.equal(verdict.green, false);
  assert.equal(verdict.verdict, "red");
});

test("snapshotTierOf: an unattributable red fails closed into the GATE tier", () => {
  // If the run metadata (workflow path/name) could not be resolved, a red must
  // not be filed under a made-up product name — that would clear every card
  // whose delivery "does not touch" it. Unknown attribution = gate = all cards.
  const tier = snapshotTierOf(snapshot([
    run("CI / lint", "success", ".github/workflows/ci.yml"),
    run("mystery job", "failure", null),
  ]));
  assert.equal(tier.gateTier, "red");
  assert.deepEqual(Object.keys(tier.productTier), []);
});

test("quickGreenOf: app-build red does NOT block a lib card (A2)", () => {
  const verdict = quickGreenOf(mixed, ["lib/ci-tiering.mjs"]);
  assert.equal(verdict.green, true);
  assert.equal(verdict.verdict, "green");
  assert.equal(verdict.relevanceUnknown, false);
  assert.equal(verdict.productTier["app-build"], "red", "the snapshot is still red — visibility is unchanged");

  // ...and the reader must actually REACH that judge. On 51439b6f8 no recent
  // snapshot was fully green (app-build red persisted across them), so the
  // graded fallback — gate tier green, product red — is the production path.
  // Without it the reader either judges a stale snapshot or nothing at all.
  const snaps = [{ sha: "newest", giteeBase: null }, { sha: "back1", giteeBase: null }];
  const picked = chooseJudgeSnapshot(snaps, { probe: () => ({ ...mixed, pending: [], notReady: false }) });
  assert.equal(picked.snap.sha, "newest", "graded fallback picks the newest usable snapshot");
  assert.equal(picked.partial, true);
  assert.equal(quickGreenOf(picked.snap.checks, ["lib/ci-tiering.mjs"]).green, true);
  assert.equal(quickGreenOf(picked.snap.checks, ["app/src/App.tsx"]).green, false);
});

test("quickGreenOf: app-build red DOES block an app card", () => {
  const verdict = quickGreenOf(mixed, ["app/src/App.tsx"]);
  assert.equal(verdict.green, false);
  assert.equal(verdict.verdict, "red");
  assert.equal(verdict.relevanceUnknown, false);
});

test("quickGreenOf: gate pending holds the card (no fail-open on unknown)", () => {
  const checks = snapshot([run("CI / unit", null, ".github/workflows/ci.yml", "in_progress")]);
  const verdict = quickGreenOf(checks, ["lib/ci-tiering.mjs"]);
  assert.equal(verdict.verdict, "pending");
  assert.equal(verdict.green, false);
});

test("quickGreenOf: undeterminable relevance fails open but is COUNTED", () => {
  const verdict = quickGreenOf(mixed, []);
  assert.equal(verdict.green, true, "fail-open: no changed_files record must not block");
  assert.equal(verdict.relevanceUnknown, true, "…and the fallback is visible, never silent");
});

test("ciRedDetailOf: the snapshot red keeps raw check-run names, tiers and the unknown count", () => {
  const verdicts = [quickGreenOf(mixed, ["lib/ci-tiering.mjs"]), quickGreenOf(mixed, [])];
  const detail = ciRedDetailOf({ sha: "a".repeat(40) }, mixed, snapshotTierOf(mixed), verdicts);
  assert.equal(detail.snapshot, "a".repeat(40));
  assert.ok(detail.failed.includes("Generate resources:failure"), "raw failing check-run name survives tiering");
  assert.equal(detail.gateTier, "green");
  assert.equal(detail.productTier["app-build"], "red");
  assert.equal(detail.relevance_unknown, 1);
});

test("changedFilesOf: a real commit's diff feeds relevance (git show --name-only, no metadata lines)", () => {
  assert.deepEqual(parseChangedFiles("  lib/a.mjs  \n\n  scripts/b.mjs\n"), ["lib/a.mjs", "scripts/b.mjs"]);
  assert.deepEqual(changedFilesOf(null), []);
  // Use the commit that added the tiering lib: stable regardless of HEAD.
  const sha = execFileSync("git", ["log", "-1", "--format=%H", "--", "lib/ci-tiering.mjs"], { encoding: "utf8" }).trim();
  assert.ok(sha, "the ci-tiering delivery commit must exist in history");
  const files = changedFilesOf(sha);
  assert.ok(files.includes("lib/ci-tiering.mjs"), "delivery diff parsed without commit metadata");
  assert.deepEqual(files, parseChangedFiles(execFileSync("git", ["show", "--name-only", "--format=", sha], { encoding: "utf8" })));
});

test("deliveredFilesOf: a change-dir-only commit widens to the collected range; a delivery stays narrow", (t) => {
  if (!HAS_PRIVATE_HISTORY) return t.skip("public snapshot lacks private-repo commit shapes");
  const changeId = "tide-ci-snapshot-tiering";
  const changeDir = `openspec/changes/${changeId}/`;
  const trail = execFileSync("git", ["log", "--format=%H", "-40", "--", changeDir], { encoding: "utf8" })
    .trim().split("\n").filter(Boolean);
  // Newest commit whose OWN diff stays inside the change dir = a verifier-notes
  // / tasks tick commit. Read as a delivery it would say "nothing outside
  // openspec/ changed", which would clear an app card while app-build is red.
  const notesOnly = trail.find((sha) => {
    const files = changedFilesOf(sha);
    return files.length > 0 && files.every((f) => f.startsWith(changeDir));
  });
  assert.ok(notesOnly, "history must retain a change-dir-only commit");
  assert.ok(changedFilesOf(notesOnly).every((f) => f.startsWith(changeDir)), "the narrow read stays change-dir-only");
  // An older commit in the change's collected range carries the real surface.
  const delivery = trail.slice(trail.indexOf(notesOnly) + 1)
    .find((sha) => changedFilesOf(sha).some((f) => !f.startsWith(changeDir)));
  assert.ok(delivery, "history must retain an older delivery commit");
  const base = execFileSync("git", ["rev-parse", `${delivery}^`], { encoding: "utf8" }).trim();
  const widened = deliveredFilesOf({ change_id: changeId, base_sha: base }, notesOnly);
  assert.ok(widened.some((f) => !f.startsWith(changeDir)), "range read must reach the delivery surface");
  // A normal delivery diff is already complete: keep it narrow, so a peer's
  // merged work never leaks into this card's relevance.
  assert.deepEqual(
    deliveredFilesOf({ change_id: changeId, base_sha: base }, delivery),
    changedFilesOf(delivery),
  );
  // Base not in this clone → cannot widen, fall back to the narrow read.
  assert.deepEqual(
    deliveredFilesOf({ change_id: changeId, base_sha: "0".repeat(40) }, notesOnly),
    changedFilesOf(notesOnly),
  );
  // No delivery sha at all → no files → relevance unknown (fail-open, counted).
  assert.deepEqual(deliveredFilesOf({ change_id: changeId }, null), []);
});

test("mergeCardRow: the ci_red detail judges the full task, never the bare ledger row", (t) => {
  if (!HAS_PRIVATE_HISTORY) return t.skip("public snapshot lacks private-repo commit shapes");
  // judgeableTaskIds selects only (task_id, change_id). On that bare row
  // deliveredFilesOf has no base_sha to widen with, so a change-dir-only
  // collected commit reads as "this delivery touched nothing outside
  // openspec/" — reported `green`, relevance_unknown 0 (silent), for exactly
  // the cards the loop then holds on their real surface. Same snapshot, two
  // answers: the detail must ride the same merge the judge uses.
  const changeId = "tide-ci-snapshot-tiering";
  const changeDir = `openspec/changes/${changeId}/`;
  const trail = execFileSync("git", ["log", "--format=%H", "-40", "--", changeDir], { encoding: "utf8" })
    .trim().split("\n").filter(Boolean);
  const notesOnly = trail.find((sha) => {
    const files = changedFilesOf(sha);
    return files.length > 0 && files.every((f) => f.startsWith(changeDir));
  });
  const delivery = trail.slice(trail.indexOf(notesOnly) + 1)
    .find((sha) => changedFilesOf(sha).some((f) => !f.startsWith(changeDir)));
  assert.ok(notesOnly && delivery, "history must retain both shapes");
  const base = execFileSync("git", ["rev-parse", `${delivery}^`], { encoding: "utf8" }).trim();

  const bare = { task_id: "bl-tide-ci-snapshot-tiering--1.2", change_id: changeId };
  const bareFiles = deliveredFilesOf(bare, notesOnly);
  assert.ok(bareFiles.every((f) => f.startsWith(changeDir)), "the bare row cannot widen — the silent-green shape");

  const merged = mergeCardRow(bare, { change_id: changeId, base_sha: base, card: { source: { tide: {} } } });
  assert.equal(merged.task_id, bare.task_id, "the row still names the card being judged");
  assert.equal(merged.taskId, bare.task_id);
  assert.equal(merged.change_id, changeId);
  assert.equal(merged.base_sha, base, "the widening base comes from the full task");
  assert.deepEqual(merged.card, { source: { tide: {} } }, "card.source.tide survives for the deliverySha read");
  const mergedFiles = deliveredFilesOf(merged, notesOnly);
  assert.ok(mergedFiles.some((f) => !f.startsWith(changeDir)), "the merged row widens to the delivered surface");
  // The base is what makes the widening fire: drop it and the read collapses
  // back to the narrow one — that collapse is the bug this test pins.
  assert.deepEqual(deliveredFilesOf({ ...merged, base_sha: null }, notesOnly), bareFiles);

  // Why it matters: a "touched nothing" read is not a verdict, it is a missing
  // fact. If the delivered surface HAD been app/**, bare says green, merged red.
  assert.equal(quickGreenOf(mixed, [`${changeDir}tasks.yaml`]).green, true);
  assert.equal(quickGreenOf(mixed, ["app/src/App.tsx"]).green, false);

  // An unreadable task leaves the row bare → the card is counted as unknown,
  // never silently promoted to green.
  assert.deepEqual(mergeCardRow(bare, null), bare);
  assert.deepEqual(mergeCardRow({ change_id: "c" }, undefined), { change_id: "c" });
});
