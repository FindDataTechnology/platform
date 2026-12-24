// In-flight guard liveness recheck (fix-inflight-guard-liveness 1.1).
//
// Run: node --test scripts/tide-drive-inflight.test.mjs
//
// Incident 2026-12-16: a runner node husk whose facet turns had all exited kept
// matching pgrep for 42 minutes and pinned its change as "in flight". The guard
// now treats "no live child AND flat CPU across the sample window" as zombie.
// Negative case pinned here: a live runner (child present or CPU advancing)
// must NEVER be judged zombie.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import {
  isZombieRunner,
  parseCpuTime,
  probeRunnerLiveness,
  runnerAliveForChange,
} from "./tide-drive.mjs";

test("isZombieRunner: 无子进程 + CPU 不增长 = 僵尸", () => {
  assert.equal(isZombieRunner({ pgrepHit: true, liveChildren: 0, cpuAdvanced: false }), true);
});

test("isZombieRunner 负例：有 live 子进程 → 活 runner，绝不算僵尸", () => {
  assert.equal(isZombieRunner({ pgrepHit: true, liveChildren: 1, cpuAdvanced: false }), false);
  assert.equal(isZombieRunner({ pgrepHit: true, liveChildren: 3, cpuAdvanced: false }), false);
});

test("isZombieRunner 负例：CPU 在采样窗内增长 → 活 runner，绝不算僵尸", () => {
  assert.equal(isZombieRunner({ pgrepHit: true, liveChildren: 0, cpuAdvanced: true }), false);
  assert.equal(isZombieRunner({ pgrepHit: true, liveChildren: 2, cpuAdvanced: true }), false);
});

test("isZombieRunner：没命中进程时不为僵尸（无对象可判）", () => {
  assert.equal(isZombieRunner({ pgrepHit: false, liveChildren: 0, cpuAdvanced: false }), false);
  assert.equal(isZombieRunner(), false);
});

test("CPU 两拍 fixture：ps -o time= 解析 + 增长/持平决定活/僵尸", () => {
  assert.equal(parseCpuTime("0:00.01"), 0.01);
  assert.equal(parseCpuTime("00:12.34"), 12.34);
  assert.equal(parseCpuTime("1:02:03"), 3723);
  assert.equal(parseCpuTime("2-01:00:00"), 2 * 86400 + 3600);
  assert.equal(parseCpuTime(""), null);

  const t1 = parseCpuTime("00:05.10");
  const t2 = parseCpuTime("00:05.20");
  const cpuAdvanced = t2 > t1;
  assert.equal(cpuAdvanced, true);
  assert.equal(
    isZombieRunner({ pgrepHit: true, liveChildren: 0, cpuAdvanced }),
    false,
    "两拍 CPU 时间有增长 = 活 runner，恒 false（防杀活 lane 回归）",
  );

  // 同一读数两拍比较恒 false：直接断言「增量 > 0 为 false」的语义。
  const flat = parseCpuTime("00:05.20") - parseCpuTime("00:05.20") > 0;
  assert.equal(flat, false);
  assert.equal(isZombieRunner({ pgrepHit: true, liveChildren: 0, cpuAdvanced: flat }), true);
});

test("probeRunnerLiveness：子进程优先短路；无子进程时按两拍 CPU 判", () => {
  const withChild = probeRunnerLiveness("123", {
    liveChildrenOf: () => 1,
    cpuSecondsOf: () => { throw new Error("不该采样 CPU"); },
    sleep: () => { throw new Error("有子进程不该 sleep"); },
  });
  assert.equal(withChild.zombie, false);
  assert.equal(withChild.liveChildren, 1);

  const zombie = probeRunnerLiveness("124", {
    liveChildrenOf: () => 0,
    cpuSecondsOf: () => 1.5,
    sleep: () => {},
  });
  assert.equal(zombie.zombie, true);
  assert.equal(zombie.vanished, false);

  let n = 0;
  const liveByCpu = probeRunnerLiveness("125", {
    liveChildrenOf: () => 0,
    cpuSecondsOf: () => (n++ === 0 ? 1.5 : 1.7),
    sleep: () => {},
  });
  assert.equal(liveByCpu.cpuAdvanced, true);
  assert.equal(liveByCpu.zombie, false);
});

test("真进程：假 runner（node argv 含 tide-run-backlog.mjs，无子进程、CPU 持平）→ 不判 in-flight 且落告警", async () => {
  const proc = spawn(
    process.execPath,
    ["-e", "setTimeout(() => {}, 600000)", "tide-run-backlog.mjs", "--changes", "zombie-e2e-demo"],
    { stdio: "ignore" },
  );
  try {
    await new Promise((r) => setTimeout(r, 400)); // let startup CPU settle
    const warnings = [];
    const alive = runnerAliveForChange("zombie-e2e-demo", { warn: (m) => warnings.push(m) });
    assert.equal(alive, false, "僵尸 runner 不得再钉死 change 为 in-flight");
    assert.equal(warnings.length, 1, "必须记一行告警");
    assert.match(
      warnings[0],
      new RegExp(`^tide drive: zombie runner ${proc.pid} for zombie-e2e-demo — ignored$`),
    );
  } finally {
    try { proc.kill("SIGKILL"); } catch { /* already gone */ }
  }
});

test("真进程负例：活 runner（有 live 子进程）→ 判 in-flight，绝不判僵尸", async () => {
  const proc = spawn(
    process.execPath,
    ["-e", "require('child_process').spawn('sleep', ['600']); setTimeout(() => {}, 600000)",
      "tide-run-backlog.mjs", "--changes", "live-e2e-demo"],
    { stdio: "ignore" },
  );
  try {
    await new Promise((r) => setTimeout(r, 400));
    const warnings = [];
    const alive = runnerAliveForChange("live-e2e-demo", { warn: (m) => warnings.push(m) });
    assert.equal(alive, true, "有子进程的 runner 必须仍算 in-flight");
    assert.deepEqual(warnings, [], "活 runner 不得落僵尸告警");
  } finally {
    try { execFileSync("pkill", ["-P", String(proc.pid)], { stdio: "ignore" }); } catch { /* none */ }
    try { proc.kill("SIGKILL"); } catch { /* already gone */ }
  }
});

test("接线：僵尸探针函数保留；change 级 in-flight 守卫已按 P2 同 change 多卡并发收口移除", () => {
  const src = fs.readFileSync(new URL("./tide-drive.mjs", import.meta.url), "utf8");
  assert.match(src, /export function isZombieRunner/, "纯函数导出");
  assert.match(src, /export function runnerAliveForChange/, "活性复核函数保留（runnerAliveForChange 独立可测）");
  assert.doesNotMatch(src, /const inFlight =/, "change 级 in-flight 不再阻断派发（2eed94a68a P2 多卡并发）");
  assert.match(src, /pgrep", \["-P", String\(pid\)\]/, "子进程探针走 pgrep -P");
  assert.match(src, /ps", \["-o", "time=", "-p"/, "CPU 探针走 ps -o time=");
  assert.match(src, /tide drive: zombie runner \$\{pid\} for \$\{changeId\} — ignored/, "僵尸告警行");
});