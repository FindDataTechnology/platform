// L1-platform facet platform collector: hermetic (injectable probe/lookupPid/readProc/readLog).
import test from "node:test";
import assert from "node:assert/strict";
import { facetPlatformCollector } from "./facet-platform-collector.js";
import { builtinRegistry } from "./facet-metrics.js";

const okProbe = async (url) => {
  if (url.endsWith("/api/health")) return { status: 200, json: { ok: true, service: "facet" }, latencyMs: 3 };
  if (url.endsWith("/api/metrics")) return { status: 200, json: { ok: true, requests1m: 12, qps1m: 0.2, errorRate5m: 0.05, latencyP50Ms: 8, latencyP95Ms: 42, rssBytes: 120000000, uptimeSec: 3600 }, latencyMs: 2 };
  return { status: 404, json: null, latencyMs: 1 };
};

test("healthy broker: maps liveness, API QPS/error-rate/latency, RSS/uptime and error-log counts", async () => {
  const c = facetPlatformCollector({
    probe: okProbe,
    lookupPid: () => 4242,
    readProc: () => ({ rssBytes: 999, uptimeSec: 999 }),
    readLog: () => "[facet] listening on http://127.0.0.1:3155\nAbortError: This operation was aborted\n[paths] pins to data\n",
  });
  assert.equal(c.id, "facet-platform");
  assert.equal(c.layer, "L1-platform");
  const { metrics } = await c.collect();
  assert.equal(metrics["facet.broker_up"].value, 1);
  assert.equal(metrics["facet.broker_health_latency_ms"].value, 3);
  assert.equal(metrics["facet.broker_requests_1m"].value, 12);
  assert.equal(metrics["facet.broker_qps_1m"].value, 0.2);
  assert.equal(metrics["facet.broker_error_rate_5m"].value, 0.05);
  assert.equal(metrics["facet.broker_latency_p50_ms"].value, 8);
  assert.equal(metrics["facet.broker_latency_p95_ms"].value, 42);
  assert.equal(metrics["facet.broker_rss_bytes"].value, 120000000);
  assert.equal(metrics["facet.broker_uptime_sec"].value, 3600);
  assert.equal(metrics["facet.broker_err_log_bytes"].value > 0, true);
  assert.equal(metrics["facet.broker_err_log_lines"].value, 3);
  assert.equal(metrics["facet.broker_err_log_error_lines"].value, 1);
  assert.equal(Object.keys(metrics).length, 12);
});

test("broker down: broker_up=0, latency/QPS/error rate stay null (not fabricated), error-log counts still collected", async () => {
  const c = facetPlatformCollector({
    probe: async () => { throw new Error("ECONNREFUSED"); },
    lookupPid: () => { throw new Error("should not be called when down"); },
    readLog: () => "",
  });
  const { metrics } = await c.collect();
  assert.equal(metrics["facet.broker_up"].value, 0);
  assert.equal(metrics["facet.broker_health_latency_ms"].value, null);
  assert.equal(metrics["facet.broker_qps_1m"].value, null);
  assert.equal(metrics["facet.broker_error_rate_5m"].value, null);
  assert.equal(metrics["facet.broker_err_log_lines"].value, 0);
  assert.equal(Object.keys(metrics).length, 12, "12 wired L1 metrics stay declared even when the broker is down");
});

test("old broker without /api/metrics: falls back to ps for rss/uptime", async () => {
  const c = facetPlatformCollector({
    probe: async (url) => (url.endsWith("/api/health") ? { status: 200, json: { ok: true }, latencyMs: 5 } : { status: 404, json: null, latencyMs: 1 }),
    lookupPid: (port) => { assert.equal(port, 3155); return 777; },
    readProc: (pid) => { assert.equal(pid, 777); return { rssBytes: 555000, uptimeSec: 120 }; },
    readLog: () => null,
  });
  const { metrics } = await c.collect();
  assert.equal(metrics["facet.broker_up"].value, 1);
  assert.equal(metrics["facet.broker_rss_bytes"].value, 555000);
  assert.equal(metrics["facet.broker_uptime_sec"].value, 120);
  assert.equal(metrics["facet.broker_qps_1m"].value, null);
  assert.equal(metrics["facet.broker_err_log_bytes"].value, null);
  assert.equal(Object.keys(metrics).length, 12);
});

test("builtinRegistry registers all seven layer collectors in order", () => {
  assert.deepEqual(builtinRegistry().list().map((c) => c.id), ["host", "facet-platform", "tide", "tide-retro", "tide-commitment", "blueprint-progress", "capability-loop"]);
});
