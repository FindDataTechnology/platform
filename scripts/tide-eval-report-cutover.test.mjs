// tide-eval-report.mjs — 2026-12-28 bench_obs cutover gate
// (openspec: facet-bench-observation-client 1.8 / 1.9).
//
// Pins: while the tide_eval_v2 read face is on bench_obs (the default since the
// reconciled dual-run 108/108), `--snapshot` stops writing legacy
// tide_eval_v2_snapshots; rollback (BENCH_OBS_READ_GROUPS=legacy) resumes writes.
//
// Run: node --test scripts/tide-eval-report-cutover.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { evalReportMain } from "./tide-eval-report.mjs";
import { legacyEvalSnapshotWriteState } from "../lib/bench-obs-read-switch.js";

test("--snapshot stops legacy tide_eval_v2_snapshots writes while the bench_obs cutover is on", async () => {
  const lines = [];
  const code = await evalReportMain(["--snapshot", "--json"], {
    env: {},
    out: (s) => lines.push(String(s)),
    err: () => {},
  });
  assert.equal(code, 0);
  const out = JSON.parse(lines.join("\n"));
  assert.equal(out.stopped, "legacy_snapshot_write");
  assert.equal(out.reason, "bench_obs_cutover");
  assert.equal(out.backend, "bench_obs");
  assert.equal(out.written, 0);
  assert.equal(out.mirrored, 0);
});

test("non-json --snapshot prints the stop notice with the rollback hint", async () => {
  const lines = [];
  const code = await evalReportMain(["--snapshot"], {
    env: {},
    out: (s) => lines.push(String(s)),
    err: () => {},
  });
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /已停写 legacy tide_eval_v2_snapshots/);
  assert.match(lines.join("\n"), /BENCH_OBS_READ_GROUPS=legacy/);
});

test("legacy snapshot write gate flips with the env rollback", () => {
  assert.equal(legacyEvalSnapshotWriteState({}).stopped, true);
  assert.equal(legacyEvalSnapshotWriteState({ BENCH_OBS_READ_GROUPS: "tide_eval_v2" }).stopped, true);
  assert.equal(legacyEvalSnapshotWriteState({ BENCH_OBS_READ_GROUPS: "legacy" }).stopped, false);
  assert.equal(legacyEvalSnapshotWriteState({ BENCH_OBS_READ_GROUPS: "" }).stopped, false);
});