// 真子进程跑 CLI（不是调用函数）：`facet-cloud` 对着真 HTTP 服务走完登录→配对→授权→令牌→唤醒→释放。
// Run: node --test test/ability-cloud-cli.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

import { createFacetPairing, registerPairingRoutes, withAppBearer } from "../facet/pairing.js";
import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { createAbilityWakeExecutor } from "../lib/ability-wake-executor.js";
import { createWorkerWakeRunner } from "../lib/ability-worker-runner.js";

const WORKER = path.resolve(import.meta.dirname, "../scripts/ability-worker-reference.mjs");

const CLI = path.resolve(import.meta.dirname, "../facet/cli/ability-cloud.mjs");

async function startServer() {
  const store = createMemoryCloudAccessStore();
  const runner = createWorkerWakeRunner({ script: WORKER, spawn });
  const wake = createAbilityWakeExecutor({ runner, policy: { idleReleaseSeconds: 30, warmHoldSeconds: 0 } });
  const app = express();
  app.use(express.json());
  registerAbilityCloudAccessRoutes(app, {
    store,
    resolveUser: () => ({ email: "cli@example.com" }),
    secret: "cli-secret",
    wake,
    hostProfileId: "cheap-ts",
    listHosted: () => [
      {
        abilityId: "phone-farm",
        version: "1.2.0",
        digest: "sha256:phone1",
        manifest: {
          name: "手机农场",
          hostProfile: { residency: "service" },
          service: {
            schema: "ability-service/1",
            resourceProfile: "device",
            endpoint: { name: "device-farm", transport: "http", authRef: "svc.device-farm" },
            auth: "device-identity",
            tools: [{ name: "tap" }, { name: "screenshot" }],
            residency: { mode: "on-demand", warm: "warm", idleReleaseSec: 120 },
            dataBoundary: { residency: "tenant", exportMode: "results-only" },
            metering: ["call", "duration"],
            degrade: { mode: "degraded", degradedTools: ["screenshot"] },
          },
        },
      },
      { abilityId: "no-profile", version: "1.0.0", manifest: {} },
    ],
  });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { store, runner, server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

function runCli(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (b) => {
      out += b;
    });
    child.stderr.on("data", (b) => {
      err += b;
    });
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

test("facet-cloud 真进程走完本地调云端的一条链", async () => {
  const { server, baseUrl, store, runner } = await startServer();
  const dir = mkdtempSync(path.join(tmpdir(), "facet-cloud-cli-"));
  const env = {
    FACET_CLOUD_STATE: path.join(dir, "state.json"),
    FACET_CLOUD_URL: baseUrl,
    FACET_CLOUD_TOKEN: "platform-token",
  };
  try {
    const login = await runCli(["login", "--json"], env);
    assert.equal(login.code, 0, login.err);
    const logged = JSON.parse(login.out);
    assert.equal(logged.loggedIn, true);

    const noAuth = await runCli(["status"], { ...env, FACET_CLOUD_TOKEN: "", FACET_CLOUD_STATE: path.join(dir, "s2.json") });
    assert.equal(noAuth.code, 1);
    assert.match(noAuth.err, /ability_login_required/);

    // 设备标识过配对门的 ^[A-Za-z0-9._-]{1,64}$：`cli:mac` 会被归一成 `cli-mac`
    const pair = await runCli(["pair", "--name", "cli-mac", "--device", "cli:mac", "--json"], env);
    assert.equal(pair.code, 0, pair.err);
    assert.equal(JSON.parse(pair.out).deviceId, "cli-mac");

    const grant = await runCli(["grant", "--ability", "phone-farm@1.2.0", "--tools", "tap,screenshot,count", "--quota-calls", "20", "--expires", "7d", "--json"], env);
    assert.equal(grant.code, 0, grant.err);
    assert.deepEqual(JSON.parse(grant.out).grant.tools, ["count", "screenshot", "tap"]);

    const token = await runCli(["token", "--ability", "phone-farm@1.2.0", "--tools", "tap", "--ttl", "120", "--json"], env);
    assert.equal(token.code, 0, token.err);
    const minted = JSON.parse(token.out);
    assert.ok(minted.token.includes("."));
    assert.ok(minted.expiresAt - Date.now() > 100_000, "120 秒的令牌必须真活 120 秒");

    const decide = await runCli(["decide", "--ability", "phone-farm", "--tool", "swipe", "--json"], env);
    assert.equal(decide.code, 1, "swipe 从未被授权，应当被拒");
    assert.match(decide.err, /ability_tool_not_granted/);

    const wake = await runCli(["wake", "--session", "cli-sess", "--ability", "phone-farm", "--tool", "tap", "--json"], env);
    assert.equal(wake.code, 0, wake.err);
    assert.equal(JSON.parse(wake.out).lease.coldStart, true);
    assert.ok(runner.livePids().length >= 1);

    // 真调用：CLI 自己即唤醒，结果真的是 worker 算出来的
    const invoked = await runCli(["invoke", "--session", "cli-sess", "--ability", "phone-farm", "--tool", "count", "--args", '{"n":1000}', "--json"], env);
    assert.equal(invoked.code, 0, invoked.err);
    assert.equal(JSON.parse(invoked.out).result.counted, 1000);

    const release = await runCli(["release", "--session", "cli-sess", "--json"], env);
    assert.equal(release.code, 0, release.err);
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(runner.livePids().length, 0, "释放后不该留下进程");

    // 目录：本机先"看见"云端能承担什么，重件带服务面，未声明驻留档的进 skipped
    const catalog = await runCli(["catalog", "--json"], env);
    assert.equal(catalog.code, 0, catalog.err);
    const cat = JSON.parse(catalog.out).catalog;
    assert.equal(cat.count, 1);
    assert.equal(cat.heavyCount, 1);
    assert.equal(cat.hostProfileId, "cheap-ts");
    assert.equal(cat.abilities[0].serviceFace, "device");
    assert.deepEqual(cat.abilities[0].tools, ["screenshot", "tap"]);
    assert.deepEqual(cat.skipped.map((x) => x.code), ["ability_residency_undeclared"]);

    // 挂载期驻留规划：本地装得下的走本地，重件走云端，没授权的如实标不通
    const planOut = await runCli(["plan", "--bindings", "phone-farm,legal-research,mystery-kit", "--local", "legal-research", "--json"], env);
    assert.equal(planOut.code, 0, planOut.err);
    const plan = JSON.parse(planOut.out);
    assert.equal(plan.counts.local, 1);
    assert.equal(plan.counts.cloud, 1);
    assert.equal(plan.counts.blocked, 1);
    const byId = Object.fromEntries(plan.plan.map((x) => [x.ability.id, x]));
    assert.equal(byId["legal-research"].mode, "local");
    assert.equal(byId["phone-farm"].mode, "cloud");
    assert.equal(byId["phone-farm"].cloud.serviceFace, "device");
    assert.equal(byId["mystery-kit"].code, "ability_not_available");

    const status = await runCli(["status", "--json"], env);
    assert.equal(status.code, 0, status.err);
    const st = JSON.parse(status.out);
    assert.equal(st.devices.length, 1);
    assert.equal(st.grants.length, 1);

    const revoke = await runCli(["revoke", "--ability", "phone-farm", "--json"], env);
    assert.equal(revoke.code, 0, revoke.err);
    assert.equal(store.listGrants({ subject: "cli@example.com" }).length, 0);

    const usage = await runCli(["nope"], env);
    assert.equal(usage.code, 2, "未知子命令属于用法错误");
  } finally {
    runner.stopAll();
    await new Promise((r) => server.close(r));
  }
});

test("facet-cloud login --code：客户第一次进来就是绑定码换平台身份，之后一条链都能用", async () => {
  const dataRoot = mkdtempSync(path.join(tmpdir(), "facet-pairing-cli-"));
  const pairing = createFacetPairing({ dataRoot, tokenSecret: "pairing-secret-for-cli-test" });
  const store = createMemoryCloudAccessStore();
  const runner = createWorkerWakeRunner({ script: WORKER, spawn });
  const wake = createAbilityWakeExecutor({ runner, policy: { idleReleaseSeconds: 30, warmHoldSeconds: 0 } });
  const app = express();
  app.use(express.json());
  const resolveUser = withAppBearer(() => null, pairing.appAuth);
  registerPairingRoutes(app, {
    appAuth: pairing.appAuth,
    mpBindings: pairing.bindings,
    resolveUser,
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "Authentication required" }),
  });
  registerAbilityCloudAccessRoutes(app, { store, resolveUser, secret: "cli-secret-2", wake });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const dir = mkdtempSync(path.join(tmpdir(), "facet-cloud-cli-code-"));
  const env = { FACET_CLOUD_STATE: path.join(dir, "state.json"), FACET_CLOUD_URL: "", FACET_CLOUD_TOKEN: "" };
  try {
    const { code } = pairing.bindings.issueBindCode("first@example.com", ["creators"]);

    // 没有码、没有身份时不许假装登录成功
    const noCode = await runCli(["login", "--url", baseUrl], env);
    assert.equal(noCode.code, 1);
    assert.match(noCode.err, /ability_login_required/);

    const login = await runCli(["login", "--url", baseUrl, "--code", code, "--json"], env);
    assert.equal(login.code, 0, login.err);
    const logged = JSON.parse(login.out);
    assert.equal(logged.loggedIn, true);
    assert.equal(logged.email, "first@example.com");
    assert.match(logged.via, /绑定码/);

    const status = await runCli(["status", "--json"], env);
    assert.equal(status.code, 0, status.err);
    assert.equal(JSON.parse(status.out).baseUrl, baseUrl);

    const pair = await runCli(["pair", "--name", "first-mac", "--json"], env);
    assert.equal(pair.code, 0, pair.err);

    const bad = await runCli(["login", "--url", baseUrl, "--code", "000000"], { ...env, FACET_CLOUD_STATE: path.join(dir, "s2.json") });
    assert.equal(bad.code, 1);
    assert.match(bad.err, /ability_bind_code_invalid/);
  } finally {
    runner.stopAll();
    await new Promise((r) => server.close(r));
  }
});
