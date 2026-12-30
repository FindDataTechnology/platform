// us-wxr-node-placement（节点画像与按画像放置）：
// A1 — 声明 gpu=1 的 work 遇到两台无 GPU 节点：保持 queued（pending）并给出
//      无匹配原因（no_matching_node + unmatched gpu 1>0），不落到无 GPU 节点。
// A2 — 一台匹配画像的节点上线：再次调度被该节点领取并执行，run 事件记录
//      node / labels。
// 另覆盖数值阈值 / os 匹配、未上报字段不匹配、非法声明与画像 fail-closed、
// 本地引擎行为不变与主机画像自动上报。

import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import {
  createWorkEngine,
  matchNodeResources,
  nodeProfileLabels,
} from "../packages/facet-kernel/src/work.js";

const T0 = Date.parse("2026-12-30T00:00:00.000Z");
const MIN = 60_000;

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

test("A1 声明 gpu=1 的 work 与两台无 GPU 节点：work 保持 queued 并给出无匹配原因，不落到无 GPU 节点", async () => {
  const store = createWorkStore({ backend: "memory" });
  const counter = { runs: 0 };
  const nodeA = createWorkEngine({
    store,
    node: "node-cpu-a",
    capabilities: ["linux"],
    profile: profile({ cpu: 4, mem: 8, disk: 100, gpu: 0 }),
    executors: [countingExecutor(counter)],
  });
  const nodeB = createWorkEngine({
    store,
    node: "node-cpu-b",
    capabilities: ["linux"],
    profile: profile({ cpu: 8, mem: 16, disk: 200, gpu: 0 }),
    executors: [countingExecutor(counter)],
  });
  nodeA.declare(card("gpu-work"), { now: T0 });

  const due = T0 + MIN;
  const tickA = await nodeA.tick(due);
  const tickB = await nodeB.tick(due);
  assert.equal(tickA.ok, true);
  assert.equal(tickB.ok, true);
  for (const [tick, nodeId] of [[tickA, "node-cpu-a"], [tickB, "node-cpu-b"]]) {
    assert.equal(tick.triggers.length, 0, `${nodeId} must not claim a gpu=1 task`);
    const skip = tick.skipped.find((item) => item.taskId === "gpu-work");
    assert.ok(skip, `${nodeId} tick must report the skipped gpu task`);
    assert.equal(skip.reason, "no_matching_node");
    assert.deepEqual(skip.detail.unmatched, [{ resource: "gpu", required: 1, actual: 0 }]);
    assert.equal(skip.detail.node, nodeId);
    assert.equal(skip.detail.labels.gpu, "0");
  }

  // queued: still pending at its due window, zero runs / ledger / settlement.
  const task = store.getTask("gpu-work");
  assert.equal(task.state, "pending", "work stays queued (pending) on non-matching nodes");
  assert.equal(task.runs, 0);
  assert.equal(counter.runs, 0, "no executor ran on a GPU-less node");
  assert.equal(store.listRecords("run", { taskId: "gpu-work" }).length, 0);
  assert.equal(store.listRecords("ledger", { taskId: "gpu-work" }).length, 0);
  assert.equal(store.listRecords("settlement", { taskId: "gpu-work" }).length, 0);

  // Both nodes reported their cpu/mem/disk/gpu/os profile and labels.
  const listed = nodeA.nodes({ now: due });
  assert.equal(listed.length, 2);
  for (const entry of listed) {
    assert.equal(entry.profile.gpu, 0);
    assert.equal(entry.profile.os, "linux");
    assert.equal(entry.labels.gpu, "0");
    assert.equal(entry.labels.os, "linux");
    assert.equal(entry.status, "online");
  }
});

test("A2 一台匹配画像的节点上线：再次调度被该节点领取并执行，run 事件记录 node/labels", async () => {
  const store = createWorkStore({ backend: "memory" });
  const counter = { runs: 0 };
  const nodeA = createWorkEngine({
    store,
    node: "node-cpu-a",
    capabilities: ["linux"],
    profile: profile({ gpu: 0 }),
    executors: [countingExecutor(counter)],
  });
  const nodeB = createWorkEngine({
    store,
    node: "node-cpu-b",
    capabilities: ["linux"],
    profile: profile({ gpu: 0 }),
    executors: [countingExecutor(counter)],
  });
  nodeA.declare(card("gpu-work"), { now: T0 });
  const due = T0 + MIN;
  await nodeA.tick(due);
  await nodeB.tick(due);
  assert.equal(store.getTask("gpu-work").state, "pending");

  // A matching node comes online: gpu=1, enough cpu/mem/disk and same os.
  const gpuNode = createWorkEngine({
    store,
    node: "node-gpu",
    capabilities: ["linux"],
    profile: profile({ cpu: 8, mem: 16, disk: 200, gpu: 1, os: "linux" }),
    executors: [countingExecutor(counter)],
  });
  const tick = await gpuNode.tick(due);
  assert.equal(tick.ok, true);
  assert.equal(tick.settled.length, 1);
  assert.equal(tick.settled[0].state, "committed");
  assert.equal(counter.runs, 1, "the matching node claimed and executed the work");

  const task = store.getTask("gpu-work");
  assert.equal(task.state, "committed");
  assert.equal(task.lastHolder, "node-gpu");
  assert.equal(task.lastRunState, "committed");

  const runs = store.listRecords("run", { taskId: "gpu-work" });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].state, "committed");
  assert.equal(runs[0].executor, "tool");
  assert.equal(runs[0].node, "node-gpu", "run event records the claiming node");
  assert.deepEqual(runs[0].labels, {
    cpu: "8",
    mem: "16",
    disk: "200",
    gpu: "1",
    os: "linux",
  }, "run event records the node labels snapshot");
  assert.equal(store.listRecords("ledger", { taskId: "gpu-work" }).length, 1);
  assert.equal(store.listRecords("evidence", { taskId: "gpu-work" }).length, 1);
});

test("placement: 数值字段按 >= 匹配、os 精确匹配，阈值不足或系统不同逐项给出 unmatched", () => {
  const nodeProfile = { cpu: 4, mem: 8, disk: 100, gpu: 1, os: "Linux" };
  assert.deepEqual(matchNodeResources(nodeProfile, { cpu: 4, mem: 8, disk: 100, gpu: 1, os: "linux" }), { ok: true, unmatched: [] });
  assert.deepEqual(matchNodeResources(nodeProfile, { cpu: 8 }), {
    ok: false,
    unmatched: [{ resource: "cpu", required: 8, actual: 4 }],
  });
  assert.deepEqual(matchNodeResources(nodeProfile, { os: "windows" }), {
    ok: false,
    unmatched: [{ resource: "os", required: "windows", actual: "Linux" }],
  });
  // Unknown / unreported fields never satisfy a requirement (actual null).
  assert.deepEqual(matchNodeResources({ cpu: 4, mem: null, disk: null, gpu: null, os: "linux" }, { mem: 8, gpu: 1 }), {
    ok: false,
    unmatched: [
      { resource: "mem", required: 8, actual: null },
      { resource: "gpu", required: 1, actual: null },
    ],
  });
  assert.deepEqual(nodeProfileLabels({ cpu: 8, mem: 16, disk: null, gpu: 1, os: "linux" }), {
    cpu: "8",
    mem: "16",
    gpu: "1",
    os: "linux",
  });
});

test("placement: 两台各差一项的节点都跳过，第三台全部满足才领取（阈值 + os + gpu）", async () => {
  const store = createWorkStore({ backend: "memory" });
  const counter = { runs: 0 };
  const smallLinux = createWorkEngine({
    store,
    node: "node-small-linux",
    profile: profile({ cpu: 2, mem: 8, disk: 100, gpu: 1, os: "linux" }),
    executors: [countingExecutor(counter)],
  });
  const bigWindows = createWorkEngine({
    store,
    node: "node-big-windows",
    profile: profile({ cpu: 16, mem: 32, disk: 500, gpu: 1, os: "windows" }),
    executors: [countingExecutor(counter)],
  });
  const bigLinux = createWorkEngine({
    store,
    node: "node-big-linux",
    profile: profile({ cpu: 8, mem: 16, disk: 200, gpu: 1, os: "linux" }),
    executors: [countingExecutor(counter)],
  });
  smallLinux.declare(card("resource-work", {
    requires: { kinds: ["tool"], capabilities: [], resources: { cpu: 4, mem: 8, disk: 50, gpu: 1, os: "linux" } },
  }), { now: T0 });
  const due = T0 + MIN;

  const small = await smallLinux.tick(due);
  assert.deepEqual(small.skipped.map((item) => [item.taskId, item.reason]), [["resource-work", "no_matching_node"]]);
  assert.deepEqual(small.skipped[0].detail.unmatched, [{ resource: "cpu", required: 4, actual: 2 }]);
  const win = await bigWindows.tick(due);
  assert.deepEqual(win.skipped.map((item) => [item.taskId, item.reason]), [["resource-work", "no_matching_node"]]);
  assert.deepEqual(win.skipped[0].detail.unmatched, [{ resource: "os", required: "linux", actual: "windows" }]);
  assert.equal(store.getTask("resource-work").state, "pending");
  assert.equal(counter.runs, 0);

  const ok = await bigLinux.tick(due);
  assert.equal(ok.settled.length, 1);
  assert.equal(ok.settled[0].state, "committed");
  assert.equal(counter.runs, 1);
  assert.equal(store.listRecords("run", { taskId: "resource-work" })[0].node, "node-big-linux");
});

test("placement: 非法资源请求与非法节点画像 fail-closed（不静默放开）", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, node: "n", capabilities: [], profile: profile() });
  for (const [resources, pattern] of [
    [{ tpu: 1 }, /unknown field 'tpu'/],
    [{ gpu: -1 }, /non-negative number/],
    [{ cpu: "8" }, /non-negative number/],
    [{ os: "" }, /non-empty string/],
    [{}, /at least one resource/],
    ["gpu=1", /requires\.resources must be an object/],
  ]) {
    assert.throws(
      () => engine.declare(card(`bad-${Math.random().toString(36).slice(2, 8)}`, { requires: { kinds: ["tool"], resources } }), { now: T0 }),
      (err) => err.code === "INVALID_CARD" && pattern.test(err.message),
      `requires.resources=${JSON.stringify(resources)} must be refused`,
    );
  }
  for (const [badProfile, pattern] of [
    [[], /must be an object/],
    [{}, /at least one field/],
    [{ gpu: -1 }, /non-negative number/],
    [{ mem: Number.NaN }, /non-negative number/],
    [{ os: "" }, /non-empty string/],
    [{ tpu: 1 }, /unknown field 'tpu'/],
  ]) {
    assert.throws(
      () => createWorkEngine({ store, node: "bad-node", profile: badProfile }),
      (err) => err.code === "INVALID_PROFILE" && pattern.test(err.message),
      `profile=${JSON.stringify(badProfile)} must be refused`,
    );
  }
  // A valid card round-trips its resources on the normalized card.
  engine.declare(card("good", { requires: { kinds: ["tool"], capabilities: [], resources: { gpu: 1, os: "Linux" } } }), { now: T0 });
  assert.deepEqual(store.getTask("good").card.requires.resources, { gpu: 1, os: "linux" });
  // Cards without resources keep the pre-profile shape (no resources key).
  engine.declare(card("plain", { requires: { kinds: ["tool"], capabilities: [] } }), { now: T0 });
  assert.equal("resources" in store.getTask("plain").card.requires, false);
});

test("placement: 未传 profile 的节点自动上报主机画像（cpu/mem/disk/os，gpu 默认 0），本地引擎行为不变", async () => {
  const store = createWorkStore({ backend: "memory" });
  const auto = createWorkEngine({ store, node: "auto-node", capabilities: [] });
  await auto.tick(T0);
  const record = store.getNode("auto-node");
  assert.ok(record.profile && typeof record.profile === "object", "heartbeat carries profile");
  assert.equal(record.profile.os, process.platform);
  assert.ok(record.profile.cpu >= 1, "detected cpu cores");
  assert.ok(record.profile.mem >= 1, "detected memory GiB");
  assert.equal(record.profile.gpu, 0, "gpu defaults conservative 0");
  assert.equal(record.labels.os, process.platform);
  assert.equal(record.labels.gpu, "0");
  assert.equal(record.labels.cpu, String(record.profile.cpu));
  const listed = auto.nodes({ now: T0 })[0];
  assert.deepEqual(listed.labels, nodeProfileLabels(listed.profile));

  // Local engine (no node id): no fleet restriction, run event stays node-less.
  const localCounter = { runs: 0 };
  const local = createWorkEngine({ store, executors: [countingExecutor(localCounter)] });
  local.declare(card("local-work", { requires: { kinds: ["tool"], capabilities: [] } }), { now: T0 });
  const tick = await local.tick(T0 + MIN);
  assert.equal(tick.settled.length, 1);
  assert.equal(tick.settled[0].state, "committed");
  const run = store.listRecords("run", { taskId: "local-work" })[0];
  assert.equal("node" in run, false, "local run records keep the pre-profile shape");
  assert.equal("labels" in run, false);
});