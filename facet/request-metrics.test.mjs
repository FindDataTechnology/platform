// facet request-metrics middleware (L1-platform): ring buffer, ignore probes/static/SSE, p50/p95/error rate.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequestMetrics } from "./request-metrics.js";

function fakeExchange(mw, { path, status = 200, contentType = "application/json" }) {
  const req = { path };
  const res = new EventEmitter();
  res.statusCode = status;
  res.getHeader = () => contentType;
  let nextCalled = 0;
  mw(req, res, () => { nextCalled += 1; });
  return { res, nextCalled: () => nextCalled };
}

test("middleware ignores non-/api, health/metrics probes and SSE streams", () => {
  const rm = createRequestMetrics({ now: () => 1_000 });
  const mw = rm.middleware();
  for (const path of ["/assets/app.js", "/api/health", "/api/metrics", "/"]) {
    const ex = fakeExchange(mw, { path });
    ex.res.emit("finish");
    assert.equal(ex.nextCalled(), 1);
  }
  const sse = fakeExchange(mw, { path: "/api/tide/stream", contentType: "text/event-stream" });
  sse.res.emit("finish");
  assert.equal(rm.size(), 0);
  assert.equal(rm.snapshot(1_000).requestsTotal, 0);
});

test("records API responses: qps1m, errorRate5m, latency p50/p95/avg, 5m window cut", () => {
  let t = 100_000;
  const rm = createRequestMetrics({ now: () => t });
  const mw = rm.middleware();
  const fire = (path, status, ms) => { const ex = fakeExchange(mw, { path, status }); t += ms; ex.res.emit("finish"); };
  fire("/api/tide/tasks", 200, 10);
  fire("/api/tide/tasks", 500, 20);
  fire("/api/packs", 404, 50);
  fire("/api/boards", 200, 100);
  const s = rm.snapshot(t);
  assert.equal(s.requestsTotal, 4);
  assert.equal(s.requests1m, 4);
  assert.equal(s.requests5m, 4);
  assert.equal(s.errors5m, 1);
  assert.equal(s.errorRate5m, 0.25);
  assert.equal(s.latencyP50Ms, 50);
  assert.equal(s.latencyAvgMs, 45);
  assert.ok(s.qps1m > 0);
  // advance beyond 5 min window: old samples fall out
  t += 6 * 60_000;
  const s2 = rm.snapshot(t);
  assert.equal(s2.requests5m, 0);
  assert.equal(s2.errorRate5m, null);
  assert.equal(s2.latencyP95Ms, null);
  assert.equal(s2.requestsTotal, 4);
});

test("ring buffer caps samples at maxSamples (oldest dropped)", () => {
  const rm = createRequestMetrics({ now: () => 5_000, maxSamples: 3 });
  for (let i = 0; i < 5; i++) rm.record({ at: 5_000, ms: i, status: 200, path: "/api/x" });
  assert.equal(rm.size(), 3);
  assert.equal(rm.snapshot(5_000).requestsTotal, 5);
  assert.equal(rm.snapshot(5_000).latencyAvgMs, 3); // samples 2,3,4 remain → avg 3
});
