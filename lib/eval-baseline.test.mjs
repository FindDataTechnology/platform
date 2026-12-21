// lib/eval-baseline.test.mjs —— tide-eval-baseline 1.1 纯函数验收。
// 验收单元：eval-baseline-pure-functions（node --test lib/eval-baseline.test.mjs）。
// 覆盖 A1 指标定义 / A2 中位基线窗口与 minSamples / A3 双向判定 / A4 告警与表格。
// 含负例（必须红）：去掉 minSamples 判断 → A2 红；把 down 方向判反 → A3 红。
import test from "node:test";
import assert from "node:assert/strict";

import {
  METRICS_SCHEMA,
  METRIC_DEFS,
  baselineOf,
  compareWithBaseline,
  regressionAlarms,
  renderBaselineTable,
} from "./eval-baseline.js";

const V1_DIRECTIONS = {
  done_cards: "up",
  sessions: "info",
  sessions_per_done_card: "down",
  median_claim_to_settle_min: "down",
  stale_reap: "down",
  timeout_events: "down",
  forced_redo: "down",
  refusals: "down",
  refusals_max_live: "down",
  queued_cards: "info",
  ready_cards: "info",
  blocked_cards: "info",
  live_sessions: "info",
};

const snap = (bucket, metrics) => ({ bucket, metrics });
const entry = (value, samples = 5, insufficient = false) => ({ value, samples, insufficient });
const rowOf = (rows, id) => rows.find((r) => r.id === id);

test("A1: METRICS_SCHEMA 与 v1 13 项指标定义齐全、方向正确", () => {
  assert.equal(METRICS_SCHEMA, "tide-eval/v1");
  assert.ok(Array.isArray(METRIC_DEFS), "METRIC_DEFS 应为数组");

  const byId = new Map(METRIC_DEFS.map((def) => [def.id, def]));
  assert.equal(byId.size, METRIC_DEFS.length, "指标 id 不应重复");

  for (const [id, direction] of Object.entries(V1_DIRECTIONS)) {
    const def = byId.get(id);
    assert.ok(def, `缺指标定义: ${id}`);
    for (const field of ["label", "unit", "direction", "desc"]) {
      assert.equal(typeof def[field], "string", `${id}.${field} 应为字符串`);
      assert.ok(def[field].length > 0, `${id}.${field} 不应为空`);
    }
    assert.equal(def.direction, direction, `${id}.direction 应为 ${direction}`);
  }

  assert.ok(METRIC_DEFS.length >= 13, "v1 指标集至少 13 项");
  assert.equal(byId.get("done_cards").direction, "up");
  assert.equal(byId.get("stale_reap").direction, "down");
});

test("A2: baselineOf 取被判定桶之前 ≤7 天快照的中位数", () => {
  const history = [
    // 12-10 距 12-20 有 10 天，落在 7 天窗外
    snap("2026-12-10", { done_cards: 10, sessions: 1 }),
    snap("2026-12-13", { done_cards: 5, sessions: 10 }),
    snap("2026-12-15", { done_cards: 15, sessions: 20 }),
    snap("2026-12-17", { done_cards: 25, sessions: 30 }),
    snap("2026-12-19", { done_cards: 35, sessions: 40 }),
    // 被判定桶自身必须被 excludeBucket 排除（0 不能拉低基线）
    snap("2026-12-20", { done_cards: 0, sessions: 999 }),
  ];

  const base = baselineOf(history, { excludeBucket: "2026-12-20", days: 7 });
  // done_cards: [5, 15, 25, 35] → 中位 (15+25)/2 = 20
  assert.deepEqual(base.done_cards, { value: 20, samples: 4, insufficient: false });
  // sessions: [10, 20, 30, 40] → 中位 25
  assert.deepEqual(base.sessions, { value: 25, samples: 4, insufficient: false });

  // 换被判定桶：12-19 之前 ≤7 天只剩 12-13/15/17 三天 → 中位 15
  const base19 = baselineOf(history, { excludeBucket: "2026-12-19", days: 7 });
  assert.deepEqual(base19.done_cards, { value: 15, samples: 3, insufficient: false });
});

test("A2 负例: 样本 < minSamples 不出结论（2 个样本不得冒充基线）", () => {
  const history = [
    snap("2026-12-18", { done_cards: 10 }),
    snap("2026-12-19", { done_cards: 100 }),
    snap("2026-12-20", { done_cards: 999 }),
  ];

  const base = baselineOf(history, { excludeBucket: "2026-12-20" });
  // 若实现去掉 minSamples 判断，这里会得到中位 55、insufficient=false → 断言红。
  assert.equal(base.done_cards.value, null, "样本不足时基线必须为 null，不得给中位/0/单点");
  assert.equal(base.done_cards.samples, 2);
  assert.equal(base.done_cards.insufficient, true);

  // 完全无历史：samples=0，同样不出结论
  assert.deepEqual(base.stale_reap, { value: null, samples: 0, insufficient: true });

  // 显式 minSamples=2 时 2 个样本才够（证明参数生效，且默认阈值是 3）
  const relaxed = baselineOf(history, { excludeBucket: "2026-12-20", minSamples: 2 });
  assert.deepEqual(relaxed.done_cards, { value: 55, samples: 2, insufficient: false });
});

test("A2 边界: 同桶重复只留最后一条、非数值样本不计入", () => {
  const dup = [
    snap("2026-12-18", { done_cards: 10 }),
    snap("2026-12-18", { done_cards: 30 }),
    snap("2026-12-19", { done_cards: 20 }),
  ];
  const base = baselineOf(dup, { excludeBucket: "2026-12-20", minSamples: 2 });
  assert.deepEqual(base.done_cards, { value: 25, samples: 2, insufficient: false });

  const dirty = [
    snap("2026-12-16", { done_cards: null, stale_reap: 4 }),
    snap("2026-12-17", { done_cards: "80", stale_reap: 6 }),
    snap("2026-12-18", { done_cards: Number.NaN, stale_reap: 8 }),
    snap("2026-12-19", { done_cards: 20, stale_reap: null }),
  ];
  const baseDirty = baselineOf(dirty, { excludeBucket: "2026-12-20" });
  assert.deepEqual(baseDirty.done_cards, { value: null, samples: 1, insufficient: true });
  assert.deepEqual(baseDirty.stale_reap, { value: 6, samples: 3, insufficient: false });

  // 非法 bucket 整条丢弃
  const bad = baselineOf(
    [{ bucket: "not-a-date", metrics: { done_cards: 999 } }, snap("2026-12-19", { done_cards: 20 })],
    { excludeBucket: "2026-12-20" },
  );
  assert.deepEqual(bad.done_cards, { value: null, samples: 1, insufficient: true });
});

test("A2 边界: minSamples=0 也不得用空样本算中位数（median([]) 是 NaN）", () => {
  // 回归：minSamples=0 曾让「零样本」通过 insufficient 判断，median([]) 返回 NaN，
  // 于是 { value: NaN, insufficient: false } 对外谎报「基线充足」。
  const empty = baselineOf([], { excludeBucket: "2026-12-20", minSamples: 0 });
  for (const def of METRIC_DEFS) {
    const entry = empty[def.id];
    assert.equal(entry.value, null, `${def.id}: 零样本基线必须为 null`);
    assert.equal(entry.samples, 0);
    assert.equal(entry.insufficient, true, `${def.id}: 零样本必须 insufficient`);
  }

  // 对照：minSamples=0 的正当语义保留——单点可以当基线（不是把参数焊死）。
  const single = baselineOf([snap("2026-12-19", { done_cards: 42 })], {
    excludeBucket: "2026-12-20",
    minSamples: 0,
  });
  assert.deepEqual(single.done_cards, { value: 42, samples: 1, insufficient: false });

  // 且该缺口不会被 compareWithBaseline 误判成结论。
  const rows = compareWithBaseline({ done_cards: 50 }, empty);
  assert.equal(rows.find((r) => r.id === "done_cards").verdict, "insufficient-samples");
});

test("A3: compareWithBaseline 两个方向的 worse/better/ok", () => {
  const baseline = {
    done_cards: entry(100),
    stale_reap: entry(50),
    sessions_per_done_card: entry(100),
    sessions: entry(5),
  };
  const rows = compareWithBaseline(
    {
      done_cards: 50, // up -50% → worse
      stale_reap: 200, // down +300% → worse（down 判反则此条红）
      sessions_per_done_card: 50, // down -50% → better
      sessions: 10,
    },
    baseline,
  );

  assert.equal(rowOf(rows, "done_cards").verdict, "worse");
  assert.equal(rowOf(rows, "done_cards").deltaPct, -50);
  assert.equal(rowOf(rows, "stale_reap").verdict, "worse");
  assert.equal(rowOf(rows, "stale_reap").deltaPct, 300);
  assert.equal(rowOf(rows, "sessions_per_done_card").verdict, "better");
  assert.equal(rowOf(rows, "sessions").verdict, "info");
  assert.equal(rowOf(rows, "sessions").deltaPct, 100);

  const ok = compareWithBaseline(
    { done_cards: 120, stale_reap: 40 },
    { done_cards: entry(100), stale_reap: entry(50) },
  );
  assert.equal(rowOf(ok, "done_cards").verdict, "ok");
  assert.equal(rowOf(ok, "stale_reap").verdict, "ok");
});

test("A3 边界: ±30% 边界与可配置 regressionPct", () => {
  const rows = compareWithBaseline(
    {
      done_cards: 70, // up -30% → worse
      stale_reap: 130, // down +30% → worse
      refusals: 129, // down +29% → ok
      timeout_events: 70, // down -30% → better
    },
    {
      done_cards: entry(100),
      stale_reap: entry(100),
      refusals: entry(100),
      timeout_events: entry(100),
    },
  );
  assert.equal(rowOf(rows, "done_cards").verdict, "worse");
  assert.equal(rowOf(rows, "stale_reap").verdict, "worse");
  assert.equal(rowOf(rows, "refusals").verdict, "ok");
  assert.equal(rowOf(rows, "timeout_events").verdict, "better");

  const strict = compareWithBaseline({ done_cards: 85 }, { done_cards: entry(100) }, { regressionPct: 10 });
  assert.equal(rowOf(strict, "done_cards").verdict, "worse");
});

test("A3 负例: baseline 为 0 或缺失 → no-baseline；样本不足 → 不出结论", () => {
  const rows = compareWithBaseline(
    { done_cards: 50, stale_reap: 200, sessions: 10, refusals: 5 },
    {
      done_cards: entry(0),
      // 基线映射里没有 stale_reap → 缺失 → no-baseline
      sessions: entry(5),
      // 只有 2 天历史 → insufficient-samples
      refusals: { value: null, samples: 2, insufficient: true },
    },
  );

  assert.equal(rowOf(rows, "done_cards").verdict, "no-baseline");
  assert.equal(rowOf(rows, "done_cards").deltaPct, null);
  assert.equal(rowOf(rows, "stale_reap").verdict, "no-baseline");
  assert.equal(rowOf(rows, "refusals").verdict, "insufficient-samples");
  assert.equal(rowOf(rows, "sessions").verdict, "info");

  // baselineOf 对「完全没有历史」也返回 samples=0/insufficient=true；
  // 这必须是 insufficient-samples（tide metrics show 只有今日 1 行时的口径）。
  const noHistory = baselineOf([snap("2026-12-20", { done_cards: 50 })], { excludeBucket: "2026-12-20" });
  assert.equal(compareWithBaseline({ done_cards: 50 }, noHistory).find((r) => r.id === "done_cards").verdict,
    "insufficient-samples");

  const missing = compareWithBaseline({ done_cards: 50 }, {});
  assert.equal(rowOf(missing, "done_cards").verdict, "no-baseline");
  assert.deepEqual(regressionAlarms(rows), []);
});

test("A2+A3 集成: spec Scenario——2 天 done_cards / 4 天 sessions", () => {
  const today = "2026-12-20";
  const history = [
    snap("2026-12-16", { done_cards: 10, sessions: 10 }),
    snap("2026-12-17", { sessions: 20 }),
    snap("2026-12-18", { done_cards: 100, sessions: 30 }),
    snap("2026-12-19", { sessions: 40 }),
    snap(today, { done_cards: 50, sessions: 5 }),
  ];
  const base = baselineOf(history, { excludeBucket: today });
  assert.deepEqual(base.done_cards, { value: null, samples: 2, insufficient: true });
  assert.deepEqual(base.sessions, { value: 25, samples: 4, insufficient: false });

  const rows = compareWithBaseline({ done_cards: 50, sessions: 5 }, base);
  assert.equal(rowOf(rows, "done_cards").verdict, "insufficient-samples");
  assert.equal(rowOf(rows, "sessions").verdict, "info");
  assert.equal(rowOf(rows, "sessions").baseline, 25);
  assert.equal(rowOf(rows, "sessions").samples, 4);
  assert.deepEqual(regressionAlarms(rows), []);
});

test("A4: regressionAlarms 只返回 worse；renderBaselineTable 含 id/当前/基线/Δ%/判定", () => {
  const rows = compareWithBaseline(
    { done_cards: 50, stale_reap: 200, sessions: 10, refusals: 5 },
    {
      done_cards: entry(100, 4),
      stale_reap: entry(50, 6),
      sessions: entry(5, 4),
      refusals: entry(0, 4),
    },
  );

  assert.deepEqual(regressionAlarms(rows).map((r) => r.id), ["done_cards", "stale_reap"]);

  const table = renderBaselineTable(rows);
  const lines = table.split("\n");
  assert.ok(lines[0].includes("指标") && lines[0].includes("当前") && lines[0].includes("基线"));
  assert.ok(lines[0].includes("Δ%") && lines[0].includes("判定"));

  const doneLine = lines.find((line) => line.startsWith("done_cards"));
  assert.ok(doneLine, "表里应有 done_cards 行");
  for (const part of ["50", "100", "(n=4)", "-50.0%", "worse"]) {
    assert.ok(doneLine.includes(part), `done_cards 行缺 ${part}: ${doneLine}`);
  }

  const staleLine = lines.find((line) => line.startsWith("stale_reap"));
  for (const part of ["200", "50", "(n=6)", "+300.0%", "worse"]) {
    assert.ok(staleLine.includes(part), `stale_reap 行缺 ${part}: ${staleLine}`);
  }

  const sessionsLine = lines.find((line) => line.startsWith("sessions "));
  assert.ok(sessionsLine.includes("info"));

  const refusalsLine = lines.find((line) => line.startsWith("refusals"));
  assert.ok(refusalsLine.includes("no-baseline"));
  assert.ok(refusalsLine.includes("—"));

  // 空 rows 仍输出表头，不抛错
  assert.equal(renderBaselineTable([]).split("\n").length, 1);
});

test("输入容错: {metrics} 包装、payload 快照、未指定 excludeBucket", () => {
  const history = [
    { bucket: "2026-12-18", payload: JSON.stringify({ schema: METRICS_SCHEMA, metrics: { done_cards: 10 } }) },
    { bucket: "2026-12-19", payload: { metrics: { done_cards: 30 } } },
    { bucket: "2026-12-20", metrics: { done_cards: 20 } },
  ];

  const base = baselineOf(history, { days: 7 });
  assert.deepEqual(base.done_cards, { value: 20, samples: 3, insufficient: false });

  const rows = compareWithBaseline({ metrics: { done_cards: 20 } }, { done_cards: 20 });
  assert.equal(rowOf(rows, "done_cards").verdict, "ok");
  assert.equal(rowOf(rows, "done_cards").deltaPct, 0);
});
