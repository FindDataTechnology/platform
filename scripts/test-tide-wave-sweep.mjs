// fix-wave-open-leak 1.2 — tide-wave-sweep 单测（判据 sweep-works）
//
// 覆盖：
//   ① classifyWave 纯函数：全终态卡=僵尸；含 running 卡=不动；未知状态保守留波；
//   ② planSweep 真 sqlite 台账：分 zombie / kept，closed 波不进扫描面；
//   ③ CLI dry-run：只读打开，报出僵尸波清单与卡状态证据，台账一格不改；
//   ④ CLI --apply：关全终态波并留 wave.auto_closed_stale 事件；有 running/offered
//      卡的波绝不动；再跑一次是幂等空扫；
//   ⑤ applySweep 竞态兜底：即使调用方硬塞进僵尸清单，有活卡的波仍被
//      closeWave(force:false) 拒绝（WAVE_CLOSE_REFUSED），波保持 open、无事件。
//
// Run: node --test scripts/test-tide-wave-sweep.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

import {
  configureWaveLedgerDb,
  closeWaveDb,
  getWaveDb,
  createWave,
  createTask,
  closeWave,
} from "../lib/wave-ledger.js";
import {
  classifyWave,
  planSweep,
  applySweep,
} from "./tide-wave-sweep.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const SCRIPT = path.join(HERE, "tide-wave-sweep.mjs");

async function withTmpDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-wave-sweep-test-"));
  const file = path.join(dir, "tide.db");
  try {
    // await 让异步用例（applySweep）在 dir 被删/连接被关之前跑完，
    // 否则 cleanup 先于 await 重启连接，fixture 库消失变成 "Wave ... not found"。
    return await fn(file, dir);
  } finally {
    closeWaveDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function addCard(waveId, taskId) {
  createTask({
    taskId,
    waveId,
    repo: "/tmp/repo",
    baseSha: "8610b4e0b617274e6bce31ea03c4a20033eb6e1b",
    branch: "drive/test",
    acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }],
  });
}

function setStatus(taskId, status) {
  getWaveDb().prepare("UPDATE task_ledger SET status = ?, updated_at = ? WHERE task_id = ?")
    .run(status, Date.now(), taskId);
}

/**
 * 造一份真 sqlite 台账：
 *   - wave-z-done:      fleet-a，卡 done + failed            → zombie
 *   - wave-z-cancelled: fleet-b，卡 cancelled（单卡）         → zombie
 *   - wave-z-empty:     fleet-c，0 张卡                       → zombie（无活工作）
 *   - wave-live-run:    fleet-d，卡 running + done            → kept（活卡保护）
 *   - wave-live-offer:  fleet-e，卡 offered                   → kept
 *   - wave-closed:      fleet-f，已关闭波                     → 不在扫描面
 * 返回 { file, zombies, kept, closedWaveId }
 */
function seedFixture(file) {
  configureWaveLedgerDb(file);

  const w1 = createWave({ customId: "wave-z-done", fleetId: "fleet-a" });
  addCard(w1.waveId, "t-done");
  addCard(w1.waveId, "t-failed");
  setStatus("t-done", "done");
  setStatus("t-failed", "failed");

  const w2 = createWave({ customId: "wave-z-cancelled", fleetId: "fleet-b" });
  addCard(w2.waveId, "t-cancelled");
  setStatus("t-cancelled", "cancelled");

  // 一个只有空波的下标也要被清扫——创建即验证，句柄本身不再使用。
  createWave({ customId: "wave-z-empty", fleetId: "fleet-c" });

  const w4 = createWave({ customId: "wave-live-run", fleetId: "fleet-d" });
  addCard(w4.waveId, "t-running");
  addCard(w4.waveId, "t-done-2");
  setStatus("t-running", "running");
  setStatus("t-done-2", "done");

  const w5 = createWave({ customId: "wave-live-offer", fleetId: "fleet-e" });
  addCard(w5.waveId, "t-offered");

  const w6 = createWave({ customId: "wave-closed", fleetId: "fleet-f" });
  addCard(w6.waveId, "t-closed-card");
  setStatus("t-closed-card", "done");
  closeWave(w6.waveId, { force: false, reason: "fixture_closed" });

  closeWaveDb();
  return {
    file,
    zombies: ["wave-z-done", "wave-z-cancelled", "wave-z-empty"],
    kept: ["wave-live-run", "wave-live-offer"],
    closedWaveId: "wave-closed",
  };
}

function readWaves(file) {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare("SELECT wave_id, status, closed_at FROM wave_ledger ORDER BY wave_id").all();
  } finally {
    db.close();
  }
}

function readWaveEvents(file, waveId, kind = null) {
  const db = new Database(file, { readonly: true });
  try {
    const rows = kind
      ? db.prepare("SELECT kind, detail, at FROM wave_events WHERE wave_id = ? AND kind = ? ORDER BY id").all(waveId, kind)
      : db.prepare("SELECT kind, detail, at FROM wave_events WHERE wave_id = ? ORDER BY id").all(waveId);
    return rows.map((r) => ({ kind: r.kind, detail: JSON.parse(r.detail), at: r.at }));
  } finally {
    db.close();
  }
}

function countWaveEvents(file) {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare("SELECT COUNT(*) AS n FROM wave_events").get().n;
  } finally {
    db.close();
  }
}

test("classifyWave: 全终态卡是僵尸；含 running 卡留波；未知状态保守留波", () => {
  const allTerminal = classifyWave(
    { waveId: "w-z", fleetId: "f-1" },
    [
      { taskId: "t1", status: "done" },
      { taskId: "t2", status: "failed" },
      { taskId: "t3", status: "cancelled" },
    ],
  );
  assert.equal(allTerminal.zombie, true);
  assert.deepEqual(allTerminal.activeTasks, []);
  assert.deepEqual(allTerminal.byStatus, { done: 1, failed: 1, cancelled: 1 });
  assert.equal(allTerminal.cardCount, 3);

  const withRunning = classifyWave(
    { waveId: "w-run", fleetId: "f-2" },
    [
      { taskId: "t1", status: "done" },
      { taskId: "t2", status: "running" },
    ],
  );
  assert.equal(withRunning.zombie, false);
  assert.deepEqual(withRunning.activeTasks, [{ taskId: "t2", status: "running" }]);

  const unknownState = classifyWave(
    { waveId: "w-unknown", fleetId: "f-3" },
    [{ taskId: "t1", status: "some_future_state" }],
  );
  assert.equal(unknownState.zombie, false, "未知状态必须当活卡保守留波");

  const emptyWave = classifyWave({ waveId: "w-empty", fleetId: "f-4" }, []);
  assert.equal(emptyWave.zombie, true);
  assert.equal(emptyWave.cardCount, 0);
});

test("planSweep: 真 sqlite 台账分成 zombie / kept，closed 波不进扫描面", () =>
  withTmpDir((file) => {
    const fx = seedFixture(file);
    const db = new Database(file, { readonly: true });
    let plan;
    try {
      plan = planSweep(db);
    } finally {
      db.close();
    }
    assert.equal(plan.scanned, 5, "只扫 5 支 open 波，已 closed 的不算");
    assert.deepEqual(plan.zombies.map((w) => w.waveId).sort(), [...fx.zombies].sort());
    assert.deepEqual(plan.kept.map((w) => w.waveId).sort(), [...fx.kept].sort());

    const byId = new Map(plan.zombies.map((w) => [w.waveId, w]));
    assert.deepEqual(byId.get("wave-z-done").byStatus, { done: 1, failed: 1 });
    assert.equal(byId.get("wave-z-done").fleetId, "fleet-a");
    assert.equal(byId.get("wave-z-cancelled").cardCount, 1);
    assert.equal(byId.get("wave-z-empty").cardCount, 0);

    const keptRun = plan.kept.find((w) => w.waveId === "wave-live-run");
    assert.deepEqual(keptRun.activeTasks, [{ taskId: "t-running", status: "running" }]);
    assert.deepEqual(keptRun.byStatus, { done: 1, running: 1 });
    assert.ok(!plan.zombies.some((w) => w.waveId === fx.closedWaveId));
  }));

test("CLI dry-run: 只读不改台账，输出僵尸波清单与卡状态证据", () =>
  withTmpDir((file) => {
    const fx = seedFixture(file);
    const before = readWaves(file);
    const eventsBefore = countWaveEvents(file);

    const out = execFileSync(process.execPath, [SCRIPT, "--db", file, "--json"], {
      cwd: REPO,
      encoding: "utf8",
    });
    const report = JSON.parse(out);

    assert.equal(report.mode, "dry-run");
    assert.equal(report.scanned, 5);
    assert.equal(report.zombieCount, 3);
    assert.equal(report.keptCount, 2);
    assert.deepEqual(report.zombies.map((w) => w.waveId).sort(), [...fx.zombies].sort());
    assert.deepEqual(report.kept.map((w) => w.waveId).sort(), [...fx.kept].sort());
    const zDone = report.zombies.find((w) => w.waveId === "wave-z-done");
    assert.deepEqual(zDone.byStatus, { done: 1, failed: 1 }, "每张卡状态点名作证据");

    assert.deepEqual(readWaves(file), before, "dry-run 不得改动 wave_ledger 任何一格");
    assert.equal(countWaveEvents(file), eventsBefore, "dry-run 不得写任何 wave_events");

    // 人类可读模式也点名 ZOMBIE / KEPT 与摘要
    const text = execFileSync(process.execPath, [SCRIPT, "--db", file], {
      cwd: REPO,
      encoding: "utf8",
    });
    assert.match(text, /DRY-RUN/);
    assert.match(text, /ZOMBIE wave-z-done fleet=fleet-a cards=2 \(done=1,failed=1\)/);
    assert.match(text, /KEPT\s+wave-live-run fleet=fleet-d cards=2 \(done=1,running=1\)/);
    assert.match(text, /3 zombie wave\(s\) would be closed/);
  }));

test("CLI --apply: 关全终态波 + 留 wave.auto_closed_stale 事件，running/offered 波不动", () =>
  withTmpDir((file) => {
    const fx = seedFixture(file);

    const out = execFileSync(process.execPath, [SCRIPT, "--db", file, "--apply", "--json"], {
      cwd: REPO,
      encoding: "utf8",
    });
    const report = JSON.parse(out);
    assert.equal(report.mode, "apply");
    assert.equal(report.zombieCount, 3);
    assert.equal(report.keptCount, 2);
    assert.deepEqual(report.closed.map((c) => c.waveId).sort(), [...fx.zombies].sort());
    assert.ok(report.closed.every((c) => c.noop === false));
    assert.deepEqual(report.skipped, []);

    const waves = new Map(readWaves(file).map((w) => [w.wave_id, w]));
    for (const wid of fx.zombies) {
      assert.equal(waves.get(wid).status, "closed", `${wid} 应被关闭`);
      assert.ok(waves.get(wid).closed_at, `${wid} 应有 closed_at`);
    }
    for (const wid of fx.kept) {
      assert.equal(waves.get(wid).status, "open", `${wid} 有活卡，绝不能被清扫`);
      assert.equal(waves.get(wid).closed_at, null);
    }
    assert.equal(waves.get(fx.closedWaveId).status, "closed");

    // 每支被扫的波各留一条 wave.auto_closed_stale，带卡状态证据
    for (const wid of fx.zombies) {
      const stale = readWaveEvents(file, wid, "wave.auto_closed_stale");
      assert.equal(stale.length, 1, `${wid} 应恰有一条 wave.auto_closed_stale`);
      const d = stale[0].detail;
      assert.equal(d.via, "tide-wave-sweep");
      assert.equal(d.reason, "all_cards_terminal");
      assert.equal(d.fleetId, {
        "wave-z-done": "fleet-a",
        "wave-z-cancelled": "fleet-b",
        "wave-z-empty": "fleet-c",
      }[wid]);
      assert.equal(d.cardCount, { "wave-z-done": 2, "wave-z-cancelled": 1, "wave-z-empty": 0 }[wid]);
      assert.ok(d.cardStatuses && typeof d.cardStatuses === "object");
      assert.equal(readWaveEvents(file, wid, "wave.closed").length, 1, `${wid} 也应有 wave.closed`);
    }
    assert.deepEqual(
      readWaveEvents(file, "wave-z-done", "wave.auto_closed_stale")[0].detail.cardStatuses,
      { done: 1, failed: 1 },
    );

    // 活卡波没有任何清扫/关闭事件
    for (const wid of fx.kept) {
      assert.deepEqual(readWaveEvents(file, wid, "wave.auto_closed_stale"), []);
      assert.deepEqual(readWaveEvents(file, wid, "wave.closed"), []);
    }

    // 第二次 --apply 幂等：只剩 2 支活波，0 僵尸
    const again = JSON.parse(execFileSync(process.execPath, [SCRIPT, "--db", file, "--apply", "--json"], {
      cwd: REPO,
      encoding: "utf8",
    }));
    assert.equal(again.scanned, 2);
    assert.equal(again.zombieCount, 0);
    assert.equal(again.keptCount, 2);
    assert.deepEqual(again.closed, []);
    assert.deepEqual(again.skipped, []);
  }));

test("applySweep 竞态兜底: 硬塞有 running 卡的波进僵尸清单仍被 closeWave(force:false) 拒绝", () =>
  withTmpDir(async (file) => {
    const fx = seedFixture(file);
    const result = await applySweep(file, {
      zombies: [{
        waveId: "wave-live-run",
        fleetId: "fleet-d",
        cardCount: 2,
        byStatus: { done: 1, running: 1 },
      }],
    });
    assert.deepEqual(result.closed, []);
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].waveId, "wave-live-run");
    assert.match(result.skipped[0].error, /^WAVE_CLOSE_REFUSED/);

    const waves = new Map(readWaves(file).map((w) => [w.wave_id, w]));
    assert.equal(waves.get("wave-live-run").status, "open");
    assert.deepEqual(readWaveEvents(file, "wave-live-run", "wave.auto_closed_stale"), []);
    assert.equal(fx.kept.includes("wave-live-run"), true);
  }));

test("CLI 错误面: 未知参数非零退出，缺库返回 2", () => {
  const badArg = spawnSync(process.execPath, [SCRIPT, "--bogus"], { cwd: REPO, encoding: "utf8" });
  assert.equal(badArg.status, 1);
  assert.match(badArg.stderr, /unknown argument: --bogus/);

  const missing = spawnSync(
    process.execPath,
    [SCRIPT, "--db", path.join(os.tmpdir(), `no-such-tide-${Date.now()}.db`)],
    { cwd: REPO, encoding: "utf8" },
  );
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /db not found/);
});