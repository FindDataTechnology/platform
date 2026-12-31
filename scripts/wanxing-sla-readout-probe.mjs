#!/usr/bin/env node
// ── us-wx-sla-readout 真跑探针（fd-wanxing Runtime Plane 实现）─────────────────
//
// 用法：node scripts/wanxing-sla-readout-probe.mjs <fd-wanxing-root> <acc-wx-sla-1|acc-wx-sla-2>
//
// 直接加载兄弟仓 fd-wanxing 的 fleet-observer 实现与 wanxing-facade 公开目录
// 路由（真实 Express 应用 + 真实 SQLite 账本 + 真实回环 HTTP 上游），真跑：
//   acc-wx-sla-1：服务经稳定入口产生 2 条 ok + 1 条 failed 轨迹后，查公开目录
//                 列表/详情（匿名经 facade）的 sla_window 与 SLA 读数接口
//                 （显式 1h/3h/168h 窗口与默认 24h）：成功率 availability、延迟
//                 P50/P95/max 与统计窗口 window_hours/window_start/window_end 均
//                 可查；窗口起点随 window_hours 移动且窗口外调用不计入；401 被拒
//                 调用不计入 SLA。
//   acc-wx-sla-2：刚上架无调用的服务，公开目录与 SLA 读数 calls=0 时
//                 availability=null、latency_ms 全为 null（目录页显示「暂无数据」，
//                 不编造 100%/0ms）；被拒 401 调用不触达上游也不产生读数。
//
// 找不到实现或断言失败时非零退出；不读取本机凭据、不触网（仅 127.0.0.1）。

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const rootArg = process.argv[2];
const scenario = process.argv[3];
if (!rootArg || !scenario) {
  console.error("usage: node scripts/wanxing-sla-readout-probe.mjs <fd-wanxing-root> <acc-wx-sla-1|acc-wx-sla-2>");
  process.exit(2);
}
const root = path.resolve(rootArg);
for (const rel of [
  "services/fleet-observer/observer.js",
  "services/fleet-observer/workload-plane.js",
  "services/wanxing-facade/console.js",
  "wanxing-web/src/views/CatalogView.jsx",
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

const PLATFORM_TOKEN = "wanxing-sla-readout-probe-token";
const UNIT_PRICE_USD = 0.005;
const SLA_TARGET = 0.99;
const HOUR_MS = 3600_000;

function makeClock(start = 1_800_300_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; return t; } };
}

// 上游响应时推进假时钟来产生确定性的 duration_ms（?ms=NN 查询参数）；
// 健康探测等不带 ms 的请求不推进时钟，避免污染 SLA 读数与窗口边界。
async function makeUpstream(clock) {
  const hits = [];
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const u = new URL(req.url, "http://local");
      const ms = Number(u.searchParams.get("ms"));
      if (Number.isFinite(ms) && ms > 0) clock.advance(ms);
      hits.push({ method: req.method, url: req.url, path: u.pathname, ms: Number.isFinite(ms) ? ms : 0 });
      if (u.pathname === "/health" || u.pathname === "/healthz") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (u.pathname === "/boom") {
        res.writeHead(500, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: false, error: "boom" }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, path: u.pathname }));
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    hits,
    base: `http://127.0.0.1:${srv.address().port}`,
    async close() {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    },
  };
}

async function makeObserver(clock, dataRoot) {
  const obs = createObserver({
    dataRoot,
    ingestToken: PLATFORM_TOKEN,
    now: clock.now,
    leaseSweepIntervalMs: 25,
    workloadHealthIntervalMs: 3_600_000,
    workloadHealthTimeoutMs: 1500,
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

// 公开目录面：与生产一致，匿名访问 facade，facade 用服务凭据转发 observer。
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

// observer 控制面调用（声明/上架/签发凭据/SLA 读数），带平台服务凭据。
const fleet = (obs, method, p, body) => call(obs.base, method, p, body, { token: PLATFORM_TOKEN });
// 公开目录调用：匿名，不携带任何凭据。
const pub = (facade, method, p, body) => call(facade.base, method, p, body, { token: null });

function declaration(id, entryUrl, extra = {}) {
  return {
    id,
    kind: "agent-service",
    display_name: `SLA probe ${id}`,
    owner: "platform",
    tenant: "tenant-a",
    entry_url: entryUrl,
    requirements: { health_url: "/health", timeout_ms: 5000, concurrency: 4, replicas: 1 },
    ...extra,
  };
}

async function declareSubmitApprove(obs, entryUrl, id, extra = {}) {
  const declared = await fleet(obs, "POST", "/api/fleet/v1/workloads", declaration(id, entryUrl, extra));
  assert.equal(declared.status, 201, `声明 workload 失败：${declared.text}`);
  const submitted = await fleet(obs, "POST", `/api/fleet/v1/workloads/${id}/listing/submit`, {
    description: "SLA 读数探针服务：近周期成功率与延迟公开可查",
    category: "mcp-tool",
    calling_method: `POST /api/fleet/v1/workloads/${id}/entry（Bearer 调用方凭据）`,
    playground_enabled: false,
  });
  assert.equal(submitted.status, 200, `提交上架失败：${submitted.text}`);
  const approved = await fleet(obs, "POST", `/api/fleet/v1/workloads/${id}/listing/approve`, {});
  assert.equal(approved.status, 200, `审核通过失败：${approved.text}`);
  assert.equal(approved.json.listing.status, "approved");
}

// 目录页（React 视图）确实把 sla_window 的成功率/延迟/统计窗口渲染出来，
// 无数据分支明确显示「暂无数据」，不编造 100%/0ms。
function assertCatalogViewSlaSurface() {
  const src = readFileSync(path.join(root, "wanxing-web/src/views/CatalogView.jsx"), "utf8");
  for (const needle of ["sla_window", "availability", "p50_ms", "p95_ms", "window_hours", "暂无数据"]) {
    assert.ok(src.includes(needle), `目录页应渲染 SLA 读数（缺「${needle}」）`);
  }
}

async function runScenario1() {
  const clock = makeClock();
  const upstream = await makeUpstream(clock);
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-sla-1-"));
  const obs = await makeObserver(clock, tmp);
  const facade = await makePublicFacade(obs.base);
  try {
    const id = "wx-sla-1";
    await declareSubmitApprove(obs, upstream.base, id, {
      unit_price_usd: UNIT_PRICE_USD,
      sla_target: SLA_TARGET,
    });

    const issued = await fleet(obs, "POST", `/api/fleet/v1/workloads/${id}/keys`, {
      label: "sla-caller", tenant: "tenant-a",
    });
    assert.equal(issued.status, 201, `签发调用方凭据失败：${issued.text}`);
    const key = issued.json;
    assert.ok(key?.key && key?.key_id, "调用方凭据缺少 secret 或 key_id");

    // 1) 2h 前的 ok 调用（20ms）：应落入 3h/24h 窗口、被 1h 窗口排除。
    const t0 = clock.now();
    const first = await call(obs.base, "GET", `/api/fleet/v1/workloads/${id}/entry/health?ms=20`, undefined, { token: key.key });
    assert.equal(first.status, 200, `第一笔入口调用失败：${first.text}`);

    // 2) 推进 2h 后：ok 调用（30ms）+ failed 调用（上游 500，60ms）。
    clock.advance(2 * HOUR_MS);
    const second = await call(obs.base, "GET", `/api/fleet/v1/workloads/${id}/entry/health?ms=30`, undefined, { token: key.key });
    assert.equal(second.status, 200, `第二笔入口调用失败：${second.text}`);
    const third = await call(obs.base, "GET", `/api/fleet/v1/workloads/${id}/entry/boom?ms=60`, undefined, { token: key.key });
    assert.equal(third.status, 500, `第三笔入口调用应返回上游 500，实际 ${third.status}`);

    // 3) 401 被拒调用（anonymous）不触达上游，也不计入 SLA（只计 ok/failed）。
    const hitsBeforeReject = upstream.hits.length;
    const denied = await call(obs.base, "GET", `/api/fleet/v1/workloads/${id}/entry/health`, undefined, { token: null });
    assert.equal(denied.status, 401, `无凭据入口调用应 401：${denied.text}`);
    assert.equal(denied.json?.error?.code, "AUTH_REQUIRED");
    assert.equal(upstream.hits.length, hitsBeforeReject, "401 被拒调用不得触达上游");

    const tNow = clock.now();
    assert.equal(tNow, t0 + 2 * HOUR_MS + 110, "确定性延迟推进应与三次调用耗时一致（20+30+60ms）");

    const latency3 = { samples: 3, p50_ms: 30, p95_ms: 60, max_ms: 60 };
    const latency1 = { samples: 2, p50_ms: 30, p95_ms: 60, max_ms: 60 };
    const sla24 = {
      window_hours: 24,
      window_start: tNow - 24 * HOUR_MS,
      window_end: tNow,
      calls: 3,
      ok: 2,
      failed: 1,
      availability: 0.6667,
      latency_ms: latency3,
      target: SLA_TARGET,
    };

    // 查公开目录（匿名经 facade）：列表与详情都带 sla_window（近 24h）。
    const list = await pub(facade, "GET", "/api/wanxing/v1/catalog/workloads");
    assert.equal(list.status, 200, `公开目录列表读取失败：${list.text}`);
    assert.equal(list.json.contract, RUNTIME_CONTRACT);
    const listRow = list.json.workloads.find((w) => w.id === id);
    assert.ok(listRow, "已上架服务应出现在公开目录列表");
    assert.equal(listRow.sla_target, SLA_TARGET);
    assert.deepEqual(listRow.sla_window, sla24, "目录列表应显示近 24h 成功率/延迟与统计窗口");

    const detail = await pub(facade, "GET", `/api/wanxing/v1/catalog/workloads/${id}`);
    assert.equal(detail.status, 200, `公开目录详情读取失败：${detail.text}`);
    assert.deepEqual(detail.json.workload.sla_window, sla24, "目录详情 SLA 读数应与列表一致");

    // 查 SLA 读数接口：显式 1h 窗口起点移动且只计窗口内 2 笔（1 ok + 1 failed）。
    const sla1 = await fleet(obs, "GET", `/api/fleet/v1/workloads/${id}/sla?window_hours=1`);
    assert.equal(sla1.status, 200, `1h SLA 读数失败：${sla1.text}`);
    assert.equal(sla1.json.contract, RUNTIME_CONTRACT);
    assert.equal(sla1.json.workload_id, id);
    assert.deepEqual(sla1.json.sla_window, {
      window_hours: 1,
      window_start: tNow - HOUR_MS,
      window_end: tNow,
      calls: 2,
      ok: 1,
      failed: 1,
      availability: 0.5,
      latency_ms: latency1,
      target: SLA_TARGET,
    }, "1h 窗口应只计窗口内调用且起点随之移动");

    // 显式 3h 窗口：包含最早的 ok 调用（3 笔：2 ok + 1 failed，成功率 0.6667）。
    const sla3 = await fleet(obs, "GET", `/api/fleet/v1/workloads/${id}/sla?window_hours=3`);
    assert.equal(sla3.status, 200, `3h SLA 读数失败：${sla3.text}`);
    assert.deepEqual(sla3.json.sla_window, {
      window_hours: 3,
      window_start: tNow - 3 * HOUR_MS,
      window_end: tNow,
      calls: 3,
      ok: 2,
      failed: 1,
      availability: 0.6667,
      latency_ms: latency3,
      target: SLA_TARGET,
    }, "3h 窗口应包含 2h 前的调用且起点 = now - 3h");

    // 默认窗口（不传 window_hours）= 24h，与公开目录读数一致。
    const slaDefault = await fleet(obs, "GET", `/api/fleet/v1/workloads/${id}/sla`);
    assert.equal(slaDefault.status, 200, `默认 SLA 读数失败：${slaDefault.text}`);
    assert.deepEqual(slaDefault.json.sla_window, sla24, "默认 SLA 窗口应为 24h 且与目录读数一致");

    // 最大窗口 168h 同样可用。
    const sla168 = await fleet(obs, "GET", `/api/fleet/v1/workloads/${id}/sla?window_hours=168`);
    assert.equal(sla168.status, 200, `168h SLA 读数失败：${sla168.text}`);
    assert.equal(sla168.json.sla_window.window_hours, 168);
    assert.equal(sla168.json.sla_window.window_start, tNow - 168 * HOUR_MS);
    assert.equal(sla168.json.sla_window.calls, 3);
    assert.equal(sla168.json.sla_window.availability, 0.6667);
    assert.deepEqual(sla168.json.sla_window.latency_ms, latency3);

    // workload 视图的 sla_window 与目录/默认 SLA 读数同口径。
    const view = await fleet(obs, "GET", `/api/fleet/v1/workloads/${id}`);
    assert.equal(view.status, 200, `workload 视图读取失败：${view.text}`);
    assert.deepEqual(view.json.sla_window, sla24);
    assert.equal(view.json.usage.calls_total, 3);
    assert.equal(view.json.usage.calls_rejected, 1);

    // 非法窗口参数明确 400 INVALID_QUERY。
    for (const bad of ["0", "169", "abc"]) {
      const r = await fleet(obs, "GET", `/api/fleet/v1/workloads/${id}/sla?window_hours=${bad}`);
      assert.equal(r.status, 400, `window_hours=${bad} 应 400：${r.text}`);
      assert.equal(r.json?.error?.code, "INVALID_QUERY");
    }

    assertCatalogViewSlaSurface();

    return `服务 ${id} 经稳定入口 3 笔（2 ok + 1 failed，20/30/60ms）+ 1 拒绝(401)；`
      + `目录列表/详情 sla_window 与默认 SLA 接口一致：24h 窗口 calls=3/ok=2/failed=1/availability=0.6667`
      + ` P50=30/P95=60/max=60ms（window_start=${sla24.window_start}、window_end=${tNow}、target=${SLA_TARGET}）；`
      + `显式 1h 窗口起点移动且只计窗口内 calls=2/ok=1/failed=1/availability=0.5，`
      + `3h 窗口回到 calls=3/availability=0.6667，168h 可用，非法窗口 400 INVALID_QUERY；`
      + `目录页渲染成功率/延迟/窗口与「暂无数据」分支存在`;
  } finally {
    await facade.close();
    await obs.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function runScenario2() {
  const clock = makeClock();
  const upstream = await makeUpstream(clock);
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-sla-2-"));
  const obs = await makeObserver(clock, tmp);
  const facade = await makePublicFacade(obs.base);
  try {
    const id = "wx-sla-2";
    await declareSubmitApprove(obs, upstream.base, id, { unit_price_usd: UNIT_PRICE_USD });

    const tNow = clock.now();
    const zero24 = {
      window_hours: 24,
      window_start: tNow - 24 * HOUR_MS,
      window_end: tNow,
      calls: 0,
      ok: 0,
      failed: 0,
      availability: null,
      latency_ms: { samples: 0, p50_ms: null, p95_ms: null, max_ms: null },
      target: null,
    };

    // 公开目录列表/详情：刚上架无调用 → availability 与 latency 全 null（前端显示「暂无数据」）。
    const list = await pub(facade, "GET", "/api/wanxing/v1/catalog/workloads");
    assert.equal(list.status, 200, `公开目录列表读取失败：${list.text}`);
    const listRow = list.json.workloads.find((w) => w.id === id);
    assert.ok(listRow, "刚上架服务应出现在公开目录列表");
    assert.deepEqual(listRow.sla_window, zero24, "无调用时目录 sla_window 应为 null 读数，不得编造 100%");
    assert.equal(listRow.sla_window.availability, null);
    assert.notEqual(listRow.sla_window.availability, 1);
    assert.deepEqual(listRow.sla_window.latency_ms, { samples: 0, p50_ms: null, p95_ms: null, max_ms: null });

    const detail = await pub(facade, "GET", `/api/wanxing/v1/catalog/workloads/${id}`);
    assert.equal(detail.status, 200, `公开目录详情读取失败：${detail.text}`);
    assert.deepEqual(detail.json.workload.sla_window, zero24);

    // 默认 24h 与显式 1h/168h 窗口：calls=0，availability/latency 全 null。
    const slaDefault = await fleet(obs, "GET", `/api/fleet/v1/workloads/${id}/sla`);
    assert.equal(slaDefault.status, 200, `默认 SLA 读数失败：${slaDefault.text}`);
    assert.deepEqual(slaDefault.json.sla_window, zero24, "默认 SLA 读数无调用时不得编造 100%");

    for (const hours of [1, 168]) {
      const r = await fleet(obs, "GET", `/api/fleet/v1/workloads/${id}/sla?window_hours=${hours}`);
      assert.equal(r.status, 200, `${hours}h SLA 读数失败：${r.text}`);
      assert.deepEqual(r.json.sla_window, {
        window_hours: hours,
        window_start: tNow - hours * HOUR_MS,
        window_end: tNow,
        calls: 0,
        ok: 0,
        failed: 0,
        availability: null,
        latency_ms: { samples: 0, p50_ms: null, p95_ms: null, max_ms: null },
        target: null,
      }, `${hours}h 窗口无调用时 availability/latency 必须为 null`);
    }

    // 被拒绝（401）调用不触达上游，也不产生 SLA 读数（仍为 0 调用 / null）。
    const hitsBefore = upstream.hits.length;
    const denied = await call(obs.base, "GET", `/api/fleet/v1/workloads/${id}/entry/health?ms=20`, undefined, { token: null });
    assert.equal(denied.status, 401, `无凭据入口调用应 401：${denied.text}`);
    assert.equal(denied.json?.error?.code, "AUTH_REQUIRED");
    assert.equal(upstream.hits.length, hitsBefore, "401 被拒调用不得触达上游");

    const afterDetail = await pub(facade, "GET", `/api/wanxing/v1/catalog/workloads/${id}`);
    assert.equal(afterDetail.status, 200, `拒绝后目录详情读取失败：${afterDetail.text}`);
    assert.deepEqual(afterDetail.json.workload.sla_window, zero24, "被拒调用后仍无可用性读数（不得编造 100%）");
    assert.equal(afterDetail.json.workload.sla_window.availability, null);

    assertCatalogViewSlaSurface();

    return `刚上架无调用服务 ${id}：公开目录列表/详情与 SLA 接口（24h/1h/168h）均 calls=0、availability=null、`
      + `latency_ms={samples:0,p50_ms:null,p95_ms:null,max_ms:null}（不编造 100%/0ms）；`
      + `401 被拒调用未触达上游且读数仍为 null；目录页「暂无数据」渲染分支存在`;
  } finally {
    await facade.close();
    await obs.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const RUNNERS = {
  "acc-wx-sla-1": runScenario1,
  "acc-wx-sla-2": runScenario2,
};
const run = RUNNERS[scenario];
if (!run) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
const detail = await run();
console.log(`ok ${scenario} (fd-wanxing=${root}): ${detail}`);