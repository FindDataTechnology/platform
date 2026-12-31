// tests: lib/tide-retro.js（纯函数）+ scripts/tide-retro.mjs（临时 SQLite 端到端）。
// run: node --test scripts/test-tide-retro.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { rmSync, mkdtempSync } from "node:fs";
import {
  aggregateBusiness,
  blockReasonKey,
  classifyClosing,
  compareWithPrevious,
  digestOf,
  suggestionsFrom,
} from "../lib/tide-retro.js";
import {
  collectClosings,
  openMetricsDb,
  reportRetro,
  snapshotRetro,
} from "./tide-retro.mjs";

test("classifyClosing 打标 + digest 去 markdown 前缀", () => {
  const c = classifyClosing({
    reason: "ok",
    text: "**task `bl-x--1.1` 判定：FAIL**\n\n> 结论：BLOCKED，需要真机集群 env-gated 证据\n\n下一步...",
  });
  assert.ok(c.tags.includes("reason:ok"));
  assert.ok(c.tags.includes("gate_fail"));
  assert.ok(c.tags.includes("blocked"));
  assert.ok(c.tags.includes("env_gated"));
  assert.ok(!c.tags.includes("timeout"));
  assert.ok(c.digest.includes("bl-x--1.1"));
  assert.ok(!c.digest.includes("**"));
  assert.equal(digestOf(""), "");
});

test("blockReasonKey 归一化", () => {
  assert.equal(blockReasonKey("missing: acceptance"), "missing:acceptance");
  assert.equal(blockReasonKey("acceptance: unknown — acceptance carries only environment-gated criteria"), "unknown:acceptance");
  assert.equal(blockReasonKey("file-whitelist: unknown — changedFiles not supplied"), "unknown:file-whitelist");
  assert.equal(blockReasonKey("ci: unknown — no CI run for commit abc yet"), "unknown:ci");
  assert.equal(blockReasonKey(""), "");
});

test("aggregateBusiness 比率与 top 阻塞", () => {
  const metrics = aggregateBusiness({
    settled: [
      { taskId: "a", ok: true, attempts: 1, reworked: false },
      { taskId: "b", ok: true, attempts: 1, reworked: false },
      { taskId: "c", ok: false, attempts: 1, reworked: true },
      { taskId: "d", ok: true, attempts: 2, reworked: true },
    ],
    reviews: [
      { verdict: "block", reasons: ["missing: acceptance", "ci: unknown — x"] },
      { verdict: "block", reasons: ["missing: acceptance"] },
      { verdict: "pass", reasons: [] },
    ],
    closings: [{ tags: ["reason:ok", "gate_fail"] }, { tags: ["reason:ok"] }],
    timeoutEvents: 2,
    gates: [
      { verdict: "pass", ciBad: false },
      { verdict: "fail", ciBad: true }, // ci unknown/fail → infra_red，不进分母
      { verdict: "fail", ciBad: false }, // 代码级失败
    ],
  });
  assert.equal(metrics.settled_total, 4);
  assert.equal(metrics.settle_ok_rate, 0.75);
  assert.equal(metrics.rework_cards, 2);
  assert.equal(metrics.rework_rate, 0.5);
  assert.equal(metrics.first_pass_cards, 2);
  assert.equal(metrics.first_pass_rate, 0.67);
  // wave_reviews 的 pass/block 是审核 verdict，不再冒充 gate 通过率
  assert.equal(metrics.review_total, 3);
  assert.equal(metrics.review_pass, 1);
  assert.equal(metrics.review_pass_rate, 0.33);
  // 代码级 gate：与 tide-eval/v2 gate_pass_code 同口径（pass / (total - infra_red)）
  assert.equal(metrics.gate_total, 3);
  assert.equal(metrics.gate_pass, 1);
  assert.equal(metrics.gate_infra_red, 1);
  assert.equal(metrics.gate_code_fail, 1);
  assert.equal(metrics.gate_pass_raw, 0.33);
  assert.equal(metrics.gate_pass_code, 0.5);
  assert.equal(metrics.timeout_events, 2);
  assert.deepEqual(metrics.top_block_reasons[0], { key: "missing:acceptance", count: 2 });
  assert.equal(metrics.top_block_reasons[1].key, "unknown:ci");
  assert.equal(metrics.closing_tags_top[0].key, "reason:ok");
  // 空样本：比率为 null 不冒充 0
  const empty = aggregateBusiness({});
  assert.equal(empty.settle_ok_rate, null);
  assert.equal(empty.rework_rate, null);
  assert.equal(empty.gate_pass_code, null);
  assert.equal(empty.review_pass_rate, null);
});

test("compareWithPrevious 方向判定 + suggestionsFrom 有数据才说", () => {
  const cmp = compareWithPrevious(
    { settle_ok_rate: 0.8, rework_rate: 0.2, gate_pass_code: 0.5, review_pass_rate: 0.5, timeout_events: 0 },
    { settle_ok_rate: 0.5, rework_rate: 0.05, gate_pass_code: 0.5, review_pass_rate: 0.5, timeout_events: 4 },
  );
  const byId = Object.fromEntries(cmp.map((r) => [r.id, r]));
  assert.equal(byId.settle_ok_rate.verdict, "better");
  assert.equal(byId.rework_rate.verdict, "worse");
  assert.equal(byId.gate_pass_code.verdict, "flat");
  assert.equal(byId.review_pass_rate.verdict, "flat");
  assert.equal(byId.timeout_events.verdict, "better");
  const tips = suggestionsFrom({ rework_rate: 0.3, top_block_reasons: [{ key: "missing:acceptance", count: 7 }] });
  assert.ok(tips.some((t) => t.includes("missing:acceptance")));
  assert.ok(tips.some((t) => t.includes("返工率")));
});

test("端到端：collect → snapshot → report（临时 SQLite）", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-retro-"));
  const dbFile = path.join(dir, "tide.db");
  const db = openMetricsDb(dbFile, { create: true, env: {} });
  try {
    db.exec(`CREATE TABLE task_events (task_id TEXT, kind TEXT, detail TEXT, at BIGINT)`);
    db.exec(`CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, change_id TEXT, wave_id TEXT, kind TEXT, attempt INTEGER, status TEXT)`);
    db.exec(`CREATE TABLE wave_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT, change_id TEXT, reviewer TEXT, verdict TEXT, reasons TEXT, round INTEGER, at BIGINT, task_id TEXT)`);
    const now = Date.UTC(2026, 11, 22, 8, 0, 0); // 2026-12-22 16:00 +08
    db.run("INSERT INTO task_ledger VALUES ('bl-a--1.1','chg-a','w1','implement',1,'done')");
    db.run("INSERT INTO task_ledger VALUES ('bl-b--1.1','chg-b','w1','implement',2,'done')");
    db.run("INSERT INTO task_events VALUES ('bl-a--1.1','task.settled',?,?)", [JSON.stringify({ reason: "ok", evidenceRef: { text: "完成：交付已推送" } }), now - 3600_000]);
    db.run("INSERT INTO task_events VALUES ('bl-b--1.1','task.settled',?,?)", [JSON.stringify({ reason: "failed", evidenceRef: { text: "FAIL 超时 timeout" } }), now - 1800_000]);
    db.run("INSERT INTO task_events VALUES ('bl-b--1.1','task.forced_redo','{}',?)", [now - 1700_000]);
    db.run("INSERT INTO wave_reviews (wave_id, change_id, reviewer, verdict, reasons, round, at, task_id) VALUES ('w1','chg-a','verifier','pass','[]',1,?,NULL)", [now - 3600_000]);
    db.run("INSERT INTO wave_reviews (wave_id, change_id, reviewer, verdict, reasons, round, at, task_id) VALUES ('w1','chg-b','verifier','block',?,1,?,NULL)", [JSON.stringify(["missing: acceptance"]), now - 1700_000]);
    // 代码级 gate（task.gate_settled）：pass + fail(ci unknown→infra_red) + fail(code) → gate_pass_code = 1/(3-1)=0.5
    db.run("INSERT INTO task_events VALUES ('bl-a--1.1','task.gate_settled',?,?)", [JSON.stringify({ verdict: "pass", checks: [{ id: "ci", status: "pass" }] }), now - 3500_000]);
    db.run("INSERT INTO task_events VALUES ('bl-a--1.1','task.gate_settled',?,?)", [JSON.stringify({ verdict: "fail", checks: [{ id: "ci", status: "unknown" }] }), now - 3400_000]);
    db.run("INSERT INTO task_events VALUES ('bl-b--1.1','task.gate_settled',?,?)", [JSON.stringify({ verdict: "fail", checks: [{ id: "ci", status: "pass" }, { id: "lint", status: "fail" }] }), now - 1600_000]);

    const collected = collectClosings(db, { now, sinceDays: 7 });
    assert.equal(collected.collected, 2);
    assert.equal(collectClosings(db, { now, sinceDays: 7 }).collected, 0, "幂等：二次采集不重复计量");

    const snap = snapshotRetro(db, { now });
    assert.equal(snap.bucket, "2026-12-22");
    assert.equal(snap.metrics.settled_total, 2);
    assert.equal(snap.metrics.settle_ok_rate, 0.5);
    assert.equal(snap.metrics.rework_cards, 1);
    assert.equal(snap.metrics.rework_rate, 0.5);
    assert.equal(snap.metrics.first_pass_cards, 1);
    assert.equal(snap.metrics.review_pass_rate, 0.5);
    assert.equal(snap.metrics.gate_total, 3);
    assert.equal(snap.metrics.gate_pass, 1);
    assert.equal(snap.metrics.gate_infra_red, 1);
    assert.equal(snap.metrics.gate_code_fail, 1);
    assert.equal(snap.metrics.gate_pass_code, 0.5);
    assert.equal(snap.metrics.gate_pass_rate, undefined, "旧 wave_reviews 口径的 gate_pass_rate 已废弃");
    assert.equal(snap.metrics.top_block_reasons[0].key, "missing:acceptance");

    const report = reportRetro(db, { days: 7, now });
    assert.ok(report.markdown.includes("settle_ok_rate"));
    assert.ok(report.markdown.includes("bl-a--1.1"));
    assert.ok(report.markdown.includes("迭代建议"));
    assert.ok(report.closings.length >= 2);
    assert.equal(report.buckets.length >= 1, true);
    assert.equal(report.buckets.at(-1).metrics.gate_pass_code, 0.5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});