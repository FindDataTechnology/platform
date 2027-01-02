// ACP initialize 闸（lib/acp-init-gate.js）在 AcpHarnessAdapter.start() 上的回归：
// 同一个 harness 的多个 adapter（＝多个 `facet chat` 进程里的会话）并发 start() 时，
// 真正发 initialize 握手的区间不能重叠；握手失败/子进程退出的路径也不能把名额漏掉。
// Run: node --test test/acp-init-gate.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";

const FAKE_AGENT = fileURLToPath(new URL("../scripts/lib/dsh-contracts/fake-acp-agent.mjs", import.meta.url));
const silent = { log() {}, warn() {}, error() {} };

function withGateDir(root) {
  const dir = path.join(root, "locks");
  const prev = process.env.FACET_ACP_INIT_GATE_DIR;
  process.env.FACET_ACP_INIT_GATE_DIR = dir;
  return {
    dir,
    restore() {
      if (prev === undefined) delete process.env.FACET_ACP_INIT_GATE_DIR;
      else process.env.FACET_ACP_INIT_GATE_DIR = prev;
    },
  };
}

test("acpInitGate limit=1：3 个 adapter 并发 start()，initialize 握手被串行（区间不重叠）", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-gate-adapter-"));
  const env = withGateDir(root);
  const logFile = path.join(root, "events.jsonl");
  const make = (i) => new AcpHarnessAdapter({
    key: `doubao-${i}`,
    spawnSpec: {
      command: process.execPath,
      args: [FAKE_AGENT],
      cwd: root,
      env: { ...process.env, FAKE_ACP_LOG: logFile, FAKE_ACP_INIT_MS: "150" },
      acpInitGate: { key: "doubao", limit: 1 },
    },
    log: silent,
  });
  const adapters = [make(0), make(1), make(2)];
  try {
    // 闸现在一直占到第一次会话建立完成（session/new）——所以这里每个 adapter
    // 要 start() + turn() 一整趟，名额才会交棒给下一个。
    await Promise.all(adapters.map(async (a, i) => { await a.start(); await a.turn(`ctx-${i}`, "hi"); }));
    const events = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.event === "initialize");
    const starts = events.filter((e) => e.phase === "start").map((e) => e.at).sort((a, b) => a - b);
    const ends = events.filter((e) => e.phase === "end").map((e) => e.at).sort((a, b) => a - b);
    assert.equal(starts.length, 3, "3 个 adapter 都要走完 initialize");
    assert.equal(ends.length, 3);
    assert.equal(new Set(events.map((e) => e.pid)).size, 3, "3 个独立子进程，不是复用同一个");
    for (let i = 1; i < starts.length; i += 1) {
      assert.ok(starts[i] >= ends[i - 1], `initialize 握手重叠了：starts=${JSON.stringify(starts)} ends=${JSON.stringify(ends)}`);
    }
    assert.deepEqual(fs.existsSync(env.dir) ? fs.readdirSync(env.dir) : [], [], "握手完成后槽位锁必须释放");
  } finally {
    for (const a of adapters) await a.stop().catch(() => {});
    env.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("initialize 失败（子进程 exit code 3）也要放行下一个：名额不会漏", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-gate-fail-"));
  const env = withGateDir(root);
  const logFile = path.join(root, "events.jsonl");
  const bad = new AcpHarnessAdapter({
    key: "bad",
    spawnSpec: {
      command: process.execPath,
      args: [FAKE_AGENT, "--mode=nope"],
      cwd: root,
      env: { ...process.env, FAKE_ACP_LOG: logFile },
      acpInitGate: { key: "doubao", limit: 1 },
    },
    log: silent,
  });
  const good = new AcpHarnessAdapter({
    key: "good",
    spawnSpec: {
      command: process.execPath,
      args: [FAKE_AGENT],
      cwd: root,
      env: { ...process.env, FAKE_ACP_LOG: logFile, FAKE_ACP_INIT_MS: "30" },
      acpInitGate: { key: "doubao", limit: 1 },
    },
    log: silent,
  });
  try {
    // 让一个 initialize 会失败的 adapter 先占闸（exit code 3），它退出时锁必须被放掉，
    // 后到的 good 才拿得到名额、正常握手完成。
    const first = bad.start().catch((e) => e);
    // 等 bad 真的拿到槽位锁（否则 good 可能先抢到——那样就测不到失败路径释放了）。
    const lockFile = path.join(env.dir, "acp-init-doubao.0.lock");
    for (let i = 0; i < 100 && !fs.existsSync(lockFile); i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(fs.existsSync(lockFile), "bad 应先拿到槽位锁");
    // 闸占到第一次会话建立（session/new）完成才放 —— good 要 turn 完这一趟。
    const second = good.start().then(() => good.turn("ctx-good", "hi"));
    const [aErr, res] = await Promise.all([first, second]);
    assert.ok(aErr instanceof Error && /ACP initialize failed/.test(aErr.message), "坏 adapter 必须报 initialize failed");
    assert.equal(res.text, "fake acp ok", "名额放行后 good 必须能建会话并跑完 turn");
    assert.deepEqual(fs.existsSync(env.dir) ? fs.readdirSync(env.dir) : [], [], "失败路径也必须释放锁");
  } finally {
    await bad.stop().catch(() => {});
    await good.stop().catch(() => {});
    env.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 会话建立段（session/new —— 会把 3 个 stdio MCP server 拉起来等 READY，doubao
// CLI 侧 15s 硬上限 mcp_start_timeout）也必须走同一道闸：18 路同时建会话时
// 大面积超时 → "MCP servers did not become ready in time." → systemic requeue。
// 名额从 start() 一直留到第一次 session/new 完成，期间下一个 adapter 不能进。
test("acpInitGate limit=1：session/new 也被串行（区间不重叠），建立完成后才放锁", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-gate-sessnew-"));
  const env = withGateDir(root);
  const logFile = path.join(root, "events.jsonl");
  const make = (i) => new AcpHarnessAdapter({
    key: `doubao-sn-${i}`,
    spawnSpec: {
      command: process.execPath,
      args: [FAKE_AGENT],
      cwd: root,
      env: { ...process.env, FAKE_ACP_LOG: logFile, FAKE_ACP_INIT_MS: "60", FAKE_ACP_SESSION_NEW_MS: "120" },
      acpInitGate: { key: "doubao", limit: 1 },
    },
    log: silent,
  });
  const adapters = [make(0), make(1)];
  try {
    await Promise.all(adapters.map(async (a, i) => {
      await a.start();
      const res = await a.turn(`ctx-${i}`, "hi");
      assert.equal(res.text, "fake acp ok");
    }));
    const events = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l))
      .filter((e) => e.event === "session/new" && e.phase);
    const starts = events.filter((e) => e.phase === "start").map((e) => e.at).sort((a, b) => a - b);
    const ends = events.filter((e) => e.phase === "end").map((e) => e.at).sort((a, b) => a - b);
    assert.equal(starts.length, 2, "两个 adapter 都要走完 session/new");
    assert.equal(ends.length, 2);
    assert.equal(new Set(events.map((e) => e.pid)).size, 2, "两个独立子进程");
    for (let i = 1; i < starts.length; i += 1) {
      assert.ok(starts[i] >= ends[i - 1], `session/new 重叠了：starts=${JSON.stringify(starts)} ends=${JSON.stringify(ends)}`);
    }
    assert.deepEqual(fs.existsSync(env.dir) ? fs.readdirSync(env.dir) : [], [], "会话建立完成后槽位锁必须释放");
  } finally {
    for (const a of adapters) await a.stop().catch(() => {});
    env.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("session/new 失败（-32602）也要放行：名额不泄露，后一个 adapter 能建会话", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-gate-sessnew-fail-"));
  const env = withGateDir(root);
  const logFile = path.join(root, "events.jsonl");
  const bad = new AcpHarnessAdapter({
    key: "bad-sn",
    spawnSpec: {
      command: process.execPath,
      args: [FAKE_AGENT],
      cwd: root,
      env: { ...process.env, FAKE_ACP_LOG: logFile, FAKE_ACP_SESSION_NEW_MS: "80", FAKE_ACP_SESSION_NEW_FAIL: "params" },
      acpInitGate: { key: "doubao", limit: 1 },
    },
    log: silent,
  });
  const good = new AcpHarnessAdapter({
    key: "good-sn",
    spawnSpec: {
      command: process.execPath,
      args: [FAKE_AGENT],
      cwd: root,
      env: { ...process.env, FAKE_ACP_LOG: logFile, FAKE_ACP_SESSION_NEW_MS: "30" },
      acpInitGate: { key: "doubao", limit: 1 },
    },
    log: silent,
  });
  try {
    const first = bad.start().then(() => bad.turn("ctx-bad", "hi")).catch((e) => e);
    const lockFile = path.join(env.dir, "acp-init-doubao.0.lock");
    for (let i = 0; i < 100 && !fs.existsSync(lockFile); i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(fs.existsSync(lockFile), "bad 应先拿到槽位锁");
    const second = good.start().then(() => good.turn("ctx-good", "hi"));
    const [aErr, res] = await Promise.all([first, second]);
    assert.ok(aErr instanceof Error && aErr.code === -32602 && aErr.acpMethod === "session/new", "坏 adapter 必须报 session/new -32602");
    assert.equal(res.text, "fake acp ok", "后一个 adapter 必须能建立会话并跑完 turn");
    assert.deepEqual(fs.existsSync(env.dir) ? fs.readdirSync(env.dir) : [], [], "session/new 失败路径也必须释放锁");
  } finally {
    await bad.stop().catch(() => {});
    await good.stop().catch(() => {});
    env.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
