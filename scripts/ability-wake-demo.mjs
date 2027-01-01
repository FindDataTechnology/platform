#!/usr/bin/env node
// 唤醒执行器演示：真起一个子进程、真让它 idle 到期、真把它停掉。
// 目的不是"打印日志"，而是证明"按需不常驻"是行为，不是配置承诺。
//
//   node scripts/ability-wake-demo.mjs [--keep]

import { spawn } from "node:child_process";

import { createAbilityWakeExecutor, createProcessWakeRunner } from "../lib/ability-wake-executor.js";

const keep = process.argv.includes("--keep");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${detail}` : ""}`);
}

const clock = { t: 1_700_000_000_000 };
const runner = createProcessWakeRunner({ spawn });
const ex = createAbilityWakeExecutor({
  runner,
  now: () => clock.t,
  policy: { idleReleaseSeconds: 1, warmHoldSeconds: 0 },
});

// 1) 没人调用 → 没有进程
check("空闲时零进程", runner.livePids().length === 0, `pids=${JSON.stringify(runner.livePids())}`);

// 2) 调用 → 真起进程
const lease = ex.acquire({ sessionId: "demo-s1" });
check("调用时才起", lease.ok === true, `slot=${lease.slotId}`);
const pid = runner.livePids()[0];
await sleep(120);
check("起来的是真进程（能被信号探到）", alive(pid), `pid=${pid}`);

// 3) 同一会话再次调用 → 复用同一槽，不重复起
const again = ex.acquire({ sessionId: "demo-s1" });
check("同会话重复调用不重复起", again.slotId === lease.slotId && again.coldStart === false && runner.livePids().length === 1, `slot=${again.slotId}`);

// 4) idle 到期 → 真停
clock.t += 1_500;
const swept = ex.sweep();
await sleep(200);
check("idle 到期真停", swept.stopped.includes("demo-s1") && !alive(pid), `stopped=${JSON.stringify(swept.stopped)} pid=${pid}`);

// 5) 再次调用 → 重新起（warmHold=0，不假装有缓存）
const third = ex.acquire({ sessionId: "demo-s1" });
await sleep(120);
const pid3 = runner.livePids()[0];
check("warmHold=0 时如实冷启", third.coldStart === true && pid3 && pid3 !== pid, `pid=${pid3}`);

if (!keep) {
  ex.release({ sessionId: "demo-s1", reason: "demo_end" });
  await sleep(200);
  check("退出前不留孤儿进程", runner.livePids().length === 0 && !alive(pid3), `pids=${JSON.stringify(runner.livePids())}`);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项成立`);
process.exit(failed.length === 0 ? 0 : 1);
