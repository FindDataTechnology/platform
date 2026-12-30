#!/usr/bin/env node
// ── us-wx-metering-console 真跑探针（fd-wanxing 实现）──────────────────────
//
// 用法：node scripts/wanxing-metering-console-probe.mjs <fd-wanxing-root> <acc-wx-3|acc-wx-4>
//
// 直接加载兄弟仓 fd-wanxing 的真实实现（真实 Express 应用 + 真实 SQLite 账本 +
// 真实回环 HTTP 上游），不触网、不读本机凭据：
//   acc-wx-3：控制台登录门与角色范围。启动真实 facade 控制台（console.js +
//             selfservice.js + 真实 SQLite store）并接入真实 observer：
//             - 未登录/无效凭据访问控制台读面全部 401；
//             - 服务提供者身份登录：只见自己部署的调用量（/console/deployments、
//               /console/deployments/:slug/usage、/console/fleet/summary）与结算
//               汇总（fleet/summary.usd30d、/console/resource-bill pending 与
//               费率、/console/my/earnings totals）；读他人部署 403；同时能读
//               Runtime Plane 控制台 board 的 workload 用量/单价/成本，并经控制台
//               生成与回读结算（created_by=提供者身份，金额/明细对账一致）。
//             - 另一个提供者只看到自己的范围；平台运营 ops 凭据看到全量部署与
//               全量用量/结算，但 my/earnings 403（ops 无身份，角色范围不同）。
//   acc-wx-4：已部署驻留服务发生调用 → 计量行随调用产生（started_at、caller、
//             cost.unit_price_usd/cost.usd），并与 workload 的 usage/calls_total、
//             cost.usd 对齐；只读目录浏览（列表+详情，前后各一次）不产生计量行，
//             也不改变 usage/cost。
//
// 找不到实现或断言失败时非零退出。

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const rootArg = process.argv[2];
const scenario = process.argv[3];
if (!rootArg || !scenario) {
  console.error("usage: node scripts/wanxing-metering-console-probe.mjs <fd-wanxing-root> <acc-wx-3|acc-wx-4>");
  process.exit(2);
}
const root = path.resolve(rootArg);
for (const rel of [
  "services/fleet-observer/observer.js",
  "services/fleet-observer/workload-plane.js",
  "services/wanxing-facade/console.js",
  "services/wanxing-facade/selfservice.js",
  "services/wanxing-facade/store.js",
  "services/wanxing-facade/identity.js",
]) {
  assert.ok(existsSync(path.join(root, rel)), `fd-wanxing 实现缺失：${path.join(root, rel)}`);
}
if (!existsSync(path.join(root, "node_modules", "express", "package.json"))
  || !existsSync(path.join(root, "node_modules", "better-sqlite3", "package.json"))) {
  throw new Error(`fd-wanxing 依赖未安装（node_modules 缺 express/better-sqlite3）：${root}`);
}

const requireFromRoot = createRequire(path.join(root, "package.json"));
const express = requireFromRoot("express");
const { createObserver } = await import(pathToFileURL(path.join(root, "services/fleet-observer/observer.js")).href);
const { createWanxingStore } = await import(pathToFileURL(path.join(root, "services/wanxing-facade/store.js")).href);
const { registerConsoleRoutes } = await import(pathToFileURL(path.join(root, "services/wanxing-facade/console.js")).href);
const { createSelfServiceFace } = await import(pathToFileURL(path.join(root, "services/wanxing-facade/selfservice.js")).href);
const { slugFor } = await import(pathToFileURL(path.join(root, "services/wanxing-facade/identity.js")).href);

const PLATFORM_TOKEN = "wanxing-metering-console-probe-token";
const WORKLOAD_ID = "wx-metering-console";
const LISTING = {
  description: "控制台计量与结算探针服务",
  category: "agent-service",
  calling_method: "HTTP POST /api/fleet/v1/workloads/wx-metering-console/entry",
};

async function makeUpstream() {
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      if (req.url.startsWith("/health")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true }));
      }
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ from: "upstream", echo: { method: req.method, url: req.url, body: parsed }, ok: true }));
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${srv.address().port}`,
    async close() {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    },
  };
}

async function makeObserver(dataRoot) {
  const obs = createObserver({
    dataRoot,
    ingestToken: PLATFORM_TOKEN,
    leaseSweepIntervalMs: 25,
    workloadHealthIntervalMs: 3_600_000,
    managedInfraIntervalMs: 3_600_000,
    alertWebhookIntervalMs: 3_600_000,
  });
  const srv = http.createServer(obs.app);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${srv.address().port}`,
    async close() {
      obs.close();
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    },
  };
}

async function call(base, method, p, body, { token = PLATFORM_TOKEN, headers: extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders, ...(token ? { authorization: `Bearer ${token}` } : {}) };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${base}${p}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { status: res.status, headers: res.headers, json, text };
}

function declaration(id, entryUrl, extra = {}) {
  return {
    id,
    kind: "agent-service",
    display_name: `Metering console probe ${id}`,
    owner: "platform",
    tenant: "tenant-a",
    entry_url: entryUrl,
    requirements: { health_url: "/health", timeout_ms: 5000, concurrency: 4, replicas: 1 },
    ...extra,
  };
}

// ── acc-wx-4：已部署驻留服务有调用 → 计量行随调用产生（时间/调用方/单价）；
// 只读目录浏览不产生计量。───────────────────────────────────────────────────
async function runScenario4() {
  const upstream = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-metering-4-"));
  const obs = await makeObserver(path.join(tmp, "obs"));
  try {
    const created = await call(obs.base, "POST", "/api/fleet/v1/workloads",
      declaration(WORKLOAD_ID, upstream.base, { unit_price_usd: 0.0025 }));
    assert.equal(created.status, 201, `声明 workload 失败：${created.text}`);
    const submitted = await call(obs.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/submit`, LISTING);
    assert.equal(submitted.status, 200, `提交上架失败：${submitted.text}`);
    const approved = await call(obs.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/approve`, {});
    assert.equal(approved.status, 200, `审核通过失败：${approved.text}`);

    // 对照负例：只读目录浏览（列表 + 详情）不得产生任何计量行。
    const catalogList = await call(obs.base, "GET", "/api/fleet/v1/catalog/workloads");
    assert.equal(catalogList.status, 200, `目录列表读取失败：${catalogList.text}`);
    assert.ok((catalogList.json.workloads ?? []).some((w) => w.id === WORKLOAD_ID), "已上架服务应出现在目录");
    const catalogDetail = await call(obs.base, "GET", `/api/fleet/v1/catalog/workloads/${WORKLOAD_ID}`);
    assert.equal(catalogDetail.status, 200, `目录详情读取失败：${catalogDetail.text}`);
    const beforeInv = await call(obs.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}/invocations`);
    assert.equal(beforeInv.status, 200, `调用轨迹读取失败：${beforeInv.text}`);
    assert.equal(beforeInv.json.summary.total, 0, "只读目录浏览不得产生计量行");
    assert.equal(beforeInv.json.invocations.length, 0);
    const beforeView = await call(obs.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}`);
    assert.equal(beforeView.status, 200);
    assert.equal(beforeView.json.usage.calls_total, 0);
    assert.equal(beforeView.json.cost.unit_price_usd, 0.0025);
    assert.equal(beforeView.json.cost.usd, null, "无调用时成本为 null，不编造 0 元");

    // 签发调用方凭据（计量行记录调用方 label/key_id）。
    const issued = await call(obs.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/keys`,
      { label: "metering-caller", tenant: "tenant-a" });
    assert.equal(issued.status, 201, `签发调用方凭据失败：${issued.text}`);
    const key = issued.json;
    assert.ok(key?.key && key?.key_id, "调用方凭据缺少 secret 或 key_id");

    // 一次真实入口调用。
    const callAt = Date.now();
    const invoked = await call(obs.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry/run?step=1`,
      { hello: "meter" }, { token: key.key });
    assert.equal(invoked.status, 200, `入口调用失败：${invoked.text}`);

    const inv = await call(obs.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}/invocations`);
    assert.equal(inv.status, 200, `调用轨迹读取失败：${inv.text}`);
    assert.equal(inv.json.summary.total, 1, "调用发生后应产生 1 条计量行");
    assert.equal(inv.json.summary.ok, 1);
    assert.equal(inv.json.summary.rejected, 0);
    assert.equal(inv.json.invocations.length, 1);
    const row = inv.json.invocations[0];
    assert.ok(Number.isFinite(row.started_at) && row.started_at >= callAt - 1000, "计量行应记录调用发生时间");
    assert.ok(Number.isFinite(row.ended_at) && row.ended_at >= row.started_at);
    assert.equal(row.caller, "metering-caller", "计量行应记录调用方");
    assert.equal(row.caller_kind, "workload-key");
    assert.equal(row.key_id, key.key_id);
    assert.equal(row.outcome, "ok");
    assert.ok(row.lease_id, "计量行应带租约关联");
    assert.equal(row.cost.currency, "USD");
    assert.equal(row.cost.unit_price_usd, 0.0025, "计量行应带计量单价");
    assert.equal(row.cost.usd, 0.0025, "计量行应带本次成本");

    const view = await call(obs.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}`);
    assert.equal(view.status, 200);
    assert.equal(view.json.usage.calls_total, 1);
    assert.equal(view.json.usage.calls_ok, 1);
    assert.equal(view.json.cost.unit_price_usd, 0.0025);
    assert.equal(view.json.cost.usd, 0.0025);

    // 调用后再浏览目录（列表 + 详情）：不得新增计量行，也不得改变 usage/cost。
    assert.equal((await call(obs.base, "GET", "/api/fleet/v1/catalog/workloads")).status, 200);
    assert.equal((await call(obs.base, "GET", `/api/fleet/v1/catalog/workloads/${WORKLOAD_ID}`)).status, 200);
    const afterInv = await call(obs.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}/invocations`);
    assert.equal(afterInv.json.summary.total, 1, "再次浏览目录不得新增计量行");
    const afterView = await call(obs.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}`);
    assert.equal(afterView.json.usage.calls_total, 1);
    assert.equal(afterView.json.cost.usd, 0.0025);

    return "驻留服务入口调用后计量行含 started_at/caller=metering-caller(caller_kind=workload-key,key_id)/cost.unit_price_usd=0.0025/cost.usd=0.0025，与 usage.calls_total=1/cost.usd=0.0025 对齐；调用前后各浏览一次目录（列表+详情）均未新增计量行（total 恒为 0→1，usage 不变）";
  } finally {
    await obs.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ── acc-wx-3：控制台需登录；提供者登录看到本服务调用量与结算汇总，不同角色
// 范围不同（未登录不可见）。──────────────────────────────────────────────────
async function runScenario3() {
  delete process.env.WANXING_PRICE_MEM_GB_HOUR;
  delete process.env.WANXING_PRICE_STORAGE_GB_MONTH;
  delete process.env.WANXING_PRICE_RESIDENT_CPU_HOUR;
  delete process.env.WANXING_BILL_COLLECT;

  const upstream = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-metering-3-"));
  const obs = await makeObserver(path.join(tmp, "obs"));
  const store = createWanxingStore({ file: path.join(tmp, "facade", "wanxing.db") });
  let facadeSrv = null;
  try {
    // Runtime Plane workload + 一次真实调用（供提供者控制台读用量/单价/结算）。
    const created = await call(obs.base, "POST", "/api/fleet/v1/workloads",
      declaration(WORKLOAD_ID, upstream.base, { unit_price_usd: 0.0025 }));
    assert.equal(created.status, 201, `声明 workload 失败：${created.text}`);
    assert.equal((await call(obs.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/submit`, LISTING)).status, 200);
    assert.equal((await call(obs.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/approve`, {})).status, 200);
    const entryCall = await call(obs.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry/run`,
      { hello: "console" }, { headers: { "x-wanxing-holder": "metering-caller", "x-wanxing-tenant": "tenant-a" } });
    assert.equal(entryCall.status, 200, `入口调用失败：${entryCall.text}`);

    const PROVIDER_A = "provider-a@wanxing.test";
    const PROVIDER_B = "provider-b@wanxing.test";
    const TOKEN_A = "provider-a-id-token";
    const TOKEN_B = "provider-b-id-token";
    const OPS_TOKEN = "ops-console-token";
    const pathA = "/packs/PackA/deploy-agent";
    const pathB = "/packs/PackB/deploy-agent";
    const slugA = slugFor(pathA);
    const slugB = slugFor(pathB);
    const deployments = [
      { agentPath: pathA, packId: "PackA", agentId: "deploy-agent", version: 1, deployedBy: PROVIDER_A },
      { agentPath: pathB, packId: "PackB", agentId: "deploy-agent", version: 1, deployedBy: PROVIDER_B },
    ];
    const resolveDeployment = async (slug) => deployments.find((d) => slugFor(d.agentPath) === slug) ?? null;

    // 用真实 facade SQLite 账本落调用记录（时间、调用方、冻结单价）与分成记录。
    const now = Date.now();
    store.usageInsert({
      id: "wu_a_1", callerId: 101, callerEmail: "caller-a1@ext.test", agentSlug: slugA,
      startedAt: now - 20 * 60_000, endedAt: now - 19 * 60_000, durationMs: 60_000,
      outcome: "ok", minutesBilled: 2, rateUsd: 0.5, settlementStatus: "pending",
    });
    store.usageInsert({
      id: "wu_a_2", callerId: 102, callerEmail: "caller-a2@ext.test", agentSlug: slugA,
      startedAt: now - 10 * 60_000, endedAt: now - 9 * 60_000, durationMs: 60_000,
      outcome: "ok", minutesBilled: 1, rateUsd: 0.5, settlementStatus: "pending",
    });
    store.usageInsert({
      id: "wu_b_1", callerId: 201, callerEmail: "caller-b1@ext.test", agentSlug: slugB,
      startedAt: now - 15 * 60_000, endedAt: now - 14 * 60_000, durationMs: 60_000,
      outcome: "ok", minutesBilled: 4, rateUsd: 0.25, settlementStatus: "pending",
    });
    store.earningsInsertOrIgnore({
      usageId: "wu_a_1", deployerUserId: 11, deployerEmail: PROVIDER_A, agentSlug: slugA,
      revenueUsd: 0.7, amountUsd: 0.75, commission: 0.05, serviceRevenueUsd: 0.25, tokenCostUsd: 0,
    });
    store.earningsMarkSettled("wu_a_1");
    store.earningsInsertOrIgnore({
      usageId: "wu_a_2", deployerUserId: 11, deployerEmail: PROVIDER_A, agentSlug: slugA,
      revenueUsd: 0.2, amountUsd: 0.25, commission: 0.05, serviceRevenueUsd: 0.1, tokenCostUsd: 0,
    });
    store.earningsInsertOrIgnore({
      usageId: "wu_b_1", deployerUserId: 22, deployerEmail: PROVIDER_B, agentSlug: slugB,
      revenueUsd: 0.2, amountUsd: 0.25, commission: 0.05, serviceRevenueUsd: 0.05, tokenCostUsd: 0,
    });

    const logtoAuth = {
      configured: true,
      verifyIdToken: async (t) => (t === TOKEN_A ? { email: PROVIDER_A, sub: "sub-a" }
        : t === TOKEN_B ? { email: PROVIDER_B, sub: "sub-b" } : null),
    };
    const requireToken = (req) => String(req.headers.authorization || "") === `Bearer ${OPS_TOKEN}`;
    const sub2api = {
      degraded: () => false,
      findUserByEmail: async (email) => (email === PROVIDER_A ? { userId: 11 }
        : email === PROVIDER_B ? { userId: 22 } : null),
    };
    const rates = { tokenRateUsd: 0, cpuRateUsd: 0 };
    const observerFetch = async (p, init = {}) => {
      // Observer 的 /resources 聚合来自运行采样历史；本探针只起一个干净数据根，
      // 为资源账单的作用域断言提供两份固定采样读数，其余路径全部真打真实 observer。
      if (p.startsWith("/api/fleet/v1/resources")) {
        return new Response(JSON.stringify({
          from: 0, to: 0,
          agents: [
            { agent: pathA, mem_gb_hours: 10, cpu_hours: 2, storage_gb_days: 30, hours_with_data: 24, days_with_data: 30 },
            { agent: pathB, mem_gb_hours: 20, cpu_hours: 0, storage_gb_days: 60, hours_with_data: 24, days_with_data: 30 },
          ],
        }), { headers: { "Content-Type": "application/json" } });
      }
      return fetch(`${obs.base}${p}`, {
        method: init.method || "GET",
        headers: { authorization: `Bearer ${PLATFORM_TOKEN}`, ...(init.headers || {}) },
        body: init.body,
      });
    };
    const registryFetch = async () => new Response(
      JSON.stringify({ name: "Service", visibility: "public", metadata: {}, is_enabled: true }),
      { headers: { "Content-Type": "application/json" } },
    );
    const snapshotEntries = async () => new Map(deployments.map((d, i) => [
      d.agentPath,
      { name: `Service ${i === 0 ? "A" : "B"}`, visibility: "public", metadata: {}, is_enabled: true },
    ]));

    const app = express();
    registerConsoleRoutes(app, {
      requireToken,
      logtoAuth,
      bookkeeping: { rows: async () => deployments, resolve: resolveDeployment },
      snapshotEntries,
      enumerationEntry: (row) => row,
      store,
      rates,
      sub2api,
      registryFetch,
      observerFetch,
      env: {},
      log: () => {},
    });
    const face = createSelfServiceFace({
      store,
      sub2api,
      logtoAuth,
      requireToken,
      env: {},
      fetchImpl: fetch,
      listDeployments: async () => deployments.map((d) => ({ ...d, slug: slugFor(d.agentPath) })),
      resolveDeployment,
      agentState: async () => ({ exists: true, visibility: "public", paused: false }),
      usdRates: rates,
      log: () => {},
    });
    face.register(app);
    facadeSrv = http.createServer(app);
    await new Promise((resolve) => facadeSrv.listen(0, "127.0.0.1", resolve));
    const fbase = `http://127.0.0.1:${facadeSrv.address().port}`;

    const request = async (method, p, { token, body } = {}) => {
      const headers = {};
      if (token) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers["content-type"] = "application/json";
      const r = await fetch(`${fbase}${p}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await r.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
      return { status: r.status, json, text };
    };

    // 1) 未登录 / 无效凭据：所有控制台读面 401（负例：未登录不可见）。
    const gatedReads = [
      "/api/wanxing/v1/console/deployments",
      "/api/wanxing/v1/console/fleet/summary",
      `/api/wanxing/v1/console/deployments/${slugA}/usage`,
      "/api/wanxing/v1/console/resource-bill",
      "/api/wanxing/v1/console/my/earnings",
      "/api/fleet/v1/workloads",
      `/api/fleet/v1/workloads/${WORKLOAD_ID}/invocations`,
      `/api/fleet/v1/workloads/${WORKLOAD_ID}/settlements`,
    ];
    for (const p of gatedReads) {
      const unauth = await request("GET", p);
      assert.equal(unauth.status, 401, `未登录必须 401：${p}（实际 ${unauth.status}）`);
      const bogus = await request("GET", p, { token: "bogus-token" });
      assert.equal(bogus.status, 401, `无效登录凭据必须 401：${p}（实际 ${bogus.status}）`);
    }

    // 2) 服务提供者 A 登录：只看到自己服务的调用量与结算汇总。
    const depA = await request("GET", "/api/wanxing/v1/console/deployments", { token: TOKEN_A });
    assert.equal(depA.status, 200, `提供者读取部署列表失败：${depA.text}`);
    assert.deepEqual(depA.json.deployments.map((d) => d.slug), [slugA], "提供者只应看到自己部署的服务");

    const usageA = await request("GET", `/api/wanxing/v1/console/deployments/${slugA}/usage?days=30`, { token: TOKEN_A });
    assert.equal(usageA.status, 200, `提供者读取调用记录失败：${usageA.text}`);
    assert.equal(usageA.json.byCaller.reduce((n, r) => n + r.turns, 0), 2, "本服务调用量（回回合）应为 2");
    assert.equal(usageA.json.byCaller.reduce((n, r) => n + r.minutes, 0), 3, "本服务用量（分钟）应为 3");
    assert.deepEqual(usageA.json.byCaller.map((r) => r.email).sort(), ["caller-a1@ext.test", "caller-a2@ext.test"]);
    assert.equal(usageA.json.activity.length, 2);
    for (const a of usageA.json.activity) {
      assert.ok(Number.isFinite(a.at), "调用记录应带发生时间");
      assert.ok(["caller-a1@ext.test", "caller-a2@ext.test"].includes(a.email), "调用记录应带调用方");
      assert.ok(a.minutes > 0, "调用记录应带用量");
    }

    const crossUsage = await request("GET", `/api/wanxing/v1/console/deployments/${slugB}/usage`, { token: TOKEN_A });
    assert.equal(crossUsage.status, 403, "提供者不得读取他人服务的调用记录");

    const summaryA = await request("GET", "/api/wanxing/v1/console/fleet/summary", { token: TOKEN_A });
    assert.equal(summaryA.status, 200, `提供者读取用量/结算汇总失败：${summaryA.text}`);
    assert.deepEqual(Object.keys(summaryA.json.agents), [slugA], "汇总只含自己的服务");
    assert.equal(summaryA.json.agents[slugA].turns7d, 2);
    assert.equal(summaryA.json.agents[slugA].minutes30d, 3);
    assert.equal(summaryA.json.agents[slugA].usd30d, 1.5, "近 30 天结算汇总 = 3 min × $0.5");

    const billA = await request("GET", "/api/wanxing/v1/console/resource-bill", { token: TOKEN_A });
    assert.equal(billA.status, 200, `提供者读取资源账单失败：${billA.text}`);
    assert.deepEqual(billA.json.agents.map((a) => a.agent), [pathA], "资源账单只含自己的部署");
    assert.deepEqual(billA.json.pending, { count: 2, usd: 1.5, unpriced: 0, status: "pending" });
    assert.equal(billA.json.memRate, 0.003, "计量单价（内存）应可见");
    assert.equal(billA.json.cpuRate, 0.01, "计量单价（常驻 CPU）应可见");
    assert.equal(billA.json.storageRate, 0.05, "计量单价（存储）应可见");

    const earnA = await request("GET", "/api/wanxing/v1/console/my/earnings", { token: TOKEN_A });
    assert.equal(earnA.status, 200, `提供者读取分成结算失败：${earnA.text}`);
    assert.equal(earnA.json.rows.length, 2);
    assert.ok(earnA.json.rows.every((r) => r.agentSlug === slugA), "分成记录只含自己的服务");
    assert.deepEqual(earnA.json.totals, { settledUsd: 0.75, pendingUsd: 0.25, turns: 2 });

    // Runtime Plane 控制台：提供者登录后看到本服务调用量、计量单价与结算汇总。
    const boardA = await request("GET", "/api/fleet/v1/workloads", { token: TOKEN_A });
    assert.equal(boardA.status, 200, `提供者读取运行面控制台失败：${boardA.text}`);
    const workloadA = (boardA.json.workloads ?? []).find((w) => w.id === WORKLOAD_ID);
    assert.ok(workloadA, "运行面控制台应返回已声明 workload");
    assert.equal(workloadA.usage.calls_total, 1, "调用量 calls_total=1");
    assert.equal(workloadA.cost.unit_price_usd, 0.0025, "计量单价 unit_price_usd 可见");
    assert.equal(workloadA.cost.usd, 0.0025, "成本汇总可对账");

    const invA = await request("GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}/invocations`, { token: TOKEN_A });
    assert.equal(invA.status, 200, `提供者读取调用轨迹失败：${invA.text}`);
    assert.equal(invA.json.summary.total, 1);
    assert.equal(invA.json.invocations[0].caller, "metering-caller");
    assert.ok(Number.isFinite(invA.json.invocations[0].started_at));
    assert.equal(invA.json.invocations[0].cost.unit_price_usd, 0.0025);

    const createdStl = await request("POST", `/api/wanxing/v1/console/workloads/${WORKLOAD_ID}/settlements`,
      { token: TOKEN_A, body: { note: "provider console settlement" } });
    assert.equal(createdStl.status, 201, `提供者经控制台生成结算失败：${createdStl.text}`);
    assert.equal(createdStl.json.settlement.created_by, PROVIDER_A, "控制台结算应记录提供者身份");
    assert.equal(createdStl.json.settlement.calls_count, 1);
    assert.equal(createdStl.json.settlement.amount_usd, 0.0025);
    assert.equal(createdStl.json.reconciliation.matches_amount, true, "结算明细合计应等于结算金额");

    const stlA = await request("GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}/settlements`, { token: TOKEN_A });
    assert.equal(stlA.status, 200, `提供者读取结算列表失败：${stlA.text}`);
    assert.equal(stlA.json.settlements.length, 1);
    assert.equal(stlA.json.settlements[0].calls_count, 1);
    assert.equal(stlA.json.settlements[0].amount_usd, 0.0025);
    assert.equal(stlA.json.settlements[0].payable_usd, 0.0025);

    // 3) 另一服务提供者 B 登录：只看到自己的范围（A 的部署/用量不可见）。
    const depB = await request("GET", "/api/wanxing/v1/console/deployments", { token: TOKEN_B });
    assert.equal(depB.status, 200);
    assert.deepEqual(depB.json.deployments.map((d) => d.slug), [slugB]);
    const summaryB = await request("GET", "/api/wanxing/v1/console/fleet/summary", { token: TOKEN_B });
    assert.equal(summaryB.status, 200);
    assert.deepEqual(Object.keys(summaryB.json.agents), [slugB]);
    assert.equal(summaryB.json.agents[slugB].turns7d, 1);
    assert.equal(summaryB.json.agents[slugB].minutes30d, 4);
    assert.equal(summaryB.json.agents[slugB].usd30d, 1);
    const billB = await request("GET", "/api/wanxing/v1/console/resource-bill", { token: TOKEN_B });
    assert.equal(billB.status, 200);
    assert.deepEqual(billB.json.agents.map((a) => a.agent), [pathB]);
    assert.deepEqual(billB.json.pending, { count: 1, usd: 1, unpriced: 0, status: "pending" });
    const earnB = await request("GET", "/api/wanxing/v1/console/my/earnings", { token: TOKEN_B });
    assert.equal(earnB.status, 200);
    assert.equal(earnB.json.rows.length, 1);
    assert.equal(earnB.json.rows[0].agentSlug, slugB);
    assert.deepEqual(earnB.json.totals, { settledUsd: 0, pendingUsd: 0.25, turns: 1 });
    const crossUsage2 = await request("GET", `/api/wanxing/v1/console/deployments/${slugA}/usage`, { token: TOKEN_B });
    assert.equal(crossUsage2.status, 403, "提供者 B 不得读取 A 的调用记录");

    // 4) 平台运营（ops）登录：看到全量部署/用量/结算；ops 无身份不能读某提供者个人收益。
    const depOps = await request("GET", "/api/wanxing/v1/console/deployments", { token: OPS_TOKEN });
    assert.equal(depOps.status, 200, `运营读取部署列表失败：${depOps.text}`);
    assert.deepEqual(depOps.json.deployments.map((d) => d.slug).sort(), [slugA, slugB].sort(), "运营看到全量部署");
    const summaryOps = await request("GET", "/api/wanxing/v1/console/fleet/summary", { token: OPS_TOKEN });
    assert.equal(summaryOps.status, 200);
    assert.deepEqual(Object.keys(summaryOps.json.agents).sort(), [slugA, slugB].sort());
    assert.equal(summaryOps.json.agents[slugA].usd30d, 1.5);
    assert.equal(summaryOps.json.agents[slugB].usd30d, 1);
    const billOps = await request("GET", "/api/wanxing/v1/console/resource-bill", { token: OPS_TOKEN });
    assert.equal(billOps.status, 200);
    assert.deepEqual(billOps.json.agents.map((a) => a.agent).sort(), [pathA, pathB].sort());
    assert.deepEqual(billOps.json.pending, { count: 3, usd: 2.5, unpriced: 0, status: "pending" });
    const earnOps = await request("GET", "/api/wanxing/v1/console/my/earnings", { token: OPS_TOKEN });
    assert.equal(earnOps.status, 403, "ops 凭据不携带身份，my/earnings 仅验证过的提供者可读（角色范围不同）");
    const boardOps = await request("GET", "/api/fleet/v1/workloads", { token: OPS_TOKEN });
    assert.equal(boardOps.status, 200);
    assert.ok((boardOps.json.workloads ?? []).some((w) => w.id === WORKLOAD_ID && w.usage.calls_total === 1));

    return "未登录/无效凭据访问 8 个控制台读面全部 401；提供者 A 见自己部署调用记录(2 回合/3 分钟)与结算汇总(usd30d=1.5、pending=$1.5+费率、earnings 0.75/0.25)、读他人 403；提供者 B 只见自己(1 回合/4 分钟/usd30d=1)；ops 见全量(3 回合/7 分钟/待结算 $2.5、两部署)但 my/earnings 403；提供者控制台 board 见 calls_total=1/unit_price_usd=0.0025/cost.usd=0.0025，控制台生成结算 created_by=提供者 且 reconciliation.matches_amount=true";
  } finally {
    try { store.close(); } catch { /* already closed */ }
    if (facadeSrv) {
      facadeSrv.closeAllConnections?.();
      await new Promise((resolve) => facadeSrv.close(resolve));
    }
    await obs.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const RUNNERS = {
  "acc-wx-3": runScenario3,
  "acc-wx-4": runScenario4,
};
const run = RUNNERS[scenario];
if (!run) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
const detail = await run();
console.log(`ok ${scenario} (fd-wanxing=${root}): ${detail}`);