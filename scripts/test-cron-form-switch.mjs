// fix-cron-form-switch — 就地换排期形态必须**真的换掉**，记录里不许留下会抢先的旧形态。
//
// 缺陷原型（与 maxRuns / tz 同族：入口接受、执行面不认）：
// `addJob` 明确把三种循环/单次形态做成互斥（`interval is exclusive with cron/when`、
// `delayMinutes is exclusive with cron/when/interval`），而 `updateJob` 里只有
// `interval` 与 `delayMinutes` 两个分支清对手字段：
//
//   if (cron !== undefined) task.cron = cron;              // ← 不清 interval/anchor
//   if (when !== undefined) task.when = when;              // ← 不清 interval/anchor
//
// 于是「先建成 interval、后改成 cron」产出的记录同时带 `interval` 与 `cron` —— 这个形状
// `addJob` 会直接拒绝，而 `scheduleJob` 的取值顺序是
//
//   const spec = task.interval ? new Date(nextIntervalOccurrence(task))
//              : task.type === "recurring" && task.cron ? (tz ? {rule,tz} : rule)
//              : new Date(task.when);
//
// `interval` 在前 ⇒ 旧节奏继续生效，新 cron 只存在于记录里给人看。列表页/`cron.tasks.list`
// 读的是 `task.cron`，所以**面板显示的是新排期、实际按旧间隔跑**，两端各自都自洽。
//
// 宽松面也是用户可达的：`server/routes/cron.js` 把 `req.body` 原样交给 updateJob，
// cron-mcp 的 `toolUpdate` 也收 `interval`/`cron`。
//
// 本文件 ①②③ 是该缺陷的回归守卫：把 updateJob 里「cron/when 清 interval」那两行撤掉，
// 它们必须转红。④⑤ 是对照（本来就正确的两条路不许被改坏）。
import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import schedule from "node-schedule";
import * as engine from "../task-engine.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cron-form-switch-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");

const cron = await import("../cron.js");

test.after(async () => {
  await new Promise((resolve) => schedule.gracefulShutdown(resolve));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

async function boot() {
  await cron.initCron({
    broadcast: () => {},
    runJobTurn: async () => ({ ok: true }),
    isBusy: () => false,
  });
}

// 下一次触发离现在多远（小时）。记录上的 nextRun 是武装过的句柄给的，与真正会触发的一致。
function hoursToNextRun(rec) {
  const next = rec?.nextRun ? new Date(rec.nextRun).getTime() : NaN;
  assert.ok(Number.isFinite(next), `nextRun should be a real timestamp, got ${rec?.nextRun}`);
  return (next - Date.now()) / 3_600_000;
}

test("① REGRESSION: interval → cron replaces the rule; the old interval must not keep firing", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "switch-to-cron", interval: { number: 40, unit: "day" } });
  assert.ok(engine.getRecord(job.id).interval, "starts as an interval task");

  const updated = await cron.updateJob(job.id, { cron: "0 9 * * *" });

  assert.equal(updated.cron, "0 9 * * *", "the new expression is stored");
  assert.equal(updated.interval ?? null, null, "the stale interval rule must be dropped, not shadowed");
  assert.equal(updated.anchor ?? null, null, "the interval anchor goes with the rule it anchored");
  // 关键断言：武装的是 cron 的节奏（24h 内），不是 40 天。
  const h = hoursToNextRun(updated);
  assert.ok(h > 0 && h <= 24.1, `next run must follow the cron rule, got ${h.toFixed(1)}h away`);
});

test("② REGRESSION: interval → one-shot (`when`) also drops the interval", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "switch-to-once", interval: { number: 7, unit: "day" } });
  const when = new Date(Date.now() + 2 * 3_600_000).toISOString();

  const updated = await cron.updateJob(job.id, { when });

  assert.equal(updated.interval ?? null, null, "a one-shot edit must not leave the interval armed");
  assert.equal(updated.type, "once", "the task becomes a one-shot");
  const h = hoursToNextRun(updated);
  assert.ok(h > 0 && h <= 2.1, `next run must be the requested time, got ${h.toFixed(1)}h away`);
});

test("③ REGRESSION: after the switch the record is a shape addJob would accept", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "switch-shape", interval: { number: 1, unit: "day" } });
  const updated = await cron.updateJob(job.id, { cron: "*/15 * * * *" });
  // addJob 的互斥规则：`interval is exclusive with cron/when` ⇒ 两种形态不能同时非空。
  const both = updated.cron != null && updated.interval != null;
  assert.equal(both, false, "a stored task must never carry both a cron and an interval form");
});

test("④ control: cron → interval still replaces the rule (this path was already correct)", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "switch-to-interval", cron: "0 9 * * *" });
  const updated = await cron.updateJob(job.id, { interval: { number: 6, unit: "hour" } });
  assert.equal(updated.cron ?? null, null, "the cron form is cleared");
  assert.ok(updated.interval, "the interval rule is stored");
  const h = hoursToNextRun(updated);
  assert.ok(h > 0 && h <= 6.1, `next run must follow the interval rule, got ${h.toFixed(1)}h away`);
});

test("⑤ control: a metadata-only edit leaves the armed rule alone", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "metadata-only", interval: { number: 3, unit: "day" } });
  const before = hoursToNextRun(engine.getRecord(job.id));
  const updated = await cron.updateJob(job.id, { prompt: "metadata-only (renamed)" });
  assert.ok(updated.interval, "the interval rule survives a prompt edit");
  const after = hoursToNextRun(updated);
  assert.ok(Math.abs(after - before) < 0.1, `the armed occurrence must not move (${before.toFixed(1)}h → ${after.toFixed(1)}h)`);
});
