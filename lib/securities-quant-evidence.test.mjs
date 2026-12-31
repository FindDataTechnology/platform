// lib/securities-quant-evidence —— 确定性量化工具与计算证据单测
// （product-blueprints/securities-trading.yaml us-sec-quant-evidence）
// Run: node --test lib/securities-quant-evidence.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  CATALOG_READINGS,
  EVIDENCE_FIELDS,
  EVIDENCE_SEMANTICS,
  QUANT_TOOL_NAMES,
  QuantError,
  callQuantTool,
  computeEma,
  computeRsi,
  computeSma,
  listQuantTools,
  resolveCaller,
} from "./securities-quant-evidence.js";

const DATES = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"];
const VALUES = [10, 20, 30, 40, 50];

test("acc-sec-5：compute_sma 返回等长序列、params/warmup 与带步骤和参数的 evidence", () => {
  const result = computeSma({ dates: DATES, values: VALUES, as_of: "2026-01-05", window: 3 });

  assert.equal(result.as_of, "2026-01-05");
  assert.equal(result.input_start, "2026-01-01");
  assert.equal(result.input_end, "2026-01-05");
  assert.equal(result.input_length, 5);
  assert.deepEqual(result.params, { window: 3 });
  assert.deepEqual(result.warmup, { value: 2 });
  assert.equal(result.value.length, 5);
  assert.deepEqual(result.value.slice(0, 2), [null, null]);
  assert.deepEqual(result.value.slice(2), [20, 30, 40]);

  // evidence 六字段契约（顺序固定：evidence_id/label/value/unit/as_of/source）
  assert.ok(Array.isArray(result.evidence) && result.evidence.length === 3);
  for (const item of result.evidence) {
    assert.equal(Object.keys(item).join(","), EVIDENCE_FIELDS.join(","));
    assert.equal(item.as_of, "2026-01-05");
    assert.equal(item.source, "fd-quant:compute_sma(window=3)");
    assert.match(item.source, /window=3/);
  }
  const ids = result.evidence.map((e) => e.evidence_id);
  assert.equal(new Set(ids).size, ids.length, "evidence_id 单次响应内必须唯一");
  const byId = Object.fromEntries(result.evidence.map((e) => [e.evidence_id, e]));
  assert.deepEqual(byId["compute_sma.value_length"], {
    evidence_id: "compute_sma.value_length",
    label: "value length",
    value: 5,
    unit: "bars",
    as_of: "2026-01-05",
    source: "fd-quant:compute_sma(window=3)",
  });
  assert.equal(byId["compute_sma.value_first"].value, 20);
  assert.equal(byId["compute_sma.value_last"].value, 40);

  // 同输入两次调用逐字段一致（可复现）。
  const again = computeSma(DATES, VALUES, "2026-01-05", 3);
  assert.deepEqual(again, result);
});

test("compute_sma：窗口长于序列全 null 并出 value all_null 证据；缺失去局部传播", () => {
  const short = computeSma({ dates: DATES, values: VALUES, as_of: "2026-01-05", window: 10 });
  assert.deepEqual(short.value, [null, null, null, null, null]);
  assert.deepEqual(short.warmup, { value: 5 });
  assert.deepEqual(short.params, { window: 10 });
  assert.deepEqual(short.evidence.map((e) => e.label), ["value length", "value all_null"]);
  assert.equal(short.evidence[1].value, true);

  const withHole = computeSma({ dates: DATES, values: [1, 2, null, 4, 5], as_of: "2026-01-05", window: 2 });
  assert.deepEqual(withHole.value, [null, 1.5, null, null, 4.5]);
  assert.deepEqual(withHole.warmup, { value: 1 });
  const ev = Object.fromEntries(withHole.evidence.map((e) => [e.label, e.value]));
  assert.equal(ev["value first"], 1.5);
  assert.equal(ev["value last"], 4.5);
});

test("as_of / window / 序列纪律：越界点名拒绝、不静默截断", () => {
  const bad = (fn, code, match) => {
    assert.throws(fn, (err) => {
      assert.ok(err instanceof QuantError, `expected QuantError, got ${err?.name}`);
      assert.equal(err.code, code);
      if (match) assert.match(err.message, match);
      return true;
    });
  };
  bad(() => computeSma({ dates: DATES, values: VALUES, window: 3 }), "MISSING_AS_OF", /as_of is required/);
  bad(() => computeSma({ dates: DATES, values: VALUES, as_of: "2026/01/05", window: 3 }), "INVALID_AS_OF");
  bad(() => computeSma({ dates: DATES, values: VALUES, as_of: "2026-01-05", window: 0 }), "INVALID_WINDOW");
  bad(() => computeSma({ dates: DATES, values: VALUES, as_of: "2026-01-05", window: 1.5 }), "INVALID_WINDOW");
  bad(() => computeSma({ dates: DATES.slice(0, 4), values: VALUES, as_of: "2026-01-05" }), "INVALID_SERIES", /length mismatch/);
  bad(() => computeSma({ dates: [], values: [], as_of: "2026-01-05" }), "INVALID_SERIES", /empty/);
  bad(() => computeSma({ dates: ["2026-01-02", "2026-01-01"], values: [1, 2], as_of: "2026-01-05" }), "INVALID_SERIES", /strictly increasing/);
  // 越界数据点名第一个越界日期（2026-01-04 晚于 as_of=2026-01-03）。
  bad(() => computeSma({ dates: DATES, values: VALUES, as_of: "2026-01-03", window: 2 }), "FUTURE_DATA", /2026-01-04/);
  // 未知工具具名拒绝。
  bad(() => callQuantTool("compute_nope", {}), "UNKNOWN_TOOL", /available:/);
});

test("同族工具 compute_ema / compute_rsi 同样带 params、warmup 与 evidence", () => {
  const ema = computeEma({ dates: DATES, values: [1, 2, 3, 4, 5], as_of: "2026-01-05", window: 2 });
  // seed=1.5，alpha=2/3：1.5 → (2/3)*3+(1/3)*1.5=2.5 → 3.5 → 4.5
  assert.deepEqual(ema.value.slice(0, 1), [null]);
  assert.ok(Math.abs(ema.value[1] - 1.5) < 1e-12);
  assert.ok(Math.abs(ema.value[2] - 2.5) < 1e-12);
  assert.ok(Math.abs(ema.value[3] - 3.5) < 1e-12);
  assert.ok(Math.abs(ema.value[4] - 4.5) < 1e-12);
  assert.deepEqual(ema.warmup, { value: 1 });
  assert.equal(ema.evidence[0].source, "fd-quant:compute_ema(window=2)");

  const rsi = computeRsi({ dates: DATES, values: [10, 11, 12, 13, 14], as_of: "2026-01-05", window: 2 });
  assert.deepEqual(rsi.value.slice(0, 2), [null, null]);
  for (const v of rsi.value.slice(2)) assert.ok(Math.abs(v - 100) < 1e-12);
  assert.deepEqual(rsi.warmup, { value: 2 });
  assert.equal(rsi.evidence[0].source, "fd-quant:compute_rsi(window=2)");
  assert.ok(QUANT_TOOL_NAMES.includes("compute_sma"));
});

test("acc-sec-6：工具清单可读、evidence 语义明确、两种计数读数并存不裁决", () => {
  const listing = listQuantTools();
  assert.equal(listing.schema, "securities-quant-evidence/1");
  assert.equal(listing.source, "fd-quant");
  assert.ok(Array.isArray(listing.tools) && listing.tools.length >= 1);
  const sma = listing.tools.find((t) => t.name === "compute_sma");
  assert.ok(sma, "工具清单必须包含 compute_sma");
  assert.equal(sma.group, "technical_indicators");
  assert.ok(sma.params.window && sma.params.window.default === 20);
  assert.ok(sma.params.as_of.required === true);
  assert.deepEqual(sma.evidence_semantics.fields, ["evidence_id", "label", "value", "unit", "as_of", "source"]);
  assert.match(sma.evidence_semantics.source_example, /fd-quant:compute_sma\(window=20\)/);
  assert.deepEqual(sma.evidence_steps, ["value length", "value first", "value last"]);
  assert.equal(listing.tool_names.includes("compute_sma"), true);
  assert.equal(listing.implemented_tool_count, listing.tools.length);

  // 52 与 "58 commercial tools" 两种读数原样带出，不裁决。
  assert.equal(listing.catalog_readings.domains_json_tools, 52);
  assert.equal(listing.catalog_readings.market_catalog_description, "58 commercial tools");
  assert.equal(listing.catalog_readings.conflict, true);
  assert.equal(listing.catalog_readings.adjudicated, false);
  assert.equal(CATALOG_READINGS.adjudicated, false);
  assert.equal(EVIDENCE_SEMANTICS.fields.length, 6);
});

test("调用者身份只从请求上下文解析：body 声明无效，session/转发头/环境变量按序生效", () => {
  // body.caller 永远不能覆盖已注入身份。
  assert.deepEqual(
    resolveCaller({ user: { email: "quant@example.com" }, body: { caller: "spoof@evil.io" } }, {}),
    { caller: "quant@example.com", source: "session" },
  );
  // 网关注入的 x-forwarded-email。
  assert.deepEqual(
    resolveCaller({ headers: { "x-forwarded-email": "Quant@Example.com" } }, {}),
    { caller: "quant@example.com", source: "x-forwarded-email" },
  );
  // fd-quant 线身份头（签名形态 <id>.<ts>.<hex> 取 id 段；邮箱中的点保留）。
  assert.deepEqual(
    resolveCaller({ headers: { "x-fd-caller": "quant@example.com.1767000000.abcdef0123" } }, {}),
    { caller: "quant@example.com", source: "x-fd-caller" },
  );
  assert.deepEqual(resolveCaller({ headers: {} }, { FD_QUANT_CALLER: "env-quant" }), {
    caller: "env-quant",
    source: "env",
  });
  assert.deepEqual(resolveCaller({ headers: {}, body: { caller: "spoof" } }, {}), {
    caller: "anonymous",
    source: "fallback",
  });
});