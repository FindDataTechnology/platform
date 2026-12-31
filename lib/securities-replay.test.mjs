// lib/securities-replay —— 确定性重放（us-sec-deterministic-replay）单测
// Run: node --test lib/securities-replay.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  MarketDataArchive,
  ReplayDataMissingError,
  ReplayValidationError,
  coverageReport,
  formatPriceUnits,
  parsePriceUnits,
  replayStrategy,
} from "./securities-replay.js";

const DAY = 86_400_000;

// 2026-01-01 .. 2026-01-09（UTC 日线，对齐 1d 网格）：
// 价格上涨 → 金叉；回落 → 死叉；再回升 → 金叉。
const CLOSES = [10, 10, 10, 12, 14, 10, 8, 9, 12];
const START = Date.UTC(2026, 0, 1);
const barsFor = (closes = CLOSES) => closes.map((close, i) => ({
  ts: START + i * DAY,
  open: String(close),
  high: String(close + 1),
  low: String(close - 1),
  close: String(close),
}));
const SYMBOL = "600519";
const START_ISO = "2026-01-01T00:00:00Z";
const END_ISO = "2026-01-09T00:00:00Z";
const STRATEGY = { id: "sma-cross-2-3", type: "sma_cross", params: { fast: 2, slow: 3, quantity: 100 } };

function seededArchive(symbol = SYMBOL, bars = barsFor()) {
  const archive = new MarketDataArchive();
  archive.ingest({ symbol, timeframe: "1d", bars });
  return archive;
}

function replayRequest(extra = {}) {
  return {
    strategy: STRATEGY,
    market: [{ symbol: SYMBOL, timeframe: "1d" }],
    from: START_ISO,
    to: END_ISO,
    ...extra,
  };
}

test("acc-sec-replay-1：同一输入两次重放，成交序列逐笔全等（时间/价格/数量）", () => {
  const archive = seededArchive();
  const first = replayStrategy({ archive, ...replayRequest() });
  const second = replayStrategy({ archive, ...replayRequest() });

  assert.equal(first.ok, true);
  assert.equal(first.schema, "securities-replay/1");
  assert.ok(first.fills.length >= 2, "策略必须真的产生成交（空序列不算证明）");
  assert.deepEqual(first.fills, second.fills, "两次重放的 fills 必须整段一致");
  assert.equal(first.fills.length, second.fills.length);
  for (let i = 0; i < first.fills.length; i += 1) {
    assert.equal(first.fills[i].seq, i + 1);
    assert.equal(first.fills[i].ts, second.fills[i].ts, `第 ${i + 1} 笔时间不同`);
    assert.equal(first.fills[i].price, second.fills[i].price, `第 ${i + 1} 笔价格不同`);
    assert.equal(first.fills[i].quantity, second.fills[i].quantity, `第 ${i + 1} 笔数量不同`);
  }
  assert.equal(first.input_digest, second.input_digest, "同一输入的 input_digest 必须相同");
  assert.equal(first.result_digest, second.result_digest, "同一结果的 result_digest 必须相同");
  assert.equal(JSON.stringify(first), JSON.stringify(second), "两次重放的完整结果应逐字节一致");
});

test("重放结果与写入/请求顺序无关：乱序写入、乱序 market 列表仍得到同一结果", () => {
  const shuffled = barsFor().slice().reverse();
  const archiveA = seededArchive(SYMBOL, barsFor());
  const archiveB = seededArchive(SYMBOL, [shuffled[3], shuffled[0], ...shuffled.slice(1, 3), ...shuffled.slice(4)]);

  const runA = replayStrategy({ archive: archiveA, ...replayRequest() });
  const runB = replayStrategy({ archive: archiveB, ...replayRequest() });
  assert.deepEqual(runA.fills, runB.fills);
  assert.equal(runA.input_digest, runB.input_digest);
  assert.equal(runA.result_digest, runB.result_digest);

  // 多标的时请求里的 market 顺序不影响结果。
  const other = "000001";
  const archiveC = new MarketDataArchive();
  archiveC.ingest({ symbol: SYMBOL, timeframe: "1d", bars: barsFor() });
  archiveC.ingest({ symbol: other, timeframe: "1d", bars: barsFor() });
  const requestFor = (market) => ({
    strategy: STRATEGY,
    market,
    from: START_ISO,
    to: END_ISO,
  });
  const forward = replayStrategy({
    archive: archiveC,
    ...requestFor([
      { symbol: SYMBOL, timeframe: "1d" },
      { symbol: other, timeframe: "1d" },
    ]),
  });
  const reversed = replayStrategy({
    archive: archiveC,
    ...requestFor([
      { symbol: other, timeframe: "1d" },
      { symbol: SYMBOL, timeframe: "1d" },
    ]),
  });
  assert.deepEqual(forward.fills, reversed.fills);
  assert.equal(forward.input_digest, reversed.input_digest);
  assert.deepEqual(forward.market.map((m) => m.symbol), [other, SYMBOL]);
});

test("sma_cross 成交口径可核对：金叉买入/死叉卖出，时间与价格取当日收盘", () => {
  const archive = seededArchive();
  const result = replayStrategy({ archive, ...replayRequest() });
  assert.deepEqual(result.fills, [
    { seq: 1, ts: "2026-01-04T00:00:00.000Z", symbol: SYMBOL, timeframe: "1d", side: "BUY", price: "12", quantity: 100 },
    { seq: 2, ts: "2026-01-07T00:00:00.000Z", symbol: SYMBOL, timeframe: "1d", side: "SELL", price: "8", quantity: 100 },
    { seq: 3, ts: "2026-01-09T00:00:00.000Z", symbol: SYMBOL, timeframe: "1d", side: "BUY", price: "12", quantity: 100 },
  ]);
  assert.deepEqual(result.summary, {
    fill_count: 3,
    buy_count: 2,
    sell_count: 1,
    symbols: [SYMBOL],
    first_fill_ts: "2026-01-04T00:00:00.000Z",
    last_fill_ts: "2026-01-09T00:00:00.000Z",
  });
});

test("acc-sec-replay-2：行情被清理后，明确报数据缺失并列出缺失区间，不产出 fills", () => {
  const archive = seededArchive();
  // 保留期清档：2026-01-04 之前的 3 根日线被清理。
  const cleaned = archive.cleanup({ before: "2026-01-04T00:00:00Z" });
  assert.equal(cleaned.removed, 3);
  assert.equal(cleaned.remaining, 6);

  let error;
  try {
    replayStrategy({ archive, ...replayRequest() });
  } catch (err) {
    error = err;
  }
  assert.ok(error instanceof ReplayDataMissingError, "缺数据必须抛 ReplayDataMissingError");
  assert.equal(error.code, "REPLAY_DATA_MISSING");
  assert.match(error.message, /数据缺失/);
  assert.match(error.message, /2026-01-01T00:00:00\.000Z/);
  assert.match(error.message, /2026-01-03T00:00:00\.000Z/);
  assert.deepEqual(error.missing, [{
    symbol: SYMBOL,
    timeframe: "1d",
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-01-03T00:00:00.000Z",
    missing_bars: 3,
  }]);
  assert.equal(error.fills, undefined, "缺数据错误不得携带任何 fills");
  assert.equal(error.ok, undefined, "缺数据不是成功结果");

  // 剩余区间仍然完整可用：清理后的重放覆盖 Jan4..Jan9，成交序列自洽。
  const rest = replayStrategy({
    archive,
    strategy: STRATEGY,
    market: [{ symbol: SYMBOL, timeframe: "1d" }],
    from: "2026-01-04T00:00:00Z",
    to: END_ISO,
  });
  assert.equal(rest.ok, true);
  assert.ok(rest.fills.length >= 1);
});

test("多处缺口与多标的缺失聚合：连续缺失槽位合并成区间，按标的/周期排序", () => {
  const archive = new MarketDataArchive();
  archive.ingest({ symbol: "600519", timeframe: "1d", bars: barsFor() });
  archive.ingest({ symbol: "000001", timeframe: "1d", bars: barsFor() });
  archive.removeRange({ symbol: "600519", timeframe: "1d", from: "2026-01-03T00:00:00Z", to: "2026-01-04T00:00:00Z" });
  archive.removeRange({ symbol: "600519", timeframe: "1d", from: "2026-01-08T00:00:00Z", to: "2026-01-08T00:00:00Z" });
  archive.cleanup({ before: "2026-01-02T00:00:00Z", symbols: ["000001"] });

  const request = {
    strategy: STRATEGY,
    market: [
      { symbol: "600519", timeframe: "1d" },
      { symbol: "000001", timeframe: "1d" },
    ],
    from: START_ISO,
    to: END_ISO,
  };
  assert.throws(
    () => replayStrategy({ archive, ...request }),
    (err) => {
      assert.ok(err instanceof ReplayDataMissingError);
      assert.deepEqual(err.missing, [
        { symbol: "000001", timeframe: "1d", from: "2026-01-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z", missing_bars: 1 },
        { symbol: "600519", timeframe: "1d", from: "2026-01-03T00:00:00.000Z", to: "2026-01-04T00:00:00.000Z", missing_bars: 2 },
        { symbol: "600519", timeframe: "1d", from: "2026-01-08T00:00:00.000Z", to: "2026-01-08T00:00:00.000Z", missing_bars: 1 },
      ]);
      assert.equal(err.missing.reduce((n, m) => n + m.missing_bars, 0), 4);
      assert.match(err.message, /000001\(1d\)/);
      assert.match(err.message, /600519\(1d\)/);
      return true;
    },
  );

  const coverage = coverageReport(archive, request);
  assert.equal(coverage.ok, false);
  assert.equal(coverage.complete, false);
  assert.equal(coverage.expected_bars, 18);
  assert.equal(coverage.present_bars, 14);
  assert.equal(coverage.missing_bars, 4);
  assert.equal(coverage.missing.length, 3);
});

test("行情完整时覆盖报告 complete=true；空档案重放列出整段缺失", () => {
  const archive = seededArchive();
  const report = coverageReport(archive, replayRequest());
  assert.equal(report.ok, true);
  assert.equal(report.complete, true);
  assert.equal(report.expected_bars, 9);
  assert.equal(report.missing_bars, 0);
  assert.deepEqual(report.missing, []);

  const empty = new MarketDataArchive();
  assert.throws(
    () => replayStrategy({ archive: empty, ...replayRequest() }),
    (err) => err instanceof ReplayDataMissingError
      && err.missing.length === 1
      && err.missing[0].missing_bars === 9
      && err.missing[0].from === "2026-01-01T00:00:00.000Z"
      && err.missing[0].to === "2026-01-09T00:00:00.000Z",
  );
});

test("价格定点口径：1e8 整数解析/格式化往返精确，无浮点漂移", () => {
  assert.equal(parsePriceUnits("3.81000000"), 381000000n);
  assert.equal(parsePriceUnits("10"), 1_000_000_000n);
  assert.equal(parsePriceUnits("0.00000001"), 1n);
  assert.equal(parsePriceUnits(3.81), 381000000n);
  assert.equal(formatPriceUnits(381000000n), "3.81");
  assert.equal(formatPriceUnits(1_000_000_000n), "10");
  assert.equal(formatPriceUnits(1n), "0.00000001");
  assert.throws(() => parsePriceUnits("abc"), (e) => e instanceof ReplayValidationError && e.code === "INVALID_PRICE");
  assert.throws(() => parsePriceUnits("1.123456789"), (e) => e.code === "INVALID_PRICE");
});

test("行情写入：重复写入同值幂等；同 ts 异值报 BAR_CONFLICT 且不留下半截写入", () => {
  const archive = new MarketDataArchive();
  const bars = barsFor();
  const first = archive.ingest({ symbol: SYMBOL, timeframe: "1d", bars });
  assert.equal(first.inserted, 9);
  assert.equal(first.duplicates, 0);
  assert.equal(first.total, 9);
  assert.equal(first.from, "2026-01-01T00:00:00.000Z");
  assert.equal(first.to, "2026-01-09T00:00:00.000Z");

  const again = archive.ingest({ symbol: SYMBOL, timeframe: "1d", bars });
  assert.equal(again.inserted, 0);
  assert.equal(again.duplicates, 9);
  assert.equal(again.total, 9);

  const conflicting = bars.slice(0, 2);
  conflicting[1] = { ...conflicting[1], close: "99" };
  assert.throws(
    () => archive.ingest({ symbol: SYMBOL, timeframe: "1d", bars: conflicting }),
    (e) => e instanceof ReplayValidationError && e.code === "BAR_CONFLICT",
  );
  // 冲突批次整体退回：原有 9 根不变，未写入的新标的也不该出现空壳。
  assert.equal(archive.totalBars(), 9);
  assert.deepEqual(archive.summary().map((s) => [s.symbol, s.bars]), [[SYMBOL, 9]]);
});

test("清理/参数校验：非法输入如实报错，不静默忽略", () => {
  const archive = seededArchive();
  assert.throws(() => archive.ingest({ symbol: SYMBOL, timeframe: "7d", bars: [] }), (e) => e.code === "INVALID_TIMEFRAME");
  assert.doesNotThrow(() => archive.ingest({ symbol: SYMBOL, timeframe: "1d", bars: [] }), "空数组是合法 no-op");
  assert.throws(() => archive.cleanup({}), (e) => e.code === "INVALID_REQUEST");
  assert.throws(
    () => archive.ingest({
      symbol: SYMBOL,
      timeframe: "1d",
      bars: [{ ts: "2026-01-01T01:00:00Z", open: "1", high: "2", low: "1", close: "2" }],
    }),
    (e) => e.code === "INVALID_BAR",
  );
  assert.throws(() => seededArchive(SYMBOL, [{ ...barsFor()[0], high: "1", low: "2" }]), (e) => e.code === "INVALID_BAR");

  assert.throws(
    () => replayStrategy({ archive, ...replayRequest(), strategy: { type: "sma_cross", params: { fast: 5, slow: 3 } } }),
    (e) => e.code === "INVALID_STRATEGY",
  );
  assert.throws(
    () => replayStrategy({ archive, ...replayRequest(), strategy: { type: "magic" } }),
    (e) => e.code === "INVALID_STRATEGY",
  );
  assert.throws(
    () => replayStrategy({
      archive,
      strategy: STRATEGY,
      market: [{ symbol: SYMBOL, timeframe: "1d", from: "2026-01-09T00:00:00Z", to: "2026-01-01T00:00:00Z" }],
    }),
    (e) => e.code === "INVALID_RANGE",
  );
  assert.throws(
    () => replayStrategy({
      archive,
      strategy: STRATEGY,
      market: [
        { symbol: SYMBOL, timeframe: "1d", from: "2026-01-01T00:00:00Z", to: "2026-01-05T00:00:00Z" },
        { symbol: SYMBOL, timeframe: "1d", from: "2026-01-02T00:00:00Z", to: "2026-01-06T00:00:00Z" },
      ],
    }),
    (e) => e.code === "INVALID_REQUEST",
  );

  // 清理可按 symbols 限定：只动指定标的。
  const other = "000001";
  archive.ingest({ symbol: other, timeframe: "1d", bars: barsFor() });
  const cleaned = archive.cleanup({ before: "2026-01-02T00:00:00Z", symbols: [other] });
  assert.equal(cleaned.removed, 1);
  assert.equal(archive.bars(SYMBOL, "1d", Date.parse(START_ISO), Date.parse(END_ISO)).length, 9);
  assert.equal(archive.bars(other, "1d", Date.parse(START_ISO), Date.parse(END_ISO)).length, 8);
});