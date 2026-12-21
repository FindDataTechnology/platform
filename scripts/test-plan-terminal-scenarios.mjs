// ── Change-level story scenarios ride only terminal implement cards ──────────
//
// Attaching every declared scenario to EVERY implement card deadlocks a change
// whose scenario tests a later card's deliverable: card 1.1 waits on A2 (which
// tests 1.2), while 1.2 needs 1.1 (measured 2026-12-21 on
// tide-interrupted-task-resume — 1.1 blocked on A2/A3, 1.2 never dispatchable).
// `terminalImplementIds` is the set that may carry them.

import test from "node:test";
import assert from "node:assert/strict";
import { terminalImplementIds, cardMayCarryChangeScenarios } from "../lib/plan-terminal.js";

const spec = (id, kind, needs = []) => ({ id, kind, needs });

test("a depended-on implement card is NOT terminal", () => {
  const specs = [spec("1.1", "implement"), spec("1.2", "implement", ["1.1"]), spec("review-verify", "review", ["1.2"])];
  assert.deepEqual(terminalImplementIds(specs), ["1.2"], "only 1.2 carries change-level scenarios");
});

test("review/verify needs never remove a terminal implement card", () => {
  // Counting review needs would leave NO terminal card (deadlock shape #2),
  // which is why the dependency set only folds implement→implement edges.
  const specs = [spec("1.1", "implement"), spec("review", "review", ["1.1"]), spec("2.1", "implement")];
  assert.deepEqual(terminalImplementIds(specs), ["1.1", "2.1"]);
});

test("several independent chains each keep their terminal card", () => {
  const specs = [
    spec("1.1", "implement"), spec("1.2", "implement", ["1.1"]),
    spec("2.1", "implement"), spec("2.2", "implement", ["2.1"]),
  ];
  assert.deepEqual(terminalImplementIds(specs), ["1.2", "2.2"]);
});

test("empty / malformed input yields no ids", () => {
  assert.deepEqual(terminalImplementIds([]), []);
  assert.deepEqual(terminalImplementIds(null), []);
  assert.deepEqual(terminalImplementIds([{ kind: "implement", needs: [] }]), []);
});

test("merge card carries change scenarios; earlier cards do not", () => {
  const specs = [spec("1.1", "implement"), spec("1.2", "implement", ["1.1"]), spec("review-verify", "review", ["1.2"])];
  assert.equal(cardMayCarryChangeScenarios("merge", specs), true);
  assert.equal(cardMayCarryChangeScenarios("1.2", specs), true);
  assert.equal(cardMayCarryChangeScenarios("1.1", specs), false, "1.1 must not wait on 1.2's deliverable");
  assert.equal(cardMayCarryChangeScenarios("review-verify", specs), false);
  assert.equal(cardMayCarryChangeScenarios("", specs), false);
});
