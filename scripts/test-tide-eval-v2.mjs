#!/usr/bin/env node
// ── test-tide-eval-v2: tide-eval/v2 口径 + 快照读写 ──────────────────────────
// ACCEPTANCE: node --test scripts/test-tide-eval-v2.mjs
// 隔离：临时 SQLite 夹具（cleanLedgerEnv 清 TIDE_PG_*），绝不碰真实台账。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { cleanLedgerEnv } from "../lib/test-ledger-env.js";
import { openMetricsDb } from "./tide-metrics.mjs";
import {
  EVAL_V2_SCHEMA,
  computeEvalV2Range,
  computeEvalV2Cohorts,
  ensureEvalV2Table,
  writeEvalV2Snapshot,
  readEvalV2Report,
  readEvalV2Snapshots,
  shanghaiBucketOf,
} from "../lib/tide-eval-v2.js";

const MIN = 60_000;

// Anchor fixtures at 12:00 Asia/Shanghai so relative offsets (up to 50 min)
// never straddle a Shanghai day boundary when CI runs near midnight.
function middayShanghaiNow() {
  return Date.parse(`${new Date().toISOString().slice(0, 10)}T04:00:00Z`);
}

function makeFixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-eval-v2-"));
  const file = path.join(dir, "tide.db");
  const ddl = `
    CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, detail TEXT, at INTEGER);
    CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, created_at INTEGER);
    CREATE TABLE task_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, started_at INTEGER, closed_at INTEGER);
    CREATE TABLE session_budget (session_id TEXT PRIMARY KEY, task_id TEXT, opened_at INTEGER, closed_at INTEGER, close_reason TEXT);
    CREATE TABLE session_budget_refusals (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, reason TEXT);
  `;
  execFileSync("sqlite3", [file, ddl], { encoding: "utf8" });
  return { dir, file };
}

function insert(dbFile, sql) {
  execFileSync("sqlite3", [dbFile, sql], { encoding: "utf8" });
}

test("tide-eval/v2：同刻对齐 / gate 拆 CI / 节拍 / 成本口径", () => {
  const now = middayShanghaiNow();
  const { dir, file } = makeFixture();
  try {
    const env = cleanLedgerEnv({});
    const bucket = shanghaiBucketOf(now);
    const j = (o) => JSON.stringify(o).replace(/'/g, "''");

    // 3 张非 merge done + 1 张 merge done（均在今天、且早于 now）
    insert(file, `
      INSERT INTO task_events (task_id, kind, detail, at) VALUES
        ('bl-a--1.1','task.transition','${j({ to: "done" })}', ${now - 1 * MIN}),
        ('bl-b--1.1','task.transition','${j({ to: "done" })}', ${now - 2 * MIN}),
        ('bl-c--1.1','task.transition','${j({ to: "done" })}', ${now - 3 * MIN}),
        ('bl-a--merge','task.transition','${j({ to: "done" })}', ${now - 4 * MIN}),
        ('bl-a--1.1','task.transition','${j({ to: "running" })}', ${now - 50 * MIN});
      INSERT INTO task_ledger (task_id, created_at) VALUES
        ('bl-a--1.1', ${now - 45 * MIN}),
        ('bl-b--1.1', ${now - 20 * MIN}),
        ('bl-c--1.1', ${now - 10 * MIN});
      INSERT INTO task_claims (task_id, started_at, closed_at) VALUES
        ('bl-a--1.1', ${now - 30 * MIN}, ${now - 10 * MIN}),
        ('bl-b--1.1', ${now - 19 * MIN}, ${now - 19 * MIN + 5000}),
        ('bl-a--1.1', ${now - 5 * MIN}, ${now - 5 * MIN - 1000});
      INSERT INTO session_budget (session_id, task_id, opened_at, closed_at, close_reason) VALUES
        ('s1', 'bl-a--1.1', ${now - 40 * MIN}, ${now - 30 * MIN}, 'settle'),
        ('s2', 'bl-b--1.1', ${now - 25 * MIN}, ${now - 5 * MIN}, 'stale_reap'),
        ('s-bad', 'bl-b--1.1', ${now - 1 * MIN}, ${now - 2 * MIN}, 'orphan');
      INSERT INTO session_budget_refusals (at, reason) VALUES (${now - 2 * MIN}, 'max-live-sessions'), (${now - 3 * MIN}, 'max-new-per-hour-for-harness');
    `);
    // gate：1 pass + 1 fail(ci unknown) + 1 fail(acceptance only)
    const gateDetail = (verdict, ciStatus) => j({
      verdict,
      checks: [{ id: "ci", status: ciStatus }, { id: "acceptance", status: verdict === "pass" ? "pass" : "fail" }],
    });
    insert(file, `
      INSERT INTO task_events (task_id, kind, detail, at) VALUES
        ('bl-a--1.1','task.gate_settled','${gateDetail("pass", "pass")}', ${now - 1 * MIN}),
        ('bl-b--1.1','task.gate_settled','${gateDetail("fail", "unknown")}', ${now - 2 * MIN}),
        ('bl-c--1.1','task.gate_settled','${gateDetail("fail", "pass")}', ${now - 3 * MIN});
      INSERT INTO task_events (task_id, kind, detail, at) VALUES
        ('bl-a--1.1','task.skip_ci_pending','${j({ reason: "gate_missing_ci_only" })}', ${now - 2 * MIN}),
        ('bl-a--1.1','task.skip_ci_pending','${j({ reason: "gate_missing_ci_only" })}', ${now - 1 * MIN}),
        ('bl-b--1.1','task.wave_forced_closed','${j({ reason: "wave_close_force" })}', ${now - 3 * MIN});
    `);

    const db = openMetricsDb(file, { create: true, env });
    assert.ok(db, "temp sqlite fixture must open");
    const report = computeEvalV2Range(db, { days: 2, now, slotTarget: 18, dialect: "sqlite" });
    const today = report.days.find((d) => d.bucket === bucket);
    assert.ok(today, "today bucket present");
    assert.equal(today.done_cards, 3, "merge 卡不计入 done_cards");
    assert.equal(today.done_merges, 1);
    assert.equal(today.done_cards_aligned, 3, "今天的 done 全部落在同刻窗口内");
    assert.equal(today.gate_total, 3);
    assert.equal(today.gate_pass, 1);
    assert.equal(today.gate_infra_red, 1, "ci unknown 记基础设施红");
    assert.equal(today.gate_code_fail, 1, "acceptance fail 记代码缺陷");
    assert.equal(today.gate_pass_raw, 33.3);
    assert.equal(today.gate_pass_code, 50, "pass/(total-infra_red) = 1/2");
    assert.equal(today.gate_infra_red_share, 33.3, "CI 噪声 gate 占比单列，解释吞吐为何掉");
    assert.equal(today.sessions, 2, "closed<opened 的孤儿行排除");
    assert.equal(today.stale_reap, 1);
    assert.equal(today.stale_reap_pct, 50);
    assert.equal(today.stale_reap_minutes, 20);
    assert.equal(today.stale_reap_minutes_pct, 66.7, "stale_reap 占当日会话分钟");
    assert.equal(today.harness_minutes, 30, "10min + 20min");
    assert.equal(today.harness_min_per_done, 10);
    assert.equal(today.slot_hours_per_card, 0.17, "flow 口径：30min / 60 / 3 done");
    assert.equal(today.effective_slot_hours_per_card, 0.06, "flow 口径剔除 stale_reap：10min / 60 / 3");
    assert.equal(today.ci_pending_cards, 1, "skip_ci_pending 重复事件按卡去重");
    assert.equal(today.forced_closed_cards, 1);
    // 归因成本：done 卡自己的全部会话（a=10min，b=20min stale；c 无会话），不受同日 done 腰斩影响
    assert.equal(today.attributed_cards, 2);
    assert.equal(today.attributed_session_minutes, 30);
    assert.equal(today.attributed_stale_reap_minutes, 20);
    assert.equal(today.slot_hours_per_card_attributed, 0.25);
    assert.equal(today.slot_hours_per_card_attributed_effective, 0.08);
    assert.equal(today.attributed_stale_reap_pct, 66.7);
    assert.equal(today.claims, 2, "有效 claim 2 条（脏行 closed<started 不计）");
    assert.equal(today.noop_claims, 1);
    assert.equal(today.noop_pct, 50);
    assert.equal(today.invalid_claims, 1);
    assert.equal(today.refusals, 2);
    // 节拍：a 卡 queue=15min exec=20min cycle=44min；b 卡只有 5s no-op claim → 不进分解
    assert.equal(today.queue_wait_p50, 15);
    assert.equal(today.exec_p50, 20);
    assert.equal(today.cycle_p50, 44);
    assert.equal(today.cycle_cards, 1);
    assert.equal(today.partial_day, true);
    assert.equal(today.slot_target, 18);
    assert.ok(today.slot_util_pct > 0);

    // 快照读写往返
    ensureEvalV2Table(db);
    writeEvalV2Snapshot(db, { bucket, takenAt: now, row: today });
    writeEvalV2Snapshot(db, { bucket, takenAt: now + 1, row: { ...today, done_cards: 99 } });
    assert.equal(readEvalV2Snapshots(db, { days: 7, now }).length, 1, "同桶 upsert，不增行");
    const snap = readEvalV2Report(db, { days: 7, now });
    assert.equal(snap.ok, true);
    assert.equal(snap.schema, EVAL_V2_SCHEMA);
    assert.equal(snap.latest.done_cards, 99, "后写覆盖先写");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tide-eval/v2：无快照时 readEvalV2Report 明确报 empty 而不是全 0 正常表", () => {
  const { dir, file } = makeFixture();
  try {
    const db = openMetricsDb(file, { create: true, env: cleanLedgerEnv({}) });
    const report = readEvalV2Report(db, { days: 7, now: Date.now() });
    assert.equal(report.ok, false);
    assert.equal(report.empty.reason, "no_eval_snapshot");
    assert.deepEqual(report.days, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("tide-eval/v2 cohort：按 sysSha 归因（eval_ctx / gate / 会话 / token）", () => {
  const now = middayShanghaiNow();
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-eval-cohort-"));
  const file = path.join(dir, "tide.db");
  try {
    const ddl = `
      CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, detail TEXT, at INTEGER);
      CREATE TABLE session_budget (session_id TEXT PRIMARY KEY, task_id TEXT, opened_at INTEGER, closed_at INTEGER, close_reason TEXT);
    `;
    execFileSync("sqlite3", [file, ddl], { encoding: "utf8" });
    const j = (o) => JSON.stringify(o).replace(/'/g, "''");
    const gate = (verdict, ci) => j({ verdict, checks: [{ id: "ci", status: ci }] });
    insert(file, `
      INSERT INTO task_events (task_id, kind, detail, at) VALUES
        ('t1','task.transition','${j({ to: "done" })}', ${now - 5 * MIN}),
        ('t2','task.transition','${j({ to: "done" })}', ${now - 4 * MIN}),
        ('t3','task.transition','${j({ to: "done" })}', ${now - 3 * MIN}),
        ('t1','task.eval_ctx','${j({ sysSha: "aaa", harness: "doubao" })}', ${now - 30 * MIN}),
        ('t2','task.eval_ctx','${j({ sysSha: "aaa", harness: "claude" })}', ${now - 30 * MIN}),
        ('t3','task.eval_ctx','${j({ sysSha: "bbb", harness: "doubao" })}', ${now - 30 * MIN}),
        ('t1','task.gate_settled','${gate("pass", "pass")}', ${now - 5 * MIN}),
        ('t2','task.gate_settled','${gate("fail", "pass")}', ${now - 4 * MIN}),
        ('t3','task.gate_settled','${gate("fail", "unknown")}', ${now - 3 * MIN}),
        ('t1','task.session','${j({ acpSessionId: "x", usage: { input_tokens: 100, output_tokens: 50 }, model: "m1" })}', ${now - 6 * MIN});
      INSERT INTO session_budget (session_id, task_id, opened_at, closed_at, close_reason) VALUES
        ('s1','t1', ${now - 40 * MIN}, ${now - 30 * MIN}, 'settle'),
        ('s2','t2', ${now - 35 * MIN}, ${now - 15 * MIN}, 'settle'),
        ('s3','t3', ${now - 40 * MIN}, ${now - 10 * MIN}, 'settle');
    `);
    const db = openMetricsDb(file, { create: true, env: cleanLedgerEnv({}) });
    const rep = computeEvalV2Cohorts(db, { days: 2, now, dialect: "sqlite" });
    assert.equal(rep.ok, true);
    assert.equal(rep.cohorts.length, 2, "两个 sysSha 组");
    const a = rep.cohorts.find((c) => c.sys_sha === "aaa");
    const b = rep.cohorts.find((c) => c.sys_sha === "bbb");
    assert.ok(a && b);
    assert.equal(a.done_cards, 2);
    assert.equal(a.gate_pass_code, 50, "aaa: 1 pass / (2 - 0 infra)");
    assert.equal(a.slot_hours_per_card, 0.25, "aaa: 30min / 60 / 2");
    assert.equal(a.sessions_per_done, 1);
    assert.equal(a.tokens_in, 100);
    assert.equal(a.tokens_out, 50);
    assert.equal(a.usage_cards, 1);
    assert.deepEqual(a.models, ["m1"]);
    assert.equal(a.harness_mix.doubao, 1);
    assert.equal(a.harness_mix.claude, 1);
    assert.equal(b.done_cards, 1);
    assert.equal(b.gate_infra_red, 1);
    assert.equal(b.gate_pass_code, null, "bbb: 唯一 gate 是 CI 基础设施红，无代码级分母");
    assert.equal(b.slot_hours_per_card, 0.5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
