#!/usr/bin/env node
// cut-cold-wake-latency 4.3 — tests for the E2 before/after measurement.
//
// Two halves:
//   - the pure decision rule (median / significance / write-line parser);
//   - the real replay: one pre-E2 flow (write → host → write) must log TWO
//     patch writes, one E2 flow (dry-run → host → write) exactly ONE. That
//     deterministic 2→1 is the only part of the E2 claim that never depends
//     on machine speed; wall time is reported by the harness, not asserted.
//
// Run: node --test scripts/test-wake-e2-measure.mjs

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import {
  E2_WRITE_COUNTS,
  countPatchWriteLines,
  median,
  summarizeProfileDelta,
} from "../lib/wake-e2-measure.js";
import { makeHome, runFlow, withCleanEnv } from "./measure-wake-e2.mjs";

test("4.3: median is the middle sample (not an all-time mean)", () => {
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test("4.3: a delta inside run-to-run noise is NOT significant", () => {
  const flat = summarizeProfileDelta([100, 104, 96], [99, 103, 97]);
  assert.deepEqual(
    { significant: flat.significant, reason: flat.reason },
    { significant: false, reason: "within-noise" },
  );

  // 3ms better but the runs themselves swing 8ms: still noise.
  const small = summarizeProfileDelta([100, 105, 95], [97, 102, 93]);
  assert.equal(small.significant, false);
});

test("4.3: a delta both above the floor and above noise IS significant", () => {
  const real = summarizeProfileDelta([202, 201, 199], [102, 101, 99]);
  assert.equal(real.significant, true);
  assert.equal(real.reason, "delta-exceeds-noise");
  assert.equal(real.deltaMs, 100);
  assert.ok(real.noiseMs < real.deltaMs);
});

test("4.3: missing samples never claim a saving", () => {
  const empty = summarizeProfileDelta([], [100]);
  assert.equal(empty.significant, false);
  assert.equal(empty.reason, "missing-samples");
});

test("4.3: the writer's log line is what the write counter counts", () => {
  const lines = [
    "[dsh-profile] wrote 3 MCP server(s): fleet, cron, library → /tmp/x/profiles/platform/mcp.patch.yml",
    "[dsh-profile] reused (unchanged) 3 MCP server(s): fleet, cron, library → /tmp/x/profiles/platform/mcp.patch.yml",
    "[dsh-profile] wrote skills.patch.yml",
    "[satellite-host] not sharing satellite processes (no shareable servers)",
  ];
  assert.equal(countPatchWriteLines(lines), 2);
  assert.equal(countPatchWriteLines(["nope"]), 0);
});

test("4.3: pre-E2 flow writes the patch twice, E2 flow once", () =>
  withCleanEnv(async () => {
    for (const [flow, expected] of [["before", E2_WRITE_COUNTS.before], ["after", E2_WRITE_COUNTS.after]]) {
      const home = makeHome();
      try {
        const sample = await runFlow(flow, home);
        assert.equal(sample.writes, expected, `${flow} flow patch-write count`);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  }));
