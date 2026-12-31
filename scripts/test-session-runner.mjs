// 沙箱内单会话 runner 的离线回归（scripts/test-session-runner.mjs）。
// 覆盖：warm 出生未绑定 → /bind 绑定 → 冲突/幂等 → /unbind 回 warm → 轮转绑下一个会话；
//       /turn 未绑 409、无 harness 501（不伪造成功）；冷建出生即绑定；真进程入口（容器里就是这么起的）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSessionRunner } from "../agent-runner/session-plane/session-runner.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, "..", "agent-runner", "session-plane", "session-runner.js");

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

const post = (base, p, body) =>
  fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
const getJson = async (base, p) => (await fetch(`${base}${p}`)).json();

check("warm 出生未绑定：/healthz bound=false，/turn 拒绝（409 NOT_BOUND）", async () => {
  const r = createSessionRunner({ harness: "claude-code", port: 0 });
  const { port } = await r.listen();
  const base = `http://127.0.0.1:${port}`;
  const h = await getJson(base, "/healthz");
  assert.equal(h.bound, false);
  assert.equal(h.harness, "claude-code");
  const t = await post(base, "/turn", { input: "hi" });
  assert.equal(t.status, 409);
  assert.equal((await t.json()).error, "NOT_BOUND");
  await r.close();
});

check("/bind 绑定会话；同会话重复绑幂等（不重复计数）；异会话 409 不改原绑定", async () => {
  const r = createSessionRunner({ harness: "claude-code", port: 0 });
  const { port } = await r.listen();
  const base = `http://127.0.0.1:${port}`;
  const b1 = await post(base, "/bind", { sessionId: "s-1", userId: "u-1", harness: "claude-code" });
  assert.equal(b1.status, 200);
  const j1 = await b1.json();
  assert.equal(j1.bound, true);
  assert.equal(j1.sessionId, "s-1");
  assert.equal(j1.idempotent, false);
  const b2 = await post(base, "/bind", { sessionId: "s-1", userId: "u-1", harness: "claude-code" });
  assert.equal((await b2.json()).idempotent, true);
  assert.equal(r.state.bindCount, 1, "重复绑同会话不能再计一次");
  const b3 = await post(base, "/bind", { sessionId: "s-2", userId: "u-2", harness: "claude-code" });
  assert.equal(b3.status, 409);
  assert.equal((await b3.json()).error, "ALREADY_BOUND");
  const h = await getJson(base, "/healthz");
  assert.equal(h.sessionId, "s-1", "被拒的绑定不得改掉原绑定");
  await r.close();
});

check("harness 不匹配直接拒（不能把 gemini 会话绑到 claude-code 沙箱）", async () => {
  const r = createSessionRunner({ harness: "claude-code", port: 0 });
  const { port } = await r.listen();
  const res = await post(`http://127.0.0.1:${port}`, "/bind", { sessionId: "s-1", userId: "u", harness: "gemini" });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "HARNESS_MISMATCH");
  assert.equal(r.state.bound, false);
  await r.close();
});

check("/unbind 回 warm（会话不匹配拒绝），之后可轮转绑下一个会话", async () => {
  const r = createSessionRunner({ harness: "claude-code", port: 0 });
  const { port } = await r.listen();
  const base = `http://127.0.0.1:${port}`;
  await post(base, "/bind", { sessionId: "s-1", userId: "u-1", harness: "claude-code" });
  const wrong = await post(base, "/unbind", { sessionId: "s-other" });
  assert.equal(wrong.status, 409);
  assert.equal(r.state.bound, true, "不是自己的会话不能解绑");
  const ok = await post(base, "/unbind", { sessionId: "s-1" });
  assert.equal((await ok.json()).bound, false);
  const again = await post(base, "/bind", { sessionId: "s-2", userId: "u-2", harness: "claude-code" });
  assert.equal((await again.json()).sessionId, "s-2");
  assert.equal(r.state.bindCount, 2, "回 warm 再绑 = 第二次认领");
  await r.close();
});

check("/turn：绑定后没有 harness 时 501（不伪造成功）；接上 turnImpl 后 200 且轮次计数", async () => {
  const r0 = createSessionRunner({ harness: "claude-code", sessionId: "s-1", userId: "u-1", port: 0 });
  const p0 = (await r0.listen()).port;
  const t0 = await post(`http://127.0.0.1:${p0}`, "/turn", { input: "hi" });
  assert.equal(t0.status, 501);
  assert.equal((await t0.json()).error, "NO_HARNESS");
  await r0.close();

  const r1 = createSessionRunner({
    harness: "claude-code",
    sessionId: "s-1",
    userId: "u-1",
    port: 0,
    turnImpl: async ({ sessionId, input }) => ({ sessionId, reply: `echo:${input}` }),
  });
  const p1 = (await r1.listen()).port;
  const t1 = await post(`http://127.0.0.1:${p1}`, "/turn", { input: "你好" });
  assert.equal(t1.status, 200);
  const j = await t1.json();
  assert.equal(j.output.reply, "echo:你好");
  assert.equal(j.turns, 1);
  await r1.close();
});

check("冷建沙箱：出生即绑定（env 带 FACET_SESSION_ID）", async () => {
  const r = createSessionRunner({ harness: "qwen", sessionId: "s-cold", userId: "u-9", port: 0 });
  const { port } = await r.listen();
  const h = await getJson(`http://127.0.0.1:${port}`, "/healthz");
  assert.equal(h.bound, true);
  assert.equal(h.sessionId, "s-cold");
  await r.close();
});

check("真进程入口：node session-runner.js 按 env 起来（容器里就是这么起的）", async () => {
  const child = spawn(process.execPath, [ENTRY], {
    env: { ...process.env, AGENT_RUNNER_PORT: "0", FACET_HARNESS: "claude-code", FACET_SESSION_ID: "", FACET_USER_ID: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const line = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`启动超时：${buf}`)), 8000);
      child.stdout.on("data", (d) => {
        buf += d;
        const m = buf.match(/listening :\d+ bound=\S+/);
        if (m) {
          clearTimeout(timer);
          resolve(m[0]);
        }
      });
      child.stderr.on("data", (d) => (buf += d));
      child.on("exit", (code) => reject(new Error(`进程退出 ${code}：${buf}`)));
    });
    assert.match(line, /listening :\d+ bound=false/, "warm 出生行必须报 bound=false");
  } finally {
    child.kill("SIGTERM");
  }
});

check("ConfigMap 卷场景：入口是符号链接（..data/→真文件）时也必须正常起来（2026-12-31 集群实测事故）", async () => {
  // k8s 把 ConfigMap 挂成 <mount>/file → ..data/file 的符号链接。import.meta.url 会解析成真路径，
  // 直接和 argv[1] 比会不相等 → 进程静默 exit 0、Pod 直接 Succeeded。必须 realpath 再比。
  const dir = mkdtempSync(path.join(os.tmpdir(), "sr-cm-"));
  mkdirSync(path.join(dir, "..data"), { recursive: true });
  writeFileSync(path.join(dir, "..data", "session-runner.js"), readFileSync(ENTRY));
  const link = path.join(dir, "session-runner.js");
  symlinkSync(path.join(dir, "..data", "session-runner.js"), link);
  const child = spawn(process.execPath, [link], {
    env: { ...process.env, AGENT_RUNNER_PORT: "0", FACET_HARNESS: "claude-code", FACET_SESSION_ID: "", FACET_USER_ID: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const line = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`启动超时：${buf}`)), 8000);
      child.stdout.on("data", (d) => {
        buf += d;
        const m = buf.match(/listening :\d+ bound=\S+/);
        if (m) {
          clearTimeout(timer);
          resolve(m[0]);
        }
      });
      child.stderr.on("data", (d) => (buf += d));
      child.on("exit", (code) => reject(new Error(`符号链接入口静默退出 ${code}：${buf}`)));
    });
    assert.match(line, /bound=false/);
  } finally {
    child.kill("SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  }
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
console.log(`\n${pass}/${checks.length} checks passed${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
