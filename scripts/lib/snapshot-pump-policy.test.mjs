// ── 快照泵每拍判据的单测（openspec: tide-snapshot-pump-not-starving）─────────
//
// 钉三件事，缺一条「泵存活」就会再被读成「泵有效」：
//   ① 谱系「判不出」只许连续 N 拍后降级切（带 marker）；「真断」永远拒切；
//   ② busy 队列超过 T 就不等了（不 cancel，只不再跳）；
//   ③ 每拍日志行有固定形状，饿超阈值要带 WARN —— 饿着自己要喊。
// 另加静态接线断言：paas_ci_mirror_sync.sh 真的调本模块，降级路径真的导出开关。
//
//   node --test scripts/lib/snapshot-pump-policy.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_UNREADABLE_LIMIT,
  decidePump,
  lineageMarker,
  nextState,
  pumpLogLine,
} from "./snapshot-pump-policy.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = path.join(ROOT, "scripts", "lib", "snapshot-pump-policy.mjs");

test("谱系判不出：连续 N 拍才降级切，前两拍仍跳过", () => {
  const LIMIT = DEFAULT_UNREADABLE_LIMIT; // 3
  assert.equal(LIMIT, 3, "默认界就是提案写的 3 拍");
  for (let prior = 0; prior < LIMIT - 1; prior++) {
    const d = decidePump({ lineage: "unreadable", consecutiveUnreadable: prior });
    assert.equal(d.action, "skip", `第 ${prior + 1} 拍还不能切`);
    assert.equal(d.reason, "lineage-unreadable");
  }
  const last = decidePump({ lineage: "unreadable", consecutiveUnreadable: LIMIT - 1 });
  assert.equal(last.action, "cut-with-skip-flag", `第 ${LIMIT} 拍必须降级切（否则永远不切）`);
  assert.equal(last.reason, "lineage-unreadable");
});

test("谱系真断：永远拒切，不被有界降级放过去", () => {
  for (const consecutiveUnreadable of [0, 2, 99]) {
    const d = decidePump({ lineage: "regression", consecutiveUnreadable, busy: 0 });
    assert.equal(d.action, "skip");
    assert.equal(d.reason, "lineage-regression");
  }
});

test("负例对照：谱系 ok 且空闲时改切就切（证明 skip 不是恒真）", () => {
  const d = decidePump({ lineage: "ok", busy: 0 });
  assert.deepEqual([d.action, d.reason], ["cut", "behind"]);
});

test("busy 不挡切（2026-12-15 反转）：CI 是 per-commit 并发组，排队不是阻塞", () => {
  // 用户点破「CI 又不是串行的，单仓 20 并行 job」——守卫防的 cancel-in-progress
  // 事故已不存在。busy 现在只进理由行，任何 busy 值都切。
  const young = decidePump({ lineage: "ok", busy: 3, queueAgeMs: 44 * 60_000 });
  assert.equal(young.action, "cut");
  assert.equal(young.reason, "ci-busy-not-blocking");
  const old = decidePump({ lineage: "ok", busy: 3, queueAgeMs: 46 * 60_000 });
  assert.equal(old.action, "cut");
  // 读不到 run 状态也不再挡——那只是 gh 抖动，不影响切
  assert.deepEqual([decidePump({ lineage: "ok", busy: "unknown" }).action, decidePump({ lineage: "ok", busy: "unknown" }).reason], ["cut", "ci-busy-unknown"]);
  // 满队列 + 无 age 信息：照样切
  assert.equal(decidePump({ lineage: "ok", busy: 20, queueAgeMs: null }).action, "cut");
});

test("只剩谱系门在挡：busy 再大也不能把 lineage-unreadable 变 cut", () => {
  // 谱系第 2 拍（未到期）→ skip，理由是谱系而不是 busy
  const a = decidePump({ lineage: "unreadable", consecutiveUnreadable: 1, busy: 1, queueAgeMs: 60_000 });
  assert.deepEqual([a.action, a.reason], ["skip", "lineage-unreadable"]);
  // 谱系到第 N 拍 → 有界降级切，busy 不参与
  const b = decidePump({ lineage: "unreadable", consecutiveUnreadable: 2, busy: 9, queueAgeMs: 9 * 3600_000 });
  assert.equal(b.action, "cut-with-skip-flag");
});

test("未知谱系态按判不出处理，绝不按 ok", () => {
  assert.equal(decidePump({ lineage: "banana" }).action, "skip");
});

test("日志行形状：pump: skipped(<reason>) since <ts> (age <n>m)，饿超阈值带 WARN", () => {
  const line = pumpLogLine({
    action: "skip",
    reason: "ci-busy",
    since: "2026-12-14T10:00:00.000Z",
    now: "2026-12-14T10:12:00.000Z",
  });
  assert.equal(line, "pump: skipped(ci-busy) since 2026-12-14T10:00:00.000Z (age 12m)");
  const warn = pumpLogLine({
    action: "skip",
    reason: "lineage-unreadable",
    since: "2026-12-14T10:00:00.000Z",
    now: "2026-12-14T11:00:00.000Z",
  });
  assert.match(warn, /^WARN pump: skipped\(lineage-unreadable\) since .* \(age 60m\)$/);
  // 阈值边沿不是 WARN：正好 45m 还不喊
  const edge = pumpLogLine({
    action: "skip",
    reason: "ci-busy",
    since: "2026-12-14T10:00:00.000Z",
    now: "2026-12-14T10:45:00.000Z",
  });
  assert.doesNotMatch(edge, /^WARN/);
});

test("降级切的日志行带 [lineage-unreadable: 摘要]，摘要压成单行", () => {
  const line = pumpLogLine({
    action: "cut-with-skip-flag",
    reason: "lineage-unreadable",
    since: "2026-12-14T10:00:00.000Z",
    now: "2026-12-14T10:15:00.000Z",
    summary: "kubectl exec pods/platform\n  forbidden",
  });
  assert.match(line, /^pump: cut\(lineage-unreadable\) since .* \(age 15m\) \[lineage-unreadable: kubectl exec pods\/platform forbidden\]$/);
  assert.match(lineageMarker("x".repeat(500)).length.toString(), /^\d+$/);
  assert.ok(lineageMarker("x".repeat(500)).length < 160, "摘要会进提交信息第一行，必须截断");
});

test("跨拍状态：skippedSince 只在连续跳过期间保持，切了/ok 了就清", () => {
  const first = nextState({}, { action: "skip", lineage: "unreadable" }, "T1");
  assert.deepEqual(first, { consecutiveUnreadable: 1, skippedSince: "T1" });
  const second = nextState(first, { action: "skip", lineage: "unreadable" }, "T2");
  assert.deepEqual(second, { consecutiveUnreadable: 2, skippedSince: "T1" }, "饿的起点不变");
  const cut = nextState(second, { action: "cut-with-skip-flag", lineage: "unreadable" }, "T3");
  assert.deepEqual(cut, { consecutiveUnreadable: 3, skippedSince: null }, "切完饿的计时清零");
  const ok = nextState(cut, { action: "skip", lineage: "ok" }, "T4");
  assert.equal(ok.consecutiveUnreadable, 0, "谱系恢复可读就重置判不出计数");
});

test("CLI 契约：exit 0/10/11、状态文件与 marker 行（shell 接线的那一头）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pump-policy-"));
  try {
    const run = (...argv) =>
      spawnSync(process.execPath, [CLI, "decide", ...argv], { encoding: "utf8" });
    const state = path.join(dir, "state.json");

    const t1 = run("--lineage", "unreadable", "--busy", "0", "--state", state, "--now", "2026-12-14T10:00:00.000Z");
    assert.equal(t1.status, 11, t1.stdout + t1.stderr);
    assert.match(t1.stdout, /^pump: skipped\(lineage-unreadable\) since 2026-12-14T10:00:00\.000Z \(age 0m\)/);
    const t2 = run("--lineage", "unreadable", "--busy", "0", "--state", state, "--now", "2026-12-14T10:05:00.000Z");
    assert.equal(t2.status, 11);
    assert.match(t2.stdout.trim(), /\(age 5m\)$/, "since 来自状态文件，不是本拍时间");

    const t3 = run("--lineage", "unreadable", "--busy", "0", "--state", state, "--now", "2026-12-14T10:10:00.000Z", "--lineage-summary", "pod exec denied");
    assert.equal(t3.status, 10, t3.stdout + t3.stderr);
    assert.match(t3.stdout, /marker: \[lineage-unreadable: pod exec denied\]/);

    const t4 = run("--lineage", "regression", "--busy", "0", "--state", state, "--now", "2026-12-14T10:15:00.000Z");
    assert.equal(t4.status, 11);
    assert.match(t4.stdout, /skipped\(lineage-regression\)/);

    const t5 = run("--lineage", "ok", "--busy", "2", "--queue-oldest", "2026-12-14T08:00:00.000Z", "--state", state, "--now", "2026-12-14T10:20:00.000Z");
    assert.equal(t5.status, 0, t5.stdout + t5.stderr);
    assert.match(t5.stdout, /^pump: cut\(ci-busy-not-blocking\)/); // busy 不再挡切（2026-12-15）
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("接线：paas_ci_mirror_sync.sh 调本模块，降级路径导出开关", () => {
  const pump = readFileSync(path.join(ROOT, "scripts", "paas_ci_mirror_sync.sh"), "utf8");
  assert.match(pump, /node scripts\/lib\/snapshot-pump-policy\.mjs decide/, "每拍判定必须走本模块");
  assert.match(pump, /--state "\$STATE"/, "跨拍状态要落盘，否则连续 N 拍永远数不到");
  assert.match(pump, /10\) export SNAPSHOT_SKIP_LINEAGE_CHECK=1/, "降级切必须带等价开关");
  assert.match(pump, /check-snapshot-base-lineage\.mjs --json/, "谱系三态要从闸的 JSON 读");
  assert.match(pump, /POLICY_MARKER/, "marker 要落进提交信息");
  assert.doesNotMatch(pump, /if \[ "\$BUSY" != "0" \]; then\n\s*echo "  \$BUSY run\(s\) still queued/, "旧的无限期 busy guard 必须被有界等待取代");
});
