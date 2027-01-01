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
import { createExecHarness } from "../agent-runner/session-plane/exec-harness.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLANE_DIR = path.join(HERE, "..", "agent-runner", "session-plane");
const ENTRY = path.join(PLANE_DIR, "session-runner.js");
// ConfigMap 卷里必须同时有执行体的两个文件（session-runner.js 静态 import ./exec-harness.js）：
// 只挂一个文件会 ERR_MODULE_NOT_FOUND —— 2026-12-31 本地回归实测。
const RUNNER_SRC_FILES = ["session-runner.js", "exec-harness.js"];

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

check("ConfigMap 卷场景（两个源文件都要挂：runner + exec-harness）：入口是符号链接（..data/→真文件）时也必须正常起来（2026-12-31 集群实测事故）", async () => {
  // k8s 把 ConfigMap 挂成 <mount>/file → ..data/file 的符号链接。import.meta.url 会解析成真路径，
  // 直接和 argv[1] 比会不相等 → 进程静默 exit 0、Pod 直接 Succeeded。必须 realpath 再比。
  const dir = mkdtempSync(path.join(os.tmpdir(), "sr-cm-"));
  mkdirSync(path.join(dir, "..data"), { recursive: true });
  for (const f of RUNNER_SRC_FILES) writeFileSync(path.join(dir, "..data", f), readFileSync(path.join(PLANE_DIR, f)));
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

// ── 执行体（exec harness）：沙箱里真跑一轮 ────────────────────────────────────
const quiet = { log() {}, warn() {}, error() {} };
const echo = () => createExecHarness({ command: process.execPath, args: ["-e", "process.stdin.pipe(process.stdout)"], timeoutMs: 5_000, log: quiet });

check("执行体真跑一轮：/turn 把 prompt 交给命令，输出原样回；usage 未知报 null", async () => {
  const h = echo();
  const r = createSessionRunner({ harness: "claude-code", sessionId: "s-1", port: 0, execLabel: "echo", turnImpl: ({ input, signal }) => h.run({ input, signal }) });
  const { port } = await r.listen();
  const base = `http://127.0.0.1:${port}`;
  const health = await getJson(base, "/healthz");
  assert.equal(health.execReady, true);
  assert.equal(health.exec, "echo");
  const t = await post(base, "/turn", { input: "真跑一轮" });
  assert.equal(t.status, 200);
  const j = await t.json();
  assert.equal(j.output.text, "真跑一轮");
  assert.equal(j.output.usage, null, "命令式 harness 不报 token：null 而不是 0");
  assert.ok(j.output.durationMs >= 0);
  assert.equal((await getJson(base, "/healthz")).turns, 1);
  await r.close();
});

check("没有执行体 → 501 NO_HARNESS（execReady=false），/turn 不许伪造成功", async () => {
  const r = createSessionRunner({ harness: "claude-code", sessionId: "s-1", port: 0 });
  const { port } = await r.listen();
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await getJson(base, "/healthz")).execReady, false);
  const t = await post(base, "/turn", { input: "x" });
  assert.equal(t.status, 501);
  assert.equal((await t.json()).error, "NO_HARNESS");
  await r.close();
});

check("执行体失败面：空输出 502 HARNESS_EMPTY、非零退出 502 HARNESS_FAILED、超预算 504 HARNESS_TIMEOUT", async () => {
  const cases = [
    { name: "空输出", args: ["-e", "process.exit(0)"], status: 502, error: "HARNESS_EMPTY" },
    { name: "非零退出", args: ["-e", "console.error('boom'); process.exit(3)"], status: 502, error: "HARNESS_FAILED" },
    { name: "超预算", args: ["-e", "setTimeout(()=>{}, 5000)"], status: 504, error: "HARNESS_TIMEOUT", timeoutMs: 300 },
  ];
  for (const c of cases) {
    const h = createExecHarness({ command: process.execPath, args: c.args, timeoutMs: c.timeoutMs ?? 5_000, killGraceMs: 200, log: quiet });
    const r = createSessionRunner({ harness: "claude-code", sessionId: "s-x", port: 0, turnImpl: ({ input, signal }) => h.run({ input, signal }) });
    const { port } = await r.listen();
    const t = await post(`http://127.0.0.1:${port}`, "/turn", { input: "x" });
    const j = await t.json();
    assert.equal(t.status, c.status, `${c.name} 的状态码`);
    assert.equal(j.error, c.error, `${c.name} 的错误码`);
    if (c.error === "HARNESS_FAILED") assert.match(j.stderrTail, /boom/, "失败要把 stderr 带回来（运维要能判因）");
    await r.close();
  }
});

check("并发轮到同一个沙箱 → 409 TURN_IN_PROGRESS（单轮纪律，不偷偷排队藏延迟）", async () => {
  const h = createExecHarness({ command: process.execPath, args: ["-e", "process.stdin.on('data',()=>{}); setTimeout(()=>process.stdout.write('ok'), 800)"], timeoutMs: 5_000, log: quiet });
  const r = createSessionRunner({ harness: "claude-code", sessionId: "s-1", port: 0, turnImpl: ({ input, signal }) => h.run({ input, signal }) });
  const { port } = await r.listen();
  const base = `http://127.0.0.1:${port}`;
  const first = post(base, "/turn", { input: "1" });
  await new Promise((res) => setTimeout(res, 150));
  const second = await post(base, "/turn", { input: "2" });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).error, "TURN_IN_PROGRESS");
  assert.equal((await first).status, 200);
  await r.close();
});

check("/cancel：中止进行中的一轮，回答 cancelled（不是 error），/healthz turning 归位", async () => {
  const h = createExecHarness({ command: process.execPath, args: ["-e", "setTimeout(()=>process.stdout.write('太晚'), 3000)"], timeoutMs: 5_000, killGraceMs: 200, log: quiet });
  const r = createSessionRunner({ harness: "claude-code", sessionId: "s-1", port: 0, turnImpl: ({ input, signal }) => h.run({ input, signal }) });
  const { port } = await r.listen();
  const base = `http://127.0.0.1:${port}`;
  const running = post(base, "/turn", { input: "慢" });
  await new Promise((res) => setTimeout(res, 200));
  assert.equal((await getJson(base, "/healthz")).turning, true);
  const c = await post(base, "/cancel", { sessionId: "s-1" });
  assert.equal((await c.json()).stopped, "cancelled");
  const j = await (await running).json();
  assert.equal(j.cancelled, true);
  assert.equal(j.output ?? null, null);
  const health = await getJson(base, "/healthz");
  assert.equal(health.turning, false);
  assert.equal(health.turns, 0, "被中止的一轮不算完成一轮");
  await r.close();
});

check("真进程入口带执行体：FACET_SESSION_TURN_CMD 让沙箱一出生就能跑轮（容器里就是这么配的）", async () => {
  const port = 23000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, [ENTRY], {
    env: {
      ...process.env,
      AGENT_RUNNER_PORT: String(port),
      FACET_HARNESS: "claude-code",
      FACET_SESSION_ID: "s-exec",
      FACET_SESSION_TURN_CMD: JSON.stringify([process.execPath, "-e", "process.stdin.pipe(process.stdout)"]),
      FACET_SESSION_TURN_TIMEOUT_MS: "5000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`启动超时：${buf}`)), 8000);
      child.stdout.on("data", (d) => {
        buf += d;
        if (/listening :\d+ bound=true/.test(buf)) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on("data", (d) => (buf += d));
      child.on("exit", (code) => reject(new Error(`进程退出 ${code}：${buf}`)));
    });
    const health = await getJson(base, "/healthz");
    assert.equal(health.execReady, true, "带 FACET_SESSION_TURN_CMD 出生即 execReady");
    const t = await post(base, "/turn", { input: "入口轮" });
    const j = await t.json();
    assert.equal(j.output.text, "入口轮");
  } finally {
    child.kill("SIGTERM");
  }
});

check("会话授信（grant）：/bind 带 grant → /healthz 只报 granted=true（不报值）、turn 上下文拿得到、/unbind 清掉", async () => {
  const seenCtx = [];
  const r = createSessionRunner({
    harness: "claude-code",
    port: 0,
    turnImpl: async ({ input, envContext }) => {
      seenCtx.push(envContext);
      return { text: `echo:${input}` };
    },
  });
  const { port } = await r.listen();
  const base = `http://127.0.0.1:${port}`;
  try {
    const unbound = await getJson(base, "/healthz");
    assert.equal(unbound.granted, false, "warm 出生未绑定：granted=false");
    await post(base, "/bind", { sessionId: "s-g", userId: "u-g", harness: "claude-code", grant: "facetg1.aaa.bbb" });
    const bound = await (await fetch(`${base}/healthz`)).text();
    assert.equal(JSON.parse(bound).granted, true, "绑上带授信的会话：granted=true");
    assert.ok(!bound.includes("facetg1.aaa.bbb"), "/healthz 绝不回显授信值");
    const t = await post(base, "/turn", { input: "hi" });
    assert.equal(t.status, 200);
    assert.deepEqual(seenCtx.at(-1), { grant: "facetg1.aaa.bbb" }, "轮次上下文拿到本会话的授信");
    await post(base, "/unbind", {});
    const after = await (await fetch(`${base}/healthz`)).text();
    assert.equal(JSON.parse(after).granted, false, "/unbind 后授信被清掉（下一个会话不会捡到）");
    // 解绑后重新绑一个不带授信的会话：turn 上下文里不能有上一个会话的残余
    await post(base, "/bind", { sessionId: "s-g2", userId: "u-g", harness: "claude-code" });
    await post(base, "/turn", { input: "hi2" });
    assert.deepEqual(seenCtx.at(-1), {}, "没有授信的新会话不会继承上一个会话的 grant");
  } finally {
    await r.close();
  }
});

check("env 占位：turnEnv 值 ${grant} 由本会话授信填入命令环境；没授信则显式失败（绝不把字面量当凭证发出去）", async () => {
  const h = createExecHarness({
    command: process.execPath,
    args: ["-e", "process.stdout.write(JSON.stringify({ g: process.env.MY_GRANT || null }))"],
    env: { MY_GRANT: "${grant}" },
    timeoutMs: 5000,
  });
  const ok = await h.run({ input: "", envContext: { grant: "facetg1.real.sig" } });
  assert.equal(ok.text, JSON.stringify({ g: "facetg1.real.sig" }), "占位被本会话授信替换");
  let err = null;
  try {
    await h.run({ input: "", envContext: {} });
  } catch (e) {
    err = e;
  }
  assert.equal(err?.code, "ENV_CONTEXT_MISSING", "缺授信时显式失败");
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
