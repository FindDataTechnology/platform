// Unified observation read face (`GET /api/tide/observation`).
// Pins the thin-client contract: no local formulas, complete-day window,
// fail-closed unavailable/gap, and catalog digest/definitions passthrough.
//
// Run: node --test facet/tide-observation-route.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerTideOverviewRoutes, observationRange, summarizeObservation } from "./tide-overview-routes.js";
import { METRIC_GROUPS } from "../lib/bench-obs-read-switch.js";

function snapshot(bucket, definition_id, value, quality = "ok") {
  return {
    snapshot_id: `${bucket}:${definition_id}`,
    definition_id,
    bucket,
    value,
    quality: { status: quality, gaps: [] },
    catalog_digest: "digest-abc-123",
  };
}

async function withServer(fakeClient, fn) {
  const app = express();
  registerTideOverviewRoutes(app, {
    resolveUser: () => ({ email: "local@example.test" }),
    benchObsClient: fakeClient,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address();
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("observationRange uses complete Asia/Shanghai natural days ending yesterday", () => {
  const fixed = Date.parse("2026-12-28T06:00:00+08:00");
  const r = observationRange("7", fixed);
  assert.deepEqual(r, { days: 7, from: "2026-12-21", to: "2026-12-27" });
  assert.deepEqual(observationRange("999", fixed).days, 30);
  assert.deepEqual(observationRange("bad", fixed).days, 7);
});

test("summarizeObservation groups snapshots by bucket and preserves null no_denominator", () => {
  const out = summarizeObservation({
    snapshots: [
      snapshot("2026-12-27", "tide.done_cards", 80),
      snapshot("2026-12-27", "tide.sessions_per_done_card", null, "no_denominator"),
      snapshot("2026-12-26", "tide.done_cards", 0),
    ],
    definitions: [{ id: "tide.done_cards", title: "完成卡数", unit: "cards", version: 1 }],
    state: { group: "tide_eval_v2", backend: "legacy", enabled: false, definitions: METRIC_GROUPS.tide_eval_v2 },
    range: { days: 2, from: "2026-12-26", to: "2026-12-27" },
    now: Date.parse("2026-12-28T00:00:00Z"),
  });
  assert.equal(out.available, true);
  assert.equal(out.backend, "bench_obs");
  assert.deepEqual(out.catalog_digests, ["digest-abc-123"]);
  assert.equal(out.days.length, 2);
  assert.equal(out.days[0].bucket, "2026-12-26");
  assert.equal(out.days[1].values["tide.done_cards"], 80);
  assert.equal(out.days[1].values["tide.sessions_per_done_card"], null);
  assert.equal(out.days[1].quality["tide.sessions_per_done_card"], "no_denominator");
  assert.equal(out.definitions[0].title, "完成卡数");
});

test("GET /api/tide/observation returns unified snapshots from the client", async () => {
  let seenParams = null;
  const fake = {
    definitions: async () => ({
      digest: "digest-abc-123",
      definitions: [{ id: "tide.done_cards", title: "完成卡数", unit: "cards", version: 1 }],
    }),
    snapshotsSafe: async (params) => {
      seenParams = params;
      return {
        available: true,
        snapshots: [
          snapshot("2026-12-27", "tide.done_cards", 80),
          snapshot("2026-12-27", "tide.sessions", 100),
          snapshot("2026-12-27", "host.disk_free_pct", 12.3),
        ],
      };
    },
  };
  await withServer(fake, async (base) => {
    const res = await fetch(`${base}/api/tide/observation?days=7`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.available, true);
    assert.equal(body.backend, "bench_obs");
    assert.equal(body.schema, "tide-observation-read/v1");
    assert.equal(body.catalog_digests[0], "digest-abc-123");
    assert.equal(body.days.length, 1);
    assert.equal(body.days[0].values["tide.done_cards"], 80);
    assert.equal(body.days[0].values["host.disk_free_pct"], undefined);
    assert.equal(body.snapshot_count, 2);
    assert.ok(seenParams.from && seenParams.to && seenParams.tenant);
    assert.equal(seenParams.from <= seenParams.to, true);
  });
});

test("GET /api/tide/observation fails closed when unified read is unavailable", async () => {
  const fake = {
    definitions: async () => ({ digest: "digest-abc-123", definitions: [] }),
    snapshotsSafe: async () => ({
      available: false,
      quality: { status: "unavailable", gaps: [{ code: "bench_obs_unavailable", detail: "connect ECONNREFUSED" }] },
    }),
  };
  await withServer(fake, async (base) => {
    const res = await fetch(`${base}/api/tide/observation?days=7`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.available, false);
    assert.deepEqual(body.days, []);
    assert.equal(body.gaps[0].code, "bench_obs_unavailable");
  });
});

test("GET /api/tide/observation still validates auth", async () => {
  const app = express();
  registerTideOverviewRoutes(app, {
    resolveUser: () => null,
    benchObsClient: { definitions: async () => ({ definitions: [] }), snapshotsSafe: async () => ({ available: true, snapshots: [] }) },
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/api/tide/observation?days=7`);
    assert.equal(res.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});