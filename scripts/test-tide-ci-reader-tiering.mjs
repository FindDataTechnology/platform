// Reader-tiering acceptance: the reader's card-level ci judge must use
// gate tier + relevant product tier, not the whole snapshot's red list.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import {
  changedFilesOf,
  ciRedDetailOf,
  deliveredFilesOf,
  parseChangedFiles,
  quickGreenOf,
  snapshotTierOf,
  workflowKeyOf,
} from "./tide-ci-reader.mjs";

const run = (name, conclusion, path, status = "completed") => ({ name, conclusion, path, status, runId: `r-${name}` });
const snapshot = (runs) => ({
  runs,
  failed: runs.filter((r) => r.status === "completed" && ["failure", "timed_out"].includes(r.conclusion)),
});

// 51439b6f8 shape: ci.yml green across jobs, app-build iOS red, others green.
const mixed = snapshot([
  run("CI / lint", "success", ".github/workflows/ci.yml"),
  run("CI / unit (shard 3/8)", "success", ".github/workflows/ci.yml"),
  run("Generate resources", "failure", ".github/workflows/app-build.yml"),
  run("build image", "success", ".github/workflows/image.yml"),
]);

test("workflowKeyOf: workflow path wins over job name; ci aliases normalize", () => {
  assert.equal(workflowKeyOf(run("unit (shard 3/8)", "success", ".github/workflows/ci.yml")), "ci.yml");
  assert.equal(workflowKeyOf({ name: "CI / lint", workflowName: "CI" }), "ci.yml");
  assert.equal(workflowKeyOf(run("iOS", "failure", ".github/workflows/app-build.yml")), "app-build");
  assert.equal(workflowKeyOf({ workflowName: "Image Build", name: "docker" }), "image build");
});

test("snapshotTierOf: job-level runs aggregate to workflow tiers, worst status wins", () => {
  const tier = snapshotTierOf(mixed);
  assert.equal(tier.gateTier, "green");
  assert.equal(tier.productTier["app-build"], "red");
  assert.equal(tier.productTier.image, "green");
});

test("snapshotTierOf: gate tier red even if only one ci job failed", () => {
  const tier = snapshotTierOf(snapshot([
    run("CI / lint", "success", ".github/workflows/ci.yml"),
    run("CI / unit", "failure", ".github/workflows/ci.yml"),
    run("app", "success", ".github/workflows/app-build.yml"),
  ]));
  assert.equal(tier.gateTier, "red");
});

test("quickGreenOf: app-build red does NOT block a lib card", () => {
  const verdict = quickGreenOf(mixed, ["lib/ci-tiering.mjs"]);
  assert.equal(verdict.green, true);
  assert.equal(verdict.verdict, "green");
  assert.equal(verdict.relevanceUnknown, false);
  assert.equal(verdict.productTier["app-build"], "red");
});

test("quickGreenOf: app-build red DOES block an app card", () => {
  const verdict = quickGreenOf(mixed, ["app/src/App.tsx"]);
  assert.equal(verdict.green, false);
  assert.equal(verdict.verdict, "red");
});

test("quickGreenOf: gate red blocks every card, including lib", () => {
  const checks = snapshot([
    run("CI / unit", "failure", ".github/workflows/ci.yml"),
    run("app", "success", ".github/workflows/app-build.yml"),
  ]);
  const verdict = quickGreenOf(checks, ["lib/ci-tiering.mjs"]);
  assert.equal(verdict.green, false);
  assert.equal(verdict.verdict, "red");
});

test("quickGreenOf: gate pending holds the card", () => {
  const checks = snapshot([run("CI / unit", null, ".github/workflows/ci.yml", "in_progress")]);
  const verdict = quickGreenOf(checks, ["lib/ci-tiering.mjs"]);
  assert.equal(verdict.verdict, "pending");
  assert.equal(verdict.green, false);
});

test("quickGreenOf: undeterminable relevance fails open but is counted", () => {
  const verdict = quickGreenOf(mixed, []);
  assert.equal(verdict.green, true);
  assert.equal(verdict.relevanceUnknown, true);
});

test("ciRedDetailOf: snapshot red event retains raw workflow names and unknown count", () => {
  const verdicts = [quickGreenOf(mixed, ["lib/ci-tiering.mjs"]), quickGreenOf(mixed, [])];
  const detail = ciRedDetailOf({ sha: "a".repeat(40) }, mixed, snapshotTierOf(mixed), verdicts);
  assert.equal(detail.snapshot, "a".repeat(40));
  assert.ok(detail.failed.some((f) => f.includes("Generate resources:failure")));
  assert.equal(detail.gateTier, "green");
  assert.equal(detail.productTier["app-build"], "red");
  assert.equal(detail.relevance_unknown, 1);
});

test("parseChangedFiles + changedFilesOf: real commit diff feeds relevance", () => {
  // Parse strips blank lines/whitespace; independent of which commit is HEAD.
  assert.deepEqual(parseChangedFiles("  lib/a.mjs  \n\n  scripts/b.mjs\n"), ["lib/a.mjs", "scripts/b.mjs"]);
  // changedFilesOf reads a real commit's diff — use the commit that added the
  // tiering lib, so the assertion holds regardless of HEAD being a merge.
  const sha = execFileSync("git", ["log", "-1", "--format=%H", "--", "lib/ci-tiering.mjs"], { encoding: "utf8" }).trim();
  assert.ok(sha, "ci-tiering delivery commit must exist in history");
  const files = changedFilesOf(sha);
  assert.ok(files.includes("lib/ci-tiering.mjs"), "delivery diff must be parsed without commit metadata");
  const out = execFileSync("git", ["show", "--name-only", "--format=", sha], { encoding: "utf8" });
  assert.deepEqual(files, parseChangedFiles(out));
});

test("deliveredFilesOf: a change-dir-only collected commit widens to the card's collected range", () => {
  const changeDir = "openspec/changes/tide-ci-snapshot-tiering/";
  const trail = execFileSync("git", ["log", "--format=%H", "-40", "--", changeDir], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  // Newest commit whose own diff stays inside the change dir = verifier
  // notes/spec commit (real shape here: 7ecbcec02). Its own diff is NOT the
  // delivery surface; an app card read from it would be cleared while
  // app-build is red — the exact misread this widening fixes.
  const notesOnly = trail.find((sha) => {
    const files = changedFilesOf(sha);
    return files.length > 0 && files.every((f) => f.startsWith(changeDir));
  });
  assert.ok(notesOnly, "history must retain a change-dir-only collected commit");
  assert.ok(changedFilesOf(notesOnly).every((f) => f.startsWith(changeDir)), "narrow read stays change-dir-only");
  // An older delivery commit for the same change carries the real surface.
  const delivery = trail.slice(trail.indexOf(notesOnly) + 1).find((sha) => changedFilesOf(sha).some((f) => !f.startsWith(changeDir)));
  assert.ok(delivery, "history must retain an older delivery commit");
  const base = execFileSync("git", ["rev-parse", `${delivery}^`], { encoding: "utf8" }).trim();
  const widened = deliveredFilesOf({ change_id: "tide-ci-snapshot-tiering", base_sha: base }, notesOnly);
  assert.ok(widened.some((f) => !f.startsWith(changeDir)), "range read must reach the delivery surface");
  // A normal delivery diff is already complete: keep it narrow (peers' merged
  // work must not leak into this card's relevance).
  assert.deepEqual(deliveredFilesOf({ change_id: "tide-ci-snapshot-tiering", base_sha: base }, delivery), changedFilesOf(delivery));
  // Base unknown locally → cannot widen, fall back to the narrow read.
  assert.deepEqual(deliveredFilesOf({ change_id: "tide-ci-snapshot-tiering", base_sha: "0".repeat(40) }, notesOnly), changedFilesOf(notesOnly));
});

test("deliveredFilesOf: no collected commit → no files (relevance unknown, counted)", () => {
  assert.deepEqual(deliveredFilesOf({ change_id: "tide-ci-snapshot-tiering" }, null), []);
});

test("importing the reader does not launch main() (no gh call, no exit code)", () => {
  assert.equal(process.exitCode ?? 0, 0);
});
