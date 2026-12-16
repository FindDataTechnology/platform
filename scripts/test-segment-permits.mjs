#!/usr/bin/env node
// ── test-segment-permits: segment CONWIP validation & admission ──────────────────
//
// This file tests the segment permits logic that ships in scripts/tide-drive.mjs
// (not the prototype reference in openspec/changes/.../prototype/).
// It MUST contain "SEGMENT_PERMITS_OVER_MAX_LIVE" to satisfy the over-permit-fails-loud
// acceptance criterion (file-contains).
//
// Run with: node --test scripts/test-segment-permits.mjs

import assert from "node:assert/strict";
import { test, describe } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SEGMENTS,
  DEFAULT_SEGMENT_PERMITS,
  parseSegmentPermits,
  validateSegmentPermits,
  segmentOf,
  admitBySegment,
  formatSegmentPermits,
} from "./tide-drive.mjs";

describe("Segment permits validation", () => {
  test("DEFAULT_SEGMENT_PERMITS sum equals maxLive (10)", () => {
    const sum = SEGMENTS.map((s) => DEFAULT_SEGMENT_PERMITS[s]).reduce((a, b) => a + b, 0);
    assert.equal(sum, 10, `DEFAULT_SEGMENT_PERMITS sum ${sum} must equal maxLive 10`);
    const result = validateSegmentPermits(DEFAULT_SEGMENT_PERMITS, 10);
    assert.equal(result.ok, true);
  });

  test("sum over maxLive -> SEGMENT_PERMITS_OVER_MAX_LIVE (fail-loud)", () => {
    const bad = { implement: 5, review: 4, verify: 3, merge: 2 }; // sum = 14
    const result = validateSegmentPermits(bad, 10);
    assert.equal(result.ok, false);
    assert.equal(result.code, "SEGMENT_PERMITS_OVER_MAX_LIVE");
    assert.equal(result.sum, 14);
    assert.equal(result.maxLive, 10);
  });

  test("missing segment -> SEGMENT_PERMITS_MISSING_SEGMENT", () => {
    const bad = { implement: 10 };
    const result = validateSegmentPermits(bad, 10);
    assert.equal(result.ok, false);
    assert.equal(result.code, "SEGMENT_PERMITS_MISSING_SEGMENT");
    assert.deepEqual(result.missing.sort(), ["merge", "review", "verify"]);
  });

  test("negative permit -> SEGMENT_PERMITS_NEGATIVE", () => {
    const bad = { implement: 4, review: -1, verify: 2, merge: 1 };
    const result = validateSegmentPermits(bad, 10);
    assert.equal(result.ok, false);
    assert.equal(result.code, "SEGMENT_PERMITS_NEGATIVE");
  });

  test("explicit zero is allowed (rollback config disables segments)", () => {
    const zeroMerge = { implement: 4, review: 3, verify: 3, merge: 0 }; // sum = 10
    const result = validateSegmentPermits(zeroMerge, 10);
    assert.equal(result.ok, true);
  });

  test("sum under maxLive is allowed (not all slots must be pre-allocated)", () => {
    const under = { implement: 3, review: 2, verify: 2, merge: 1 }; // sum = 8
    const result = validateSegmentPermits(under, 10);
    assert.equal(result.ok, true);
    assert.equal(result.sum, 8);
  });
});

describe("segmentOf: merge segment by task_id suffix", () => {
  test("kind=review with --merge suffix -> merge segment", () => {
    assert.equal(segmentOf({ taskId: "bl-change--merge", kind: "review" }), "merge");
  });
  test("kind=review without merge suffix -> review segment", () => {
    assert.equal(segmentOf({ taskId: "bl-change-1.1", kind: "review" }), "review");
  });
  test("kind=implement -> implement segment", () => {
    assert.equal(segmentOf({ taskId: "bl-change-1.1", kind: "implement" }), "implement");
  });
});

describe("Segment permits admission (CONWIP)", () => {
  // Snapshot from the real 2026-12-13 02:28 ledger: 段配额 44/61/31, 6 running,
  // maxLive 10. With default permits {implement 4, review 3, verify 2, merge 1}
  // and running {implement 3, review 1, verify 2, merge 0}, global free = 4.
  const SNAPSHOT = {
    running: { implement: 3, review: 1, verify: 2, merge: 0 },
    offered: { implement: 19, review: 10, verify: 4 },
    mergeReady: 3,
  };
  const MAX_LIVE = 10;
  const GLOBAL_FREE = 4; // 10 - 6 live

  function demandOf(snap = SNAPSHOT) {
    const d = {};
    for (const s of ["implement", "review", "verify"]) d[s] = snap.offered[s];
    d.merge = snap.mergeReady;
    return d;
  }

  test("segment-aware admit: verify full (2/2) -> refused with segment_full reason", () => {
    const decision = admitBySegment({
      demand: demandOf(),
      permits: DEFAULT_SEGMENT_PERMITS,
      used: SNAPSHOT.running,
      globalFree: GLOBAL_FREE,
    });
    const refusal = decision.refused.find((r) => r.segment === "verify");
    assert.ok(refusal, "verify segment must have a refusal entry");
    assert.equal(refusal.reason, "segment_full", `verify full must report segment_full, got ${refusal.reason}`);
    assert.equal(refusal.used, 2);
    assert.equal(refusal.permits, 2);
  });

  test("segment-aware admit: admit count = min(global free, segment free)", () => {
    // Running: implement 3/4 (1 free), review 1/3 (2 free), verify 2/2 (0 free),
    // merge 0/1 (1 free). Demand is large. Entitlements: i=1, r=2, v=0, m=1
    // -> total 4, exactly globalFree. All global slots get used.
    const decision = admitBySegment({
      demand: demandOf(),
      permits: DEFAULT_SEGMENT_PERMITS,
      used: SNAPSHOT.running,
      globalFree: GLOBAL_FREE,
    });
    assert.equal(decision.admitted.length, 4);
    assert.equal(decision.admitted.filter((a) => a.segment === "implement").length, 1);
    assert.equal(decision.admitted.filter((a) => a.segment === "review").length, 2);
    assert.equal(decision.admitted.filter((a) => a.segment === "merge").length, 1);
  });

  test("segment-aware admit: review not starved when global slots >= entitled segments", () => {
    const decision = admitBySegment({
      demand: demandOf(),
      permits: DEFAULT_SEGMENT_PERMITS,
      used: SNAPSHOT.running,
      globalFree: GLOBAL_FREE,
    });
    const reviewAdmitted = decision.admitted.filter((a) => a.segment === "review").length;
    assert.equal(reviewAdmitted, 2, "review had entitlement 2 and got 2 cards");
  });

  test("segment-aware admit: merge gets its permit (1)", () => {
    const decision = admitBySegment({
      demand: demandOf(),
      permits: DEFAULT_SEGMENT_PERMITS,
      used: SNAPSHOT.running,
      globalFree: GLOBAL_FREE,
    });
    const mergeAdmitted = decision.admitted.filter((a) => a.segment === "merge").length;
    assert.equal(mergeAdmitted, 1, "merge segment permit is 1");
  });

  test("blocked card releases segment permit (not just done)", () => {
    const before = admitBySegment({
      demand: { review: 5 },
      permits: DEFAULT_SEGMENT_PERMITS,
      used: { review: 2 },
      globalFree: 3,
    });
    assert.equal(before.admitted.length, 1, "2/3 in-flight -> only 1 permit free");

    const after = admitBySegment({
      demand: { review: 5 },
      permits: DEFAULT_SEGMENT_PERMITS,
      used: { review: 1 }, // one blocked card left the segment
      globalFree: 3,
    });
    assert.equal(after.admitted.length, 2, "blocked leaving restores 2 permits");
  });

  test("one segment full does NOT reduce another segment's admission", () => {
    // review is full (3/3); implement has 1 free. Global free 1. The implement
    // card must still be admitted.
    const decision = admitBySegment({
      demand: { implement: 5, review: 5 },
      permits: DEFAULT_SEGMENT_PERMITS,
      used: { implement: 3, review: 3 },
      globalFree: 1,
    });
    assert.equal(decision.admitted.length, 1);
    assert.equal(decision.admitted[0].segment, "implement");
    const refusal = decision.refused.find((r) => r.segment === "review");
    assert.equal(refusal.reason, "segment_full");
  });

  test("used exceeds permit -> entitlement clamped to 0 (no negative)", () => {
    const decision = admitBySegment({
      demand: { implement: 19, review: 10, verify: 4, merge: 3 },
      permits: DEFAULT_SEGMENT_PERMITS,
      used: { implement: 3, review: 5, verify: 0, merge: 0 }, // review 5 > permit 3
      globalFree: 10,
    });
    assert.equal(decision.admitted.filter((a) => a.segment === "review").length, 0,
      "over-permit in-flight clamps to 0");
  });

  test("segment permits output: all four segments printed even when no refusal", () => {
    const line = formatSegmentPermits(DEFAULT_SEGMENT_PERMITS, {
      implement: 0, review: 0, verify: 0, merge: 0,
    });
    for (const s of ["implement", "review", "verify", "merge"]) {
      assert.ok(line.includes(`${s} 0/${DEFAULT_SEGMENT_PERMITS[s]}`),
        `${s} used/permits must appear in output, got: ${line}`);
    }
  });

  test("segment permits output: full segment appears as used/permits", () => {
    const line = formatSegmentPermits(DEFAULT_SEGMENT_PERMITS, {
      implement: 3, review: 3, verify: 2, merge: 0,
    });
    assert.ok(line.includes("verify 2/2"), `verify 2/2 must appear in output, got: ${line}`);
    assert.ok(line.includes("review 3/3"), `review 3/3 must appear in output, got: ${line}`);
  });
});

describe("Segment permits config parsing", () => {
  test("TIDE_SEGMENT_PERMITS env parsed correctly", () => {
    const parsed = parseSegmentPermits("implement=4,review=3,verify=2,merge=1");
    assert.deepEqual(parsed, { implement: 4, review: 3, verify: 2, merge: 1 });
  });

  test("no env -> defaults", () => {
    assert.deepEqual(parseSegmentPermits(undefined), DEFAULT_SEGMENT_PERMITS);
  });

  test("malformed TIDE_SEGMENT_PERMITS -> parse fails with missing segments", () => {
    assert.throws(
      () => parseSegmentPermits("implement=4,review=3"), // missing verify, merge
      /SEGMENT_PERMITS_MISSING_SEGMENT/,
    );
  });
});

describe("Segment permits fail-loud at startup (CLI end-to-end)", () => {
  const SCRIPT = fileURLToPath(new URL("./tide-drive.mjs", import.meta.url));
  const REPO = fileURLToPath(new URL("..", import.meta.url));

  function runDrive(env) {
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-seg-permits-"));
    const dbFile = path.join(dbDir, "tide.db");
    // Create an empty ledger DB so the script reaches the segment validation
    // step instead of dying on "ledger missing".
    spawnSync("sqlite3", [dbFile, `CREATE TABLE IF NOT EXISTS task_ledger (task_id TEXT PRIMARY KEY, change_id TEXT, kind TEXT, status TEXT); CREATE TABLE IF NOT EXISTS session_budget (id INTEGER PRIMARY KEY, opened_at INTEGER, closed_at TEXT, agent TEXT);`], { encoding: "utf8" });
    const r = spawnSync("node", [SCRIPT, "--dry-run"], {
      cwd: REPO,
      encoding: "utf8",
      env: { ...process.env, TIDE_DB: dbFile, ...env },
    });
    fs.rmSync(dbDir, { recursive: true, force: true });
    return r;
  }

  test("over-permit config: rc=2, prints SEGMENT_PERMITS_OVER_MAX_LIVE + both numbers", () => {
    const r = runDrive({ TIDE_SEGMENT_PERMITS: "implement=5,review=4,verify=3,merge=2" });
    assert.equal(r.status, 2, `expected rc=2, got rc=${r.status}; stderr=${r.stderr}`);
    assert.match(r.stderr, /SEGMENT_PERMITS_OVER_MAX_LIVE/);
    assert.match(r.stderr, /permits/);
    assert.match(r.stderr, /maxLive/);
    assert.match(r.stderr, /sum/);
    // The two sets of numbers: sum 14 and maxLive 10 must both appear.
    assert.match(r.stderr, /14/);
    assert.match(r.stderr, /10/);
  });

  test("missing segment config: rc=2, prints SEGMENT_PERMITS_MISSING_SEGMENT", () => {
    const r = runDrive({ TIDE_SEGMENT_PERMITS: "implement=4,review=3" });
    assert.equal(r.status, 2, `expected rc=2, got rc=${r.status}; stderr=${r.stderr}`);
    assert.match(r.stderr, /SEGMENT_PERMITS_MISSING_SEGMENT/);
  });

  test("valid default config: reaches segment output with all four segments", () => {
    // Must NOT merely assert the absence of an error string: a CLI that died
    // on any earlier gate would also pass that negative assertion.
    const r = runDrive({});
    assert.equal(r.status, 0, `expected rc=0 for valid config, got rc=${r.status}; stderr=${r.stderr}`);
    assert.doesNotMatch(r.stderr, /SEGMENT_PERMITS_OVER_MAX_LIVE/);
    for (const s of SEGMENTS) {
      assert.match(r.stdout, new RegExp(`${s} \\d+/${DEFAULT_SEGMENT_PERMITS[s]}`),
        `segment output must print ${s} used/permits, got: ${r.stdout}`);
    }
  });
});
