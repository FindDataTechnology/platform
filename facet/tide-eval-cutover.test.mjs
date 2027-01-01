// GET /api/tide/eval — bench_obs cutover read face (2026-12-28) and full-field
// migration (2027-01-01, facet-bench-observation-readface 2.1).
//
// Pins the read-face contract:
//   · default (BENCH_OBS_READ_GROUPS unset) → ALL 41 daily fields + 23
//     tide.batch.* rolling fields come from bench_obs via readMetricGroup
//     (complete natural days only); only non-metric scaffold fields
//     (slot_target / partial_day) keep the legacy snapshot row;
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
import { EVAL_V2_FIELD_MAP, EVAL_V2_DAILY_FIELD_MAP, EVAL_V2_BATCH_FIELD_MAP } from "../lib/bench-obs-read-switch.js";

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
    "tide.queue_wait_p50": 2.5,
  };
  const batchValueByDef = {
    "tide.batch.window_days": 7,
    "tide.batch.rework_slot_share": 55.7,
  };
  const entries = [
    ...Object.keys(EVAL_V2_DAILY_FIELD_MAP).map((definitionId) => [definitionId, definitionId in valueByDef ? valueByDef[definitionId] : 1]),
    ...Object.keys(EVAL_V2_BATCH_FIELD_MAP).map((definitionId) => [definitionId, definitionId in batchValueByDef ? batchValueByDef[definitionId] : 2]),
  ];
  return entries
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

test("cutover default: /api/tide/eval reads all 41 daily + 23 batch fields from bench_obs via readMetricGroup", async () => {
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
    assert.deepEqual(body.field_sources, { eval_fields: "bench_obs", batch_metrics: "bench_obs", other: "legacy_snapshot" });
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
    assert.equal(row.queue_wait_p50, 2.5, "non-canonical daily field is migrated too (legacy scaffold was 12.5)");
    assert.equal(row.exec_p50, 1);
    assert.equal(row.effective_slot_hours_per_card, 1);
    for (const field of Object.values(EVAL_V2_FIELD_MAP)) {
      assert.notEqual(row[field], undefined, `daily field ${field} present`);
    }
    // 23 rolling batch fields are merged onto the batch snapshot bucket.
    assert.equal(Object.keys(row.batch_metrics).length, 23);
    assert.equal(row.batch_metrics.window_days, 7);
    assert.equal(row.batch_metrics.rework_slot_share, 55.7);
    assert.equal(body.batch_bucket, YESTERDAY);
    assert.equal(body.batch_metrics.window_days, 7);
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
      snapshots: benchSnapshots(YESTERDAY, { skip: ["retro.gate_pass_code", "tide.queue_wait_p50"] }),
    }),
  };
  await withServer({ client }, async (base) => {
    const body = await (await fetch(`${base}/api/tide/eval?days=7`)).json();
    assert.equal(body.ok, true);
    const row = body.days[0];
    assert.equal(row.gate_pass_code, null, "legacy 99 must not leak into a migrated field");
    assert.equal(row.queue_wait_p50, null, "legacy 12.5 must not leak into a migrated non-canonical field");
    assert.equal(row.done_cards, 3);
    const gap = body.gaps.find((g) => g.definition_id === "retro.gate_pass_code");
    assert.equal(gap.code, "bench_obs_point_missing");
    assert.equal(gap.bucket, YESTERDAY);
    assert.equal(body.gaps.some((g) => g.definition_id === "tide.queue_wait_p50" && g.code === "bench_obs_point_missing"), true);
    assert.equal(body.gaps.length, 2);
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
  const fields = Object.values(EVAL_V2_FIELD_MAP).sort();
  assert.equal(fields.length, 41);
  assert.equal(new Set(fields).size, 41);
  for (const name of [
    "done_cards",
    "gate_pass",
    "gate_pass_code",
    "gate_total",
    "sessions",
    "sessions_per_done",
    "slot_hours_per_card_attributed",
    "slot_hours_per_card_attributed_effective",
    "stale_reap",
    "queue_wait_p50",
    "effective_slot_hours_per_card",
    "attributed_stale_reap_pct",
  ]) {
    assert.equal(fields.includes(name), true, name);
  }
  assert.equal(Object.keys(EVAL_V2_BATCH_FIELD_MAP).length, 23);
});