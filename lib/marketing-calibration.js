// ── 营销信号样本校准（基准样例回归）──
//
// 用一组固定基准响应（正常/空结果/部分来源失败/出口失败）跑真实的
// buildSignalsPayload，与冻结的期望状态、条数、线索数与失败跳点逐项比对；
// 任何漂移都列入 differences，不静默通过。

import { buildSignalsPayload } from "./marketing-signals.js";

export const CALIBRATION_SCHEMA = "marketing-calibration/v1";

export const DEFAULT_CALIBRATION_SAMPLES = Object.freeze([
  {
    id: "ok-two-signals",
    response: {
      signals: [
        { source: "tender", entity: "Acme", event: "招标", date: "2026-12-01", line: "采购 100 台设备" },
        { source: "tender", entity: "Beta", event: "中标", date: "2026-12-02", line: "中标 50 台设备" },
      ],
    },
    expected: { status: "ok", count: 2, lead_count: 2, failed_hop: null },
  },
  {
    id: "empty-query",
    response: { signals: [] },
    expected: { status: "empty", count: 0, lead_count: 0, failed_hop: null },
  },
  {
    id: "partial-egress",
    response: {
      signals: [{ source: "tender", entity: "Acme", event: "招标", date: "2026-12-01" }],
      source_failures: [{ source: "overseas", reason: "egress timeout" }],
    },
    expected: { status: "partial", count: 1, lead_count: 0, failed_hop: "egress" },
  },
  {
    id: "failed-egress",
    response: {
      signals: [],
      source_failures: [{ source: "overseas", reason: "egress 504 gateway timeout" }],
    },
    expected: { status: "failed", count: 0, lead_count: 0, failed_hop: "egress" },
  },
]);

/** 用固定时钟跑基准样例；返回逐样例 actual/expected/diffs 与整体 ok。 */
export function calibrateMarketingSamples({ samples = DEFAULT_CALIBRATION_SAMPLES, now = () => Date.parse("2026-12-31T00:00:00Z") } = {}) {
  const results = [];
  const differences = [];
  for (const sample of samples) {
    const payload = buildSignalsPayload({ response: sample.response, now, query: { tool: "signals_recent", args: {} } });
    const actual = {
      status: payload.status,
      count: payload.count,
      lead_count: payload.leads?.length ?? 0,
      failed_hop: payload.failed_hop,
    };
    const expected = sample.expected ?? {};
    const diffs = [];
    for (const field of ["status", "count", "lead_count", "failed_hop"]) {
      if (actual[field] !== expected[field]) {
        diffs.push({ sample: sample.id, field, expected: expected[field], actual: actual[field] });
      }
    }
    if (payload.status === "empty" && payload.failure) {
      diffs.push({ sample: sample.id, field: "empty.failure", expected: null, actual: payload.failure });
    }
    if (payload.status === "failed" && payload.ok !== false) {
      diffs.push({ sample: sample.id, field: "failed.ok", expected: false, actual: payload.ok });
    }
    results.push({ id: sample.id, ok: diffs.length === 0, actual, expected, diffs });
    differences.push(...diffs);
  }
  return {
    schema: CALIBRATION_SCHEMA,
    ok: differences.length === 0,
    checked: results.length,
    passed: results.filter((r) => r.ok).length,
    results,
    differences,
  };
}
