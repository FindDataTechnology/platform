// facet metrics — generic observability foundation (openspec: facet-observability-metrics).
// Pure/node:test: registry, host collector, store upsert/retention, baseline compare, CLI verbs.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bucketOf,
  baselineOf,
  builtinRegistry,
  collectSnapshot,
  compareSnapshotToBaseline,
  createCollectorRegistry,
  flattenMetrics,
  hostCollector,
  listSnapshots,
  median,
  upsertSnapshot,
} from "../../lib/facet-metrics.js";
import { metricsCollectors, metricsHistory, metricsShow, metricsSnapshot, metricsMain } from "./metrics-commands.mjs";

const tmpStore = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "facet-metrics-")), "snapshots.json");

test("registry: registers collectors, isolates failures, flattens metrics", async () => {
  const registry = createCollectorRegistry()
    .register({ id: "ok", layer: "L1-platform", title: "ok", collect: () => ({ metrics: { "ok.value": { value: 3, unit: "n", direction: "up" } } }) })
    .register({ id: "bad", layer: "L1-platform", title: "bad", collect: () => { throw new Error("boom"); } });
  const snap = await collectSnapshot({ registry, now: Date.UTC(2026, 11, 21, 16, 30) });
  assert.equal(snap.schema, "facet-metrics/v1");
  assert.equal(snap.bucket, "2026-12-22"); // Asia/Shanghai day boundary
  assert.equal(snap.collectors.length, 2);
  assert.equal(snap.collectors.find((c) => c.id === "ok").status, "ok");
  assert.equal(snap.collectors.find((c) => c.id === "bad").status, "error");
  assert.equal(flattenMetrics(snap)["ok.value"].value, 3);
});

test("host collector: disk/mem/load metrics from injected os + statfs", () => {
  const c = hostCollector({
    root: "/",
    osModule: { totalmem: () => 1000, freemem: () => 250, loadavg: () => [1.5, 2, 3], uptime: () => 42 },
    statfs: () => ({ bsize: 100, blocks: 100, bavail: 10 }),
  });
  const { metrics } = c.collect();
  assert.equal(metrics["host.disk_free_pct"].value, 10);
  assert.equal(metrics["host.disk_used_pct"].value, 90);
  assert.equal(metrics["host.mem_free_pct"].value, 25);
  assert.equal(metrics["host.load1"].value, 1.5);
  assert.equal(metrics["host.uptime_sec"].value, 42);
});

test("store: daily bucket upsert is idempotent, retention trims oldest", async () => {
  const store = tmpStore();
  const registry = createCollectorRegistry().register({
    id: "probe",
    collect: () => ({ metrics: { "probe.n": { value: 1, unit: "n", direction: "up" } } }),
  });
  const s1 = await collectSnapshot({ registry, now: Date.UTC(2026, 11, 20, 4) });
  const s2 = await collectSnapshot({ registry, now: Date.UTC(2026, 11, 21, 4) });
  assert.equal(upsertSnapshot(store, s1).total, 1);
  assert.equal(upsertSnapshot(store, s1).total, 1);
  assert.equal(upsertSnapshot(store, s2).total, 2);
  const s3 = { ...s1, bucket: "2026-12-22" };
  assert.equal(upsertSnapshot(store, s3, { maxSnapshots: 2 }).total, 2);
  assert.deepEqual(listSnapshots(store).map((s) => s.bucket), ["2026-12-21", "2026-12-22"]);
});

test("baseline: minSamples=3, median of prior days, worse/better for up/down", () => {
  const mk = (bucket, v) => ({ schema: "facet-metrics/v1", bucket, takenAt: 0, collectors: [{ id: "x", status: "ok", metrics: { "x.up": { value: v, direction: "up", unit: "n" }, "x.down": { value: v, direction: "down", unit: "n" }, "x.info": { value: v, direction: "info", unit: "n" } } }] });
  const history = [mk("2026-12-18", 10), mk("2026-12-19", 20), mk("2026-12-20", 30), mk("2026-12-21", 100)];
  const b = baselineOf(history, { excludeBucket: "2026-12-21", days: 7, minSamples: 3 });
  assert.equal(b["x.up"].samples, 3);
  assert.equal(b["x.up"].value, 20);
  const cur = mk("2026-12-21", 10);
  const report = compareSnapshotToBaseline(cur, history);
  assert.equal(report.rows.find((r) => r.id === "x.up").verdict, "worse"); // up 10 vs 20 = -50%
  assert.equal(report.rows.find((r) => r.id === "x.down").verdict, "better"); // down 10 vs 20 = -50%
  assert.equal(report.rows.find((r) => r.id === "x.info").verdict, "info");
  assert.equal(report.alarms.length, 1);
  const few = baselineOf(history.slice(0, 2), { excludeBucket: "2026-12-18", minSamples: 3 });
  assert.equal(few["x.up"], undefined); // no prior buckets
  assert.equal(median([1, 5, 3]), 3);
});

test("CLI: snapshot/show/history json roundtrip and NO_SNAPSHOT exit", async () => {
  const store = tmpStore();
  const tideIds = ["done_cards","sessions","sessions_per_done_card","median_claim_to_settle_min","stale_reap","timeout_events","forced_redo","refusals","refusals_max_live","queued_cards","ready_cards","blocked_cards","live_sessions"];
  const retroKeys = ["settled_total","settled_ok","settle_ok_rate","rework_cards","rework_rate","first_pass_cards","first_pass_rate","gate_total","gate_pass","gate_pass_code","closings_total","timeout_events"];
  const registry = builtinRegistry({
    statfs: () => ({ bsize: 4096, blocks: 1000, bavail: 500 }),
    tide: { run: () => JSON.stringify({ ok: true, metrics: Object.fromEntries(tideIds.map((id) => [id, 1])) }) },
    retro: { run: () => JSON.stringify({ report: { metrics: Object.fromEntries(retroKeys.map((k) => [k, k === "gate_pass_code" ? null : 1])) } }) },
    commitment: { run: () => JSON.stringify({ metrics: { declared_coverage: { value: 0 }, chain_completeness: { value: null }, evidence_reproducibility: { value: null }, decision_coverage: { value: null }, hard_gate_blocks: { value: 0 } } }) },
    blueprint: { buildBoard: async () => ({ gateSource: "ledger", boards: [{ kpis: { total: 10, verified: 2, blocked: 1, ready: 5, draft: 2 } }] }) },
    capability: {
      read: () => ({
        attribution: {
          totals: { snapshots: 2, executions: 2, evidenceExecutions: 2, ledgerExecutions: 0, pass: 1, fail: 1, unknown: 0 },
          costDeviation: { overestimated: 0, aligned: 1, underestimated: 0, unknown: 0 },
          excludedReasons: { permission: 0, other: 0 },
        },
        proposals: { count: 1 },
      }),
    },
    platform: {
      probe: async (url) => (url.endsWith("/api/health")
        ? { status: 200, json: { ok: true }, latencyMs: 3 }
        : { status: 200, json: { ok: true, requests1m: 2, qps1m: 0.03, errorRate5m: 0, latencyP50Ms: 5, latencyP95Ms: 9, rssBytes: 1000, uptimeSec: 100 }, latencyMs: 2 }),
      lookupPid: () => 123,
      readProc: () => ({ rssBytes: 1000, uptimeSec: 100 }),
      readLog: () => "[facet] listening\nError: boom\n",
    },
  });
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    assert.equal(await metricsSnapshot({ json: true, storePath: store, registry, now: Date.UTC(2026, 11, 21, 4) }), 0);
    const snap = JSON.parse(logs.at(-1));
    assert.equal(snap.ok, true);
    assert.equal(snap.bucket, "2026-12-21");
    assert.equal(snap.coverage?.declared, 62, "snapshot 带运行时本体覆盖率校验");
    assert.equal(snap.coverage?.ok, true, "内置 collector 覆盖全部已接线指标");
    assert.equal(typeof snap.coverage?.ok, "boolean");
    assert.equal(await metricsSnapshot({ json: true, storePath: store, registry, now: Date.UTC(2026, 11, 21, 5) }), 0);
    assert.equal(JSON.parse(logs.at(-1)).total, 1); // same Shanghai day => upsert

    logs.length = 0;
    assert.equal(metricsHistory({ json: true, storePath: store, days: 3, now: Date.UTC(2026, 11, 21, 5) }), 0);
    assert.equal(JSON.parse(logs.at(-1)).snapshots.length, 1);

    logs.length = 0;
    assert.equal(metricsShow({ json: true, storePath: store, now: Date.UTC(2026, 11, 21, 5) }), 0);
    const show = JSON.parse(logs.at(-1));
    assert.equal(show.ok, true);
    assert.ok(show.rows.some((r) => r.id === "host.disk_free_pct" && r.verdict === "insufficient-samples"));

    logs.length = 0;
    const empty = tmpStore();
    assert.equal(metricsShow({ json: true, storePath: empty }), 1);
    assert.equal(JSON.parse(logs.at(-1)).code, "NO_SNAPSHOT");

    logs.length = 0;
    assert.equal(await metricsCollectors({ json: true, registry }), 0);
    assert.equal(JSON.parse(logs.at(-1)).collectors[0].id, "host");

    logs.length = 0;
    assert.equal(await metricsMain(["unknown"], { registry }), 2);
  } finally {
    console.log = orig;
  }
  assert.equal(bucketOf(Date.UTC(2026, 11, 21, 16, 0)), "2026-12-22");
});