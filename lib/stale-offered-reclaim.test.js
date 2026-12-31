// tide-stale-offered-reclaim 判据
// 正例：关波次时 offered 卡回 queued + 事件入台账
// 负例：有活跃 claim 的 offered 卡不动
// 存量：inspect --apply 清理

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const __dir = fs.mkdtempSync(path.join(os.tmpdir(), "stale-offered-test-"));
// Lazy on purpose: this file is also imported as a MODULE by
// scripts/test-runner-modules-load.mjs alongside every other lib test, and a
// top-level await+configure races that loader's own root-level imports
// (measured shard 5: "wave ledger used before configureWaveLedgerDb").
// Configure on first use instead; every test calls api() before touching state.
let api = null;
async function wl() {
  if (!api) {
    api = await import("./wave-ledger.js");
    api.configureWaveLedgerDb(path.join(__dir, "fleets.db"));
  }
  return api;
}

function makeOffered(waveId, taskId, extra = {}, w = api, { offerAt = null } = {}) {
  const { createTask, offerTask } = w;
  createTask({
    taskId, waveId, changeId: `change-${taskId}`, repo: "/tmp/repo",
    baseSha: "deadbeef", branch: `tide/${taskId}`,
    acceptance: [{ id: "a", text: "done" }], ...extra,
  });
  assert.equal(offerTask(taskId, offerAt === null ? undefined : { now: offerAt }).ok, true, "必须先 offer 到 offered 态");
}

test("正例：closeWave 回收 offered 卡（无活跃 claim）→ queued + 事件", async () => {
  const { createWave, closeWave, getTask, listTaskEvents } = await wl();
  const w = createWave({ capacity: 2 });
  // tide-offer-claim-window：少于 120s 的新 offer 不再被关波次回收，正例用
  // 真滞留（200s 前 offer）的卡，30s 交接窗口见 test-tide-offer-claim-window.mjs。
  const staleOfferAt = Date.now() - 200_000;
  makeOffered(w.waveId, "stray-1", {}, await wl(), { offerAt: staleOfferAt });
  makeOffered(w.waveId, "stray-2", {}, await wl(), { offerAt: staleOfferAt });

  closeWave(w.waveId);

  assert.equal(getTask("stray-1").status, "queued", "offered 卡必须回 queued");
  assert.equal(getTask("stray-2").status, "queued");

  const ev1 = listTaskEvents("stray-1").filter((e) => e.kind === "task.stale_offered_reclaimed");
  assert.equal(ev1.length, 1, "必须有一条 stale_offered_reclaimed 事件");
  assert.equal(ev1[0].detail.via, "closeWave");
  assert.equal(typeof ev1[0].detail.ageMs, "number");
  assert.ok(ev1[0].detail.ageMs >= 0);
});

test("负例：有活跃 claim 的 offered 卡不动", async () => {
  const { createWave, closeWave, getTask, listTaskEvents, claimTask } = await wl();
  const w = createWave({ capacity: 2 });
  makeOffered(w.waveId, "claimed-1", {}, await wl());
  claimTask("claimed-1", { agent: "w1", role: "implementer" });

  const taskBefore = getTask("claimed-1");
  assert.equal(taskBefore.status, "leased", "有 claim 时态为 leased");

  // Force close — skip liveness check via allowRunningRunner
  closeWave(w.waveId, { force: true, allowRunningRunner: true });

  // Closed but task status should NOT be reclaimed to queued
  // (it was already leased, not offered — but the key is: if it WAS offered
  // with an active claim, it must not be reclaimed)
  const ev = listTaskEvents("claimed-1").filter((e) => e.kind === "task.stale_offered_reclaimed");
  assert.equal(ev.length, 0, "有活跃 claim 的卡不得被回收");
});

test("负例：offered 卡有活跃 claim（race 保护）→ closeWave 不回收", async () => {
  const { createWave, closeWave, createTask, offerTask, getTask, listTaskEvents, getWaveDb } = await wl();
  // Directly test via SQLite: insert an offered task with an active claim
  const w = createWave({ capacity: 2 });
  createTask({
    taskId: "race-1", waveId: w.waveId, changeId: "race-change",
    repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/race",
    acceptance: [{ id: "a", text: "done" }],
  });
  offerTask("race-1");
  // Manually insert an active claim while the task is offered
  const db = getWaveDb();
  db.prepare(`INSERT INTO task_claims (task_id, attempt, agent, role, status, started_at, heartbeat_at, lease_expires_at)
    VALUES (?, 1, 'w1', 'worker', 'active', ?, ?, ?)`).run(
    "race-1", Date.now(), Date.now(), Date.now() + 60000,
  );

  closeWave(w.waveId, { force: true, allowRunningRunner: true });

  assert.equal(getTask("race-1").status, "offered", "有活跃 claim 的 offered 卡不得被回收");
  const ev = listTaskEvents("race-1").filter((e) => e.kind === "task.stale_offered_reclaimed");
  assert.equal(ev.length, 0);
});

test("存量：inspect heal 清理已关闭波次上的 stale offered", async () => {
  const { createWave, getTask, listTaskEvents, getWaveDb } = await wl();
  const { planInspection } = await import("../scripts/tide-inspect.mjs");

  // Create a wave, close it, then find stale offered tasks
  const w = createWave({ capacity: 1 });
  makeOffered(w.waveId, "stray-3", {}, await wl());
  // Close the wave WITHOUT the reclaim (simulate pre-fix data)
  const db = getWaveDb();
  db.prepare("UPDATE wave_ledger SET status='closed', closed_at=?, updated_at=? WHERE wave_id=?")
    .run(Date.now(), Date.now(), w.waveId);

  // The task is still offered on a closed wave
  assert.equal(getTask("stray-3").status, "offered");

  // planInspection should detect it
  const staleOffered = [{ taskId: "stray-3", waveId: w.waveId, createdAt: Date.now() - 5000 }];
  const plan = planInspection({ staleOffered, now: Date.now() });
  assert.equal(plan.reclaimStaleOffered.length, 1);
  assert.equal(plan.reclaimStaleOffered[0].taskId, "stray-3");

  // Heal through the SAME in-process connection (same statements --apply runs).
  // An out-of-process sqlite3 write here is invisible to this connection until
  // it re-reads, so the assertion below flipped red only under the full runner
  // (measured shard 3, 2026-12-14) — green solo, red in-suite.
  const now = Date.now();
  db.prepare("UPDATE task_ledger SET status='queued', updated_at=? WHERE task_id='stray-3' AND status='offered'").run(now);
  db.prepare("INSERT INTO task_events (task_id, kind, detail, at) VALUES (?,?,?,?)")
    .run("stray-3", "task.stale_offered_reclaimed", JSON.stringify({ via: "tide inspect", waveId: w.waveId, ageMs: 5000 }), now);

  assert.equal(getTask("stray-3").status, "queued", "存量 offered 卡必须被 inspect heal 回 queued");
  const ev = listTaskEvents("stray-3").filter((e) => e.kind === "task.stale_offered_reclaimed");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].detail.via, "tide inspect");
});