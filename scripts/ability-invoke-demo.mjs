#!/usr/bin/env node
// ── 演示：云端 ability 真的干活（不是唤醒个空进程）────────────────────────────
//
// 跑：node scripts/ability-invoke-demo.mjs
//
// 它做的事（每一步都打印实测值，不打印期望值）：
//   1. 起真 express（挂生产同一份云访问路由）+ 真 worker 子进程 runner
//   2. 配对 / 授权 / 换令牌
//   3. 调用前：进程数 0（"没人用就不常驻"）
//   4. 第一次 invoke：真冷启 → 打印 worker pid 与耗时
//   5. 第二次 invoke（同会话）：复用同一 pid → 打印耗时，对比冷启差值
//   6. 一次"重活"（100 万次循环）：证明重件可以留在云端，本机只拿结果
//   7. 释放后：进程数 0

import { createServer } from "node:http";
import { spawn, execSync } from "node:child_process";
import { sign as edSign, generateKeyPairSync } from "node:crypto";
import path from "node:path";
import os from "node:os";
import express from "express";

import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { createAbilityWakeExecutor } from "../lib/ability-wake-executor.js";
import { createWorkerWakeRunner } from "../lib/ability-worker-runner.js";
import { deviceAttestationMessage } from "../lib/ability-device-challenge.js";

const WORKER = path.resolve(import.meta.dirname, "ability-worker-reference.mjs");
const ABILITY = { id: "phone-farm", version: "1.2.0", digest: "sha256:phone1" };
const SUBJECT = "demo@example.com";
const lines = [];
let pass = 0;
let fail = 0;

function check(label, ok, detail = "") {
  if (ok) pass += 1;
  else fail += 1;
  lines.push(`${ok ? "✓" : "✗"} ${label}${detail ? `：${detail}` : ""}`);
}

const store = createMemoryCloudAccessStore();
const runner = createWorkerWakeRunner({ script: WORKER, spawn, timeoutMs: 10_000 });
const wake = createAbilityWakeExecutor({ runner, policy: { idleReleaseSeconds: 30, warmHoldSeconds: 60 } });
const app = express();
app.use(express.json());
registerAbilityCloudAccessRoutes(app, { store, resolveUser: () => ({ email: SUBJECT }), secret: "demo-secret", wake });
const server = createServer(app);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/api/abilities/cloud-access`;

const post = async (sub, body, headers = {}) => {
  const res = await fetch(`${base}${sub}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

// 配对：真 Ed25519 挑战-应答
const keys = generateKeyPairSync("ed25519");
const ch = await post("/devices/challenge", { deviceId: "demo-mac" });
const challenge = { schema: "ability-device-challenge/1", ...ch.body.challenge };
const signature = edSign(null, Buffer.from(deviceAttestationMessage(challenge), "utf8"), keys.privateKey).toString("base64");
await post("/devices", {
  deviceId: "demo-mac",
  name: "demo-mac",
  nonce: ch.body.challenge.nonce,
  signature,
  publicKey: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
});
store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: ["echo", "describe", "count"], expiresAt: Date.now() + 3_600_000 });
const minted = await post("/token", { deviceId: "demo-mac", ability: ABILITY, tools: ["echo", "describe", "count"], ttlSec: 120 });
const auth = { "x-ability-token": minted.body.token };

const procs = () => {
  try {
    return execSync("ps -ax -o command | grep -c '[a]bility-worker-reference'", { encoding: "utf8" }).trim();
  } catch {
    return "0";
  }
};

check("调用前云端 worker 进程数为 0（没人用就不常驻）", procs() === "0", `实测 ${procs()} 个`);

const t0 = Date.now();
const first = await post("/invoke", { sessionId: "demo-sess", deviceId: "demo-mac", ability: ABILITY, tool: "echo", args: { text: "来自本机的调用" } }, auth);
const coldMs = Date.now() - t0;
check("第一次 invoke 真的执行出结果", first.status === 200 && first.body.result?.text === "来自本机的调用", `"${first.body.result?.text}"`);
check("第一次是冷启（coldStart=true）", first.body.lease?.coldStart === true, `${coldMs}ms`);

const desc = await post("/invoke", { sessionId: "demo-sess", deviceId: "demo-mac", ability: ABILITY, tool: "describe" }, auth);
const workerPid = desc.body.result?.workerPid;
check("同会话复用同一个 worker 进程（不是重新冷启）", desc.body.lease?.coldStart === false && typeof workerPid === "number", `pid ${workerPid}`);

const t1 = Date.now();
const warm = await post("/invoke", { sessionId: "demo-sess", deviceId: "demo-mac", ability: ABILITY, tool: "echo", args: { text: "warm" } }, auth);
const warmMs = Date.now() - t1;
check("热调用更快（唤醒成本只付一次）", warm.status === 200 && warmMs <= coldMs, `冷启 ${coldMs}ms vs 热调 ${warmMs}ms`);

const t2 = Date.now();
const heavy = await post("/invoke", { sessionId: "demo-sess", deviceId: "demo-mac", ability: ABILITY, tool: "count", args: { n: 1000000 } }, auth);
const heavyMs = Date.now() - t2;
check("重活留在云端：100 万次循环在云端跑完，本机只拿结果", heavy.body.result?.counted === 1000000, `${heavyMs}ms，结果 ${heavy.body.result?.counted}`);

check("执行时云端确实只有 1 个常驻 worker", procs() === "1", `实测 ${procs()} 个`);

await post("/wake/release", { sessionId: "demo-sess" });
await new Promise((r) => setTimeout(r, 300));
check("释放后进程归零（不是标闲置）", procs() === "0", `实测 ${procs()} 个`);

await new Promise((r) => server.close(r));
runner.stopAll();

console.log(lines.join("\n"));
console.log(`\n${pass}/${pass + fail} 项成立`);
console.log(`平台 ${os.platform()} / node ${process.version}`);
process.exit(fail === 0 ? 0 : 1);
