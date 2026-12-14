// SH5 验证实现 —— surface-fleet-bridge-status-to-board 5.3 的本地可复现证据，分两支。
//
// 与既有测试的分工（不重复单点）：
//   · test/fleet-bridge-heartbeat.test.mjs —— provider 注入 / 字段省略 / agent_slugs 形状；
//   · scripts/test-ops-console-board.mjs:124-158 —— attributeBridgeSilence 四态单点；
//   · 本文件 —— 把生产函数串成两条真链，按 index.js:176 的真实门控分开断言。
//
// 关键口径（agent-runner/index.js:164-193 复核）：
//   · 门：`if (config.fleetBridgeUrl && config.fleetBridgeToken)` —— 空 env 时整块跳过，
//     `bridgeStatusProvider` 保持 null（index.js:167）；fleet.js:224-248 provider 为 null
//     时 payload **省略** fleetBridge；板投影 attributeBridgeSilence 无 bridge 对象 →
//     continue → 岗位落 unattributed（unknown），**不是** bridge-down。这是设计意图，
//     不是缺陷。
//   · `fleet-bridge.js:155` 的 `state:"off"` 只在直接调 startRunnerFleetBridge({url:""})
//     时出现，绕过了 index.js 的门 —— 单段证据，不是 runner 真实心跳路径。
//   · 真正该勾的 5.3 场景是 **B 支：桥端点不可达** → probe 失败 `state:"missing"` →
//     payload 带 fleetBridge{state:"missing"} + agent_slugs → 板归因 bridge-down。
//
// 未覆盖：真 agent-runner/index.js 进程起心跳 POST 闭环（缺什么/为什么/解了跑什么命令，
// 见 .scratch/change-digest-2026-12-08/evidence/sh5-tail/C.md「未解项」）。本文件 A/B 两段
// 全部直调生产模块（fleet-bridge.js / fleet.js / services/ops-console/index.js），
// 无业务 mock；reporter 只做内存捕获（同 heartbeat 测试范式）。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const TMP = mkdtempSync(path.join(tmpdir(), "sh5-bridge-empty-env-"));

// services/ops-console/index.js 模块初始化读 env（token 闸、DB_PATH、FLEET_BOARD_URL），
// 必须在动态 import 之前设好（同 scripts/test-ops-console-board.mjs:24-33 范式）。
process.env.OPS_CONSOLE_TOKEN = "sh5-test-token";
process.env.DB_PATH = path.join(TMP, "runner.db");
process.env.FLEET_BOARD_URL = "http://127.0.0.1:0"; // 不发请求：本文件只调纯投影函数

const { startRunnerFleetBridge, fleetBridgeLastStatus } =
  await import("../agent-runner/fleet-bridge.js");
const { createFleetSampler } = await import("../agent-runner/fleet.js");
// services/ops-console/index.js is an internal module that the public snapshot
// deliberately drops (its code lives in the GitOps ConfigMap). A and C only
// need the runner modules; B needs the board projector. Skip B on trees that
// do not carry ops-console instead of failing the whole file.
let attributeBridgeSilence = null;
try {
  ({ attributeBridgeSilence } = await import("../services/ops-console/index.js"));
} catch (e) {
  if (e?.code !== "ERR_MODULE_NOT_FOUND") throw e;
}
const BOARD_AVAILABLE = typeof attributeBridgeSilence === "function";
const boardTest = BOARD_AVAILABLE ? test : (name) => test.skip(`${name} [skipped: services/ops-console is not in this tree]`);

const SILENT_LOG = { log() {}, warn() {}, error() {}, info() {} };
const RUNNER_ID = "runner-sh5";
const AGENT_SLUG = "ops-a1";

function makeSampler(bridgeStatusProvider) {
  const rows = [];
  const reporter = { emit: (ev) => rows.push(ev) };
  const manager = {
    health: () => ({ children: 0, queued: 0, budget: 0, budgetMb: 1, agents: [{ key: AGENT_SLUG, path: AGENT_SLUG }] }),
  };
  createFleetSampler({ manager, reporter, runnerId: RUNNER_ID, bridgeStatusProvider }).sample();
  return rows.find((r) => r.kind === "runner_stats");
}

test("A1. 单段直调：空 url/token → 记录 state:off（空配置不是 ok），origin 为 null", async () => {
  const handle = await startRunnerFleetBridge({ url: "", token: "", homeRoot: TMP, log: SILENT_LOG });
  assert.equal(handle.origin, null);
  const status = fleetBridgeLastStatus();
  assert.ok(status);
  assert.notEqual(status.state, "ok");
  assert.equal(status.state, "off");
  assert.match(String(status.reason), /not set/i);
});

boardTest("A2. index.js 真实门控：provider=null（空 env 整块跳过）→ payload 省略 fleetBridge → 板投影 unattributed", () => {
  // 复刻 index.js:167/176：空 env 时 bridgeStatusProvider 保持 null，且从不启动桥、不写状态文件。
  const stats = makeSampler(null);
  assert.ok(stats);
  assert.equal("fleetBridge" in stats.payload, false, "provider 为 null 时 payload 不得带 fleetBridge");
  assert.ok(stats.payload.agent_slugs.includes(AGENT_SLUG));

  const { bridgeDown, unattributed } = attributeBridgeSilence(
    [{ agent: AGENT_SLUG, health: "silent" }],
    { [RUNNER_ID]: stats.payload },
  );
  assert.equal(bridgeDown.size, 0, "无 bridge 字段 = 未知，不得记 bridge-down");
  assert.deepEqual(unattributed, [AGENT_SLUG], "未知桥状态的岗位落 unattributed");
});

boardTest("B. 桥不可达：probe 失败 state:missing → payload 带 fleetBridge=missing → 归因 bridge-down", async () => {
  const handle = await startRunnerFleetBridge({
    url: "http://127.0.0.1:1/", // 不可达端点：ECONNREFUSED，本地瞬时返回
    token: "x",
    homeRoot: TMP,
    log: SILENT_LOG,
  });
  assert.equal(handle.origin, null);
  const status = fleetBridgeLastStatus();
  assert.notEqual(status.state, "ok");
  assert.equal(status.state, "missing");

  const stats = makeSampler(fleetBridgeLastStatus);
  assert.ok("fleetBridge" in stats.payload, "桥已启动过（虽失败）时 payload 必须带 fleetBridge");
  assert.equal(stats.payload.fleetBridge.state, "missing");
  assert.ok(stats.payload.agent_slugs.includes(AGENT_SLUG));

  const { bridgeDown, unattributed } = attributeBridgeSilence(
    [{ agent: AGENT_SLUG, health: "silent" }],
    { [RUNNER_ID]: stats.payload },
  );
  assert.deepEqual(bridgeDown.get(RUNNER_ID), [AGENT_SLUG]);
  assert.deepEqual(unattributed, [], "桥已知为 missing，岗位不得落 unattributed");
});

boardTest("C. 对照：桥为 ok 时不记 bridge-down（保证 B 的归因来自非 ok 状态本身）", () => {
  const { bridgeDown, unattributed } = attributeBridgeSilence(
    [{ agent: AGENT_SLUG, health: "silent" }],
    { [RUNNER_ID]: { agent_slugs: [AGENT_SLUG], fleetBridge: { state: "ok" } } },
  );
  assert.equal(bridgeDown.size, 0);
  assert.deepEqual(unattributed, []);
});

test.after(() => {
  rmSync(TMP, { recursive: true, force: true });
});
