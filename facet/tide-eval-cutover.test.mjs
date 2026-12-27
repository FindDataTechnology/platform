// GET /api/tide/eval — 2026-12-28 bench_obs cutover read face
// (openspec: facet-bench-observation-client 1.8 / 1.9).
//
// Pins the cutover contract:
//   · default (BENCH_OBS_READ_GROUPS unset) → the 9 canonical tide_eval_v2 fields
//     come from bench_obs via readMetricGroup (complete natural days only), the
//     remaining fields keep the legacy snapshot row as a transitional scaffold;
//   · a missing bench_obs point → null + named gap, never the legacy value;
//   · bench_obs unavailable → fail-closed ok:false / available:false / gaps, no
//     legacy numbers leaked;
//   · BENCH_OBS_READ_GROUPS=legacy → rollback to the legacy snapshot read.
//
// Run: node --test facet/tide-eval-cutover.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import Database from "better-sqlite3";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";
import { ensureEvalV2Table, writeEvalV2Snapshot, shanghaiBucketOf } from "../lib/tide-eval-v2.js";
import { EVAL_V2_FIELD_MAP } from "../lib/bench-obs-read-switch.js";

const DAY_MS = 86_400_000;
const TODAY = shanghaiBucketOf(Date.now());
const YESTERDAY = shanghaiBucketOf(Date.now() - DAY_MS);

function seedLegacyEval(file, bucket) {
  const db = new Database(file);
  ensureEvalV2Table(db);
  writeEvalV2Snapshot(db, {
    bucket,
    takenAt: Date.now(),
    row: {
      bucket,
      done_cards: 99,
      sessions: 99,
      sessions_per_done: 9,
      gate_total: 9,
      gate_pass: 9,
      gate_pass_code: 99,
      stale_reap: 9,
      slot_hours_per_card_attributed: 9,
      slot_hours_per_card_attributed_effective: 9,
      queue_wait_p50: 12.5,
      partial_day: false,
    },
  });
  db.close();
}

function benchSnapshots(bucket, { skip = [] } = {}) {
  const valueByDef = {
    "tide.done_cards": 3,
    "tide.sessions": 50,
    "tide.sessions_per_done_card": 16.7,
    "retro.gate_total": 5,
    "retro.gate_pass": 3,
    "retro.gate_pass_code": 100,
    "tide.stale_reap": 4,
    "tide.eval.slot_hours_per_card_attributed": 6.09,
    "tide.eval.slot_hours_per_card_attributed_effective": 4.53,
  };
  return Object.entries(valueByDef)
    .filter(([definitionId]) => !skip.includes(definitionId))
    .map(([definitionId, value]) => ({
      snapshot_id: `${bucket}:${definitionId}:r1`,
      revision: 1,
      definition_id: definitionId,
      definition_version: 1,
      catalog_digest: "digest-cutover",
      tenant_id: "finddata",
      bucket,
      window: { start: "", end: "" },
      value,
      numerator: value,
      denominator: null,
      sample_count: 3,
      quality: { status: "ok", gaps: [] },
      source: { system: "bench_obs" },
      computed_at: "2026-12-28T00:00:00Z",
    }));
}

async function withServer({ client, env = {} }, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-eval-cutover-"));
  const dbFile = path.join(dir, "tide.db");
  seedLegacyEval(dbFile, YESTERDAY);
  const saved = process.env.BENCH_OBS_READ_GROUPS;
  if (env.BENCH_OBS_READ_GROUPS === undefined) delete process.env.BENCH_OBS_READ_GROUPS;
  else process.env.BENCH_OBS_READ_GROUPS = env.BENCH_OBS_READ_GROUPS;
  const app = express();
  registerTideOverviewRoutes(app, {
    resolveUser: () => ({ email: "local@example.test" }),
    dbFile,
    benchObsClient: client,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address();
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (saved === undefined) delete process.env.BENCH_OBS_READ_GROUPS;
    else process.env.BENCH_OBS_READ_GROUPS = saved;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("cutover default: /api/tide/eval reads the 9 canonical metrics from bench_obs via readMetricGroup", async () => {
  let seen = null;
  const client = {
    definitions: async () => ({ definitions: [] }),
    snapshotsSafe: async (params) => {
      seen = params;
      return { available: true, snapshots: benchSnapshots(YESTERDAY) };
    },
  };
  await withServer({ client }, async (base) => {
    const res = await fetch(`${base}/api/tide/eval?days=7`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.backend, "bench_obs");
    assert.equal(body.available, true);
    assert.equal(body.switch.backend, "bench_obs");
    assert.deepEqual(body.field_sources, { canonical: "bench_obs", other: "legacy_snapshot" });
    assert.equal(seen.tenant, "finddata");
    assert.equal(seen.to, YESTERDAY, "complete natural days only: window ends yesterday");
    assert.ok(seen.from < seen.to);
    assert.equal(body.range.to, YESTERDAY);
    assert.equal(body.days.length, 1);
    const row = body.days[0];
    assert.equal(row.bucket, YESTERDAY);
    assert.equal(row.done_cards, 3, "bench_obs value wins over legacy scaffold 99");
    assert.equal(row.sessions, 50);
    assert.equal(row.sessions_per_done, 16.7);
    assert.equal(row.gate_total, 5);
    assert.equal(row.gate_pass, 3);
    assert.equal(row.gate_pass_code, 100);
    assert.equal(row.stale_reap, 4);
    assert.equal(row.slot_hours_per_card_attributed, 6.09);
    assert.equal(row.slot_hours_per_card_attributed_effective, 4.53);
    assert.equal(row.queue_wait_p50, 12.5, "non-canonical fields keep the legacy scaffold");
    assert.equal(body.latest.bucket, YESTERDAY);
    assert.deepEqual(body.gaps, []);
    assert.notEqual(TODAY, YESTERDAY);
  });
});

test("cutover fail-closed: a missing bench_obs point yields null + named gap, never the legacy value", async () => {
  const client = {
    definitions: async () => ({ definitions: [] }),
    snapshotsSafe: async () => ({
      available: true,
      snapshots: benchSnapshots(YESTERDAY, { skip: ["retro.gate_pass_code"] }),
    }),
  };
  await withServer({ client }, async (base) => {
    const body = await (await fetch(`${base}/api/tide/eval?days=7`)).json();
    assert.equal(body.ok, true);
    const row = body.days[0];
    assert.equal(row.gate_pass_code, null, "legacy 99 must not leak into a canonical field");
    assert.equal(row.done_cards, 3);
    const gap = body.gaps.find((g) => g.definition_id === "retro.gate_pass_code");
    assert.equal(gap.code, "bench_obs_point_missing");
    assert.equal(gap.bucket, YESTERDAY);
    assert.equal(body.gaps.length, 1);
  });
});

test("cutover fails closed when bench_obs is unavailable (no legacy numbers leaked)", async () => {
  const client = {
    definitions: async () => ({ definitions: [] }),
    snapshotsSafe: async () => ({
      available: false,
      quality: { status: "unavailable", gaps: [{ code: "bench_obs_unavailable", detail: "connect ECONNREFUSED" }] },
    }),
  };
  await withServer({ client }, async (base) => {
    const res = await fetch(`${base}/api/tide/eval?days=7`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.available, false);
    assert.equal(body.backend, "bench_obs");
    assert.equal(body.switch.backend, "bench_obs");
    assert.deepEqual(body.days, []);
    assert.equal(body.latest, undefined);
    assert.equal(body.gaps[0].code, "bench_obs_unavailable");
  });
});

test("rollback: BENCH_OBS_READ_GROUPS=legacy restores the legacy snapshot read and skips bench_obs", async () => {
  let calls = 0;
  const client = {
    definitions: async () => ({ definitions: [] }),
    snapshotsSafe: async () => {
      calls += 1;
      return { available: true, snapshots: [] };
    },
  };
  await withServer({ client, env: { BENCH_OBS_READ_GROUPS: "legacy" } }, async (base) => {
    const body = await (await fetch(`${base}/api/tide/eval?days=7`)).json();
    assert.equal(body.ok, true);
    assert.equal(body.switch.backend, "legacy");
    assert.equal(body.backend, "sqlite");
    assert.equal(calls, 0, "bench_obs must not be called on the legacy rollback path");
    const row = body.days[body.days.length - 1];
    assert.equal(row.done_cards, 99);
  });
});

test("EVAL_V2_FIELD_MAP names stay aligned with the dashboard payload fields", () => {
  assert.deepEqual(Object.values(EVAL_V2_FIELD_MAP).sort(), [
    "done_cards",
    "gate_pass",
    "gate_pass_code",
    "gate_total",
    "sessions",
    "sessions_per_done",
    "slot_hours_per_card_attributed",
    "slot_hours_per_card_attributed_effective",
    "stale_reap",
  ]);
});