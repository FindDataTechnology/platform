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
    await Promise.all(adapters.map((a) => a.start()));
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
    const second = good.start();
    const [aErr] = await Promise.all([first, second]);
    assert.ok(aErr instanceof Error && /ACP initialize failed/.test(aErr.message), "坏 adapter 必须报 initialize failed");
    assert.deepEqual(fs.existsSync(env.dir) ? fs.readdirSync(env.dir) : [], [], "失败路径也必须释放锁");
  } finally {
    await bad.stop().catch(() => {});
    await good.stop().catch(() => {});
    env.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
