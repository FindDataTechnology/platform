#!/usr/bin/env node
// 会话面轮次通道的离线回归（execution-plane-decoupling 5.3 第一段）。
//
// 覆盖的不是「函数被调到」，而是「一轮真的跑完并回来」：
//   1) bridge：sessionId → 自己的沙箱；沙箱里跑的是**真进程**（exec harness 起 node 子进程）。
//   2) 沙箱自己作证：/healthz 绑的不是这个会话就不复用，重新 admit。
//   3) NOT_BOUND（沙箱把会话丢了）→ 重建一次再跑，不无限重试。
//   4) 501 NO_HARNESS → -32003 硬失败，绝不落回本地 child 假装成功。
//   5) 单会话串行：同一会话并发两轮 → 排队而不是 409；不同会话互不影响。
//   6) /cancel → 轮次以 cancelled 收尾（不是 error，也不伪造答案）。
//   7) manager 级：config.sessionPlane 命中时 turn 走沙箱，本地不 spawn child。
//
//   node scripts/test-session-serving-bridge.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { createSessionRunner } from "../agent-runner/session-plane/session-runner.js";
import { createExecHarness } from "../agent-runner/session-plane/exec-harness.js";
import { createSessionPlaneBridge } from "../agent-runner/session-plane/serving-bridge.js";
import { ChildManager } from "../agent-runner/manager.js";

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "session-bridge-"));
const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const quiet = { log() {}, warn() {}, error() {} };

const ENTRY = {
  path: "/packs/pk-abc/pack-fingpt",
  supported_protocol: "a2a",
  is_enabled: true,
  name: "FingPt Analyst",
  description: "Financial analysis over A2A",
  version: "3",
  capabilities: { streaming: true },
  skills: [],
  tags: [],
  metadata: {
    protocol: "a2a",
    packId: "pk-abc",
    packVersion: 3,
    agentId: "pack-fingpt",
    agentName: "FingPt 分析师",
    harness: "claude-code",
    skills: [],
    mcpServers: [],
  },
};

// 真执行体：把 stdin 原样吐回（一轮真的跑完了），另加一个能计时的慢执行体。
const echoHarness = () =>
  createExecHarness({ command: process.execPath, args: ["-e", "process.stdin.pipe(process.stdout)"], timeoutMs: 10_000, log: quiet });
const slowHarness = () =>
  createExecHarness({
    command: process.execPath,
    args: ["-e", "process.stdin.on('data',()=>{}); setTimeout(()=>{process.stdout.write('慢答案')},3000)"],
    timeoutMs: 10_000,
    log: quiet,
  });

// 一个「沙箱」= 一个真 session-runner 实例；fakeK8s 只当 HTTP 端口用。
async function makeSandbox({ harness = echoHarness(), harname = "claude-code", noExec = false } = {}) {
  const runner = createSessionRunner({
    harness: harname,
    port: 0,
    execLabel: noExec ? null : "echo",
    turnImpl: noExec ? null : ({ input, signal }) => harness.run({ input, signal }),
  });
  const { port } = await runner.listen();
  return { runner, base: `http://127.0.0.1:${port}` };
}

function fakeSupervisor() {
  const sessions = new Map();
  const calls = { admit: [], release: [] };
  return {
    calls,
    sessions,
    async admit({ sessionId, harness }) {
      calls.admit.push({ sessionId, harness });
      if (sessions.has(sessionId)) return { ...sessions.get(sessionId), idempotent: true };
      const box = await makeSandbox();
      // 冷建沙箱出生即绑定真 sessionId（sandbox-spec 的 FACET_SESSION_ID）
      const bound = await fetch(`${box.base}/bind`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, userId: "u-1", harness }),
      }).then((r) => r.json());
      assert.equal(bound.ok, true);
      const view = {
        sessionId,
        pod: { name: `sess-${sessionId}`, endpoint: box.base, coldStart: true, warmHit: false },
        _box: box,
      };
      sessions.set(sessionId, view);
      return view;
    },
    route(sessionId) {
      const s = sessions.get(sessionId);
      return s ? { sessionId, endpoint: s.pod.endpoint, pod: s.pod.name, harness: s.harness } : null;
    },
    async release(sessionId) {
      calls.release.push(sessionId);
      const s = sessions.get(sessionId);
      if (s?._box) await s._box.runner.close().catch(() => {});
      sessions.delete(sessionId);
      return { ok: true, kept: "warm-pod" };
    },
    snapshot: () => ({ sessions: sessions.size }),
  };
}

// 沙箱正在跑/已关闭时 /healthz 的行为由真 runner 决定，fakeK8s 只做转发。
const fakeK8s = {
  async getJson(endpoint, p = "/healthz") {
    const r = await fetch(`${endpoint}${p}`);
    return { status: r.status, body: await r.json() };
  },
  async postJson(endpoint, p, payload = {}) {
    const r = await fetch(`${endpoint}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const text = await r.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: r.status, body };
  },
};

function bridgeOver(overrides = {}) {
  const supervisor = overrides.supervisor ?? fakeSupervisor();
  return {
    supervisor,
    bridge: createSessionPlaneBridge({ supervisor, k8s: overrides.k8s ?? fakeK8s, log: quiet, ...overrides.opts }),
  };
}

check("一轮真的跑完：sessionId 有自己的沙箱，输出就是沙箱里真进程吐回来的", async () => {
  const { bridge } = bridgeOver();
  const deltas = [];
  const out = await bridge.turn(ENTRY, "s-1", "你好，沙箱", { onDelta: (d) => deltas.push(d) });
  assert.equal(out.text, "你好，沙箱");
  assert.equal(out.usage, null, "命令式 harness 不报 token：必须是 null，不许伪造成 0");
  assert.equal(out.sandbox.warmHit, false);
  assert.deepEqual(deltas, ["你好，沙箱"], "整段文本收尾时作为一次 delta 交出（不是逐字流）");
  assert.equal(bridge.stats.turns, 1);
  assert.equal(bridge.stats.coldStarts, 1);
});

check("同一会话复用同一个沙箱（不重复 admit），不同会话各有各的", async () => {
  const { bridge, supervisor } = bridgeOver();
  await bridge.turn(ENTRY, "s-1", "a");
  await bridge.turn(ENTRY, "s-1", "b");
  await bridge.turn(ENTRY, "s-2", "c");
  assert.equal(supervisor.calls.admit.length, 2, "s-1 只 admit 一次（healthz 作证后复用）");
  assert.deepEqual(supervisor.calls.admit.map((c) => c.sessionId), ["s-1", "s-2"]);
  assert.equal(bridge.stats.reused, 1);
});

check("沙箱把会话丢了（/healthz 绑的不是它）→ 不复用，重新 admit 一次再跑", async () => {
  const supervisor = fakeSupervisor();
  let liar = false;
  const k8s = {
    ...fakeK8s,
    // 第二次读 /healthz 时沙箱说「我绑的是别人」（Pod 被换过/被别人绑走），之后如实转发。
    probes: 0,
    async getJson(endpoint, p) {
      this.probes += 1;
      if (liar && this.probes <= 2) return { status: 200, body: { ok: true, bound: true, sessionId: "someone-else" } };
      return fakeK8s.getJson(endpoint, p);
    },
  };
  const { bridge } = bridgeOver({ supervisor, k8s });
  const first = await bridge.turn(ENTRY, "s-1", "x");
  assert.equal(first.text, "x");
  liar = true; // 从现在起沙箱不再作证自己绑的是 s-1
  const out = await bridge.turn(ENTRY, "s-1", "x2");
  assert.equal(out.text, "x2");
  assert.equal(supervisor.calls.admit.length, 2, "作证失败的沙箱必须重新 admit（不信池账）");
});

check("没有执行体的沙箱（501 NO_HARNESS）→ -32003 硬失败，不落回本地 child", async () => {
  const { bridge } = bridgeOver({
    supervisor: {
      async admit({ sessionId }) {
        const box = await makeSandbox({ noExec: true }); // turnImpl 为 null 的沙箱（没有执行体）
        await fetch(`${box.base}/bind`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId, userId: "u", harness: "claude-code" }) });
        return { sessionId, pod: { name: `sess-${sessionId}`, endpoint: box.base, coldStart: true } };
      },
      route: () => null,
      release: async () => ({ ok: true }),
      snapshot: () => ({}),
    },
  });
  await assert.rejects(
    () => bridge.turn(ENTRY, "s-9", "hi"),
    (e) => e.code === -32003 && /NO_HARNESS/.test(e.message),
  );
  assert.equal(bridge.stats.noHarness, 1);
  assert.equal(bridge.stats.turns, 0);
});

check("单会话串行：同一会话两轮并发排成先后（沙箱里同时只跑一轮），不同会话互不阻塞", async () => {
  const supervisor = fakeSupervisor();
  // 这个沙箱用慢执行体，两轮同时进来必须排队而不是 409。
  const slowBridge = createSessionPlaneBridge({
    supervisor: {
      ...supervisor,
      async admit({ sessionId }) {
        const box = await makeSandbox({ harness: slowHarness() });
        await fetch(`${box.base}/bind`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId, userId: "u", harness: "claude-code" }) });
        return { sessionId, pod: { name: `sess-${sessionId}`, endpoint: box.base, coldStart: true } };
      },
    },
    k8s: fakeK8s,
    log: quiet,
  });
  const t0 = Date.now();
  const [a, b] = await Promise.all([slowBridge.turn(ENTRY, "s-q", "1"), slowBridge.turn(ENTRY, "s-q", "2")]);
  const elapsed = Date.now() - t0;
  assert.equal(a.text, "慢答案");
  assert.equal(b.text, "慢答案");
  assert.ok(elapsed >= 5500, `两轮必须串行（实测 ${elapsed}ms）`);
});

check("/cancel 中止进行中的一轮：以 cancelled 收尾（不抛 harness 失败、不伪造答案）", async () => {
  const { bridge } = bridgeOver({
    supervisor: {
      async admit({ sessionId }) {
        const box = await makeSandbox({ harness: slowHarness() });
        await fetch(`${box.base}/bind`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId, userId: "u", harness: "claude-code" }) });
        return { sessionId, pod: { name: `sess-${sessionId}`, endpoint: box.base, coldStart: true } };
      },
      route: () => null,
      release: async () => ({ ok: true }),
      snapshot: () => ({}),
    },
  });
  const running = bridge.turn(ENTRY, "s-c", "慢一点");
  await new Promise((r) => setTimeout(r, 300));
  const stop = await bridge.cancel(ENTRY, "s-c");
  assert.equal(stop.stopped, "cancelled");
  const out = await running;
  assert.equal(out.cancelled, true);
  assert.equal(out.text, "");
  assert.equal(bridge.stats.cancels, 1);
});

check("releaseAll：进程退出把名下会话的沙箱交回（warm 能回收就回收）", async () => {
  const { bridge, supervisor } = bridgeOver();
  await bridge.turn(ENTRY, "s-1", "a");
  await bridge.turn(ENTRY, "s-2", "b");
  const out = await bridge.releaseAll("test-stop");
  assert.equal(out.length, 2);
  assert.deepEqual(supervisor.calls.release.sort(), ["s-1", "s-2"]);
  assert.equal(bridge.admitted.size, 0);
});

// ── manager 级接线：命中会话面的 harness 不再落本地 child ─────────────────────
async function directManager({ config: overrides = {} } = {}) {
  const homeRoot = path.join(tmpRoot, `m-${Math.random().toString(36).slice(2)}`);
  const spawned = [];
  const config = {
    homeRoot,
    registryUrl: "https://mcp.example.test",
    registryToken: "t",
    backendToken: "bt",
    maxChildren: 2,
    drainMs: 200,
    turnTimeoutMs: 5_000,
    dshProfile: "platform",
    cwd: tmpRoot,
    provider: "p",
    model: "m",
    portBase: 31_000,
    portSpan: 8,
    budgetMb: 3072,
    agentCostMb: 96,
    sampleSecs: 30,
    demoteCooldownMs: 600_000,
    hardBudgetFactor: 1.2,
    rhythmTickMs: 30_000,
    tz: "UTC",
    digestMaxChars: 512,
    archiveDir: path.join(homeRoot, "agent-archive"),
    meterFile: path.join(homeRoot, "meter.jsonl"),
    relayUrl: "",
    relayToken: "",
    notifyRatePerMin: 6,
    notifyLogFile: path.join(homeRoot, "notify.jsonl"),
    memoryIntentMax: 200,
    ...overrides,
  };
  const registryClient = {
    listServedAgents: async () => [ENTRY],
    fetchSkillContent: async () => "# s",
    mcpUrlFor: (n) => `https://mcp.example.test/${n}/mcp`,
  };
  const clientFactory = () => () => {
    spawned.push(1);
    throw new Error("会话面接管时不该 spawn 本地 child");
  };
  const manager = new ChildManager({ config, registryClient, clientFactory, log: quiet });
  return { manager, spawned, config };
}

check("manager：命中名单的 harness，turn 走会话沙箱且本地不 spawn child；不在名单仍走本地路径", async () => {
  const { bridge, supervisor } = bridgeOver();
  const { manager, spawned } = await directManager({ config: { sessionPlane: { bridge, harnesses: ["claude-code"] } } });
  await manager.reconcile();
  const out = await manager.turn(ENTRY, "s-m1", "manager 说一句");
  assert.equal(out.text, "manager 说一句");
  assert.equal(spawned.length, 0, "会话面接管时绝不能落本地 child");
  assert.equal(supervisor.calls.admit.length, 1);
  assert.equal(manager.health().agents[0].plane, "session-sandbox", "健康面要标出这个 agent 跑在会话沙箱里");

  // 不在名单里 → 原路径（这里会 spawn，fake clientFactory 直接抛，正好证明它被走了）
  const { manager: m2 } = await directManager({ config: { sessionPlane: { bridge, harnesses: ["gemini"] } } });
  await assert.rejects(() => m2.turn(ENTRY, "s-m2", "x"), /不该 spawn|失败|error/i);
  assert.equal(manager.sessionPlaneSnapshot().enabled, true);
  await manager.stopAll();
});

let pass = 0;
let fail = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`  NOT OK  ${name}\n        ${e?.stack ?? e}`);
  }
}
rmSync(tmpRoot, { recursive: true, force: true });
console.log(`\n${pass}/${checks.length} checks passed${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
