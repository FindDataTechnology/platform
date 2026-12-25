// tide-offer-claim-window 判据
// 1) claim 阶段失败透传真实 code：not_offered 不记 ledger_contended；真写锁仍记。
// 2) closeWave 的 stale-offered 回收有 120s 最小龄期：30s 的新 offer 不被抢收，
//    200s 的真滞留照旧回收。

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const __dir = fs.mkdtempSync(path.join(os.tmpdir(), `tide-offer-claim-window-${process.pid}-`));
process.on("exit", () => {
  try { fs.rmSync(__dir, { recursive: true, force: true }); } catch { /* best effort */ }
});

let api = null;
async function wl() {
  if (!api) {
    api = await import("../lib/wave-ledger.js");
    api.configureWaveLedgerDb(path.join(__dir, "tide.db"), { explicit: true });
  }
  return api;
}

process.env.TIDE_DB = path.join(__dir, "tide.db");
const { claimFailureEventOf } = await import("./tide-run-backlog.mjs");

test("not_offered 的 claim 失败具名为 task.claim_not_offered，不记 contended", () => {
  const r = claimFailureEventOf({ ok: false, stage: "claim", code: "not_offered" });
  assert.equal(r.event, "task.claim_not_offered");
  assert.equal(r.contention, false);
  assert.notEqual(r.event, "task.ledger_contended");
});

test("其余 claim 具名 code 各自落名（assigned_elsewhere / cluster_locked / not_found）", () => {
  assert.equal(claimFailureEventOf({ ok: false, stage: "claim", code: "assigned_elsewhere" }).event, "task.claim_assigned_elsewhere");
  assert.equal(claimFailureEventOf({ ok: false, stage: "claim", code: "cluster_locked" }).event, "task.claim_cluster_locked");
  assert.equal(claimFailureEventOf({ ok: false, stage: "claim", code: "not_found" }).event, "task.claim_not_found");
  for (const code of ["assigned_elsewhere", "cluster_locked", "not_found"]) {
    assert.equal(claimFailureEventOf({ ok: false, stage: "claim", code }).contention, false);
  }
});

test("真写锁（SQLITE_BUSY）仍记 task.ledger_contended", () => {
  for (const code of ["SQLITE_BUSY", "SQLITE_LOCKED", "LEDGER_LOCK_TIMEOUT"]) {
    const r = claimFailureEventOf({ ok: false, stage: "claim", code });
    assert.equal(r.event, "task.ledger_contended");
    assert.equal(r.contention, true);
  }
});

test("真实台账：queued 卡 claimTask 返回 not_offered，分类器不记 contended", async () => {
  const { createWave, createTask, claimTask } = await wl();
  const w = createWave({ capacity: 2 });
  createTask({
    taskId: "queued-1", waveId: w.waveId, changeId: "change-queued-1", repo: "/tmp/repo",
    baseSha: "deadbeef", branch: "tide/queued-1", acceptance: [{ id: "a", text: "done" }],
  });
  const outcome = claimTask("queued-1", { agent: "w1" });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, "not_offered");
  const classified = claimFailureEventOf({ ...outcome, stage: "claim" });
  assert.equal(classified.event, "task.claim_not_offered");
  assert.equal(classified.contention, false);
});

test("30s 的新 offer 遇到 closeWave 不被回收（卡仍 offered，无 stale 事件）", async () => {
  const { createWave, createTask, offerTask, closeWave, getTask, listTaskEvents } = await wl();
  const w = createWave({ capacity: 2 });
  const now = Date.now();
  createTask({
    taskId: "fresh-offer-1", waveId: w.waveId, changeId: "change-fresh-1", repo: "/tmp/repo",
    baseSha: "deadbeef", branch: "tide/fresh-offer-1", acceptance: [{ id: "a", text: "done" }],
  });
  assert.equal(offerTask("fresh-offer-1", { now: now - 30_000 }).ok, true);

  closeWave(w.waveId, { force: true, allowRunningRunner: true, now });

  assert.equal(getTask("fresh-offer-1").status, "offered", "交接窗口内的 offer 不得被抢收");
  const ev = listTaskEvents("fresh-offer-1").filter((e) => e.kind === "task.stale_offered_reclaimed");
  assert.equal(ev.length, 0, "30s 的 offer 不得写 stale_offered_reclaimed");
});

test("200s 的真滞留 offer 遇到 closeWave 仍被回收（queued + stale 事件）", async () => {
  const { createWave, createTask, offerTask, closeWave, getTask, listTaskEvents } = await wl();
  const w = createWave({ capacity: 2 });
  const now = Date.now();
  createTask({
    taskId: "stale-offer-1", waveId: w.waveId, changeId: "change-stale-1", repo: "/tmp/repo",
    baseSha: "deadbeef", branch: "tide/stale-offer-1", acceptance: [{ id: "a", text: "done" }],
  });
  assert.equal(offerTask("stale-offer-1", { now: now - 200_000 }).ok, true);

  closeWave(w.waveId, { force: true, allowRunningRunner: true, now });

  assert.equal(getTask("stale-offer-1").status, "queued", "真滞留的 offer 必须回 queued");
  const ev = listTaskEvents("stale-offer-1").filter((e) => e.kind === "task.stale_offered_reclaimed");
  assert.equal(ev.length, 1, "必须有一条 stale_offered_reclaimed 事件");
  assert.equal(ev[0].detail.via, "closeWave");
  assert.ok(ev[0].detail.ageMs >= 120_000, `ageMs 应大于最小龄期，实际 ${ev[0].detail.ageMs}`);
});

test("dispatch 侧把 claim 失败事件按分类器落到具名事件（源码结构钉死）", () => {
  const src = fs.readFileSync(new URL("./tide-run-backlog.mjs", import.meta.url), "utf8");
  assert.match(src, /recordTaskEvent\(task\.taskId,\s*claimFail\.event,/);
  assert.match(src, /reason:\s*"claim_backoff_exhausted"/);
});