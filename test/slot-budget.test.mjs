// 本机槽位总量：FACET 拥有、Tide 领额度。
// 这些测试只覆盖纯函数与报告汇总，不碰真实派发进程。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  hardwareSlotCeiling,
  hostSlotTotal,
  allocateSlotCapacity,
  liveRunnerSprintIds,
  DEFAULT_GLOBAL_SLOTS,
} from "../packages/facet-runtime/src/slot-pool.js";
import { collectSlotReport } from "../facet/cli/slot-commands.mjs";

const H8 = { cpus: 8, totalMemMb: 8192 };
const H32 = { cpus: 12, totalMemMb: 65536 };

test("hardwareSlotCeiling：8 核 8GB 机器不能放 18 个槽位", () => {
  const ceiling = hardwareSlotCeiling(H8);
  assert.equal(ceiling, 12, "8 核 → 12（1.5 倍核数），内存 (8192-1536)/512=13，取小");
  assert.ok(ceiling < DEFAULT_GLOBAL_SLOTS);
  assert.ok(hardwareSlotCeiling(H32) >= DEFAULT_GLOBAL_SLOTS, "大机器上限不低于 18");
});

test("hostSlotTotal：显式总量优先且不裁剪，旧配置按硬件裁剪", () => {
  const explicit = hostSlotTotal({ FACET_SLOT_TOTAL: "6" }, H8);
  assert.equal(explicit.total, 6);
  assert.equal(explicit.source, "FACET_SLOT_TOTAL");
  assert.equal(explicit.clamped, false);

  const legacy = hostSlotTotal({ TIDE_SLOT_TARGET: "18" }, H8);
  assert.equal(legacy.requested, 18);
  assert.equal(legacy.total, 12, "TIDE_SLOT_TARGET 是请求值，机器只有 8 核 8GB 时按上限裁剪");
  assert.equal(legacy.clamped, true);

  const auto = hostSlotTotal({ FACET_SLOT_TOTAL: "auto" }, H8);
  assert.equal(auto.total, hardwareSlotCeiling(H8));
  assert.equal(auto.source, "hardware");

  const bare = hostSlotTotal({}, H32);
  assert.equal(bare.total, hardwareSlotCeiling(H32));
});

test("allocateSlotCapacity：已派额度加新额度不超过本机总量", () => {
  const total = 12;
  let reservations = [];
  const grants = [];
  for (const ws of ["a", "b", "c"]) {
    const got = allocateSlotCapacity({ total, reservations, want: 6, excludeWorkstreamId: ws });
    grants.push(got.granted);
    reservations = [...reservations, { workstreamId: ws, capacity: got.granted }];
  }
  assert.deepEqual(grants, [6, 6, 0], "两条各拿 6 个后第三条领不到");
  assert.equal(reservations.reduce((s, r) => s + r.capacity, 0), total);

  const freed = allocateSlotCapacity({ total, reservations: [], want: 4 });
  assert.equal(freed.granted, 4);
  assert.equal(freed.free, total);
});

test("allocateSlotCapacity：同一条 workstream 重新领额时不把自己的旧额度算成占用", () => {
  const got = allocateSlotCapacity({
    total: 12,
    reservations: [
      { workstreamId: "self", capacity: 8 },
      { workstreamId: "other", capacity: 4 },
    ],
    want: 8,
    excludeWorkstreamId: "self",
  });
  assert.equal(got.reservedTotal, 4);
  assert.equal(got.free, 8);
  assert.equal(got.granted, 8);
});

const liveRun = (id, workstreamId, capacity, status = "running") => ({
  schema: "facet-sprint/1",
  sprintId: id,
  workstreamId,
  capacity,
  packets: [{ id: "pkt-001", status }],
});

test("collectSlotReport：在跑会话按 workstream 汇总，名义额度单独列，超配按在跑算", () => {
  const records = [
    liveRun("run-a-1", "ws-a", 6),
    liveRun("run-b-1", "ws-b", 6),
    liveRun("run-b-2", "ws-b", 6),
    { schema: "facet-sprint/1", sprintId: "run-done", workstreamId: "ws-a", capacity: 8, packets: [{ id: "pkt-001", status: "integrated" }] },
    { schema: "facet-sprint/1", sprintId: "run-nocap", workstreamId: "ws-c", packets: [{ id: "pkt-001", status: "running" }] },
  ];
  const report = collectSlotReport({
    env: { TIDE_SLOT_TARGET: "18" },
    hw: H8,
    records,
    liveRunnerIds: new Set(["run-a-1", "run-b-1", "run-b-2", "run-nocap"]),
    leases: { limit: 12, active: 0, free: 12, leases: [] },
    dispatchBudget: null,
    sessions: 3,
    swap: { totalMb: 10240, usedMb: 1024 },
  });
  assert.equal(report.budget.total, 12);
  assert.equal(report.usage.running, 4, "在跑 = 每条活 run 里 running 的包：1+1+1+1（run-nocap 也算）");
  assert.equal(report.usage.grantedCapacity, 18, "名义额度只做参考：6+6+6");
  assert.equal(report.usage.overCommitted, 0, "在跑 4 个没超过本机 12");
  assert.equal(report.usage.free, 8);
  const byWs = Object.fromEntries(report.usage.byWorkstream.map((w) => [w.workstreamId, w]));
  assert.equal(byWs["ws-b"].running, 2);
  assert.equal(byWs["ws-b"].capacity, 12);
  assert.equal(report.sessions, 3);

  const saturated = collectSlotReport({
    env: { FACET_SLOT_TOTAL: "2" },
    hw: H8,
    records,
    liveRunnerIds: new Set(["run-a-1", "run-b-1", "run-b-2", "run-nocap"]),
    leases: { limit: 2, active: 0, free: 2, leases: [] },
    dispatchBudget: null,
    sessions: 0,
    swap: null,
  });
  assert.equal(saturated.usage.overCommitted, 2, "在跑 4 个 > 本机 2，要报超配");
});

test("孤儿 sprint 留下的 running 没有活着 runner 在带 → 不算占用（不能把本机额度永久吃光）", () => {
  const orphan = {
    schema: "facet-sprint/1",
    sprintId: "sprint-orphan",
    capacity: 18,
    packets: Array.from({ length: 17 }, (_, i) => ({ id: `pkt-${i + 1}`, status: "running" })),
  };
  const real = liveRun("run-real-1", "ws-a", 6);
  const report = collectSlotReport({
    env: {},
    hw: H8,
    records: [orphan, real],
    liveRunnerIds: new Set(["run-real-1"]),
    leases: { limit: 12, active: 0, free: 12, leases: [] },
    dispatchBudget: null,
    sessions: 1,
    swap: null,
  });
  assert.equal(report.usage.running, 1, "只有带活着 runner 的 run 才算在跑");
  assert.equal(report.usage.staleRunning, 17, "孤儿的 17 个 running 记为陈旧，不计入占用");
  assert.equal(report.usage.free, 11, "剩余额度要能看到 11，而不是假饱和");
  assert.equal(report.usage.overCommitted, 0);
  assert.equal(report.usage.staleRuns.length, 1, "陈旧 run 单列出来，便于排查死掉的 runner 留下的记录");
  assert.equal(report.usage.staleRuns[0].runId, "sprint-orphan");
  assert.equal(report.usage.staleRuns[0].staleRunning, 17);
  assert.deepEqual(report.usage.byWorkstream.map((w) => w.workstreamId), ["ws-a"], "没有活着 runner 的 run 不进 workstream 占用表");
});

test("liveRunnerSprintIds：只认 pid 还活着的 runner（workstream / 单 runner / legacy 三个登记文件）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slot-runners-"));
  try {
    fs.writeFileSync(path.join(dir, "workstream-runners.json"), JSON.stringify({ runners: [{ runId: "run-live", pid: 111 }, { runId: "run-dead", pid: 222 }] }));
    fs.writeFileSync(path.join(dir, "sprint-runners.json"), JSON.stringify({ runners: [{ sprintId: "sprint-live", pid: 333 }] }));
    fs.writeFileSync(path.join(dir, "sprint-runner.json"), JSON.stringify({ sprintId: "legacy-live", pid: 444 }));
    const ids = liveRunnerSprintIds(dir, { isAlive: (pid) => [111, 333, 444].includes(pid) });
    assert.deepEqual([...ids].sort(), ["legacy-live", "run-live", "sprint-live"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("collectSlotReport：总量以派发心跳为准，shell 自己算的数只作对照（命令说 12、泵按 18 跑的老毛病）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slot-heartbeat-"));
  try {
    const now = 1798838600000;
    fs.writeFileSync(path.join(dir, "sprint.heartbeat"), JSON.stringify({
      at: now - 15000,
      phase: "running",
      slotBudget: { total: 18, source: "FACET_SLOT_TOTAL", ceiling: 12, requested: 18, clamped: false, running: 18, granted: 18 },
    }));
    const env = { FACET_DISPATCH_DIR: dir };
    const base = { env, hw: H8, records: [], liveRunnerIds: new Set(), leases: { limit: 18, active: 0, free: 18, leases: [] }, swap: null };
    const fresh = collectSlotReport({ ...base, sessions: 18, now });
    assert.equal(fresh.budget.total, 18, "派发进程按 FACET_SLOT_TOTAL=18 花槽位，命令就得报 18");
    assert.equal(fresh.budget.from, "dispatch");
    assert.equal(fresh.budget.source, "FACET_SLOT_TOTAL");
    assert.equal(fresh.cliBudget.total, 12, "本 shell 没带派发环境：按硬件算是 12，只作对照");
    const expired = collectSlotReport({ ...base, sessions: 0, now: now + 11 * 60 * 1000 });
    assert.equal(expired.budget.from, "cli", "心跳过期（>10min）就不该再冒充真相");
    assert.equal(expired.budget.total, 12);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("collectSlotReport：心跳里没有 slotBudget（旧版本/派发没起来）→ 退回本 CLI 环境，不报假总量", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slot-heartbeat-empty-"));
  try {
    fs.writeFileSync(path.join(dir, "sprint.heartbeat"), JSON.stringify({ at: Date.now(), phase: "idle" }));
    const report = collectSlotReport({
      env: { FACET_DISPATCH_DIR: dir, FACET_SLOT_TOTAL: "6" },
      hw: H8,
      records: [],
      liveRunnerIds: new Set(),
      leases: { limit: 6, active: 0, free: 6, leases: [] },
      sessions: 0,
      swap: null,
    });
    assert.equal(report.budget.from, "cli");
    assert.equal(report.budget.total, 6);
    assert.equal(report.dispatch, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
