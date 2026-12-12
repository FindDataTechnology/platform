// Probe for F14 4.1 (tide-steward-merge-card): the merge placeholder must wait
// on EVERY plan card, and the steward prompt's FIRST STEP must be the admit gate.
// Lives outside the repo on purpose: this card's file whitelist is
// scripts/tide-run-backlog.mjs only, so no in-tree test file may be added here.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const REPO = "/Users/chengsishi/finddata/paas-tide-f14b2-wt";
const CHANGE = "tide-steward-merge-card";
const { mergePlaceholderSpec, mergeCardNeeds, stewardFirstStepLine, MERGE_PLACEHOLDER_ROLE } =
  await import(`${REPO}/scripts/tide-run-backlog.mjs`);

// The same shape planCardSpecs() emits (server/tide-task-plan.js:409).
const planSpec = (id, kind) => ({ id, taskId: `bl-demo--${id}`, kind, needs: [] });

test("merge card needs = every plan card id (implement/review/verify), in plan order", () => {
  const planSpecs = [planSpec("1.1", "implement"), planSpec("2.1", "review"), planSpec("3.1", "verify"), planSpec("4.1", "implement")];
  const spec = mergePlaceholderSpec({ changeId: "demo", planSpecs });
  assert.deepEqual(spec.needs, ["1.1", "2.1", "3.1", "4.1"]);
  // Negative side: the F14 bug was a subset (implement still running) — this must not be it.
  assert.notDeepEqual(spec.needs, ["1.1"]);
  assert.equal(spec.kind, "review");
  assert.equal(spec.role, MERGE_PLACEHOLDER_ROLE);
  assert.equal(spec.merge, true);
  assert.equal(spec.taskId, "bl-demo--merge");
});

test("needs counts env-gated plan cards too — 'all' has no cls filter", () => {
  const spec = mergePlaceholderSpec({ changeId: "demo", planSpecs: [planSpec("1.1", "implement"), { ...planSpec("9.1", "verify"), cls: "env-gated" }] });
  assert.deepEqual(spec.needs, ["1.1", "9.1"]);
});

test("mergeCardNeeds dedupes and rejects an id-less spec", () => {
  assert.deepEqual(mergeCardNeeds([planSpec("1.1", "implement"), planSpec("1.1", "implement")]), ["1.1"]);
  assert.throws(() => mergeCardNeeds([{ id: "  " }]), /non-empty id/);
  assert.deepEqual(mergeCardNeeds([]), []);
});

test("FIRST STEP line: admit gate, END THE TURN, notes path, own-row exception", () => {
  const line = stewardFirstStepLine({ change: "demo", openspecRoot: "openspec", ownRowId: "bl-demo--merge" });
  // The operator's hard sentence, verbatim (no markdown between "run" and "node").
  assert.match(line, /^FIRST STEP: run node scripts\/tide\.mjs admit --change demo --json\./);
  assert.match(line, /If exit != 0: write the missing list into notes\/ and END THE TURN immediately — do not retry, do not idle\./);
  assert.match(line, /notes\/ resolves to `openspec\/changes\/demo\/notes\/`/);
  assert.match(line, /bl-demo--merge:review/);
});

test("legacy steward (no plan merge row) gets the bare rule, no own-row exception", () => {
  const line = stewardFirstStepLine({ change: "demo", openspecRoot: "openspec" });
  assert.match(line, /^FIRST STEP: run node scripts\/tide\.mjs admit --change demo --json\./);
  assert.match(line, /END THE TURN immediately — do not retry, do not idle\./);
  assert.doesNotMatch(line, /Sole exception/);
});

test("REAL DATA: this change's merge card — needs = all 4 plan ids, prompt line 2 = FIRST STEP", () => {
  const out = execFileSync(process.execPath, ["scripts/tide-run-backlog.mjs", "--changes", CHANGE, "--role", "steward", "--dry-run"], {
    cwd: REPO,
    encoding: "utf8",
    env: { ...process.env, TIDE_PLAN_DUMP: "1", TIDE_PLAN_PROMPT: "1" },
    timeout: 180000,
  });
  const rows = out.split("\n").filter((l) => l.startsWith("TIDE_PLAN ")).map((l) => JSON.parse(l.slice("TIDE_PLAN ".length)));
  const merge = rows.find((r) => r.merge);
  assert.ok(merge, "the steward round plans exactly the merge placeholder");
  assert.deepEqual(rows.map((r) => r.taskId), [`bl-${CHANGE}--merge`]);
  assert.deepEqual(merge.needs, ["1.1", "2.1", "3.1", "4.1"]);
  assert.deepEqual(merge.ledgerNeeds, ["1.1", "2.1", "3.1", "4.1"].map((id) => `bl-${CHANGE}--${id}`));
  const promptLines = String(merge.prompt).split("\n");
  assert.match(promptLines[0], new RegExp(`^MERGE OpenSpec change \`${CHANGE}\``));
  assert.match(promptLines[1], /^FIRST STEP: run node scripts\/tide\.mjs admit --change tide-steward-merge-card --json\./);
  assert.match(promptLines[1], /If exit != 0: write the missing list into notes\/ and END THE TURN immediately — do not retry, do not idle\./);
  assert.match(promptLines[1], new RegExp(`bl-${CHANGE}--merge:review`));
});
