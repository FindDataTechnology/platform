#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// us-rbac-external-proxy 故事场景判据（外部系统不改代码经接入代理纳入统一裁决）。
//
// 真跑边界：
//   · 真实子进程 `node scripts/rbac-proxy.mjs`（CLI 参数解析 / RBAC_IDENTITY_SECRET 环境 /
//     端口监听 / SIGTERM 退出），读磁盘上的 `rbac/services/erp.json` 清单；
//   · 真实 Facet 路由（Express + registerRbacRoutes 的 POST /api/rbac/authorize，loopback HTTP）；
//   · 真实桩上游 HTTP 服务（记录 method/url/headers/body 与调用时序）；
//   · 真签名 service 凭证（lib/rbac-identity.js signIdentity）。
//
// 场景：
//   A1 授权读经代理：先 POST /api/rbac/authorize（凭证原样送 Facet 验签），放行后转发上游；
//      上游收到 x-rbac-verdict=allow / x-rbac-principal，且收不到入口 RBAC 凭证头。
//   A2 同一只读凭证 enforce 档写 orders-create：403 RBAC_DENIED 且上游 0 次；
//      body 字段进入 args 参与条件策略求值（amount=5000 拒 / 500 放行）。
//   A3 shadow 档转发并带 x-rbac-mode=shadow 与 x-rbac-verdict=deny；Facet 不可达或
//      返回非法 → 503 RBAC_UNAVAILABLE 且不转发；清单外写 403 RBAC_ROUTE_UNMAPPED；
//      /health 直通健康响应。
//   A4 POST /api/rbac/authorize 由签名 service 凭证调用：忽略 body.principal、
//      按凭证主体裁决并落决策日志；无凭证 / 坏凭证 401（不挂起）。
//
// 用法：node scripts/test-rbac-external-proxy.mjs --story us-rbac-external-proxy --scenario A1|A2|A3|A4
//       node scripts/test-rbac-external-proxy.mjs --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { registerRbacRoutes } from "../facet/rbac-routes.js";
import { signIdentity } from "../lib/rbac-identity.js";

const STORY = "us-rbac-external-proxy";
const SCENARIOS = ["A1", "A2", "A3", "A4"];
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "external-proxy-probe-secret-0123456789";
const PROXY_SCRIPT = path.join(ROOT, "scripts", "rbac-proxy.mjs");
const MANIFEST = path.join(ROOT, "rbac", "services", "erp.json");

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const ALL = process.argv.includes("--all");
const STORY_ARG = argValue("--story");
const SCENARIO_ARG = argValue("--scenario");

if (!ALL) {
  if (STORY_ARG !== STORY || !SCENARIOS.includes(SCENARIO_ARG)) {
    console.error(`usage: node scripts/test-rbac-external-proxy.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
    process.exit(2);
  }
} else if (STORY_ARG && STORY_ARG !== STORY) {
  console.error(`unknown story: ${STORY_ARG}`);
  process.exit(2);
}

function assertEq(actual, expected, msg) {
  if (!Object.is(actual, expected)) throw new Error(`${msg}：期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`);
}
function assertDeep(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}：期望 ${b}，实得 ${a}`);
}

const BASELINE_POLICIES = [
  {
    id: "erp-proxy-read",
    principal: { kind: "service", id: "erp-proxy" },
    resource: "api:erp/orders-list",
    actions: ["read"],
    effect: "allow",
    mode: "enforce",
  },
  {
    id: "erp-proxy-create-small",
    principal: { kind: "service", id: "erp-proxy" },
    resource: "api:erp/orders-create",
    actions: ["create"],
    effect: "allow",
    mode: "enforce",
    conditions: [{ field: "args.amount", op: "lte", value: 1000 }],
  },
];

let policies = BASELINE_POLICIES.slice();
let decisions = [];
let authorizeSeen = [];
let timeline = [];
let upstreamCalls = [];

function resetTrace() {
  policies = BASELINE_POLICIES.slice();
  decisions = [];
  authorizeSeen = [];
  timeline = [];
  upstreamCalls = [];
}

function tokenFor(principal = { kind: "service", id: "erp-proxy" }, audience = "erp") {
  return signIdentity(principal, { secret: SECRET, audience, ttlSec: 600 });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address())));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function createFacetServer() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.path === "/api/rbac/authorize") {
      authorizeSeen.push({ headers: req.headers, body: req.body });
      timeline.push("authorize");
    }
    next();
  });
  registerRbacRoutes(app, {
    resolveUser: () => null,
    store: {
      async livePolicies() {
        return policies;
      },
      async recordDecision(rec) {
        decisions.push(rec);
      },
    },
  });
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  return http.createServer(app);
}

function createUpstreamServer() {
  return http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      timeline.push("upstream");
      upstreamCalls.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, upstream: true, method: req.method, url: req.url }));
    });
  });
}

function startProxyProcess({ facet, upstream, mode }) {
  return new Promise((resolve, reject) => {
    const args = [PROXY_SCRIPT, "--manifest", MANIFEST, "--facet", facet, "--upstream", `erp=${upstream}`, "--port", "0"];
    if (mode) args.push("--mode", mode);
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: { ...process.env, RBAC_IDENTITY_SECRET: SECRET, RBAC_IDENTITY_REQUIRE: "0", RBAC_IDENTITY_AUDIENCE: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`rbac-proxy CLI 启动超时（5s）：${stderr.trim().slice(0, 300)}`));
    }, 5000);
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.stdout.on("data", (d) => {
      stdout += d;
      const m = stdout.match(/RBAC_PROXY_READY http:\/\/127\.0\.0\.1:(\d+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          child,
          base: `http://127.0.0.1:${m[1]}`,
          stop: () =>
            new Promise((done) => {
              if (child.exitCode !== null || child.signalCode !== null) return done();
              const t = setTimeout(() => {
                child.kill("SIGKILL");
                done();
              }, 2000);
              child.once("exit", () => {
                clearTimeout(t);
                done();
              });
              child.kill("SIGTERM");
            }),
        });
      }
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`rbac-proxy CLI 提前退出 code=${code} signal=${signal}：${stderr.trim().slice(0, 300)}`));
    });
  });
}

const ctx = {};

async function scenarioA1() {
  resetTrace();
  const token = tokenFor();
  const proxy = await startProxyProcess({ facet: ctx.facetBase, upstream: ctx.upstreamBase, mode: "enforce" });
  try {
    const res = await fetch(`${proxy.base}/erp/supply-chain/v1/ue/orders?page=2`, {
      headers: {
        "x-rbac-identity": token,
        authorization: "Bearer rbac1.entry.token.value",
        "x-facet-agent-id": "entry-agent",
        "x-facet-team-id": "entry-team",
        "x-facet-role-id": "entry-role",
        "x-facet-agent-owner": "entry-owner",
        "x-rbac-principal": "agent:spoofed",
        "x-rbac-resource": "api:erp/spoofed",
      },
    });
    assertEq(res.status, 200, "授权读应放行 200");
    assertEq(res.headers.get("x-rbac-verdict"), "allow", "入口响应 x-rbac-verdict");
    assertEq(res.headers.get("x-rbac-mode"), "enforce", "入口响应 x-rbac-mode");
    assertEq(res.headers.get("x-rbac-principal"), "service:erp-proxy", "入口响应 x-rbac-principal");

    assertEq(authorizeSeen.length, 1, "转发前必须先调用一次 /api/rbac/authorize");
    assertEq(authorizeSeen[0].headers["x-rbac-identity"], token, "入口凭证必须原样转给 Facet 验签");
    assertDeep(authorizeSeen[0].body.principal, { kind: "service", id: "erp-proxy" }, "authorize body.principal 按凭证主体");
    assertEq(authorizeSeen[0].body.action, "read", "authorize action");
    assertEq(authorizeSeen[0].body.resource, "api:erp/orders-list", "authorize resource");
    assertEq(authorizeSeen[0].body.channel, "business-api:erp", "authorize channel");
    assertEq(authorizeSeen[0].body.args?.page, "2", "query 参数进 args");
    assertDeep(timeline, ["authorize", "upstream"], "必先裁决、后转发上游");

    assertEq(upstreamCalls.length, 1, "上游应恰好收到 1 次请求");
    assertEq(upstreamCalls[0].url, "/erp/supply-chain/v1/ue/orders?page=2", "上游收到原始路径与 query");
    assertEq(upstreamCalls[0].headers["x-rbac-verdict"], "allow", "上游收到 x-rbac-verdict=allow");
    assertEq(upstreamCalls[0].headers["x-rbac-principal"], "service:erp-proxy", "上游收到 x-rbac-principal");
    assertEq(upstreamCalls[0].headers["x-rbac-mode"], "enforce", "上游收到 x-rbac-mode=enforce");
    assertEq(upstreamCalls[0].headers["x-rbac-identity"], undefined, "入口 RBAC 凭证头不得泄露给上游");
    assertEq(upstreamCalls[0].headers.authorization, undefined, "入口 Authorization 凭证不得泄露给上游");
    assertEq(upstreamCalls[0].headers["x-facet-agent-id"], undefined, "裸入口身份头不得泄露给上游");
    assertEq(upstreamCalls[0].headers["x-facet-team-id"], undefined, "裸入口 team 头不得泄露给上游");
    assertEq(upstreamCalls[0].headers["x-facet-role-id"], undefined, "裸入口 role 头不得泄露给上游");
    assertEq(upstreamCalls[0].headers["x-facet-agent-owner"], undefined, "裸入口 owner 头不得泄露给上游");
    assertEq(upstreamCalls[0].headers["x-rbac-resource"], "api:erp/orders-list", "上游只看到本次裁决注入的资源头");

    assertEq(decisions.length, 1, "应落 1 条决策日志");
    assertEq(decisions[0].principalKind, "service", "决策日志 principalKind");
    assertEq(decisions[0].principalId, "erp-proxy", "决策日志 principalId");
    assertEq(decisions[0].resource, "api:erp/orders-list", "决策日志 resource");
    assertEq(decisions[0].verdict, "allow", "决策日志 verdict");
    assertEq(decisions[0].channel, "business-api:erp", "决策日志 channel");
    return "真 CLI 代理先裁决后转发；上游带 x-rbac-verdict=allow / x-rbac-principal 且无入口凭证头";
  } finally {
    await proxy.stop();
  }
}

async function scenarioA2() {
  resetTrace();
  const token = tokenFor();
  const proxy = await startProxyProcess({ facet: ctx.facetBase, upstream: ctx.upstreamBase, mode: "enforce" });
  try {
    const denied = await fetch(`${proxy.base}/erp/supply-chain/v1/ue/orders`, {
      method: "POST",
      headers: { "x-rbac-identity": token, "content-type": "application/json" },
      body: JSON.stringify({ amount: 5000, sku: "A1" }),
    });
    assertEq(denied.status, 403, "enforce 写 orders-create 应 403");
    const deniedBody = await denied.json();
    assertEq(deniedBody.code, "RBAC_DENIED", "403 响应 code");
    assertEq(deniedBody.resource, "api:erp/orders-create", "403 响应 resource");
    assertEq(deniedBody.action, "create", "403 响应 action");
    assertEq(upstreamCalls.length, 0, "被拒请求不得到达上游");
    assertEq(authorizeSeen.length, 1, "写请求应送 1 次裁决");
    assertEq(authorizeSeen[0].body.args?.amount, 5000, "body.amount 进入 authorize args");
    assertEq(authorizeSeen[0].body.args?.sku, "A1", "body.sku 进入 authorize args");
    assertEq(authorizeSeen[0].body.context?.args?.amount, 5000, "body 字段必须进入条件上下文 args");
    assertEq(decisions.length, 1, "拒绝也落 1 条决策日志");
    assertEq(decisions[0].principalId, "erp-proxy", "拒绝决策 principalId");
    assertEq(decisions[0].resource, "api:erp/orders-create", "拒绝决策 resource");
    assertEq(decisions[0].decision, false, "拒绝决策 decision=false");

    const allowed = await fetch(`${proxy.base}/erp/supply-chain/v1/ue/orders`, {
      method: "POST",
      headers: { "x-rbac-identity": token, "content-type": "application/json" },
      body: JSON.stringify({ amount: 500, sku: "A2" }),
    });
    assertEq(allowed.status, 200, "同一条件策略 amount=500 应放行");
    assertEq(upstreamCalls.length, 1, "放行后上游恰好收到 1 次请求");
    assertEq(upstreamCalls[0].headers["x-rbac-verdict"], "allow", "放行上游裁决头");
    assertEq(JSON.parse(upstreamCalls[0].body).amount, 500, "上游收到原始 body");
    assertEq(decisions.at(-1).policyId, "erp-proxy-create-small", "放行决策命中条件策略");
    return "enforce 写 orders-create 403 RBAC_DENIED 且上游 0 次；body 进 args，amount 5000 拒 / 500 放行";
  } finally {
    await proxy.stop();
  }
}

async function scenarioA3() {
  resetTrace();
  const token = tokenFor();
  const shadow = await startProxyProcess({ facet: ctx.facetBase, upstream: ctx.upstreamBase, mode: "shadow" });
  const down = await startProxyProcess({ facet: ctx.downFacetUrl, upstream: ctx.upstreamBase, mode: "enforce" });
  const invalid = await startProxyProcess({ facet: ctx.invalidFacetBase, upstream: ctx.upstreamBase, mode: "enforce" });
  const enforce = await startProxyProcess({ facet: ctx.facetBase, upstream: ctx.upstreamBase, mode: "enforce" });
  try {
    const shadowRes = await fetch(`${shadow.base}/erp/supply-chain/v1/ue/orders`, {
      method: "POST",
      headers: { "x-rbac-identity": token, "content-type": "application/json" },
      body: JSON.stringify({ amount: 5000, sku: "S1" }),
    });
    assertEq(shadowRes.status, 200, "shadow 档拒绝裁决也必须转发上游");
    assertEq(shadowRes.headers.get("x-rbac-verdict"), "deny", "shadow 裁决头必须为字面量 deny");
    assertEq(shadowRes.headers.get("x-rbac-mode"), "shadow", "shadow 模式头");
    assertEq(upstreamCalls.length, 1, "shadow 应转发上游 1 次");
    assertEq(upstreamCalls[0].headers["x-rbac-verdict"], "deny", "上游 shadow verdict=deny");
    assertEq(upstreamCalls[0].headers["x-rbac-mode"], "shadow", "上游 shadow mode=shadow");

    const beforeDown = upstreamCalls.length;
    const downRes = await fetch(`${down.base}/erp/supply-chain/v1/ue/orders`, { headers: { "x-rbac-identity": token } });
    assertEq(downRes.status, 503, "Facet 不可达应 503");
    assertEq((await downRes.json()).code, "RBAC_UNAVAILABLE", "Facet 不可达 code");
    assertEq(upstreamCalls.length, beforeDown, "裁决点不可达不得转发上游");

    const invalidRes = await fetch(`${invalid.base}/erp/supply-chain/v1/ue/orders`, { headers: { "x-rbac-identity": token } });
    assertEq(invalidRes.status, 503, "Facet 返回非法应 503");
    assertEq((await invalidRes.json()).code, "RBAC_UNAVAILABLE", "Facet 非法响应 code");
    assertEq(upstreamCalls.length, beforeDown, "裁决点返回非法不得转发上游");

    const facetCallsBefore = authorizeSeen.length;
    const unmapped = await fetch(`${enforce.base}/erp/supply-chain/v1/not-in-manifest`, {
      method: "POST",
      headers: { "x-rbac-identity": token, "content-type": "application/json" },
      body: JSON.stringify({ x: 1 }),
    });
    assertEq(unmapped.status, 403, "清单外写请求应 403");
    assertEq((await unmapped.json()).code, "RBAC_ROUTE_UNMAPPED", "清单外写请求 code");
    assertEq(upstreamCalls.length, beforeDown, "清单外写请求不得转发上游");
    assertEq(authorizeSeen.length, facetCallsBefore, "清单外写请求不打扰裁决点");

    const health = await fetch(`${enforce.base}/health`);
    assertEq(health.status, 200, "/health 应直通 200");
    assertEq((await health.json()).ok, true, "/health 响应 ok=true");
    assertEq(upstreamCalls.length, beforeDown, "/health 不转发上游");
    assertEq(authorizeSeen.length, facetCallsBefore, "/health 不访问裁决点");
    return "shadow 转发带 mode=shadow/verdict=deny；Facet 故障 503 不转发；清单外写 403；/health 直通 200";
  } finally {
    await Promise.all([shadow.stop(), down.stop(), invalid.stop(), enforce.stop()]);
  }
}

async function scenarioA4() {
  resetTrace();
  const serviceToken = tokenFor({ kind: "service", id: "erp-proxy" }, "facet");
  const quick = async (headers, body) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3000);
    try {
      return await fetch(`${ctx.facetBase}/api/rbac/authorize`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const spoof = await quick(
    { "x-rbac-identity": serviceToken },
    {
      action: "read",
      resource: "api:erp/orders-list",
      principal: { kind: "agent", id: "spoofed-boss" },
      channel: "business-api:erp",
    },
  );
  assertEq(spoof.status, 200, "签名 service 凭证调用 authorize 应 200");
  const spoofBody = await spoof.json();
  assertEq(spoofBody.decision, true, "伪造 principal 不应影响裁决结果");
  assertDeep(spoofBody.principal, { kind: "service", id: "erp-proxy" }, "必须按凭证主体裁决，忽略 body.principal");
  assertEq(decisions.length, 1, "应落 1 条决策日志");
  assertEq(decisions[0].principalKind, "service", "决策日志 principalKind");
  assertEq(decisions[0].principalId, "erp-proxy", "决策日志 principalId");
  assertEq(decisions[0].resource, "api:erp/orders-list", "决策日志 resource");

  const anon = await quick({}, { action: "read", resource: "api:erp/orders-list" });
  assertEq(anon.status, 401, "无凭证应 401");
  assertEq((await anon.json()).error, "Authentication required", "无凭证 401 文案");
  assertEq(decisions.length, 1, "无凭证请求不得落决策日志");

  const bad = await quick({ "x-rbac-identity": "rbac1.bad.signature" }, { action: "read", resource: "api:erp/orders-list" });
  assertEq(bad.status, 401, "坏凭证应 401");
  assertEq((await bad.json()).code, "RBAC_IDENTITY_INVALID", "坏凭证 401 code");
  assertEq(decisions.length, 1, "坏凭证请求不得落决策日志");
  return "authorize 忽略 body.principal 按凭证主体裁决落日志；无/坏凭证 401 且 3s 内返回";
}

async function main() {
  process.env.RBAC_IDENTITY_SECRET = SECRET;
  delete process.env.RBAC_IDENTITY_REQUIRE;
  delete process.env.RBAC_IDENTITY_AUDIENCE;

  const facetServer = createFacetServer();
  const upstreamServer = createUpstreamServer();
  const invalidFacetServer = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  const probe = http.createServer();

  const facetAddr = await listen(facetServer);
  const upstreamAddr = await listen(upstreamServer);
  const invalidAddr = await listen(invalidFacetServer);
  const probeAddr = await listen(probe);
  await closeServer(probe);

  ctx.facetBase = `http://127.0.0.1:${facetAddr.port}`;
  ctx.upstreamBase = `http://127.0.0.1:${upstreamAddr.port}`;
  ctx.invalidFacetBase = `http://127.0.0.1:${invalidAddr.port}`;
  ctx.downFacetUrl = `http://127.0.0.1:${probeAddr.port}`;

  const failures = [];
  const selected = ALL ? SCENARIOS : [SCENARIO_ARG];
  try {
    for (const scenario of selected) {
      try {
        const run = { A1: scenarioA1, A2: scenarioA2, A3: scenarioA3, A4: scenarioA4 }[scenario];
        const detail = await run();
        console.log(`PASS ${STORY} ${scenario} — ${detail}`);
      } catch (e) {
        failures.push({ scenario, message: e?.message ?? String(e) });
        console.error(`FAIL ${STORY} ${scenario} — ${e?.message ?? e}`);
      }
    }
  } finally {
    await Promise.all([closeServer(facetServer), closeServer(upstreamServer), closeServer(invalidFacetServer)]);
  }
  if (failures.length) {
    console.error(`RBAC_EXTERNAL_PROXY failed (${failures.length}/${selected.length}): ${failures.map((f) => f.scenario).join(",")}`);
    process.exit(1);
  }
  console.log("RBAC_EXTERNAL_PROXY pass");
}

await main();