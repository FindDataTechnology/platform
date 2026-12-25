// tide-acp-rate-limit-backoff 判据：429 归环境级 + 短冷却 + 回 ready 不落 failed；
// launcher 重启首拍渐入（4→8→16→正常上限）；inspect --apply 把 429 failed 卡自愈回 ready。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

import {
  environmentFailureReason,
  isEnvironmentInfraError,
  envOutageDecision,
  HARNESS_429_COOLDOWN_MS_DEFAULT,
} from "./lib/harness-health.mjs";
import { restartRampCapForTick, applyRestartRampToPlan } from "./tide-drive.mjs";
import { planInspection, healRateLimitedFailed } from "./tide-inspect.mjs";
import { configureWaveLedgerDb, createWave, createTask, closeWaveDb } from "../lib/wave-ledger.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("429 归环境级：Too many requests / 710022004 / HTTP 429 → rate_limit + 短冷却 ENV_INFRA_ERROR → interrupted→ready，不消耗 steward 预算", () => {
  for (const msg of ["Too many requests", "error 710022004", "HTTP 429 from provider"]) {
    assert.equal(environmentFailureReason(msg), "rate_limit");
    assert.equal(isEnvironmentInfraError(msg), true);
    const d = envOutageDecision(msg);
    assert.equal(d?.reason, "rate_limit");
    assert.equal(d?.cooldownMs, HARNESS_429_COOLDOWN_MS_DEFAULT);
    assert.equal(d?.code, "ENV_INFRA_ERROR");
    assert.equal(d?.settle, "interrupted→ready");
    assert.equal(d?.retriesInProcess, false);
    assert.equal(d?.consumesStewardBudget, false);
  }
  assert.equal(envOutageDecision("AssertionError: 2 tests failed"), null, "普通失败不走 outage 路径");
});

test("重启首拍渐入：tick 0≤4 / tick 1→8 / tick 2→16 / tick 3 恢复 normal；非重启拍不变", () => {
  assert.equal(restartRampCapForTick(0, {}), 4);
  assert.equal(restartRampCapForTick(1, {}), 8);
  assert.equal(restartRampCapForTick(2, {}), 16);
  assert.equal(restartRampCapForTick(3, {}), null);
  assert.equal(restartRampCapForTick("", {}), null);
  assert.equal(restartRampCapForTick(0, { TIDE_RESTART_RAMP: "0" }), null);

  const twenty = Array.from({ length: 20 }, (_, i) => ({ changeId: `c${i}`, mode: "pool" }));
  const first = applyRestartRampToPlan({ planned: twenty, cap: restartRampCapForTick(0, {}), tick: 0 });
  assert.equal(first.planned.length, 4);
  assert.equal(first.deferred.length, 16);
  assert.ok(first.deferred.every((p) => /restart_ramp/.test(p.reason)), "skip 行必须具名 restart_ramp");
  const second = applyRestartRampToPlan({ planned: twenty, cap: restartRampCapForTick(1, {}), tick: 1 });
  assert.equal(second.planned.length, 8);
  const third = applyRestartRampToPlan({ planned: twenty, cap: restartRampCapForTick(2, {}), tick: 2 });
  assert.equal(third.planned.length, 16);
  const normal = applyRestartRampToPlan({ planned: twenty, cap: restartRampCapForTick(3, {}), tick: 3 });
  assert.equal(normal.planned.length, 20, "非重启正常拍不受限");
  assert.equal(normal.rampSkips.length, 0);
});

test("inspect --apply：夹具台账里 429 failed 卡回 ready 并写 task.requeued_env_429；普通 failed 卡不动", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "inspect-429-"));
  const dbFile = path.join(dir, "tide.db");
  configureWaveLedgerDb(dbFile, { explicit: true });
  const wave = createWave({ customId: "wave-429-fixture" });
  const mk = (taskId, changeId) => createTask({
    taskId, waveId: wave.waveId, changeId, repo: "fixture", baseSha: "abc123",
    branch: "feat/x", fileWhitelist: [], acceptance: ["node --test"], card: {},
  });
  mk("bl-429--1.1", "change-429");
  mk("bl-normal--1.1", "change-normal");
  mk("bl-null-change--1.1", null);
  closeWaveDb();

  const db = new Database(dbFile);
  const upd = db.prepare("UPDATE task_ledger SET status='failed', evidence_ref=? WHERE task_id=?");
  upd.run(JSON.stringify({ error: "facet chat exited 1: Too many requests (710022004)" }), "bl-429--1.1");
  upd.run(JSON.stringify({ error: "AssertionError: ordinary test failure" }), "bl-normal--1.1");
  upd.run(JSON.stringify({ error: "Too many requests (710022004)" }), "bl-null-change--1.1");
  db.close();

  const r = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "tide-inspect.mjs"), "--apply", "--reclaim-only", "--json", "--grace-ms=1000"],
    {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, TIDE_DB: dbFile, TIDE_LEDGER_BACKEND: "sqlite", TIDE_ALLOW_PG_IN_TESTS: "0" },
    },
  );
  assert.equal(r.status, 0, `stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.rateLimited429.map((x) => x.taskId), ["bl-429--1.1"]);
  const db2 = new Database(dbFile, { readonly: true });
  const status429 = db2.prepare("SELECT status FROM task_ledger WHERE task_id='bl-429--1.1'").get()?.status;
  const statusNormal = db2.prepare("SELECT status FROM task_ledger WHERE task_id='bl-normal--1.1'").get()?.status;
  const ev = db2.prepare("SELECT COUNT(*) c FROM task_events WHERE task_id='bl-429--1.1' AND kind='task.requeued_env_429'").get()?.c;
  const normalEv = db2.prepare("SELECT COUNT(*) c FROM task_events WHERE task_id='bl-normal--1.1' AND kind='task.requeued_env_429'").get()?.c;
  const statusNull = db2.prepare("SELECT status FROM task_ledger WHERE task_id='bl-null-change--1.1'").get()?.status;
  db2.close();
  assert.equal(status429, "ready", "429 failed 卡必须回 ready（不落 failed 终态）");
  assert.equal(statusNormal, "failed", "普通 failed 卡不能被动");
  assert.equal(statusNull, "failed", "无 change_id 的夹具/孤立卡不参与 429 自愈");
  assert.equal(ev, 1, "必须写具名事件 task.requeued_env_429");
  assert.equal(normalEv, 0);

  rmSync(dir, { recursive: true, force: true });
});

test("纯函数：planInspection 透传 rateLimitedFailed，healRateLimitedFailed 复用 requeue 并记审计事件", () => {
  const p = planInspection({ rateLimitedFailed: [{ taskId: "t1", evidence: "HTTP 429" }], now: 1 });
  assert.equal(p.rateLimitedFailed.length, 1);
  const calls = [];
  const r = healRateLimitedFailed([{ taskId: "t1" }], {
    now: 123,
    requeue: (taskId, opts) => { calls.push([taskId, opts]); return { ok: true }; },
    exec: (sql) => calls.push(sql),
  });
  assert.equal(r.healed, 1);
  assert.deepEqual(calls[0], ["t1", { reason: "env_429_self_heal" }]);
  assert.match(calls[1], /task\.requeued_env_429/);
});
