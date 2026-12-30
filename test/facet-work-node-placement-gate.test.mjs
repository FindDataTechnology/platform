// us-wxr-node-placement-gate（旧节点不得越级领取资源卡）：
// A1 — 共享账本里一台旧 bundle 节点（心跳记录没有 profile）和一台已上报画像的
//      节点，卡片声明 requires.resources：旧节点领取被账本拒绝（保持 pending，
//      原因 node_profile_missing 含「节点不支持/无画像」），已上报画像且满足
//      诉求的节点领取并记录 node / labels。
// A2 — 三台节点升级画像能力后心跳都带 profile / labels；gpu>0 的卡只落到显式
//      声明 gpu 的节点，默认画像（gpu=0）的节点跳过并给出 no_matching_node。
// 另覆盖：账本闸只拦资源卡（普通卡不受影响）、本地引擎（无节点记录）不受影响、
// sqlite 后端同样生效、postgres 触发器拒绝旧 bundle 的裸 SQL、纯函数判据。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import {
  createWorkEngine,
  placementGateForNodeRecord,
} from "../packages/facet-kernel/src/work.js";
import { createSyncPgClient, parsePgUrl } from "../packages/facet-kernel/src/pg-wire.js";

const T0 = Date.parse("2026-12-31T00:00:00.000Z");
const MIN = 60_000;
const PG_URL = process.env.FACET_WORK_STORE_TEST_URL || "";

function card(id, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "run on a node whose profile matches" },
    requires: { kinds: ["tool"], capabilities: [], resources: { gpu: 1 } },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    ...extra,
  };
}

function profile(overrides = {}) {
  return { cpu: 4, mem: 8, disk: 100, gpu: 0, os: "linux", ...overrides };
}

function countingExecutor(counter, name = "tool") {
  return {
    name,
    kind: "tool",
    capabilities: [],
    async execute() {
      counter.runs += 1;
      return { success: true, output: "placed", facts: {} };
    },
  };
}

/** What an old bundle's heartbeat wrote into work_nodes: no profile / labels. */
function legacyNodeRecord(nodeId, at) {
  return {
    nodeId,
    hostname: "win-old-01",
    os: "win32",
    arch: "x64",
    pid: 2560,
    runtime: "v22.24.0",
    capabilities: ["linux"],
    projects: [],
    spaces: ["default"],
    harness: null,
    heartbeatAt: at,
    firstSeenAt: at - MIN,
    staleAfterMs: 180_000,
  };
}

test("A1 旧 bundle 节点（账本无画像）不能领取 requires.resources 卡：保持 pending 并给出 node_profile_missing，已上报画像的节点领取并记录 node/labels", async () => {
  const store = createWorkStore({ backend: "memory" });
  const due = T0 + MIN;
  // 共享账本里的旧 bundle 节点：心跳每 30s 一次，但记录里从来没有 profile。
  store.putNode(legacyNodeRecord("legacy-old", due));

  const counter = { runs: 0 };
  const gpuNode = createWorkEngine({
    store,
    node: "node-gpu",
    capabilities: ["linux"],
    profile: profile({ cpu: 8, mem: 16, disk: 200, gpu: 1, os: "linux" }),
    executors: [countingExecutor(counter)],
  });
  gpuNode.declare(card("gpu-work"), { now: T0 });

  // 旧 bundle 的 tick 不认识 requires.resources：它只看 capabilities 就动手抢
  // 任务租约。账本的领取闸（acquireLease）必须拒绝它，卡片原地保持 pending。
  const legacyClaim = store.acquireLease({ kind: "task", key: "gpu-work", holder: "legacy-old", ttlMs: 300_000, now: due });
  assert.equal(legacyClaim.ok, false, "old node must not get the task lease");
  assert.equal(legacyClaim.code, "NODE_PROFILE_MISSING");
  assert.match(legacyClaim.message, /节点不支持\/无画像/);
  assert.equal(legacyClaim.detail.reason, "node_profile_missing");
  assert.equal(legacyClaim.detail.node, "legacy-old");
  assert.deepEqual(legacyClaim.detail.unmatched, [{ resource: "gpu", required: 1, actual: null }]);
  assert.equal(store.getLease("task", "gpu-work"), null, "no task lease row was created for the old node");
  assert.equal(store.getTask("gpu-work").state, "pending", "card stays pending");
  assert.equal(counter.runs, 0);

  // 纯判据给出同样的未匹配原因（含「节点不支持/无画像」）。
  const legacyRecord = store.getNode("legacy-old");
  assert.equal(legacyRecord.profile, undefined);
  const gate = placementGateForNodeRecord({ card: store.getTask("gpu-work").card }, legacyRecord);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, "node_profile_missing");
  assert.match(gate.detail.message, /节点不支持/);
  assert.match(gate.detail.message, /无画像/);

  // 已上报画像且满足诉求的节点领取并执行，run 事件记录 node 与 labels。
  const tick = await gpuNode.tick(due);
  assert.equal(tick.ok, true);
  assert.equal(tick.settled.length, 1);
  assert.equal(tick.settled[0].state, "committed");
  assert.equal(counter.runs, 1, "the profiled node claimed and ran the card");
  const runs = store.listRecords("run", { taskId: "gpu-work" });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].node, "node-gpu");
  assert.deepEqual(runs[0].labels, { cpu: "8", mem: "16", disk: "200", gpu: "1", os: "linux" });
  assert.equal(store.getTask("gpu-work").lastHolder, "node-gpu");
});

test("A2 三台节点升级画像后心跳带 profile/labels：gpu>0 的卡只落到显式声明 gpu 的节点", async () => {
  const store = createWorkStore({ backend: "memory" });
  const due = T0 + MIN;
  const counter = { runs: 0 };
  // 三台升级后的节点：两台保留默认画像（gpu=0，自动探测/保守默认），一台显式声明 gpu=1。
  const defaultNode = createWorkEngine({
    store,
    node: "node-default-a",
    capabilities: ["linux"],
    executors: [countingExecutor(counter)],
  });
  const defaultB = createWorkEngine({
    store,
    node: "node-default-b",
    capabilities: ["linux"],
    profile: profile({ cpu: 4, mem: 3, disk: 39, gpu: 0, os: "linux" }),
    executors: [countingExecutor(counter)],
  });
  const explicitGpu = createWorkEngine({
    store,
    node: "node-gpu-explicit",
    capabilities: ["linux"],
    profile: profile({ cpu: 8, mem: 15, disk: 79, gpu: 1, os: "linux" }),
    executors: [countingExecutor(counter)],
  });
  defaultNode.declare(card("gpu-only"), { now: T0 });

  const ticks = [defaultNode, defaultB, explicitGpu].map((n) => n.tick(due));
  const [tickDefaultA, tickDefaultB, tickGpu] = await Promise.all(ticks);
  for (const [tick, nodeId] of [[tickDefaultA, "node-default-a"], [tickDefaultB, "node-default-b"]]) {
    assert.equal(tick.triggers.length, 0, `${nodeId} (gpu=0) must not claim the gpu card`);
    const skip = tick.skipped.find((item) => item.taskId === "gpu-only");
    assert.ok(skip, `${nodeId} must report why it skipped`);
    assert.equal(skip.reason, "no_matching_node");
    assert.deepEqual(skip.detail.unmatched, [{ resource: "gpu", required: 1, actual: 0 }]);
  }
  assert.equal(tickGpu.settled.length, 1);
  assert.equal(tickGpu.settled[0].state, "committed");
  assert.equal(counter.runs, 1, "only the explicitly declared GPU node ran the card");
  const run = store.listRecords("run", { taskId: "gpu-only" })[0];
  assert.equal(run.node, "node-gpu-explicit");
  assert.equal(run.labels.gpu, "1");

  // 三台节点的心跳记录都带 profile 与 labels（升级画像能力可见）。
  for (const nodeId of ["node-default-a", "node-default-b", "node-gpu-explicit"]) {
    const record = store.getNode(nodeId);
    assert.ok(record && record.profile && typeof record.profile === "object", `${nodeId} heartbeat carries profile`);
    assert.equal(typeof record.labels.gpu, "string");
    assert.equal(typeof record.profile.os, "string");
  }
});

test("placement gate: 账本闸只拦 requires.resources 卡 —— 普通卡与本地引擎（无节点记录）照旧", async () => {
  const store = createWorkStore({ backend: "memory" });
  const due = T0 + MIN;
  store.putNode(legacyNodeRecord("legacy-old", due));
  const counter = { runs: 0 };
  const host = createWorkEngine({ store, node: "node-any", capabilities: ["linux"], profile: profile({ gpu: 0 }), executors: [countingExecutor(counter)] });
  host.declare(card("plain-work", { requires: { kinds: ["tool"], capabilities: [] } }), { now: T0 });

  // 普通卡：无画像的旧节点照常可以拿任务租约（闸不扩大）。
  const plainLease = store.acquireLease({ kind: "task", key: "plain-work", holder: "legacy-old", ttlMs: 60_000, now: due });
  assert.equal(plainLease.ok, true);
  store.releaseLease({ kind: "task", key: "plain-work", holder: "legacy-old" });

  // 本地引擎（holder = kernel-<pid>，没有 work_nodes 记录）：资源卡行为不变。
  const local = createWorkEngine({ store, executors: [countingExecutor(counter)] });
  local.declare(card("gpu-local"), { now: T0 });
  const localLease = store.acquireLease({ kind: "task", key: "gpu-local", holder: "kernel-999999", ttlMs: 60_000, now: due });
  assert.equal(localLease.ok, true, "local engine holders have no node row and stay unrestricted");
});

test("placement gate: 有画像但不满足诉求的节点同样被账本闸拒绝（NO_MATCHING_NODE + unmatched）", () => {
  const store = createWorkStore({ backend: "memory" });
  const due = T0 + MIN;
  store.putNode({ nodeId: "node-small", capabilities: ["linux"], profile: profile({ gpu: 0 }), heartbeatAt: due });
  const owner = createWorkEngine({ store, node: "node-owner", capabilities: ["linux"], profile: profile({ gpu: 1 }), executors: [countingExecutor({ runs: 0 })] });
  owner.declare(card("gpu-work"), { now: T0 });
  const refusal = store.acquireLease({ kind: "task", key: "gpu-work", holder: "node-small", ttlMs: 60_000, now: due });
  assert.equal(refusal.ok, false);
  assert.equal(refusal.code, "NO_MATCHING_NODE");
  assert.deepEqual(refusal.detail.unmatched, [{ resource: "gpu", required: 1, actual: 0 }]);
  assert.equal(refusal.detail.labels.gpu, "0");
});

test("placement gate: sqlite 后端同样生效（旧节点领取被拒、保持 pending）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "facet-placement-gate-"));
  try {
    const store = createWorkStore({ backend: "sqlite", dir });
    const due = T0 + MIN;
    store.putNode(legacyNodeRecord("legacy-old", due));
    const owner = createWorkEngine({ store, node: "node-gpu", capabilities: ["linux"], profile: profile({ gpu: 1 }), executors: [countingExecutor({ runs: 0 })] });
    owner.declare(card("gpu-work"), { now: T0 });
    const refusal = store.acquireLease({ kind: "task", key: "gpu-work", holder: "legacy-old", ttlMs: 60_000, now: due });
    assert.equal(refusal.ok, false);
    assert.equal(refusal.code, "NODE_PROFILE_MISSING");
    assert.equal(store.getTask("gpu-work").state, "pending");
    assert.equal(store.getLease("task", "gpu-work"), null);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("placement gate: postgres 触发器拒绝旧 bundle 的裸 SQL 抢租约（账本级硬闸）", { skip: PG_URL ? false : "FACET_WORK_STORE_TEST_URL not set — postgres not exercised" }, () => {
  const store = createWorkStore({ url: PG_URL });
  const taskId = `gate-pg-task-${process.pid}-${Date.now()}`;
  const nodeId = `gate-pg-legacy-${process.pid}-${Date.now()}`;
  const config = parsePgUrl(PG_URL);
  let raw;
  try {
    store.putNode(legacyNodeRecord(nodeId, Date.now()));
    const owner = createWorkEngine({ store, node: "gate-pg-owner", capabilities: ["linux"], profile: profile({ gpu: 1 }), executors: [countingExecutor({ runs: 0 })] });
    owner.declare(card(taskId), { now: Date.now() - MIN });

    // 旧 bundle 自带的 work-store 不会经过本进程的 JS 闸：它自己拼一条
    // INSERT ... ON CONFLICT 去抢任务租约 —— 数据库触发器直接拒绝。
    raw = createSyncPgClient(PG_URL);
    if (config.schema) raw.exec(`SET search_path TO ${config.schema}`);
    const sql = `INSERT INTO work_leases AS l (kind, key, holder, acquired_at, renewed_at, expires_at, generation)
      VALUES ('task', $1, $2, 1, 1, 9999999999999, 0)
      ON CONFLICT (kind, key) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
      WHERE l.expires_at <= 1 RETURNING l.*`;
    assert.throws(
      () => raw.query(sql, [taskId, nodeId]),
      (err) => /NODE_PROFILE_MISSING|节点不支持\/无画像/.test(String(err?.message || "")),
      "the ledger trigger must reject the old bundle's raw lease insert",
    );
    assert.equal(store.getLease("task", taskId), null);
  } finally {
    try { if (raw) raw.close(); } catch { /* best effort */ }
    try { store.deleteTask(taskId); } catch { /* cleanup */ }
    try { if (store.backend === "postgres") { /* node row stays as historical heartbeat */ } } catch { /* cleanup */ }
    store.close();
  }
});
