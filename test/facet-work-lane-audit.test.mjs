// 二〇二六年十二月三十日夜里那批“排了却没跑”的卡：台账里躺着一批 pending 卡，
// 一条也不会被执行，而看板只显示“pending”，和“还没到点”长得一模一样。三件事逐条钉住：
//
//   1. 一次性的卡（没有 cadence）在 declare 的那一刻就到期。以前 nextAt 为 null，
//      而 tick 只认 `task.nextAt && due`，于是“声明即永久沉默”——这正是当晚
//      content-ops 上六张卡的真实处境。
//   2. 一个常驻 worker 可以服务多条 lane（`--space a,b`）：tick 逐条走，某条 lane
//      没人服务就是那条 lane 的卡永远不跑。
//   3. `audit` 把这两种死法直接报出来：pending_without_window / unserved_space。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import { workMain } from "../facet/cli/work-commands.mjs";

const T0 = Date.parse("2026-12-30T00:00:00.000Z");
const MIN = 60_000;
const T0_ISO = new Date(T0).toISOString();

function card(id, { cadence = null, acceptance = [{ id: "said", kind: "output-contains", expect: "ok" }] } = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "say ok" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance,
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    ...(cadence ? { cadence } : {}),
  };
}

function okExecutor() {
  return {
    name: "stub",
    kind: "harness",
    capabilities: [],
    async execute() {
      return { success: true, output: "ok", facts: {}, artifacts: [] };
    },
  };
}

function tempRoot(prefix = "facet-work-lane-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runWork(args, { env } = {}) {
  const logs = [];
  const errors = [];
  return workMain(args, {
    env: { FACET_WORK_STORE_BACKEND: "sqlite", ...env },
    log: (line) => logs.push(String(line)),
    logError: (line) => errors.push(String(line)),
  }).then((code) => ({ code, logs, errors }));
}

function lastJson(logs) {
  const lines = logs.join("\n").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    try {
      return JSON.parse(lines[i]);
    } catch { /* keep scanning */ }
  }
  throw new Error(`expected a JSON line, got:\n${logs.join("\n")}`);
}

// ── 1. 一次性卡当场到期 ──────────────────────────────────────────────────────

test("declare 不带 cadence：卡当场到期并跑掉，不再永久 pending", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, space: "content-ops", holder: "A", executors: [okExecutor()] });
  const declared = engine.declare(card("ep02"), { now: T0 });
  assert.equal(declared.state, "pending");
  assert.equal(declared.nextAt, T0_ISO, "没有 cadence 的卡就是“现在就做”，窗口必须当场打开");

  const tick = await engine.tick(T0);
  assert.deepEqual(tick.triggers.map((t) => t.taskId), ["ep02"], "同一个 tick 就能取到");
  const after = engine.get("ep02");
  assert.equal(after.state, "committed");
  assert.equal(after.nextAt, null, "一次性卡跑完不留窗口");

  const again = await engine.tick(T0 + MIN);
  assert.equal(again.triggers.length, 0, "一次性卡不会被反复拉起");
});

test("declare { due: 'none' }：宿主明确说“没排期”的卡保持 parked，tick 不碰它", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, space: "cron-arms", holder: "A", executors: [okExecutor()] });
  const parked = engine.declare(card("arm-broken"), { now: T0, due: "none" });
  assert.equal(parked.state, "pending");
  assert.equal(parked.nextAt, null, "未排期的行不许被“一次性卡默认立刻跑”顺手带走");
  const tick = await engine.tick(T0 + MIN);
  assert.deepEqual(tick.triggers, [], "cron 里时区坏掉的 arm 不能因为导入就跑起来");
  // run-now 仍然可以手动跑（这正是一条未排期行该有的唯一入口）
  const forced = await engine.runNow("arm-broken", { now: T0 + 2 * MIN });
  assert.equal(forced.taskId, "arm-broken");
  assert.equal(engine.get("arm-broken").state, "committed");
});

test("resume 一次性卡：暂停再恢复后重新到期（不是永久 null）", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, space: "content-ops", holder: "A", executors: [okExecutor()] });
  engine.declare(card("ep02"), { now: T0 });
  engine.pause("ep02");
  const resumed = engine.resume("ep02", { now: T0 + 5 * MIN });
  assert.equal(resumed.nextAt, new Date(T0 + 5 * MIN).toISOString());
});

// ── 2. 一个 worker 服务多条 lane ────────────────────────────────────────────

test("多 lane：一个 engine 走完 space + spaces，两条 lane 的卡同一次 tick 都跑", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({
    store,
    space: "content-lab",
    spaces: ["content-lab", "content-ops"],
    holder: "mac-content",
    executors: [okExecutor()],
  });
  engine.declare({ ...card("lane-a"), space: "content-lab" }, { now: T0 });
  engine.declare({ ...card("lane-b"), space: "content-ops" }, { now: T0 });

  const tick = await engine.tick(T0);
  assert.equal(tick.multi, true);
  assert.deepEqual(tick.spaces, ["content-lab", "content-ops"]);
  assert.equal(tick.lanes.length, 2);
  assert.deepEqual(tick.settled.map((s) => s.taskId).sort(), ["lane-a", "lane-b"]);
  assert.equal(engine.get("lane-a").state, "committed");
  assert.equal(engine.get("lane-b").state, "committed");
});

test("多 lane：单 lane tick 只碰自己那条（{ space } 覆盖）", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({
    store,
    space: "content-lab",
    spaces: ["content-lab", "content-ops"],
    holder: "mac-content",
    executors: [okExecutor()],
  });
  engine.declare({ ...card("lane-a"), space: "content-lab" }, { now: T0 });
  engine.declare({ ...card("lane-b"), space: "content-ops" }, { now: T0 });
  const tick = await engine.tick(T0, { space: "content-ops" });
  assert.equal(tick.multi, undefined);
  assert.deepEqual(tick.settled.map((s) => s.taskId), ["lane-b"]);
  assert.equal(engine.get("lane-a").state, "pending");
});

// ── 3. 死掉的宿主留下的 working 卡也要收回来 ────────────────────────────────

function zombie(store, { id, space, expiredAt = T0 - 1 }) {
  const declared = store.getTask(id);
  store.putTask({
    ...declared,
    id,
    space,
    state: "working",
    nextAt: null,
    leaseHolder: "dead-cli:61772",
    leaseExpiresAt: expiredAt,
    deferred: { executor: "harness", executorKind: "harness", windowStart: T0_ISO, startedAt: T0_ISO },
  });
  return id;
}

test("多 lane：次 lane 里租约过期的 working 卡，同一次 tick 就被回收", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({
    store,
    space: "content-lab",
    spaces: ["content-lab", "content-ops"],
    holder: "mac-content",
    executors: [okExecutor()],
  });
  engine.declare({ ...card("zombie-b"), space: "content-ops" }, { now: T0, due: "none" });
  zombie(store, { id: "zombie-b", space: "content-ops" });
  assert.equal(engine.get("zombie-b").state, "working");

  const tick = await engine.tick(T0 + MIN);
  const opsLane = tick.lanes.find((l) => l.space === "content-ops");
  assert.deepEqual(opsLane.recovered.map((r) => r.taskId), ["zombie-b"], "次 lane 的僵卡必须被这条 lane 自己收回来");
  assert.equal(opsLane.recovered[0].reason, "worker_lost");
  assert.notEqual(engine.get("zombie-b").state, "working", "回收之后不再永远 working");
});

test("recoverStale：覆盖所有被服务的 lane，不只主 lane", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({
    store,
    space: "content-lab",
    spaces: ["content-lab", "content-ops"],
    holder: "mac-content",
    executors: [okExecutor()],
  });
  engine.declare({ ...card("z-a"), space: "content-lab" }, { now: T0, due: "none" });
  engine.declare({ ...card("z-b"), space: "content-ops" }, { now: T0, due: "none" });
  zombie(store, { id: "z-a", space: "content-lab" });
  zombie(store, { id: "z-b", space: "content-ops" });

  const recovered = engine.recoverStale(T0 + MIN);
  assert.deepEqual(recovered.map((r) => r.taskId).sort(), ["z-a", "z-b"]);
});

test("audit：租约过期的 working 卡 = stale_working（看板上和真在跑长得一样）", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, space: "content-ops", holder: "A" });
  engine.declare({ ...card("zombie"), space: "content-ops" }, { now: T0, due: "none" });
  zombie(store, { id: "zombie", space: "content-ops" });

  const audit = engine.audit({ now: T0 + MIN });
  const lane = audit.spaces.find((s) => s.space === "content-ops");
  assert.deepEqual(lane.staleWorkingIds, ["zombie"]);
  assert.ok(lane.problems.includes("stale_working"));
  assert.equal(audit.ok, false);
});

test("cli: 相对产物路径 + 没声明 input.cwd → declare 返回 warnings", async () => {
  const root = tempRoot();
  const env = { FACET_ROOT: root };
  const relative = await runWork([
    "declare", "--root", root, "--space", "content-lab",
    "--card", JSON.stringify(card("no-cwd", { acceptance: [{ id: "doc", kind: "artifact-exists", target: "out/a.md" }] })),
  ], { env });
  assert.equal(relative.code, 0);
  const warned = lastJson(relative.logs);
  assert.equal(warned.warnings?.length, 1, "相对产物路径没 cwd 时必须当场说出来");
  assert.match(warned.warnings[0], /input\.cwd 未声明/);

  const absolute = await runWork([
    "declare", "--root", root, "--space", "content-lab",
    "--card", JSON.stringify({ ...card("with-cwd", { acceptance: [{ id: "doc", kind: "artifact-exists", target: "out/a.md" }] }), input: { prompt: "say ok", cwd: "/var/content-repo" } }),
  ], { env });
  const clean = lastJson(absolute.logs);
  assert.equal(clean.warnings, undefined, "声明了 cwd 就不该再警告");
});

// ── 4. audit：把“排了却不跑”的两种死法报出来 ──────────────────────────────

test("audit：无窗口的 pending 卡 = pending_without_window，没人服务的到期 lane = unserved_space", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, space: "content-lab", holder: "A" });
  engine.declare({ ...card("live"), space: "content-lab" }, { now: T0 });
  // 模拟修复前写入台账的死卡：pending、未暂停、nextAt 为空
  const dead = store.getTask("live");
  store.putTask({ ...dead, id: "dead-card", card: { ...dead.card, id: "dead-card" }, nextAt: null });

  const audit = engine.audit({ now: T0 + MIN });
  const lane = audit.spaces.find((s) => s.space === "content-lab");
  assert.equal(lane.pending, 2);
  assert.equal(lane.due, 1, "只有 live 这张是到期的");
  assert.equal(lane.dead, 1);
  assert.deepEqual(lane.deadIds, ["dead-card"]);
  assert.deepEqual(lane.problems, ["pending_without_window", "unserved_space"]);
  assert.equal(audit.ok, false);
  assert.ok(audit.problems.some((p) => p.space === "content-lab"));
});

test("audit：有节点认领这条 lane 之后 unserved_space 消失", () => {
  const store = createWorkStore({ backend: "memory" });
  const node = createWorkEngine({ store, space: "content-lab", spaces: ["content-lab", "content-ops"], node: "mac-content", holder: "mac-content" });
  node.declare({ ...card("live"), space: "content-lab" }, { now: T0 });
  // 心跳由 tick 写入；审计前先让这个节点上报一次
  node.audit === "function" && null;
  return node.tick(T0 + 1).then(() => {
    const audit = node.audit({ now: T0 + 2 });
    const lane = audit.spaces.find((s) => s.space === "content-lab");
    assert.equal(lane.served, true);
    assert.deepEqual(lane.servedBy, ["mac-content"], "心跳里带了这条 lane");
    assert.deepEqual(lane.problems, [], "有 worker 服务、没有死卡 → 无问题");
  });
});

test("audit：只为指定 lane 出报告（--space 显式指定时）", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, space: "content-lab", holder: "A" });
  engine.declare({ ...card("a"), space: "content-lab" }, { now: T0 });
  engine.declare({ ...card("b"), space: "other" }, { now: T0 });
  const audit = engine.audit({ now: T0, spaces: ["other"] });
  assert.deepEqual(audit.spaces.map((s) => s.space), ["other"]);
});

// ── 4. CLI 面：--space 列表 + audit 退出码 ─────────────────────────────────

test("cli: work audit 默认扫全台账，有问题就 exit 1", async () => {
  const root = tempRoot();
  const env = { FACET_ROOT: root };
  const declared = await runWork(["declare", "--root", root, "--space", "content-ops", "--card", JSON.stringify(card("ep02"))], { env });
  assert.equal(declared.code, 0);
  const payload = lastJson(declared.logs);
  assert.equal(payload.task.state, "pending");
  assert.ok(payload.task.nextAt, "declare 后立刻有到期窗口，而不是永久 null");
  assert.equal(Date.parse(payload.task.nextAt) > 0, true, "nextAt 是可解析的时间");

  const audit = await runWork(["audit", "--root", root], { env });
  assert.equal(audit.code, 1, "没人服务的 lane 到期 → 非零退出，方便监控");
  const report = lastJson(audit.logs);
  assert.equal(report.ok, false);
  const lane = report.spaces.find((s) => s.space === "content-ops");
  assert.equal(lane.due, 1);
  assert.equal(lane.served, false);
  assert.deepEqual(lane.problems, ["unserved_space"]);
});

test("cli: --space a,b 对 tick/audit 有效，对 list 明确拒绝", async () => {
  const root = tempRoot();
  const env = { FACET_ROOT: root };
  await runWork(["declare", "--root", root, "--space", "content-lab", "--card", JSON.stringify(card("a"))], { env });
  await runWork(["declare", "--root", root, "--space", "content-ops", "--card", JSON.stringify(card("b"))], { env });

  const multi = await runWork(["audit", "--root", root, "--space", "content-lab,content-ops"], { env });
  const report = lastJson(multi.logs);
  assert.deepEqual(report.spaces.map((s) => s.space).sort(), ["content-lab", "content-ops"], "两条 lane 都在报告里");

  const refused = await runWork(["list", "--root", root, "--space", "content-lab,content-ops"], { env });
  assert.equal(refused.code, 2, "写命令只认一条 lane");
  assert.match(`${refused.logs.join("\n")}${refused.errors.join("\n")}`, /takes one lane/);
});
