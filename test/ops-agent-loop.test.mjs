// scripts/ops-agent —— 常驻循环的退避（nextLoopWait）与进程行为
// 退避写错的代价是"broker 重启那两分钟里机队集体静默"，然后 verdict 举牌说机器坏了。
// 所以这里既测算法，也真起一个常驻进程跑两轮，确认它不退出、按 rounds 收尾。
//
// Run: node --test test/ops-agent-loop.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { nextLoopWait } = await import("../scripts/ops-agent.mjs");

const INTERVAL = 90_000;
const RETRY = 15_000;

test("成功一轮就等正常周期，并把失败计数清零", () => {
  assert.deepEqual(nextLoopWait({ ok: true, failures: 3, intervalMs: INTERVAL, retryMs: RETRY }), {
    failures: 0,
    wait: INTERVAL,
  });
});

test("失败一轮立刻短退避，不等满一个周期", () => {
  const first = nextLoopWait({ ok: false, failures: 0, intervalMs: INTERVAL, retryMs: RETRY });
  assert.equal(first.failures, 1);
  assert.equal(first.wait, RETRY); // 15s 而不是 90s
  assert.ok(first.wait < INTERVAL);
});

test("连续失败按 2x/4x 退避，但不超过正常周期的一半", () => {
  const second = nextLoopWait({ ok: false, failures: 1, intervalMs: INTERVAL, retryMs: RETRY });
  const third = nextLoopWait({ ok: false, failures: 2, intervalMs: INTERVAL, retryMs: RETRY });
  const fourth = nextLoopWait({ ok: false, failures: 3, intervalMs: INTERVAL, retryMs: RETRY });
  assert.deepEqual(
    [second.wait, third.wait, fourth.wait],
    [30_000, 45_000, 45_000], // 60s 与 120s 都被 interval/2=45s 封顶
  );
});

test("周期很短时退避也不会退成 0 或负数", () => {
  const out = nextLoopWait({ ok: false, failures: 5, intervalMs: 5000, retryMs: 1000 });
  assert.ok(out.wait >= 1000, `wait=${out.wait}`);
});

test("常驻进程两轮都不成功也不退出（无本地身份时），按 rounds 收尾且退出码为 0", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "facet-ops-loop-"));
  try {
    const started = Date.now();
    const child = spawn(
      process.execPath,
      [
        path.join(import.meta.dirname, "..", "scripts", "ops-agent.mjs"),
        "loop",
        "--url",
        "http://127.0.0.1:1", // 没人监听，必失败
        "--node-id",
        "loop-test-node",
        "--interval",
        "5",
        "--retry-sec",
        "1",
        "--rounds",
        "2",
      ],
      { env: { ...process.env, FACET_HOME: home }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    const elapsed = Date.now() - started;
    assert.equal(code, 0, `退出码应为 0（常驻进程不因一轮失败而退出），实际 ${code}\n${stderr}`);
    // 两轮里第二轮之前应有 1s 退避；关键是"没崩、没等满周期"。
    assert.ok(elapsed < 15_000, `两轮失败用时 ${elapsed}ms，退避没生效`);
    assert.match(stderr, /没有 loop-test-node 的本地状态/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
