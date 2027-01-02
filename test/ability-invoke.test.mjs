// 云端 ability 真干活：门 → 唤醒 → 执行 → 续命，对着真 express + 真 worker 子进程。
// Run: node --test test/ability-invoke.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import path from "node:path";
import express from "express";

import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { createAbilityWakeExecutor } from "../lib/ability-wake-executor.js";
import { createWorkerWakeRunner } from "../lib/ability-worker-runner.js";

const WORKER = path.resolve(import.meta.dirname, "../scripts/ability-worker-reference.mjs");
const ABILITY = { id: "phone-farm", version: "1.2.0", digest: "sha256:phone1" };
const SUBJECT = "invoke@example.com";
const TOOLS = ["echo", "describe", "count", "fail", "sleep"];

async function boot() {
  const store = createMemoryCloudAccessStore();
  const runner = createWorkerWakeRunner({ script: WORKER, spawn, timeoutMs: 5_000 });
  const wake = createAbilityWakeExecutor({ runner, policy: { idleReleaseSeconds: 30, warmHoldSeconds: 60 } });
  const app = express();
  app.use(express.json());
  registerAbilityCloudAccessRoutes(app, { store, resolveUser: (req) => (req.headers["x-anon"] ? null : { email: SUBJECT }), secret: "invoke-secret", wake });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const post = async (sub, body, headers = {}) => {
    const res = await fetch(`${base}/api/abilities/cloud-access${sub}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const get = async (sub) => {
    const res = await fetch(`${base}/api/abilities/cloud-access${sub}`);
    return { status: res.status, body: await res.json() };
  };
  return { store, runner, wake, server, post, get, base };
}

async function ready(ctx) {
  const { post, store } = ctx;
  const ch = await post("/devices/challenge", { deviceId: "dev-1" });
  const { sign: edSign, generateKeyPairSync } = await import("node:crypto");
  const { deviceAttestationMessage } = await import("../lib/ability-device-challenge.js");
  const keys = generateKeyPairSync("ed25519");
  const challenge = { schema: "ability-device-challenge/1", ...ch.body.challenge };
  const signature = edSign(null, Buffer.from(deviceAttestationMessage(challenge), "utf8"), keys.privateKey).toString("base64");
  await post("/devices", {
    deviceId: "dev-1",
    name: "invoke-mac",
    nonce: ch.body.challenge.nonce,
    signature,
    publicKey: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  });
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: TOOLS, expiresAt: Date.now() + 3_600_000 });
  const minted = await post("/token", { deviceId: "dev-1", ability: ABILITY, tools: TOOLS, ttlSec: 120 });
  return minted.body.token;
}

test("调用到达才唤醒，并且真的执行出结果", async () => {
  const ctx = await boot();
  try {
    const token = await ready(ctx);
    assert.equal(ctx.runner.livePids().length, 0, "没有人调用时不该有进程");

    const first = await ctx.post("/invoke", { sessionId: "s1", deviceId: "dev-1", ability: ABILITY, tool: "echo", args: { text: "你好" } }, { "x-ability-token": token });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.ok, true);
    assert.equal(first.body.result.text, "你好");
    assert.equal(first.body.lease.coldStart, true);
    assert.equal(ctx.runner.livePids().length, 1, "调用后应有一个真 worker 进程");

    // 同会话第二次调用：复用同一个 worker（不是重新冷启）——这就是"唤醒不重建"的证据
    const second = await ctx.post("/invoke", { sessionId: "s1", deviceId: "dev-1", ability: ABILITY, tool: "describe" }, { "x-ability-token": token });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.lease.coldStart, false);
    assert.equal(second.body.result.workerPid, first.body.result.workerPid ?? second.body.result.workerPid);

    const pidFirst = (await ctx.post("/invoke", { sessionId: "s1", deviceId: "dev-1", ability: ABILITY, tool: "describe" }, { "x-ability-token": token })).body.result.workerPid;
    const pidSecond = (await ctx.post("/invoke", { sessionId: "s1", deviceId: "dev-1", ability: ABILITY, tool: "describe" }, { "x-ability-token": token })).body.result.workerPid;
    assert.equal(pidFirst, pidSecond, "同一会话应命中同一个 worker 进程");

    // 重活在云端跑：本机只拿到结果
    const counted = await ctx.post("/invoke", { sessionId: "s1", deviceId: "dev-1", ability: ABILITY, tool: "count", args: { n: 300000 } }, { "x-ability-token": token });
    assert.equal(counted.status, 200);
    assert.equal(counted.body.result.counted, 300000);
    assert.ok(counted.body.durationMs >= 0);

    // 释放后进程必须消失
    await ctx.post("/wake/release", { sessionId: "s1" });
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(ctx.runner.livePids().length, 0);
  } finally {
    ctx.runner.stopAll();
    await new Promise((r) => ctx.server.close(r));
  }
});

test("工具错、超时、未授权、未登录：四种失败可区分，且都不该白起进程", async () => {
  const ctx = await boot();
  try {
    // 未登录
    const anon = await fetch(`${ctx.base}/api/abilities/cloud-access/invoke`, { method: "POST", headers: { "content-type": "application/json", "x-anon": "1" }, body: "{}" });
    assert.equal(anon.status, 401);
    assert.equal((await anon.json()).code, "ability_login_required");
    assert.equal(ctx.runner.livePids().length, 0);

    const token = await ready(ctx);

    // 工具自己报错：500 ability_tool_error，进程还活着（不是机器没了）
    const failed = await ctx.post("/invoke", { sessionId: "s2", deviceId: "dev-1", ability: ABILITY, tool: "fail", args: { message: "boom" } }, { "x-ability-token": token });
    assert.equal(failed.status, 500);
    assert.equal(failed.body.code, "ability_tool_error");
    assert.equal(ctx.runner.livePids().length, 1);

    // 超时：504，且半死的 worker 被销毁（不留"活槽"）
    const slow = await ctx.post("/invoke", { sessionId: "s2", deviceId: "dev-1", ability: ABILITY, tool: "sleep", args: { ms: 3000 }, timeoutMs: 250 }, { "x-ability-token": token });
    assert.equal(slow.status, 504);
    assert.equal(slow.body.code, "ability_invoke_timeout");
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(ctx.runner.livePids().length, 0, "超时后不该留下半死的进程");

    // 未授权的工具：403 且一个进程都不起（门在起之前）
    const narrow = await ctx.post("/token", { deviceId: "dev-1", ability: ABILITY, tools: ["echo"], ttlSec: 60 });
    const denied = await ctx.post("/invoke", { sessionId: "s3", deviceId: "dev-1", ability: ABILITY, tool: "count", args: { n: 10 } }, { "x-ability-token": narrow.body.token });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, "ability_tool_not_granted");
    assert.equal(ctx.runner.livePids().length, 0);

    // 收回授权后立刻不能调
    ctx.store.revokeGrant({ subject: SUBJECT, abilityId: ABILITY.id });
    const revoked = await ctx.post("/invoke", { sessionId: "s4", deviceId: "dev-1", ability: ABILITY, tool: "echo", args: { text: "x" } }, { "x-ability-token": token });
    assert.equal(revoked.status, 403);
    assert.equal(revoked.body.code, "ability_grant_missing");
    assert.equal(ctx.runner.livePids().length, 0);
  } finally {
    ctx.runner.stopAll();
    await new Promise((r) => ctx.server.close(r));
  }
});

test("worker 未知工具不会被假装执行", async () => {
  const ctx = await boot();
  try {
    await ready(ctx);
    // 用能力授权的工具铸造令牌，但 worker 白名单里没有这个工具
    ctx.store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: [...TOOLS, "ghost"], expiresAt: Date.now() + 60_000 });
    const minted = await ctx.post("/token", { deviceId: "dev-1", ability: ABILITY, tools: ["ghost"], ttlSec: 60 });
    const out = await ctx.post("/invoke", { sessionId: "s5", deviceId: "dev-1", ability: ABILITY, tool: "ghost" }, { "x-ability-token": minted.body.token });
    assert.equal(out.status, 500);
    assert.equal(out.body.code, "ability_tool_not_found");
    assert.equal(out.body.result ?? null, null);
  } finally {
    ctx.runner.stopAll();
    await new Promise((r) => ctx.server.close(r));
  }
});
