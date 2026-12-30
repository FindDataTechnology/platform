#!/usr/bin/env node
// ── us-wxr-capacity-truth 真跑探针（fd-wanxing fleet-observer + capacity-report）──
//
// 用法：node scripts/wanxing-capacity-truth-probe.mjs <fd-wanxing-root> <A1|A2>
//
// 直接加载兄弟仓 fd-wanxing 的 fleet-observer 实现（真实 Express 应用 + 真实 SQLite
// 事件/统计账本 + 127.0.0.1 回环 HTTP）与 scripts/capacity-report.mjs，真跑：
//   A1：POST /ingest 一批带 latency 分段（queue/spawn/first_token/tools/settle）的
//       turn_ended 事件（含缺段/错型与显式 0）→ 执行 rollupPass → 读取容量读面
//       GET /api/fleet/v1/capacity 与 board.capacity：cold_wake_ratio / cold_wakes /
//       warm_wakes / avg_turn_ms / by_harness p50/p95 / lease_coverage 有值；
//       queue_depth 无 fleet 级来源时为 null 并在 unknowns 中具名（不写 0）；
//       延迟分段落盘到 usage_rows：上报段有值（含显式 0），未上报/错型段为 null 而非 0；
//       空数据集读面全 null + unknowns 具名。
//   A2：固定样本回放（5 并发会话 × 10 回合 × 10s，100s 窗口 = 50 回合）经真实 ingest +
//       rollup；运行 scripts/capacity-report.mjs（rollup 与 stats-db 两条读路），
//       processes_needed 与实测并发（回合区间重叠扫描 = 5）偏差 ≤ 20%，报告含 unknowns
//       清单；同一固定样本重复回放结果逐字段一致。
//
// 找不到实现/依赖或断言失败时非零退出；不读取本机凭据、不触网（仅 127.0.0.1）。

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const rootArg = process.argv[2];
const scenario = process.argv[3];
if (!rootArg || !scenario) {
  console.error("usage: node scripts/wanxing-capacity-truth-probe.mjs <fd-wanxing-root> <A1|A2>");
  process.exit(2);
}
const root = path.resolve(rootArg);
for (const rel of [
  "services/fleet-observer/observer.js",
  "services/fleet-observer/store.js",
  "services/fleet-observer/stats-store.js",
  "scripts/capacity-report.mjs",
]) {
  assert.ok(existsSync(path.join(root, rel)), `fd-wanxing 实现缺失：${path.join(root, rel)}`);
}
if (!existsSync(path.join(root, "node_modules", "express", "package.json"))
  || !existsSync(path.join(root, "node_modules", "better-sqlite3", "package.json"))) {
  throw new Error(`fd-wanxing 依赖未安装（node_modules 缺 express/better-sqlite3）：${root}`);
}

const { createObserver } = await import(pathToFileURL(path.join(root, "services/fleet-observer/observer.js")).href);

const TOKEN = "wanxing-capacity-truth-probe-token";
const AGENT = "packs-p1-a1";
// Fixed deterministic clock: 2026-12-30T04:10:00Z (mid-hour so rollup windows stay inside one bucket).
const T0 = Date.UTC(2026, 11, 30, 4, 10, 0);

const turnEvent = (id, ts, payload) => ({
  id,
  source: "runner:probe",
  agent: AGENT,
  runner: "cheap1",
  ts,
  kind: "turn_ended",
  payload,
});

async function startObserver(dataRoot) {
  const obs = createObserver({ dataRoot, ingestToken: TOKEN, now: () => T0 });
  const srv = http.createServer(obs.app);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    obs,
    base: `http://127.0.0.1:${srv.address().port}`,
    async close() {
      obs.close();
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    },
  };
}

async function postEvents(base, events) {
  const res = await fetch(`${base}/ingest`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ events }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, `POST /ingest 失败：${text}`);
  const doc = JSON.parse(text);
  assert.equal(doc.accepted, events.length, `accepted=${doc.accepted} 应等于投递事件数 ${events.length}`);
}

async function getJson(base, p) {
  const res = await fetch(`${base}${p}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  const text = await res.text();
  assert.equal(res.status, 200, `GET ${p} 失败：${text}`);
  return JSON.parse(text);
}

// ── A1：带延迟分段的回合事件 → 容量读面与小时汇总；缺段为 null 而非 0 ─────────
async function runScenarioA1() {
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-capacity-a1-"));
  const obsData = await startObserver(path.join(tmp, "data"));
  const obsEmpty = await startObserver(path.join(tmp, "empty"));
  try {
    const events = [
      turnEvent("cap-a1-full", T0 - 500, {
        session: "s-full", harness: "dsh", model: "m", tokens: 10, outcome: "ok", duration_ms: 2000,
        lease_id: "lease-1", attempt: 2, credential_lane: "dsh",
        latency: { queue_ms: 0, spawn_ms: 5, first_token_ms: 20, tools_ms: 30, settle_ms: 10 },
      }),
      turnEvent("cap-a1-partial", T0 - 400, {
        session: "s-partial", harness: "acp-claude-code", model: "m", tokens: 10, outcome: "error",
        error_kind: "timeout", duration_ms: 10000, attempt: "bad", credential_lane: 42,
        latency: { queue_ms: 12, spawn_ms: 0, first_token_ms: 40, tools_ms: null },
      }),
      turnEvent("cap-a1-bad", T0 - 300, {
        session: "s-bad", harness: "acp-claude-code", model: "m", tokens: 10, outcome: "ok",
        duration_ms: 4000, latency: { queue_ms: "bad", spawn_ms: false, tools_ms: "" },
      }),
    ];
    await postEvents(obsData.base, events);
    obsData.obs.rollupPass(8);

    const cap = await getJson(obsData.base, "/api/fleet/v1/capacity");
    assert.equal(cap.window, "2h");
    assert.equal(cap.window_seconds, 7200);
    assert.equal(cap.turns, 3);
    assert.equal(cap.agents, 1);
    assert.equal(cap.avg_turn_ms, 5333, "avg_turn_ms 应为 (2000+10000+4000)/3 的加权均值");
    assert.equal(cap.qps, 0.0004);
    assert.equal(cap.errors, 1);
    assert.equal(cap.cold_wakes, 1);
    assert.equal(cap.warm_wakes, 1);
    assert.equal(cap.cold_wake_ratio, 0.5);
    assert.deepEqual(cap.lease_coverage, { total: 3, leased: 1, ratio: 0.3333 });
    assert.equal(cap.queue_depth, null, "queue_depth 无 fleet 级来源时必须为 null，不得写 0");
    assert.ok(cap.unknowns.includes("queue_depth"), "unknowns 必须具名 queue_depth");
    for (const k of ["qps", "avg_turn_ms", "cold_wake_ratio", "lease_coverage", "by_harness"]) {
      assert.ok(!cap.unknowns.includes(k), `已测量字段 ${k} 不应出现在 unknowns`);
    }
    const dsh = cap.by_harness.find((h) => h.harness === "dsh");
    const acp = cap.by_harness.find((h) => h.harness === "acp-claude-code");
    assert.ok(dsh && acp, "by_harness 应含 dsh 与 acp-claude-code 两行");
    assert.deepEqual(
      { turns: dsh.turns, errors: dsh.errors, p50_ms: dsh.p50_ms, p95_ms: dsh.p95_ms, cold_wakes: dsh.cold_wakes, warm_wakes: dsh.warm_wakes },
      { turns: 1, errors: 0, p50_ms: 2000, p95_ms: 2000, cold_wakes: 1, warm_wakes: 0 },
    );
    assert.deepEqual(
      { turns: acp.turns, errors: acp.errors, p50_ms: acp.p50_ms, p95_ms: acp.p95_ms, cold_wakes: acp.cold_wakes, warm_wakes: acp.warm_wakes },
      { turns: 2, errors: 1, p50_ms: 10000, p95_ms: 10000, cold_wakes: 0, warm_wakes: 1 },
    );

    const board = await getJson(obsData.base, "/api/fleet/v1/board");
    assert.deepEqual(board.capacity, cap, "board.capacity 应与 /api/fleet/v1/capacity 同投影");

    // 延迟分段落盘：上报值保留（显式 0 是实测 0），缺失/错型为 null 而非 0。
    const rows = obsData.obs.statsStore.db.prepare(
      "SELECT session, queue_ms, spawn_ms, first_token_ms, tools_ms, settle_ms, lease_id, attempt, credential_lane FROM usage_rows ORDER BY session",
    ).all();
    assert.equal(rows.length, 3);
    const full = rows.find((r) => r.session === "s-full");
    const partial = rows.find((r) => r.session === "s-partial");
    const bad = rows.find((r) => r.session === "s-bad");
    assert.deepEqual(
      { queue_ms: full.queue_ms, spawn_ms: full.spawn_ms, first_token_ms: full.first_token_ms, tools_ms: full.tools_ms, settle_ms: full.settle_ms, lease_id: full.lease_id, attempt: full.attempt, credential_lane: full.credential_lane },
      { queue_ms: 0, spawn_ms: 5, first_token_ms: 20, tools_ms: 30, settle_ms: 10, lease_id: "lease-1", attempt: 2, credential_lane: "dsh" },
      "显式 0 是实测值，五段延迟/租约字段应逐项保留",
    );
    assert.deepEqual(
      { queue_ms: partial.queue_ms, spawn_ms: partial.spawn_ms, first_token_ms: partial.first_token_ms, tools_ms: partial.tools_ms, settle_ms: partial.settle_ms, lease_id: partial.lease_id, attempt: partial.attempt, credential_lane: partial.credential_lane },
      { queue_ms: 12, spawn_ms: 0, first_token_ms: 40, tools_ms: null, settle_ms: null, lease_id: null, attempt: null, credential_lane: null },
      "未上报的延迟段必须是 null 而不是 0；错型 attempt/credential_lane 同样为 null",
    );
    assert.deepEqual(
      { queue_ms: bad.queue_ms, spawn_ms: bad.spawn_ms, first_token_ms: bad.first_token_ms, tools_ms: bad.tools_ms, settle_ms: bad.settle_ms },
      { queue_ms: null, spawn_ms: null, first_token_ms: null, tools_ms: null, settle_ms: null },
      "错型/空串延迟段必须是 null 而不是 0",
    );

    // 小时汇总表：avg_turn_ms / cold_wakes / warm_wakes / error_kinds 与 hour×harness p50/p95。
    const hourKey = `${new Date(T0).toISOString().slice(0, 13)}:00`;
    const agentRow = obsData.obs.store.rollupRows([hourKey]).find((r) => r.agent === AGENT);
    assert.ok(agentRow, "rollup_agent_hour 应有该 agent 的小时行");
    assert.equal(agentRow.avg_turn_ms, 5333);
    assert.equal(agentRow.cold_wakes, 1);
    assert.equal(agentRow.warm_wakes, 1);
    assert.equal(agentRow.error_kinds_json, JSON.stringify({ timeout: 1 }));
    const hRows = obsData.obs.store.rollupHarnessRows([hourKey]);
    assert.equal(hRows.find((r) => r.harness === "dsh")?.p50_ms, 2000);
    assert.equal(hRows.find((r) => r.harness === "acp-claude-code")?.p95_ms, 10000);

    // 无数据时容量读面：未知字段一律 null 且在 unknowns 具名，不写 0。
    const empty = await getJson(obsEmpty.base, "/api/fleet/v1/capacity");
    assert.equal(empty.turns, 0);
    for (const k of ["qps", "avg_turn_ms", "cold_wakes", "warm_wakes", "cold_wake_ratio", "queue_depth", "lease_coverage"]) {
      assert.equal(empty[k], null, `空数据集 ${k} 必须为 null 而非 0`);
    }
    assert.deepEqual(empty.by_harness, []);
    for (const k of ["qps", "avg_turn_ms", "cold_wake_ratio", "queue_depth", "lease_coverage", "by_harness"]) {
      assert.ok(empty.unknowns.includes(k), `空数据集 unknowns 应含 ${k}`);
    }

    return `3 条带延迟分段回合事件 → /api/fleet/v1/capacity 与 board.capacity：turns=3/qps=0.0004/avg_turn_ms=5333/`
      + `cold_wake_ratio=0.5/cold_wakes=1/warm_wakes=1/lease_coverage={total:3,leased:1,ratio:0.3333}；`
      + `by_harness dsh p50/p95=2000/2000、acp-claude-code p50/p95=10000/10000；`
      + `queue_depth=null 且在 unknowns（无 fleet 级队列来源，不写 0）；`
      + `usage_rows 五段延迟：显式 0 保留、缺失/错型为 null 而非 0；`
      + `rollup_agent_hour 含 avg_turn_ms/cold_wakes/warm_wakes/error_kinds_json，rollup_harness_hour 含 p50/p95；`
      + `空数据集读面 qps/avg/cold_wake_ratio/queue_depth/lease_coverage 全 null 并逐项列入 unknowns`;
  } finally {
    await obsData.close();
    await obsEmpty.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ── A2：固定样本回放 → 容量报告估算进程数与实测并发偏差 ≤20%，含 unknowns ──────
const REPLAY = {
  sessions: 5,
  turnsPerSession: 10,
  turnMs: 10_000,
  windowMs: 100_000,
};

function fixedSampleEvents() {
  const start = T0 - REPLAY.windowMs;
  const events = [];
  for (let s = 0; s < REPLAY.sessions; s++) {
    for (let j = 0; j < REPLAY.turnsPerSession; j++) {
      const end = start + (j + 1) * REPLAY.turnMs;
      events.push(turnEvent(`cap-a2-s${s}-t${j}`, end, {
        session: `s-${s}`,
        harness: "dsh",
        model: "m",
        tokens: 10,
        outcome: "ok",
        duration_ms: REPLAY.turnMs,
        lease_id: `lease-s${s}`,
        attempt: 1,
        credential_lane: "dsh",
        latency: { queue_ms: 0, spawn_ms: s === REPLAY.sessions - 1 ? 50 : 0, first_token_ms: 100, tools_ms: 200, settle_ms: 50 },
      }));
    }
  }
  return events;
}

// 实测并发 = 固定样本里同时活跃的回合数（区间重叠扫描取峰值与窗口内均值）。
function measuredConcurrency(events, windowMs) {
  const points = [];
  for (const e of events) {
    const duration = Number(e.payload.duration_ms);
    points.push([e.ts - duration, 1], [e.ts, -1]);
  }
  // Half-open intervals: a turn ending where the next starts does not double-count.
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let peak = 0;
  for (const [, delta] of points) {
    cur += delta;
    if (cur > peak) peak = cur;
  }
  const busyMs = events.reduce((n, e) => n + Number(e.payload.duration_ms), 0);
  return { peak, average: Number((busyMs / windowMs).toFixed(4)) };
}

function runCapacityReport(args) {
  const res = spawnSync(process.execPath, [path.join(root, "scripts/capacity-report.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, CAPACITY_NOW_MS: String(T0) },
  });
  assert.equal(res.status, 0, `capacity-report exit=${res.status}: ${(res.stderr || res.stdout || "").slice(-600)}`);
  return JSON.parse(res.stdout);
}

async function runScenarioA2() {
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-capacity-a2-"));
  const events = fixedSampleEvents();
  assert.equal(events.length, REPLAY.sessions * REPLAY.turnsPerSession);
  const measured = measuredConcurrency(events, REPLAY.windowMs);
  assert.equal(measured.peak, REPLAY.sessions, `固定样本实测并发峰值应为 ${REPLAY.sessions}`);
  assert.equal(measured.average, REPLAY.sessions, `固定样本实测并发均值应为 ${REPLAY.sessions}`);

  async function replay(tag) {
    const dataRoot = path.join(tmp, tag);
    const h = await startObserver(dataRoot);
    try {
      await postEvents(h.base, events);
      h.obs.rollupPass(8);
      const outRollup = path.join(tmp, `${tag}-out-rollup`);
      const outStats = path.join(tmp, `${tag}-out-stats`);
      const fromRollup = runCapacityReport([
        "--db", path.join(dataRoot, "fleet-events.db"),
        "--window", `${REPLAY.windowMs / 1000}s`,
        "--sessions-per-process", "1",
        "--warn-processes", "100",
        "--warn-cold-ratio", "0.5",
        "--out-dir", outRollup,
        "--json-only",
      ]);
      const fromStats = runCapacityReport([
        "--stats-db", path.join(dataRoot, "stats.db"),
        "--window", `${REPLAY.windowMs / 1000}s`,
        "--sessions-per-process", "1",
        "--warn-processes", "100",
        "--warn-cold-ratio", "0.5",
        "--out-dir", outStats,
        "--json-only",
      ]);
      return { fromRollup, fromStats };
    } finally {
      await h.close();
    }
  }

  try {
    const first = await replay("replay-1");
    const second = await replay("replay-2");
    const rep = first.fromRollup;

    assert.equal(rep.turns, 50);
    assert.equal(rep.qps, 0.5);
    assert.equal(rep.avg_turn_ms, 10000);
    assert.equal(rep.avg_turn_s, 10);
    assert.equal(rep.sessions_per_process, 1);
    assert.equal(rep.processes_needed, 5);
    assert.ok(/ceil\(QPS .* avg_turn_s .* sessions_per_process\)/.test(rep.formula), `formula 字段应写清公式：${rep.formula}`);
    const deviation = Math.abs(rep.processes_needed - measured.average) / measured.average;
    assert.ok(deviation <= 0.2, `估算进程数 ${rep.processes_needed} 与实测并发 ${measured.average} 偏差 ${(deviation * 100).toFixed(1)}% 超过 20%`);
    assert.ok(Array.isArray(rep.unknowns) && rep.unknowns.includes("queue_depth"), "报告必须输出 unknowns 清单且含 queue_depth");
    assert.ok(rep.unknowns.includes("lease_coverage"), "rollup 读路未知租约覆盖应列入 unknowns");
    assert.ok(!rep.unknowns.includes("avg_turn_ms") && !rep.unknowns.includes("qps"), "已测得的 qps/avg_turn_ms 不应在 unknowns");
    assert.equal(rep.cold_wake_ratio, 0.2);
    assert.equal(rep.warnings.insufficient_data, null);
    assert.ok(existsSync(rep.outputs.json) && readFileSync(rep.outputs.json, "utf8").length > 0, "JSON 报告应落盘且非空");
    assert.ok(existsSync(rep.outputs.markdown) && readFileSync(rep.outputs.markdown, "utf8").length > 0, "Markdown 报告应落盘且非空");

    const statsRep = first.fromStats;
    assert.equal(statsRep.source, "stats-db");
    assert.equal(statsRep.turns, 50);
    assert.equal(statsRep.avg_turn_ms, 10000);
    assert.equal(statsRep.processes_needed, 5);
    assert.ok(Array.isArray(statsRep.unknowns) && statsRep.unknowns.includes("queue_depth"));
    const statsDeviation = Math.abs(statsRep.processes_needed - measured.average) / measured.average;
    assert.ok(statsDeviation <= 0.2, `stats-db 读路偏差 ${(statsDeviation * 100).toFixed(1)}% 超过 20%`);
    assert.deepEqual(statsRep.lease_coverage, { total: 50, leased: 50, ratio: 1 });

    const pick = (r) => ({
      turns: r.turns,
      qps: r.qps,
      avg_turn_ms: r.avg_turn_ms,
      processes_needed: r.processes_needed,
      cold_wake_ratio: r.cold_wake_ratio,
      unknowns: r.unknowns,
    });
    assert.deepEqual(pick(second.fromRollup), pick(first.fromRollup), "同一固定样本重复回放（rollup 读路）必须逐字段一致");
    assert.deepEqual(pick(second.fromStats), pick(first.fromStats), "同一固定样本重复回放（stats-db 读路）必须逐字段一致");

    return `固定样本回放 5 并发会话×10 回合×10s/100s 窗口（50 回合，实测并发 peak/average=${measured.peak}/${measured.average}）：`
      + `capacity-report rollup 读路 processes_needed=${rep.processes_needed}（偏差 ${(deviation * 100).toFixed(1)}% ≤20%）、`
      + `qps=${rep.qps}、avg_turn_ms=${rep.avg_turn_ms}、cold_wake_ratio=${rep.cold_wake_ratio}、`
      + `unknowns=[${rep.unknowns.join(",")}]；stats-db 读路 processes_needed=${statsRep.processes_needed}（偏差 ${(statsDeviation * 100).toFixed(1)}%）；`
      + `JSON/Markdown 报告落盘非空；二次回放结果一致`;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const RUNNERS = {
  A1: runScenarioA1,
  A2: runScenarioA2,
};
const run = RUNNERS[scenario];
if (!run) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
const detail = await run();
console.log(`ok ${scenario} (fd-wanxing=${root}): ${detail}`);