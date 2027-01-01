// 计量：采样规范化 → 归因（unknown 可见）→ 幂等复算 → U/h/R 证据面。

import test from "node:test";
import assert from "node:assert/strict";
import { METERING_SAMPLE_SCHEMA, attributeSample, efficiencyMetrics, normalizeMeteringSample, recomputeUsage } from "../lib/ability-metering.js";

const sample = (over = {}) => ({
  traceId: "t-1",
  tenant: "tenant-a",
  subject: "bruce@example.com",
  deviceId: "dev-1",
  abilityId: "phone-farm",
  version: "1.2.0",
  digest: "sha256:phone1",
  tool: "tap",
  mode: "cloud",
  residency: "on-demand",
  status: "ok",
  durationMs: 1200,
  bytesIn: 10,
  bytesOut: 2048,
  warmHit: true,
  ...over,
});

test("a well-formed sample normalizes to the fixed shape", () => {
  const r = normalizeMeteringSample(sample());
  assert.equal(r.ok, true);
  assert.equal(r.sample.schema, METERING_SAMPLE_SCHEMA);
  assert.equal(r.sample.durationMs, 1200);
  assert.equal(r.sample.warmHit, true);
});

test("missing subject/ability/duration are field-level errors, not silent zeros", () => {
  const r = normalizeMeteringSample({ traceId: "t-1" });
  assert.equal(r.ok, false);
  assert.ok(r.errors.includes("subject 必填"));
  assert.ok(r.errors.includes("abilityId 必填"));
  assert.ok(r.errors.some((e) => e.startsWith("durationMs")));
});

test("a missing tenant is attributed to unknown and stays visible in the report", () => {
  const normalized = normalizeMeteringSample(sample({ tenant: undefined }));
  const { sample: attributed, attribution } = attributeSample(normalized.sample, { resolveTenant: () => null });
  assert.equal(attribution.ok, false);
  assert.equal(attributed.tenant, "unknown");

  const report = recomputeUsage([attributed]);
  assert.equal(report.unattributed.count, 1);
  assert.deepEqual(report.unattributed.traceIds, ["t-1"]);
  assert.equal(report.byTenant[0].tenant, "unknown");
});

test("a resolver fills the tenant and marks the source", () => {
  const normalized = normalizeMeteringSample(sample({ tenant: undefined }));
  const { attribution } = attributeSample(normalized.sample, { resolveTenant: ({ deviceId }) => (deviceId === "dev-1" ? "tenant-z" : null) });
  assert.deepEqual(attribution, { ok: true, tenant: "tenant-z", source: "resolver" });
});

test("recompute is idempotent and order independent, and dedupes by traceId", () => {
  const a = normalizeMeteringSample(sample({ traceId: "t-1" })).sample;
  const b = normalizeMeteringSample(sample({ traceId: "t-2", status: "failed", warmHit: false, durationMs: 800 })).sample;
  const c = normalizeMeteringSample(sample({ traceId: "t-1", durationMs: 9999 })).sample; // 重放

  const forward = recomputeUsage([a, b, c]);
  const backward = recomputeUsage([b, a]);
  const replayOnly = recomputeUsage([a, a, a]);

  assert.deepEqual(forward.totals.calls, 2);
  assert.deepEqual(forward.deduped, 1);
  assert.deepEqual(forward, recomputeUsage([a, b, c]), "同一批样本两次复算必须逐字段相同");
  assert.equal(backward.totals.calls, 2);
  assert.equal(replayOnly.totals.calls, 1);
  assert.equal(forward.totals.ok, 1);
  assert.equal(forward.totals.failed, 1);
  assert.equal(forward.totals.warmHits, 1);
  assert.equal(forward.totals.warmMisses, 1);
});

test("report separates warm hit rate per tenant and per ability@version", () => {
  const rows = [sample({ traceId: "t-1" }), sample({ traceId: "t-2", warmHit: false }), sample({ traceId: "t-3", tenant: "tenant-b", abilityId: "doc-index", version: "0.9.0" })];
  const report = recomputeUsage(rows);
  assert.equal(report.byTenant.length, 2);
  assert.equal(report.byTenant[0].warmHitRate, 0.5);
  assert.deepEqual(report.byAbility.map((a) => `${a.abilityId}@${a.version}:${a.calls}`), ["phone-farm@1.2.0:2", "doc-index@0.9.0:1"]);
});

test("efficiency metrics refuse to emit numbers when a denominator is missing", () => {
  const bad = efficiencyMetrics({ cloud: { activeSeconds: 100 }, local: { provisionedUnits: 4 } });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "ability_metrics_incomplete");
  assert.ok(bad.missing.includes("provisionedSlotSeconds"));
  assert.equal(bad.metrics, null);
});

test("efficiency metrics: U from active/provisioned seconds, h from warm/cold, R from local/cloud units", () => {
  const r = efficiencyMetrics({
    cloud: { activeSeconds: 3600, provisionedSlotSeconds: 86400, warmHits: 18, coldStarts: 2, provisionedUnits: 2 },
    local: { provisionedUnits: 8 },
  });
  assert.equal(r.ok, true);
  assert.equal(r.metrics.U, 0.0417);
  assert.equal(r.metrics.h, 0.9);
  assert.equal(r.metrics.R, 4);
});

test("zero denominators are refused rather than producing Infinity", () => {
  const r = efficiencyMetrics({ cloud: { activeSeconds: 10, provisionedSlotSeconds: 0, warmHits: 0, coldStarts: 0, provisionedUnits: 1 }, local: { provisionedUnits: 1 } });
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes("provisionedSlotSeconds>0"));
  assert.ok(r.missing.includes("warmHits+coldStarts>0"));
});
