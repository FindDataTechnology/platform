// ── acceptance evaluator: command-succeeds both spellings (2026-12-13) ──────
//
// A card registered by an older lane carries the plan's raw `command:` key
// while the normalizer rewrites it to `target:` — the evaluator used to read
// only `target`, so 3.1's real-ledger-attention-order never executed and
// judged fail against a passing probe (admit blocked 20+ hours by a spelling).
import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateAcceptance } from "../facet/acceptance/acceptance.js";

const facts = { runCommand: true, workspace: process.cwd() };

test("command-succeeds: `command` spelling executes and passes", () => {
  const r = evaluateAcceptance([{ id: "a", kind: "command-succeeds", command: "true" }], { facts });
  assert.equal(r.machine[0].outcome, "pass");
});

test("command-succeeds: `target` spelling still executes", () => {
  const r = evaluateAcceptance([{ id: "a", kind: "command-succeeds", target: "true" }], { facts });
  assert.equal(r.machine[0].outcome, "pass");
});

test("command-succeeds: a failing command is judged fail, not skipped", () => {
  const r = evaluateAcceptance([{ id: "a", kind: "command-succeeds", command: "false" }], { facts });
  assert.equal(r.machine[0].outcome, "fail");
});
