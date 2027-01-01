import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

import { createAbilityWakeExecutor, createProcessWakeRunner } from "../lib/ability-wake-executor.js";

/** 假 runner：记下 start/stop/suspend/resume 的时序，支持注入时钟 */
function fakeRunner({ supportSuspend = false, failOn = null } = {}) {
  const log = [];
  let seq = 0;
  return {
    log,
    start({ sessionId }) {
      if (failOn === sessionId) throw new Error("boom");
      seq += 1;
      const id = seq;
      log.push(`start:${sessionId}`);
      const handle = {
        id,
        alive: () => true,
        stop: () => log.push(`stop:${sessionId}`),
      };
      if (supportSuspend) {
        handle.suspend = () => log.push(`suspend:${sessionId}`);
        handle.resume = () => log.push(`resume:${sessionId}`);
      }
      return handle;
    },
  };
}

function clock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

test("只在被调用时起：没 acquire 就不 start", () => {
  const runner = fakeRunner();
  const ex = createAbilityWakeExecutor({ runner });
  assert.equal(runner.log.length, 0);
  ex.acquire({ sessionId: "s1" });
  assert.deepEqual(runner.log, ["start:s1"]);
});

test("idle 过期真 stop：不是'还在跑但标闲置'", () => {
  const c = clock();
  const runner = fakeRunner();
  const ex = createAbilityWakeExecutor({ runner, now: c.now, policy: { idleReleaseSeconds: 60, warmHoldSeconds: 0 } });
  ex.acquire({ sessionId: "s1" });
  assert.equal(ex.snapshot().live, 1);
  c.advance(30_000);
  assert.deepEqual(ex.sweep().stopped, [], "未到点不释放");
  c.advance(30_000);
  const out = ex.sweep();
  assert.deepEqual(out.stopped, ["s1"]);
  assert.ok(runner.log.includes("stop:s1"), "必须真调 stop");
  assert.equal(ex.snapshot().live, 0);
});

test("调用续命：每次触达把释放时间往后推", () => {
  const c = clock();
  const runner = fakeRunner();
  const ex = createAbilityWakeExecutor({ runner, now: c.now, policy: { idleReleaseSeconds: 60, warmHoldSeconds: 0 } });
  ex.acquire({ sessionId: "s1" });
  c.advance(50_000);
  ex.touch({ sessionId: "s1" });
  c.advance(50_000);
  assert.deepEqual(ex.sweep().stopped, [], "被 touch 过就不该释放");
  c.advance(20_000);
  assert.deepEqual(ex.sweep().stopped, ["s1"]);
});

test("同一会话反复调用不重复冷启：身份与槽位都不换", () => {
  const runner = fakeRunner();
  const ex = createAbilityWakeExecutor({ runner });
  const a = ex.acquire({ sessionId: "s1" });
  const b = ex.acquire({ sessionId: "s1" });
  assert.equal(a.slotId, b.slotId);
  assert.equal(b.coldStart, false);
  assert.deepEqual(runner.log, ["start:s1"], "只起一次");
});

test("warm 槽复用：suspend 后窗口内再来是 resume，不是重新冷启", () => {
  const c = clock();
  const runner = fakeRunner({ supportSuspend: true });
  const ex = createAbilityWakeExecutor({ runner, now: c.now, policy: { idleReleaseSeconds: 10, warmHoldSeconds: 600 } });
  ex.acquire({ sessionId: "s1" });
  c.advance(10_000);
  assert.deepEqual(ex.sweep().warmed, ["s1"]);
  c.advance(5_000);
  const again = ex.acquire({ sessionId: "s1" });
  assert.equal(again.warmResume, true);
  assert.equal(again.coldStart, false);
  assert.ok(runner.log.includes("resume:s1"));
  assert.equal(runner.log.filter((l) => l.startsWith("start:")).length, 1, "不应重复 start");
});

test("warm 窗口过期：销毁而不是无限挂着", () => {
  const c = clock();
  const runner = fakeRunner({ supportSuspend: true });
  const ex = createAbilityWakeExecutor({ runner, now: c.now, policy: { idleReleaseSeconds: 10, warmHoldSeconds: 60 } });
  ex.acquire({ sessionId: "s1" });
  c.advance(10_000);
  ex.sweep();
  c.advance(61_000);
  const out = ex.sweep();
  assert.deepEqual(out.destroyed, ["s1"]);
  assert.ok(runner.log.includes("stop:s1"));
});

test("runner 不支持 suspend：idle 到点直接 stop，不假装有 warm 池", () => {
  const c = clock();
  const runner = fakeRunner({ supportSuspend: false });
  const ex = createAbilityWakeExecutor({ runner, now: c.now, policy: { idleReleaseSeconds: 10, warmHoldSeconds: 600 } });
  ex.acquire({ sessionId: "s1" });
  c.advance(10_000);
  const out = ex.sweep();
  assert.deepEqual(out.stopped, ["s1"]);
  assert.deepEqual(out.warmed, []);
});

test("容量上限：超出明确拒绝，不排无限队列", () => {
  const runner = fakeRunner();
  const ex = createAbilityWakeExecutor({ runner, policy: { maxLive: 1 } });
  assert.equal(ex.acquire({ sessionId: "s1" }).ok, true);
  const rejected = ex.acquire({ sessionId: "s2" });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "ability_wake_capacity_exhausted");
  assert.equal(runner.log.length, 1);
});

test("启动失败：返回 ability_wake_failed 且不留死槽", () => {
  const runner = fakeRunner({ failOn: "s2" });
  const ex = createAbilityWakeExecutor({ runner });
  const bad = ex.acquire({ sessionId: "s2" });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "ability_wake_failed");
  assert.equal(ex.snapshot().live, 0);
});

test("缺 sessionId：拒绝，不猜", () => {
  const ex = createAbilityWakeExecutor({ runner: fakeRunner() });
  assert.equal(ex.acquire({}).code, "ability_wake_session_required");
});

test("显式释放与重复释放：第二次报 slot_missing，不重复 stop", () => {
  const runner = fakeRunner();
  const ex = createAbilityWakeExecutor({ runner });
  ex.acquire({ sessionId: "s1" });
  assert.equal(ex.release({ sessionId: "s1" }).ok, true);
  assert.equal(ex.release({ sessionId: "s1" }).code, "ability_wake_slot_missing");
  assert.equal(runner.log.filter((l) => l === "stop:s1").length, 1);
});

test("真子进程：起了是真活进程，释放后真退出", async () => {
  const runner = createProcessWakeRunner({ spawn });
  const ex = createAbilityWakeExecutor({ runner, policy: { idleReleaseSeconds: 1, warmHoldSeconds: 0 } });
  const lease = ex.acquire({ sessionId: "real-1" });
  assert.equal(lease.ok, true);
  const pid = runner.livePids()[0];
  assert.ok(pid > 0, "应有真实 pid");
  // 真活着：能发信号说明进程存在
  assert.doesNotThrow(() => process.kill(pid, 0));

  ex.release({ sessionId: "real-1" });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(runner.livePids().length, 0);
  assert.throws(() => process.kill(pid, 0), /ESRCH|kill/, "进程应已退出");
});
