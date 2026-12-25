#!/usr/bin/env node
// ── test-tide-batch-metrics: change 事务化 4 组指标（computeBatchDesignMetrics）──
// ACCEPTANCE: node --test scripts/test-tide-batch-metrics.mjs
// 隔离：临时 SQLite 夹具（cleanLedgerEnv 清 TIDE_PG_*），绝不碰真实台账。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { cleanLedgerEnv } from "../lib/test-ledger-env.js";
import { openMetricsDb } from "./tide-metrics.mjs";
import { computeBatchDesignMetrics, parsePullSlotsModes } from "../lib/tide-eval-v2.js";

const MIN = 60_000;
const H = 60 * MIN;

function approx(actual, expected, tol = 0.05, msg = "") {
  assert.ok(
    actual != null && Math.abs(actual - expected) <= tol,
    `${msg}: expected ~${expected} (±${tol}), got ${actual}`,
  );
}

test("batch metrics：批内并行度 / 落地等待 / CI 冻结 / rework 占比", () => {
  const now = 1_800_000_000_000; // 固定时刻，断言可用精确相对时间
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-batch-metrics-"));
  const file = path.join(dir, "tide.db");
  const ddl = `
    CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, detail TEXT, at INTEGER);
    CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, change_id TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, waiting_since INTEGER);
    CREATE TABLE task_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, started_at INTEGER, closed_at INTEGER);
    CREATE TABLE session_budget (session_id TEXT PRIMARY KEY, task_id TEXT, opened_at INTEGER, closed_at INTEGER, close_reason TEXT);
  `;
  execFileSync("sqlite3", [file, ddl], { encoding: "utf8" });
  const q = (s) => JSON.stringify(s).replace(/'/g, "''");
  const sql = `
    -- chg-a：两张卡有 0.5h 重叠（-2.5h ~ -2h），a--1.1 [-3h,-2h]，a--2.1 [-2.5h,-1h]
    INSERT INTO task_ledger (task_id, change_id, status, created_at, updated_at, waiting_since) VALUES
      ('a--1.1', 'chg-a', 'done', ${now - 3 * H}, ${now - 2 * H}, NULL),
      ('a--2.1', 'chg-a', 'done', ${now - 2.5 * H}, ${now - 1 * H}, NULL),
      ('a--merge', 'chg-a', 'done', ${now - 2 * H}, ${now - 0.5 * H}, NULL),
      ('b--1.1', 'chg-b', 'ready', ${now - 4 * H}, ${now - 4 * H}, ${now - 4 * H}),
      ('b--merge', 'chg-b', 'ready', ${now - 2 * H}, ${now - 2 * H}, ${now - 2 * H}),
      ('c--merge', 'chg-c', 'queued', ${now - 10 * H}, ${now - 10 * H}, ${now - 10 * H});
    INSERT INTO task_claims (task_id, started_at, closed_at) VALUES
      ('a--1.1', ${now - 3 * H}, ${now - 2 * H}),
      ('a--2.1', ${now - 2.5 * H}, ${now - 1 * H});
    INSERT INTO task_events (task_id, kind, detail, at) VALUES
      ('a--1.1', 'task.created', '${q({ change: "chg-a" })}', ${now - 3 * H}),
      ('a--1.1', 'task.transition', '${q({ to: "done" })}', ${now - 2 * H}),
      ('a--2.1', 'task.transition', '${q({ to: "done" })}', ${now - 1 * H}),
      ('a--merge', 'task.transition', '${q({ to: "done" })}', ${now - 0.5 * H}),
      -- chg-b：CI 连带冻结 2h（已结束）+ 1.5h（仍挂起，ledger=ready）
      ('b--1.1', 'task.skip_ci_pending', '${q({ reason: "gate_missing_ci_only" })}', ${now - 4 * H}),
      ('b--1.1', 'task.transition', '${q({ to: "running" })}', ${now - 2 * H}),
      ('b--1.1', 'task.skip_ci_pending', '${q({ reason: "gate_missing_ci_only" })}', ${now - 1.5 * H}),
      -- 强制关波遗留：同一张卡两条事件（事件数≠卡数）
      ('b--1.1', 'task.wave_forced_closed', '{}', ${now - 1.2 * H}),
      ('b--1.1', 'task.wave_forced_closed', '{}', ${now - 1.1 * H}),
      -- rework：1 forced_redo / 4 settled
      ('a--1.1', 'task.forced_redo', '{}', ${now - 2 * H}),
      ('a--1.1', 'task.settled', '{}', ${now - 2 * H}),
      ('a--2.1', 'task.settled', '{}', ${now - 1 * H}),
      ('b--1.1', 'task.settled', '{}', ${now - 1 * H}),
      ('b--merge', 'task.settled', '{}', ${now - 2 * H}),
      -- claimed.mode 归因：3 rework + 1 pool
      ('a--1.1', 'task.claimed', '${q({ mode: "rework" })}', ${now - 3 * H}),
      ('a--2.1', 'task.claimed', '${q({ mode: "rework" })}', ${now - 2.5 * H}),
      ('b--1.1', 'task.claimed', '${q({ mode: "rework" })}', ${now - 4 * H}),
      ('b--1.1', 'task.claimed', '${q({ mode: "pool" })}', ${now - 1 * H});
    INSERT INTO session_budget (session_id, task_id, opened_at, closed_at, close_reason) VALUES
      ('s1', 'a--1.1', ${now - 3 * H}, ${now - 2 * H}, 'settle'),
      ('s2', 'b--1.1', ${now - 2 * H}, ${now - 1 * H}, 'stale_reap');
  `;
  execFileSync("sqlite3", [file, sql], { encoding: "utf8" });
  try {
    const env = cleanLedgerEnv({});
    const db = openMetricsDb(file, { create: true, env });
    const m = computeBatchDesignMetrics(db, { days: 7, now, dialect: "sqlite", reworkSlotShare: 79.2 });

    // 1) 批内并行度：union=2h，重叠 0.5h → 并发 (0.5*1+0.5*2+1*1)/2=1.25，≥2 占比 25%
    assert.equal(m.intra_change_active_changes, 1);
    approx(m.intra_change_concurrency, 1.25, 0.01, "批内并发");
    approx(m.intra_change_parallel_share, 25, 0.2, "并行时间占比");

    // 2) 落地等待：cycle=2.5h，lw=0.5h → share 20%，p50=30min，backlog 1 张 2h
    assert.equal(m.landing_wait_n, 1);
    approx(m.landing_wait_share_p50, 20, 0.2, "落地等待占比");
    approx(m.landing_wait_weighted_share, 20, 0.2, "加权占比");
    approx(m.landing_wait_p50_min, 30, 0.5, "p50 min");
    approx(m.landing_wait_p90_min, 30, 0.5, "p90 min");
    assert.equal(m.merge_backlog_cards, 1);
    approx(m.merge_backlog_hours, 2, 0.05, "merge 存量等待");

    // 3) CI 连带冻结：已结束 2h + 进行中 1.5h，1 张卡；skip 事件 2 条但按卡去重也是 1 张
    approx(m.ci_collateral_wait_hours, 2, 0.05, "CI 冻结已结束");
    approx(m.ci_wait_ongoing_hours, 1.5, 0.05, "CI 冻结进行中");
    assert.equal(m.ci_wait_cards, 1);
    assert.equal(m.ci_skip_events, 2, "skip_ci_pending 事件条数（暴露事件洪水）");
    assert.equal(m.ci_skip_cards, 1, "skip_ci_pending 按卡去重");

    // 4) rework：1/4=25%；claimed.mode=rework 3/4=75%；slot share 透传
    approx(m.rework_settled_ratio, 25, 0.1, "rework settled 占比");
    approx(m.rework_claim_share, 75, 0.1, "rework claim 占比");
    assert.equal(m.rework_slot_share, 79.2);

    // 5) 干扰源：强制关波 2 事件/1 卡；stale_reap 1h / 总会话 2h = 50%
    assert.equal(m.forced_closed_events, 2);
    assert.equal(m.forced_closed_cards, 1);
    assert.equal(m.stale_reap_slot_hours, 1);
    approx(m.stale_reap_slot_share, 50, 0.1, "stale_reap 槽时占比");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("batch metrics：空台账返回结构完整、不抛错", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-batch-metrics-empty-"));
  const file = path.join(dir, "tide.db");
  const ddl = `
    CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, detail TEXT, at INTEGER);
    CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, change_id TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, waiting_since INTEGER);
    CREATE TABLE task_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, started_at INTEGER, closed_at INTEGER);
  `;
  execFileSync("sqlite3", [file, ddl], { encoding: "utf8" });
  try {
    const db = openMetricsDb(file, { create: true, env: cleanLedgerEnv({}) });
    const m = computeBatchDesignMetrics(db, { days: 7, now: 1_800_000_000_000, dialect: "sqlite" });
    assert.equal(m.window_days, 7);
    assert.equal(m.intra_change_concurrency, null);
    assert.equal(m.landing_wait_share_p50, null);
    assert.equal(m.ci_collateral_wait_hours, 0);
    assert.equal(m.ci_skip_events, 0);
    assert.equal(m.ci_skip_cards, 0);
    assert.equal(m.forced_closed_cards, 0);
    assert.equal(m.stale_reap_slot_hours, 0);
    assert.equal(m.stale_reap_slot_share, null);
    assert.equal(m.rework_settled_ratio, null);
    assert.equal(m.rework_slot_share, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parsePullSlotsModes：按模式汇总「跑完 Ns」", () => {
  const text = [
    "[slot s1] rework|chg-a 跑完 100s — 回来领下一条",
    "[slot s2] pool|chg-b 跑完 50s — 回来领下一条",
    "[slot s3] rework|chg-c 跑完 50s — 回来领下一条",
    "[slot s4] steward|chg-d 跑完 20s — 回来领下一条",
    "[slot s5] first_dispatch|chg-e 跑完 10s — 回来领下一条",
  ].join("\n");
  const p = parsePullSlotsModes(text);
  assert.equal(p.seconds.rework, 150);
  assert.equal(p.seconds.pool, 50);
  assert.equal(p.counts.rework, 2);
  assert.equal(p.total_seconds, 230);
  approx(p.rework_share, 65.2, 0.1, "rework 时长占比");
  assert.equal(parsePullSlotsModes("").rework_share, null);
});