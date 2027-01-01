#!/usr/bin/env node
// 端到端：本地设备 → 云端能力（真 HTTP、真 Ed25519、真令牌、真子进程唤醒）。
//
// 这不是 mock：起一个真的 express 服务，注册的是生产同一份路由代码；
// 客户端走真实 HTTP；配对签名用真的 Ed25519；wake 真的起了一个子进程再停掉。
//
//   node scripts/ability-cloud-access-e2e.mjs [--keep]

import express from "express";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";

import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { deviceAttestationMessage } from "../lib/ability-device-challenge.js";
import { createAbilityWakeExecutor, createProcessWakeRunner } from "../lib/ability-wake-executor.js";

const keep = process.argv.includes("--keep");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${detail}` : ""}`);
}

const SECRET = "e2e-secret";
const ABILITY = { id: "phone-farm", version: "1.2.0", digest: "sha256:phone1" };
const SUBJECT = "e2e@example.com";

const store = createMemoryCloudAccessStore();
const runner = createProcessWakeRunner({ spawn });
const wake = createAbilityWakeExecutor({ runner, policy: { idleReleaseSeconds: 1, warmHoldSeconds: 0 } });

const app = express();
app.use(express.json({ limit: "1mb" }));
registerAbilityCloudAccessRoutes(app, {
  store,
  resolveUser: (req) => (req.headers["x-e2e-user"] === "anonymous" ? null : { email: SUBJECT }),
  secret: SECRET,
  wake,
});
const server = createServer(app);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function call(method, path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-e2e-user": "yes", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, body: json };
}

try {
  // 1) 未登录：门先拦住
  const anon = await call("post", "/api/abilities/cloud-access/devices/challenge", { deviceId: "dev-1" }, { "x-e2e-user": "anonymous" });
  check("未登录 401 且不下发挑战", anon.status === 401 && anon.body?.code === "ability_login_required", `status=${anon.status}`);

  // 2) 真 Ed25519 配对
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const ch = await call("post", "/api/abilities/cloud-access/devices/challenge", { deviceId: "dev-1" });
  const challenge = { schema: "ability-device-challenge/1", ...ch.body.challenge };
  const signature = cryptoSign(null, Buffer.from(deviceAttestationMessage(challenge), "utf8"), keys.privateKey).toString("base64");
  const paired = await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1", name: "e2e-mac", nonce: challenge.nonce, signature, publicKey });
  check("设备配对成功（真签名）", [200, 201].includes(paired.status), `status=${paired.status}`);

  // 3) 授权五元组写入
  const grant = await call("put", "/api/abilities/cloud-access/grants", {
    subject: SUBJECT,
    ability: ABILITY,
    tools: ["tap", "tap", "screenshot"],
    quota: { calls: 100 },
    expiresAt: Date.now() + 3600_000,
  });
  check("授权写入（工具去重）", grant.status === 201 && grant.body?.grant?.tools?.length === 2, `tools=${grant.body?.grant?.tools?.join("+")}`);

  // 4) 短期收窄令牌
  const token = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["tap"], ttlSec: 60 });
  check("令牌签发且只含 1 个工具", token.status === 200 && token.body?.summary?.abilities?.[0]?.tools === 1, `status=${token.status}`);

  // 5) 裁决：允许
  // 裁决走 Authorization 头（本机用 `facet hosting` 落的是 header，不是 body.token）
  const decided = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, tool: "tap" }, { authorization: `Bearer ${token.body.token}` });
  check("调用裁决 allow（令牌走 Authorization 头）", decided.status === 200 && decided.body?.allow === true, `code=${decided.body?.code ?? "-"}`);

  // 6) 令牌没写的工具：拒
  const denied = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, token: token.body.token, tool: "screenshot" });
  check("令牌外工具被拒", denied.status === 403 && denied.body?.code === "ability_tool_not_granted", `code=${denied.body?.code}`);

  // 7) 唤醒：真起进程
  check("唤醒前零进程", runner.livePids().length === 0);
  const woke = await call("post", "/api/abilities/cloud-access/wake", { sessionId: "sess-1", deviceId: "dev-1", ability: ABILITY, token: token.body.token, tool: "tap" });
  const pid = runner.livePids()[0];
  await sleep(150);
  check("唤醒经 HTTP 成功且起真进程", woke.status === 200 && pid > 0, `status=${woke.status} pid=${pid}`);
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch {
    alive = false;
  }
  check("进程可被信号探到", alive, `pid=${pid}`);

  // 8) 同会话再唤醒：复用，不重复起
  const again = await call("post", "/api/abilities/cloud-access/wake", { sessionId: "sess-1", deviceId: "dev-1", ability: ABILITY, token: token.body.token, tool: "tap" });
  check("同会话复用槽位不重复起", again.status === 200 && again.body.lease.coldStart === false && runner.livePids().length === 1, `slots=${runner.livePids().length} lease=${JSON.stringify(again.body.lease ?? again.body)}`);

  // 9) 主动释放：真停
  const released = await call("post", "/api/abilities/cloud-access/wake/release", { sessionId: "sess-1" });
  await sleep(250);
  check("释放后进程消失", released.status === 200 && runner.livePids().length === 0, `status=${released.status}`);

  // 10) 收回授权后：裁决立刻 grant_missing（不等令牌过期）
  const revoked = await call("delete", "/api/abilities/cloud-access/grants", { subject: SUBJECT, ability: ABILITY, abilityId: ABILITY.id });
  const afterRevoke = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, token: token.body.token, tool: "tap" });
  check("收回授权后立即失效", revoked.status === 200 && afterRevoke.status === 403 && afterRevoke.body?.code === "ability_grant_missing", `code=${afterRevoke.body?.code}`);
} finally {
  if (keep) console.log(`\n服务留在 ${base}（--keep）`);
  else await new Promise((r) => server.close(r));
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项成立`);
for (const f of failed) console.log(`FAILED: ${f.name} ${f.detail ?? ""}`);
process.exit(failed.length === 0 && !keep ? 0 : failed.length === 0 ? 0 : 1);
