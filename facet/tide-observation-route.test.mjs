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

function snapshot(bucket, definition_id, value, quality = "ok", overrides = {}) {
  return {
    snapshot_id: `${bucket}:${definition_id}`,
    definition_id,
    definition_version: 1,
    bucket,
    value,
    quality: { status: quality, gaps: [] },
    catalog_digest: "digest-abc-123",
    ...overrides,
  };
}

function definition(overrides = {}) {
  return {
    id: "tide.done_cards",
    version: 1,
    title: "完成卡数",
    kind: "check",
    status: "active",
    unit: "cards",
    owner: { team: "tide", domain_id: "tide" },
    population: "窗口内完成的卡",
    numerator: "done 事件计数",
    denominator: { description: "无分母（计数型指标）" },
    exclusions: [{ code: "infra_red", reason: "基础设施红不计入分母" }],
    null_policy: { when: "无样本", result: "value=null 并记录 gap" },
    dimensions: ["window_date", "timezone"],
    aliases: ["done_cards"],
    ...overrides,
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
    definitions: [
      definition(),
      definition({
        id: "tide.sessions_per_done_card",
        title: "会话/完成卡",
        unit: "ratio",
        denominator: { description: "窗口内已完成卡数" },
        aliases: ["sessions_per_done"],
      }),
    ],
    state: { group: "tide_eval_v2", backend: "legacy", enabled: false, definitions: METRIC_GROUPS.tide_eval_v2 },
    range: { days: 2, from: "2026-12-26", to: "2026-12-27" },
    now: Date.parse("2026-12-28T00:00:00Z"),
  });
  assert.equal(out.available, true);
  assert.equal(out.ok, true);
  assert.equal(out.caliber_complete, true);
  assert.deepEqual(out.gaps, []);
  assert.equal(out.backend, "bench_obs");
  assert.deepEqual(out.catalog_digests, ["digest-abc-123"]);
  assert.equal(out.days.length, 2);
  assert.equal(out.days[0].bucket, "2026-12-26");
  assert.equal(out.days[1].values["tide.done_cards"], 80);
  assert.equal(out.days[1].values["tide.sessions_per_done_card"], null);
  assert.equal(out.days[1].quality["tide.sessions_per_done_card"], "no_denominator");
  assert.equal(out.days[1].definition_versions["tide.done_cards"], 1);
  assert.equal(out.days[1].definition_versions["tide.sessions_per_done_card"], 1);
  assert.equal(out.definitions[0].title, "完成卡数");
  assert.equal(out.definitions[0].definition_version, 1);
  assert.equal(out.definitions[0].explainable, true);
  assert.deepEqual(out.definitions[0].exclusions, [{ code: "infra_red", reason: "基础设施红不计入分母" }]);
  assert.equal(out.definitions[0].denominator.description, "无分母（计数型指标）");
  assert.equal(out.definitions[0].null_policy.when, "无样本");
  assert.deepEqual(out.definitions[0].aliases, ["done_cards"]);
});

test("summarizeObservation fails closed with named gaps when a snapshot caliber is unexplainable", () => {
  const incomplete = summarizeObservation({
    snapshots: [
      snapshot("2026-12-27", "tide.done_cards", 80),
      snapshot("2026-12-27", "tide.stale_reap", 4),
    ],
    definitions: [{ id: "tide.done_cards", title: "完成卡数", unit: "cards", version: 1 }],
    catalogDigest: "digest-abc-123",
    range: { days: 1, from: "2026-12-27", to: "2026-12-27" },
  });
  assert.equal(incomplete.available, true);
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.caliber_complete, false);
  assert.ok(incomplete.gaps.some((gap) => gap.code === "definition_caliber_incomplete" && gap.definition_id === "tide.done_cards"));
  assert.ok(incomplete.gaps.some((gap) => gap.code === "definition_not_published" && gap.definition_id === "tide.stale_reap"));
  // Deduplicated per (code, definition_id, snapshot_id): two snapshot rows for
  // the same description do not flood gaps.
  assert.equal(incomplete.gaps.filter((gap) => gap.code === "definition_not_published").length, 1);

  const mismatched = summarizeObservation({
    snapshots: [
      snapshot("2026-12-27", "tide.done_cards", 80, "ok", { definition_version: 2 }),
      snapshot("2026-12-27", "tide.done_cards", 81, "ok", { snapshot_id: "other", catalog_digest: "digest-old" }),
    ],
    definitions: [definition()],
    catalogDigest: "digest-abc-123",
    range: { days: 1, from: "2026-12-27", to: "2026-12-27" },
  });
  assert.equal(mismatched.ok, false);
  assert.ok(mismatched.gaps.some((gap) => gap.code === "definition_version_mismatch" && gap.detail.includes("version=2")));
  assert.ok(mismatched.gaps.some((gap) => gap.code === "catalog_digest_mismatch" && gap.detail.includes("digest-old")));
});

test("GET /api/tide/observation returns unified snapshots from the client", async () => {
  let seenParams = null;
  const fake = {
    definitions: async () => ({
      digest: "digest-abc-123",
      definitions: [
        definition(),
        definition({ id: "tide.sessions", title: "会话数", unit: "sessions", aliases: ["sessions"] }),
      ],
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
    assert.equal(body.caliber_complete, true);
    assert.deepEqual(body.gaps, []);
    assert.equal(body.available, true);
    assert.equal(body.backend, "bench_obs");
    assert.equal(body.schema, "tide-observation-read/v1");
    assert.equal(body.catalog_digests[0], "digest-abc-123");
    assert.equal(body.days.length, 1);
    assert.equal(body.days[0].values["tide.done_cards"], 80);
    assert.equal(body.days[0].values["host.disk_free_pct"], undefined);
    assert.equal(body.days[0].definition_versions["tide.done_cards"], 1);
    assert.equal(body.days[0].definition_versions["tide.sessions"], 1);
    assert.equal(body.snapshot_count, 2);
    assert.equal(body.definitions[0].exclusions[0].code, "infra_red");
    assert.equal(body.definitions[0].denominator.description, "无分母（计数型指标）");
    assert.equal(body.definitions[0].definition_version, 1);
    assert.equal(body.definitions[0].catalog_digest, "digest-abc-123");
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