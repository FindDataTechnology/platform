#!/usr/bin/env node
// ── us-wx-playground-before-buy 真跑探针（fd-wanxing Runtime Plane 实现）────
//
// 用法：node scripts/wanxing-playground-before-buy-probe.mjs <fd-wanxing-root> <acc-wx-play-1|acc-wx-play-2>
//
// 直接加载兄弟仓 fd-wanxing 的 fleet-observer 实现（真实 Express 应用 +
// 真实 SQLite 账本 + 真实回环 HTTP 上游），并通过同仓 wanxing-facade 的公开
// 目录路由（/api/wanxing/v1/catalog/*，匿名可访问，facade 只换服务凭据），
// 真跑「目录里直接试调一次再决定买不买」：
//   acc-wx-play-1：声明并审核上架一个带定价的在架服务（目录可见、试调已开启）→
//                 从公开目录发起一次试调 → 返回上游真实响应体；billing 明示
//                 charged=false/amount_usd=0/quota_deducted=false/unit_price_usd
//                 与「试调不扣额度」说明；不写用量/租约/结算。
//   acc-wx-play-2：服务未开通（未过审 / 提供方关闭试调）或凭据缺失 → 试调明确
//                 报缺什么（missing: listing / playground / credentials:<name>），
//                 不调用上游、不返回伪造的成功响应。
//
// 找不到实现或断言失败时非零退出；不读取本机凭据、不触网（仅 127.0.0.1）。

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const rootArg = process.argv[2];
const scenario = process.argv[3];
if (!rootArg || !scenario) {
  console.error("usage: node scripts/wanxing-playground-before-buy-probe.mjs <fd-wanxing-root> <acc-wx-play-1|acc-wx-play-2>");
  process.exit(2);
}
const root = path.resolve(rootArg);
for (const rel of [
  "services/fleet-observer/observer.js",
  "services/fleet-observer/workload-plane.js",
  "services/wanxing-facade/console.js",
]) {
  assert.ok(existsSync(path.join(root, rel)), `fd-wanxing 实现缺失：${path.join(root, rel)}`);
}
if (!existsSync(path.join(root, "node_modules", "express", "package.json"))
  || !existsSync(path.join(root, "node_modules", "better-sqlite3", "package.json"))) {
  throw new Error(`fd-wanxing 依赖未安装（node_modules 缺 express/better-sqlite3）：${root}`);
}

const { createObserver } = await import(pathToFileURL(path.join(root, "services/fleet-observer/observer.js")).href);
const { RUNTIME_CONTRACT } = await import(pathToFileURL(path.join(root, "services/fleet-observer/workload-plane.js")).href);
const { registerConsoleRoutes } = await import(pathToFileURL(path.join(root, "services/wanxing-facade/console.js")).href);
const express = createRequire(path.join(root, "package.json"))("express");

const PLATFORM_TOKEN = "wanxing-playground-probe-token";
const PENDING_ID = "wx-play-pending";
const ENABLED_ID = "wx-play-trial";
const OFF_ID = "wx-play-off";
const CRED_ID = "wx-play-cred";
const UNIT_PRICE_USD = 0.003;
const CRED_NAME = "WX_PLAYGROUND_PROBE_CRED";
const LISTING_INPUT = {
  description: "万星试调探针：带定价、可直接试调的回声服务",
  category: "mcp-tool",
  calling_method: `POST /api/fleet/v1/workloads/${ENABLED_ID}/entry（Bearer 调用方凭据）`,
  playground_enabled: true,
  playground_path: "/echo",
  playground_method: "POST",
};

async function makeUpstream() {
  const hits = [];
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
      const u = new URL(req.url, "http://local");
      hits.push({ method: req.method, url: req.url, body: parsed, headers: { ...req.headers } });
      if (u.pathname === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        from: "upstream",
        ok: true,
        method: req.method,
        path: u.pathname,
        echo: parsed,
        saw_playground: req.headers["x-wanxing-playground"] || null,
      }));
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${srv.address().port}`,
    hits,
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

// 公开目录/试调面：与生产一致，匿名访问 facade，facade 用服务凭据转发 observer。
async function makePublicFacade(observerBase) {
  const app = express();
  registerConsoleRoutes(app, {
    requireToken: () => false,
    logtoAuth: null,
    bookkeeping: { rows: async () => [], resolve: async () => null },
    store: {},
    sub2api: null,
    registryFetch: async () => new Response("{}", { headers: { "content-type": "application/json" } }),
    observerFetch: async (p, init = {}) => {
      const headers = { ...(init.headers || {}), authorization: `Bearer ${PLATFORM_TOKEN}` };
      return fetch(`${observerBase}${p}`, {
        method: init.method || "GET",
        headers,
        body: init.body,
      });
    },
  });
  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${srv.address().port}`,
    async close() {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    },
  };
}

async function call(base, method, p, body, { token = null, headers: extraHeaders = {} } = {}) {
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

// observer 控制面调用（声明/上架/用量/结算），带平台服务凭据。
const fleet = (obs, method, p, body) => call(obs.base, method, p, body, { token: PLATFORM_TOKEN });
// 公开目录/试调面调用：匿名，不携带任何凭据。
const pub = (facade, method, p, body) => call(facade.base, method, p, body);

function declaration(id, entryUrl, extra = {}) {
  return {
    id,
    kind: "mcp-tool",
    display_name: `万星试调探针 ${id}`,
    owner: "provider-a",
    tenant: "tenant-a",
    entry_url: entryUrl,
    requirements: { health_url: "/health", timeout_ms: 5000, concurrency: 4, replicas: 1 },
    unit_price_usd: UNIT_PRICE_USD,
    ...extra,
  };
}

async function declareSubmitApprove(obs, entryUrl, id, listing = LISTING_INPUT, extra = {}) {
  const declared = await fleet(obs, "POST", "/api/fleet/v1/workloads", declaration(id, entryUrl, extra));
  assert.equal(declared.status, 201, `声明服务失败：${declared.text}`);
  const submitted = await fleet(obs, "POST", `/api/fleet/v1/workloads/${id}/listing/submit`, listing);
  assert.equal(submitted.status, 200, `提交上架失败：${submitted.text}`);
  const approved = await fleet(obs, "POST", `/api/fleet/v1/workloads/${id}/listing/approve`, {});
  assert.equal(approved.status, 200, `审核通过失败：${approved.text}`);
  assert.equal(approved.json.listing.status, "approved");
}

async function runScenario1() {
  const up = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-playground-"));
  const obs = await makeObserver(tmp);
  const facade = await makePublicFacade(obs.base);
  try {
    await declareSubmitApprove(obs, up.base, ENABLED_ID);

    // 目录里能看到该在架服务，且试调声明与定价从提交字段透出。
    const catalog = await pub(facade, "GET", "/api/wanxing/v1/catalog/workloads");
    assert.equal(catalog.status, 200, `公开目录读取失败：${catalog.text}`);
    assert.equal(catalog.json.contract, RUNTIME_CONTRACT);
    const listRow = catalog.json.workloads.find((w) => w.id === ENABLED_ID);
    assert.ok(listRow, "审核通过的服务应出现在公开目录列表");
    const detail = await pub(facade, "GET", `/api/wanxing/v1/catalog/workloads/${ENABLED_ID}`);
    assert.equal(detail.status, 200, `公开目录详情读取失败：${detail.text}`);
    const catalogRow = detail.json.workload;
    assert.deepEqual(catalogRow.playground, { enabled: true, path: "/echo", method: "POST" });
    assert.equal(catalogRow.pricing.unit_price_usd, UNIT_PRICE_USD);
    assert.equal(catalogRow.calling_method, LISTING_INPUT.calling_method);

    // 试调前：零用量、零租约、零结算。
    const before = await fleet(obs, "GET", `/api/fleet/v1/workloads/${ENABLED_ID}`);
    assert.equal(before.status, 200, `workload 视图读取失败：${before.text}`);
    assert.equal(before.json.usage.calls_total, 0);
    assert.equal(before.json.quota.active_leases, 0);
    assert.equal(before.json.quota.calls_last_minute, 0);

    const payload = { prompt: "hello", n: 3 };
    const trial = await pub(facade, "POST", `/api/wanxing/v1/catalog/workloads/${ENABLED_ID}/playground`, { payload });
    assert.equal(trial.status, 200, `公开试调失败：${trial.text}`);
    assert.equal(trial.json.contract, RUNTIME_CONTRACT);
    assert.equal(trial.json.trial, true);
    assert.equal(trial.json.workload_id, ENABLED_ID);
    assert.deepEqual(trial.json.request, { method: "POST", path: "/echo" });
    assert.equal(trial.json.upstream_status, 200);
    assert.equal(trial.json.ok, true);
    assert.ok(/application\/json/.test(String(trial.json.content_type)), `content_type=${trial.json.content_type}`);
    assert.equal(typeof trial.json.latency_ms, "number");
    assert.ok(trial.json.latency_ms >= 0);

    // 返回的是上游真实响应体（含上游回显与试调标识头），不是目录页宣传语。
    assert.deepEqual(trial.json.body, {
      from: "upstream",
      ok: true,
      method: "POST",
      path: "/echo",
      echo: payload,
      saw_playground: "1",
    }, "试调响应体应原样返回上游真实响应");
    assert.equal(up.hits.length, 1, "试调应真实调用上游一次");
    assert.equal(up.hits[0].method, "POST");
    assert.equal(up.hits[0].url, "/echo");
    assert.deepEqual(up.hits[0].body, payload);
    assert.equal(up.hits[0].headers["x-wanxing-playground"], "1");
    assert.equal(up.hits[0].headers["x-wanxing-workload"], ENABLED_ID);

    // 无额度扣减明示：charged=false / amount_usd=0 / quota_deducted=false，并展示单价与说明。
    assert.equal(trial.json.billing.currency, "USD");
    assert.equal(trial.json.billing.charged, false);
    assert.equal(trial.json.billing.amount_usd, 0);
    assert.equal(trial.json.billing.quota_deducted, false);
    assert.equal(trial.json.billing.unit_price_usd, UNIT_PRICE_USD);
    assert.ok(String(trial.json.billing.note).includes("试调不扣额度"), `billing.note=${trial.json.billing.note}`);

    // 试调不是计费调用：用量/租约/SLA/配额/结算均不变。
    const after = await fleet(obs, "GET", `/api/fleet/v1/workloads/${ENABLED_ID}`);
    assert.equal(after.json.usage.calls_total, 0);
    assert.equal(after.json.usage.calls_ok, 0);
    assert.equal(after.json.sla_window.calls, 0);
    assert.equal(after.json.sla_window.availability, null);
    assert.equal(after.json.quota.active_leases, 0);
    assert.equal(after.json.quota.calls_last_minute, 0);
    const quota = await fleet(obs, "GET", "/api/fleet/v1/tenants/tenant-a/quota");
    assert.equal(quota.status, 200, `租户配额读取失败：${quota.text}`);
    assert.equal(quota.json.max_calls_per_minute, 240);
    const settle = await fleet(obs, "POST", `/api/fleet/v1/workloads/${ENABLED_ID}/settlements`, {});
    assert.equal(settle.status, 400);
    assert.equal(settle.json.error.code, "NO_BILLABLE_CALLS");

    // 试调事件记入账本，actor 为公开目录入口身份。
    const events = await fleet(obs, "GET", `/api/fleet/v1/workloads/${ENABLED_ID}/events`);
    assert.equal(events.status, 200, `事件读取失败：${events.text}`);
    const called = events.json.events.find((e) => e.action === "playground_called");
    assert.ok(called, "试调应记录 playground_called 事件");
    assert.equal(called.actor, "public-playground");

    // 显式 GET 覆盖路径同样返回真实上游响应。
    const getTrial = await pub(facade, "POST", `/api/wanxing/v1/catalog/workloads/${ENABLED_ID}/playground`, {
      method: "GET",
      path: "/health",
    });
    assert.equal(getTrial.status, 200, `GET 试调失败：${getTrial.text}`);
    assert.equal(getTrial.json.ok, true);
    assert.equal(getTrial.json.upstream_status, 200);
    assert.deepEqual(getTrial.json.body, { ok: true });
    assert.equal(getTrial.json.billing.charged, false);
    assert.equal(up.hits.length, 2);

    return `在架服务 ${ENABLED_ID}（定价 ${UNIT_PRICE_USD} USD/call，试调 POST /echo）经公开目录匿名试调`
      + ` 200 → 上游真实响应体（echo=${JSON.stringify(payload)}, saw_playground=1），`
      + `billing charged=false/amount_usd=0/quota_deducted=false/unit_price_usd=${UNIT_PRICE_USD}，`
      + `试调后 calls_total=0 / active_leases=0 / 结算 NO_BILLABLE_CALLS；GET /health 覆盖路径亦返回真实响应`;
  } finally {
    await facade.close();
    await obs.close();
    await up.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

function assertRefusedNoFakeSuccess(r, { status, code, missing, messageIncludes }) {
  assert.equal(r.status, status, `应返回 ${status}：${r.text}`);
  assert.equal(r.json?.error?.code, code, `error.code=${r.json?.error?.code}`);
  assert.deepEqual(r.json.error.missing, missing, `error.missing=${JSON.stringify(r.json?.error?.missing)}`);
  assert.ok(String(r.json.error.message).includes(messageIncludes),
    `error.message 应包含「${messageIncludes}」：${r.json.error.message}`);
  assert.equal(r.json.trial, undefined, "拒绝响应不得含 trial 成功标记");
  assert.equal(r.json.body, undefined, "拒绝响应不得含伪造的响应体");
  assert.equal(Object.hasOwn(r.json, "upstream_status"), false, "拒绝响应不得伪造 upstream_status");
}

async function runScenario2() {
  const up = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-playground-"));
  const obs = await makeObserver(tmp);
  const facade = await makePublicFacade(obs.base);
  try {
    // ① 服务未过审（未开通）：明确报缺 listing，不调用上游。
    const declaredPending = await fleet(obs, "POST", "/api/fleet/v1/workloads", declaration(PENDING_ID, up.base));
    assert.equal(declaredPending.status, 201, `声明待审服务失败：${declaredPending.text}`);
    const pendingSubmit = await fleet(obs, "POST", `/api/fleet/v1/workloads/${PENDING_ID}/listing/submit`, LISTING_INPUT);
    assert.equal(pendingSubmit.status, 200, `提交上架失败：${pendingSubmit.text}`);
    const pendingTrial = await pub(facade, "POST", `/api/wanxing/v1/catalog/workloads/${PENDING_ID}/playground`, {});
    assertRefusedNoFakeSuccess(pendingTrial, {
      status: 409,
      code: "PLAYGROUND_NOT_OPEN",
      missing: ["listing"],
      messageIncludes: "尚未通过上架审核",
    });
    assert.equal(up.hits.length, 0, "未过审服务的试调拒绝不得触达上游");

    // ② 提供方未开启试调（未开通）：目录显示 playground.enabled=false，试调报缺 playground。
    await declareSubmitApprove(obs, up.base, OFF_ID, { ...LISTING_INPUT, playground_enabled: false });
    const offCatalog = await pub(facade, "GET", `/api/wanxing/v1/catalog/workloads/${OFF_ID}`);
    assert.equal(offCatalog.status, 200, `目录详情读取失败：${offCatalog.text}`);
    assert.equal(offCatalog.json.workload.playground.enabled, false);
    const offTrial = await pub(facade, "POST", `/api/wanxing/v1/catalog/workloads/${OFF_ID}/playground`, {});
    assertRefusedNoFakeSuccess(offTrial, {
      status: 409,
      code: "PLAYGROUND_NOT_OPEN",
      missing: ["playground"],
      messageIncludes: "未开启试调",
    });
    assert.equal(up.hits.length, 0, "未开启试调的服务拒绝不得触达上游");

    // ③ 凭据缺失：声明时凭据在，运行时缺凭据 → 明确报缺 credentials:<name>，不伪造成功。
    const hadCred = Object.hasOwn(process.env, CRED_NAME);
    const prevCred = process.env[CRED_NAME];
    process.env[CRED_NAME] = "present-at-declare";
    try {
      await declareSubmitApprove(obs, up.base, CRED_ID, LISTING_INPUT, {
        requirements: {
          health_url: "/health",
          timeout_ms: 5000,
          concurrency: 4,
          replicas: 1,
          credentials: [CRED_NAME],
        },
      });
      delete process.env[CRED_NAME];
      const credTrial = await pub(facade, "POST", `/api/wanxing/v1/catalog/workloads/${CRED_ID}/playground`, {
        payload: { ping: true },
      });
      assertRefusedNoFakeSuccess(credTrial, {
        status: 409,
        code: "PLAYGROUND_CREDENTIAL_MISSING",
        missing: [`credentials:${CRED_NAME}`],
        messageIncludes: CRED_NAME,
      });
      assert.deepEqual(credTrial.json.error.credential_names, [CRED_NAME]);
      assert.equal(up.hits.length, 0, "缺凭据的试调拒绝不得触达上游");
    } finally {
      if (hadCred) process.env[CRED_NAME] = prevCred;
      else delete process.env[CRED_NAME];
    }

    // 拒绝事件在账本中可见（不是静默丢弃）。
    const events = await fleet(obs, "GET", `/api/fleet/v1/workloads/${OFF_ID}/events`);
    assert.equal(events.status, 200, `事件读取失败：${events.text}`);
    assert.ok(events.json.events.some((e) => e.action === "playground_refused" && /PLAYGROUND_NOT_OPEN/.test(e.reason ?? "")));

    return `未过审 → 409 PLAYGROUND_NOT_OPEN missing=["listing"]；关闭试调 → 409 PLAYGROUND_NOT_OPEN`
      + ` missing=["playground"]（目录 playground.enabled=false）；缺凭据 → 409 PLAYGROUND_CREDENTIAL_MISSING`
      + ` missing=["credentials:${CRED_NAME}"] credential_names=["${CRED_NAME}"]；`
      + `三例均未触达上游（hits=0）且无伪造成功体`;
  } finally {
    await facade.close();
    await obs.close();
    await up.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const RUNNERS = {
  "acc-wx-play-1": runScenario1,
  "acc-wx-play-2": runScenario2,
};
const run = RUNNERS[scenario];
if (!run) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
const detail = await run();
console.log(`ok ${scenario} (fd-wanxing=${root}): ${detail}`);