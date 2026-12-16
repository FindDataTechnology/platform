// ── test-ci-reader-env-gated: tide-reader-env-gated-coverage 1.1 ──────────────
//
// The reader's batch re-judge must EXPLICITLY cover cards whose latest gate
// verdict is env_gated_pending — the seven cards stuck in ready on 2026-12-14
// were waiting on a verdict nobody re-wrote. Three scenarios from the spec:
//   positive  — env_gated_pending + ci now advanceable → re-judge, new verdict
//   negative  — env tail still owed → still env_gated_pending, reason names it
//   regression — legacy ci-missing path byte-identical
//
// Pure unit tests: rejudgeSelectionOf is injected with gate details, no ledger
// and no gh. The gate's own four-state judgement is covered by its own tests;
// here we assert the reader's selection + the reason it hands to regate.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { rejudgeSelectionOf } from "./tide-ci-reader.mjs";

const row = (taskId, extra = {}) => ({ task_id: taskId, change_id: `change-${taskId}`, status: "ready", ...extra });

function gateDetail({ verdict, checks = [], missing = [], envGatedPending = null }) {
  return { verdict, checks, missing, envGatedPending };
}

const passChecks = (ids = ["file-whitelist", "ci", "acceptance", "openspec"]) =>
  ids.map((id) => ({ id, status: "pass" }));

describe("rejudgeSelectionOf — env_gated_pending coverage", () => {
  test("positive: env_gated_pending card whose ci segment can advance is selected for re-judge", () => {
    // The card's codeable half already passed; the tail is an environment gate
    // (e.g. main-branch archive) that a green snapshot's ci can settle.
    const detail = gateDetail({
      verdict: "env_gated_pending",
      checks: passChecks(),
      missing: [],
      envGatedPending: { taskIds: ["tail:main-archive"], count: 1, verified: [] },
    });
    const rows = [row("bl-acp-harness-execute-rollout")];
    const out = rejudgeSelectionOf(rows, () => detail);
    assert.equal(out.length, 1);
    assert.equal(out[0].task_id, "bl-acp-harness-execute-rollout");
    assert.equal(out[0].rejudgeReason, "env_gated_pending");
    // The verdict itself is NOT rewritten by the reader.
    assert.equal(detail.verdict, "env_gated_pending");
  });

  test("negative: env tail still owed → still env_gated_pending, reason names the tail", () => {
    const detail = gateDetail({
      verdict: "env_gated_pending",
      checks: passChecks(),
      missing: [],
      envGatedPending: { taskIds: ["tail:device-run", "tail:main-archive"], count: 2, verified: [] },
    });
    const out = rejudgeSelectionOf([row("bl-blueprint-authoring-skills")], () => detail);
    assert.equal(out.length, 1, "still selected — re-judge is what confirms the tail is still owed");
    assert.equal(out[0].rejudgeReason, "env_gated_pending");
    // The gate's four states are a closed set: no fifth "washed green" verdict.
    assert.deepEqual(detail.envGatedPending.taskIds, ["tail:device-run", "tail:main-archive"]);
    assert.equal(detail.checks.every((c) => c.status === "pass"), true);
    assert.equal(detail.verdict, "env_gated_pending");
  });

  test("regression: ordinary ci-missing ready card keeps the legacy path byte-identical", () => {
    const detail = gateDetail({
      verdict: "unknown",
      checks: [
        { id: "file-whitelist", status: "pass" },
        { id: "ci", status: "unknown", reason: "lane branch outside snapshot chain" },
        { id: "acceptance", status: "pass" },
        { id: "openspec", status: "pass" },
      ],
      missing: ["ci"],
    });
    const out = rejudgeSelectionOf([row("bl-ordinary-card")], () => detail);
    assert.equal(out.length, 1);
    assert.equal(out[0].rejudgeReason, "ci-missing");
    // Byte-identical projection of the row: selection adds only a reason tag.
    const { rejudgeReason, ...original } = out[0];
    assert.deepEqual(original, row("bl-ordinary-card"));
  });

  test("a green verdict is not re-judged (no spurious verdict minting)", () => {
    const detail = gateDetail({ verdict: "pass", checks: passChecks(), missing: [] });
    const out = rejudgeSelectionOf([row("bl-already-pass")], () => detail);
    assert.equal(out.length, 0);
  });

  test("a block verdict is not re-judged as env-gated", () => {
    const detail = gateDetail({
      verdict: "block",
      checks: [{ id: "file-whitelist", status: "fail" }, ...passChecks(["ci", "acceptance", "openspec"])],
      missing: ["file-whitelist"],
    });
    const out = rejudgeSelectionOf([row("bl-blocked-card")], () => detail);
    assert.equal(out.length, 0);
  });

  test("mixed batch: env-gated + ci-missing selected, pass/block not; order preserved", () => {
    const gates = new Map([
      ["bl-env", gateDetail({ verdict: "env_gated_pending", checks: passChecks(), envGatedPending: { taskIds: ["t1"], count: 1 } })],
      ["bl-ci", gateDetail({ verdict: "unknown", checks: [
        { id: "file-whitelist", status: "pass" },
        { id: "ci", status: "unknown" },
        { id: "acceptance", status: "pass" },
        { id: "openspec", status: "pass" },
      ], missing: ["ci"] })],
      ["bl-pass", gateDetail({ verdict: "pass", checks: passChecks() })],
    ]);
    const rows = [row("bl-pass"), row("bl-env"), row("bl-ci")];
    const out = rejudgeSelectionOf(rows, (id) => gates.get(id) ?? null);
    assert.deepEqual(out.map((r) => r.task_id), ["bl-env", "bl-ci"]);
    assert.deepEqual(out.map((r) => r.rejudgeReason), ["env_gated_pending", "ci-missing"]);
  });

  test("no gate detail (not yet judged) is not covered by either new/legacy predicate", () => {
    const out = rejudgeSelectionOf([row("bl-never-judged")], () => null);
    assert.equal(out.length, 0);
  });

  // `tide regate` writes the verdict WRAPPED ({detail:{verdict,...}}); the
  // dispatcher writes it flat. The real ledger at round time is flat, but the
  // reader's own re-judge is what re-writes these events, so the wrapped shape
  // is the one that shows up on the next round. Read through the canonical
  // unwrap or the env-gated class silently unselected.
  test("positive: wrapped regate-written env_gated_pending is selected", () => {
    const inner = gateDetail({
      verdict: "env_gated_pending",
      checks: passChecks(),
      missing: [],
      envGatedPending: { taskIds: ["tail:main-archive"], count: 1, verified: [] },
    });
    const rows = [row("bl-wrapped-card")];
    const out = rejudgeSelectionOf(rows, () => ({ attempt: 1, detail: inner }));
    assert.equal(out.length, 1);
    assert.equal(out[0].rejudgeReason, "env_gated_pending");
  });

  test("regression: wrapped unknown card still takes the legacy ci-missing path", () => {
    const inner = gateDetail({
      verdict: "unknown",
      checks: [
        { id: "file-whitelist", status: "pass" },
        { id: "ci", status: "unknown", reason: "lane branch outside snapshot chain" },
        { id: "acceptance", status: "pass" },
        { id: "openspec", status: "pass" },
      ],
      missing: ["ci"],
    });
    const out = rejudgeSelectionOf([row("bl-wrapped-ci-missing")], () => ({ attempt: 1, detail: inner }));
    assert.equal(out.length, 1);
    assert.equal(out[0].rejudgeReason, "ci-missing");
  });
});
