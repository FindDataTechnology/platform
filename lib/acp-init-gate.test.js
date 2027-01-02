// lib/acp-init-gate.js 单测：跨进程文件锁闸（O_EXCL 槽位锁 + 陈旧回收 + fail-open）。
// Run: node --test lib/acp-init-gate.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { acquireAcpInitSlot, acpInitGateSnapshot, acpInitGateDir } from "./acp-init-gate.js";

const SELF = fileURLToPath(import.meta.url);
const MODULE = fileURLToPath(new URL("./acp-init-gate.js", import.meta.url));

function tmpDir(prefix = "acp-gate-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("limit=1：第二个 acquire 要等第一个 release（跨进程槽位锁文件）", async () => {
  const dir = tmpDir();
  try {
    const rel1 = await acquireAcpInitSlot({ key: "doubao", limit: 1, dir, pollMs: 20 });
    assert.deepEqual(acpInitGateSnapshot(dir, ["doubao"]).doubao.files, ["acp-init-doubao.0.lock"]);
    let second = null;
    const p2 = acquireAcpInitSlot({ key: "doubao", limit: 1, dir, pollMs: 20 }).then((rel) => { second = rel; return rel; });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(second, null, "第一个没释放前第二个必须等着");
    assert.equal(acpInitGateSnapshot(dir, ["doubao"]).doubao.held[0], process.pid);
    rel1();
    rel1(); // 幂等
    const rel2 = await p2;
    assert.equal(typeof rel2, "function");
    assert.equal(second, rel2);
    assert.equal(acpInitGateSnapshot(dir, ["doubao"]).doubao.files.length, 1, "交接后槽位文件被第二个持有");
    rel2();
    assert.deepEqual(acpInitGateSnapshot(dir, ["doubao"]), {}, "release 后槽位清空");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("不同 key 互不影响；limit=null/0 直通且不建锁文件", async () => {
  const dir = tmpDir();
  try {
    const noop = await acquireAcpInitSlot({ key: "claude", limit: null, dir });
    assert.equal(typeof noop, "function");
    noop();
    assert.deepEqual(fs.readdirSync(dir), []);

    const d = await acquireAcpInitSlot({ key: "doubao", limit: 1, dir, pollMs: 20 });
    const c1 = await acquireAcpInitSlot({ key: "claude", limit: 2, dir, pollMs: 20 });
    const c2 = await acquireAcpInitSlot({ key: "claude", limit: 2, dir, pollMs: 20 });
    assert.deepEqual(acpInitGateSnapshot(dir).doubao.held, [process.pid]);
    assert.equal(acpInitGateSnapshot(dir).claude.held.length, 2);
    d(); c1(); c2();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("limit=2 放行到上限为止，第三个要等", async () => {
  const dir = tmpDir();
  try {
    const r1 = await acquireAcpInitSlot({ key: "x", limit: 2, dir, pollMs: 20 });
    const r2 = await acquireAcpInitSlot({ key: "x", limit: 2, dir, pollMs: 20 });
    let thirdDone = false;
    const p3 = acquireAcpInitSlot({ key: "x", limit: 2, dir, pollMs: 20 }).then((rel) => { thirdDone = true; return rel; });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(thirdDone, false);
    r1();
    const r3 = await p3;
    r3(); r2();
    assert.deepEqual(acpInitGateSnapshot(dir, ["x"]), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("等锁超时 fail-open（绝不卡死 turn）", async () => {
  const dir = tmpDir();
  try {
    await acquireAcpInitSlot({ key: "doubao", limit: 1, dir, pollMs: 20 }); // 不释放
    const t0 = Date.now();
    const rel = await acquireAcpInitSlot({ key: "doubao", limit: 1, dir, pollMs: 20, waitMs: 120 });
    assert.ok(Date.now() - t0 >= 100, "应该等到超时才放行");
    rel(); // 空函数
    assert.equal(acpInitGateSnapshot(dir).doubao.files.length, 1, "fail-open 不碰原持有者的锁");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("陈旧锁回收：持有者 pid 已死 / mtime 超 staleMs 的锁可以被抢", async () => {
  const dir = tmpDir();
  try {
    // 1) pid 已死（用不可能存在的 pid）
    const deadLock = path.join(dir, "acp-init-doubao.0.lock");
    fs.writeFileSync(deadLock, JSON.stringify({ pid: 999999, key: "doubao", slot: 0, at: Date.now() }));
    const rel = await acquireAcpInitSlot({ key: "doubao", limit: 1, dir, pollMs: 20 });
    assert.equal(JSON.parse(fs.readFileSync(deadLock, "utf8")).pid, process.pid, "死 pid 的锁被回收重写");
    rel();

    // 2) mtime 超过 staleMs（内容 pid 写的是活着的自己，但时间太老 → 也回收）
    fs.writeFileSync(deadLock, JSON.stringify({ pid: process.pid, key: "doubao", slot: 0, at: 0 }));
    const old = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(deadLock, old, old);
    const rel2 = await acquireAcpInitSlot({ key: "doubao", limit: 1, dir, pollMs: 20, staleMs: 1000 });
    assert.ok(rel2);
    rel2();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("锁目录不可写 → fail-open", async () => {
  const dir = tmpDir();
  const fileAsDir = path.join(dir, "not-a-dir");
  fs.writeFileSync(fileAsDir, "x");
  try {
    const rel = await acquireAcpInitSlot({ key: "doubao", limit: 1, dir: fileAsDir, pollMs: 10, waitMs: 50 });
    assert.equal(typeof rel, "function");
    rel();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("跨进程：两个独立 node 进程抢同一个 limit=1 闸，initialize 区间不重叠", async () => {
  const dir = tmpDir();
  const script = `
    import { acquireAcpInitSlot } from ${JSON.stringify(MODULE)};
    const dir = process.argv[1];
    const release = await acquireAcpInitSlot({ key: "doubao", limit: 1, dir, pollMs: 15 });
    process.stdout.write("START " + Date.now() + "\\n");
    await new Promise((r) => setTimeout(r, 150));
    process.stdout.write("END " + Date.now() + "\\n");
    release();
  `;
  const run = () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", script, dir], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    p.on("exit", (code) => (code === 0 ? resolve(out) : reject(new Error(`child exit ${code}`))));
  });
  try {
    const outputs = await Promise.all([run(), run(), run()]);
    const spans = outputs.map((o) => {
      const start = Number(/START (\d+)/.exec(o)?.[1]);
      const end = Number(/END (\d+)/.exec(o)?.[1]);
      assert.ok(Number.isFinite(start) && Number.isFinite(end) && end > start, `bad span: ${o}`);
      return [start, end];
    }).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i += 1) {
      assert.ok(spans[i][0] >= spans[i - 1][1], `重叠：${JSON.stringify(spans)}`);
    }
    assert.deepEqual(fs.readdirSync(dir), [], "全部释放后不留锁文件");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("默认锁目录来自 FACET_ACP_INIT_GATE_DIR / ~/.facet/locks", () => {
  assert.equal(acpInitGateDir({ FACET_ACP_INIT_GATE_DIR: "/x/y" }), "/x/y");
  assert.equal(acpInitGateDir({}), path.join(os.homedir(), ".facet", "locks"));
  assert.ok(SELF.endsWith("acp-init-gate.test.js"));
});
