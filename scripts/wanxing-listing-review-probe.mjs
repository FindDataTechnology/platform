#!/usr/bin/env node
// ── us-wx-listing-review 真跑探针（fd-wanxing Runtime Plane 实现）────────────
//
// 用法：node scripts/wanxing-listing-review-probe.mjs <fd-wanxing-root> <acc-wx-lr-1|acc-wx-lr-2>
//
// 直接加载兄弟仓 fd-wanxing 的 fleet-observer 实现（真实 Express 应用 +
// 真实 SQLite 账本 + 真实回环 HTTP 上游），并通过同仓 wanxing-facade 的公开
// 目录路由（/api/wanxing/v1/catalog/*，匿名可访问，facade 只换服务凭据），
// 真跑「服务上架有审核闸，未过审不进目录」：
//   acc-wx-lr-1：声明一份待上架服务（unit_price_usd 定价 + calling_method
//                调用方式）→ 提交上架（pending）→ 审核驳回（rejected）→
//                公开目录列表（observer 与匿名公开面）均无该服务、目录详情
//                404 CATALOG_WORKLOAD_NOT_FOUND；提供者侧 workload 视图与
//                listings?status=rejected 均可见未过审原因。
//   acc-wx-lr-2：同一服务重新提交上架并审核通过（approved）→ 再查公开目录
//                （observer 与匿名公开面），服务出现在列表与详情，且 pricing /
//                calling_method / description / category 等字段与提交一致。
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
  console.error("usage: node scripts/wanxing-listing-review-probe.mjs <fd-wanxing-root> <acc-wx-lr-1|acc-wx-lr-2>");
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

const PLATFORM_TOKEN = "wanxing-listing-review-probe-token";
const WORKLOAD_ID = "wx-listing-review";
const UNIT_PRICE_USD = 0.015;
const LISTING_INPUT = {
  description: "万星上架审核闸探针：带定价与调用方式的语音合成服务",
  category: "voice",
  calling_method: `POST /api/fleet/v1/workloads/${WORKLOAD_ID}/entry/synthesize`,
  playground_enabled: false,
};
const REJECT_REASON = "定价与调用方式声明不一致：请补齐计费单位并重新提交上架";
const EXPECTED_PRICING = {
  currency: "USD",
  unit_price_usd: UNIT_PRICE_USD,
  priced: true,
  basis: "calls",
};
const EXPECTED_PLAYGROUND = { enabled: false, path: "/", method: "GET" };

async function makeUpstream() {
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith("/health")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ from: "upstream", ok: true }));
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

// observer 控制面调用（声明/上架/审核/提供者视图），带平台服务凭据。
const fleet = (base, method, p, body) => call(base, method, p, body, { token: PLATFORM_TOKEN });
// 公开目录面调用：匿名，不携带任何凭据。
const pub = (base, method, p, body) => call(base, method, p, body, { token: null });

function declaration(entryUrl) {
  return {
    id: WORKLOAD_ID,
    kind: "agent-service",
    display_name: "万星上架审核闸探针服务",
    owner: "provider-a",
    tenant: "tenant-a",
    entry_url: entryUrl,
    requirements: { health_url: "/health", timeout_ms: 5000, concurrency: 4, replicas: 1 },
    unit_price_usd: UNIT_PRICE_USD,
  };
}

async function catalogLists(obsBase, facadeBase) {
  const observerRes = await fleet(obsBase, "GET", "/api/fleet/v1/catalog/workloads");
  assert.equal(observerRes.status, 200, `observer 公开目录读取失败：${observerRes.text}`);
  assert.equal(observerRes.json?.contract, RUNTIME_CONTRACT);
  const publicRes = await pub(facadeBase, "GET", "/api/wanxing/v1/catalog/workloads");
  assert.equal(publicRes.status, 200, `匿名公开目录读取失败：${publicRes.text}`);
  assert.equal(publicRes.json?.contract, RUNTIME_CONTRACT);
  return { observer: observerRes.json.workloads, public: publicRes.json.workloads };
}

async function declareAndSubmit(obsBase, entryUrl) {
  const created = await fleet(obsBase, "POST", "/api/fleet/v1/workloads", declaration(entryUrl));
  assert.equal(created.status, 201, `声明待上架服务失败：${created.text}`);
  assert.equal(created.json.status, "online", "声明后服务应 online");
  assert.equal(created.json.listing.status, "unlisted", "提交上架前 listing 应为 unlisted");
  assert.equal(created.json.listing.pricing.unit_price_usd, UNIT_PRICE_USD, "声明应携带定价字段 unit_price_usd");

  const submitted = await fleet(obsBase, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/submit`, LISTING_INPUT);
  assert.equal(submitted.status, 200, `提交上架失败：${submitted.text}`);
  assert.equal(submitted.json.listing.status, "pending", "提交上架后应进入 pending 待审");
  assert.equal(submitted.json.listing.calling_method, LISTING_INPUT.calling_method);
  assert.deepEqual(submitted.json.listing.pricing, EXPECTED_PRICING, "提交上架应保留声明定价");
  return { created: created.json, submitted: submitted.json };
}

async function reject(obsBase) {
  const rejected = await fleet(obsBase, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/reject`, { reason: REJECT_REASON });
  assert.equal(rejected.status, 200, `上架审核驳回失败：${rejected.text}`);
  assert.equal(rejected.json.listing.status, "rejected");
  assert.equal(rejected.json.listing.rejection_reason, REJECT_REASON);
  assert.equal(rejected.json.listing.listed, false);
  return rejected.json;
}

async function assertNotInCatalog(obsBase, facadeBase, phase) {
  const lists = await catalogLists(obsBase, facadeBase);
  assert.equal(lists.observer.some((w) => w.id === WORKLOAD_ID), false, `${phase}：未过审服务不得出现在 observer 公开目录列表`);
  assert.equal(lists.public.some((w) => w.id === WORKLOAD_ID), false, `${phase}：未过审服务不得出现在匿名公开目录列表`);

  const observerDetail = await fleet(obsBase, "GET", `/api/fleet/v1/catalog/workloads/${WORKLOAD_ID}`);
  assert.equal(observerDetail.status, 404, `${phase}：未过审服务 observer 目录详情应 404：${observerDetail.text}`);
  assert.equal(observerDetail.json?.error?.code, "CATALOG_WORKLOAD_NOT_FOUND");

  const publicDetail = await pub(facadeBase, "GET", `/api/wanxing/v1/catalog/workloads/${WORKLOAD_ID}`);
  assert.equal(publicDetail.status, 404, `${phase}：未过审服务匿名公开目录详情应 404：${publicDetail.text}`);
  assert.equal(publicDetail.json?.error?.code, "CATALOG_WORKLOAD_NOT_FOUND");
}

function assertCatalogFields(row, created) {
  assert.equal(row.id, WORKLOAD_ID);
  assert.equal(row.display_name, created.display_name);
  assert.equal(row.kind, created.kind);
  assert.equal(row.owner, created.owner);
  assert.equal(row.status, "online");
  assert.equal(row.category, LISTING_INPUT.category, "目录 category 应与提交一致");
  assert.equal(row.description, LISTING_INPUT.description, "目录 description 应与提交一致");
  assert.equal(row.calling_method, LISTING_INPUT.calling_method, "目录 calling_method 应与提交一致");
  assert.deepEqual(row.pricing, EXPECTED_PRICING, "目录 pricing 应与提交的定价一致");
  assert.deepEqual(row.playground, EXPECTED_PLAYGROUND, "目录 playground 应反映提交的关闭态");
  assert.equal(row.listing.status, "approved");
  assert.equal(row.entry.stable_path, `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry`);
}

async function runScenario1() {
  const upstream = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-listing-review-"));
  const h = await makeObserver(tmp);
  const facade = await makePublicFacade(h.base);
  try {
    await declareAndSubmit(h.base, upstream.base);

    // pending 阶段同样不进公开目录。
    await assertNotInCatalog(h.base, facade.base, "pending");

    const rejected = await reject(h.base);

    // 审核驳回后：公开目录仍不可见（observer + 匿名公开面）。
    await assertNotInCatalog(h.base, facade.base, "rejected");

    // 提供者侧可见未过审原因（workload 自有视图 + listings 审核列表）。
    const providerView = await fleet(h.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}`);
    assert.equal(providerView.status, 200, `提供者侧 workload 视图读取失败：${providerView.text}`);
    assert.equal(providerView.json.listing.status, "rejected");
    assert.equal(providerView.json.listing.rejection_reason, REJECT_REASON, "提供者侧应可见未过审原因");
    assert.equal(providerView.json.listing.listed, false);
    assert.ok(Number.isFinite(providerView.json.listing.reviewed_at), "驳回应记录 reviewed_at");

    const rejectedQueue = await fleet(h.base, "GET", "/api/fleet/v1/listings?status=rejected");
    assert.equal(rejectedQueue.status, 200, `listings 审核列表读取失败：${rejectedQueue.text}`);
    const row = rejectedQueue.json.listings.find((l) => l.workload_id === WORKLOAD_ID);
    assert.ok(row, "被驳回的上架申请应出现在 listings?status=rejected");
    assert.equal(row.listing.status, "rejected");
    assert.equal(row.listing.rejection_reason, REJECT_REASON);
    assert.equal(row.listing.calling_method, LISTING_INPUT.calling_method);
    assert.deepEqual(row.listing.pricing, EXPECTED_PRICING);

    return `声明带定价(${UNIT_PRICE_USD} USD/call)与调用方式的服务 → 提交上架 pending（observer 与匿名公开目录均不可见）→ 审核驳回 rejected`
      + `（reason=${rejected.listing.rejection_reason}，目录列表无该服务、详情 404 CATALOG_WORKLOAD_NOT_FOUND）→ `
      + `提供者视图 rejection_reason 可见且 listed=false`;
  } finally {
    await facade.close();
    await h.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function runScenario2() {
  const upstream = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-listing-review-"));
  const h = await makeObserver(tmp);
  const facade = await makePublicFacade(h.base);
  try {
    const { created } = await declareAndSubmit(h.base, upstream.base);

    // 同一服务先经一次驳回，再重新提交并审核通过（验证「同一服务审核通过后」）。
    await reject(h.base);
    await assertNotInCatalog(h.base, facade.base, "rejected");

    const resubmitted = await fleet(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/submit`, LISTING_INPUT);
    assert.equal(resubmitted.status, 200, `重新提交上架失败：${resubmitted.text}`);
    assert.equal(resubmitted.json.listing.status, "pending");
    assert.equal(resubmitted.json.listing.rejection_reason, null, "重新提交应清空上次驳回原因");
    await assertNotInCatalog(h.base, facade.base, "resubmitted-pending");

    const approved = await fleet(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/approve`, {});
    assert.equal(approved.status, 200, `上架审核通过失败：${approved.text}`);
    assert.equal(approved.json.listing.status, "approved");
    assert.equal(approved.json.listing.listed, true);

    const lists = await catalogLists(h.base, facade.base);
    const observerListRow = lists.observer.find((w) => w.id === WORKLOAD_ID);
    const publicListRow = lists.public.find((w) => w.id === WORKLOAD_ID);
    assert.ok(observerListRow, "审核通过后服务应出现在 observer 公开目录列表");
    assert.ok(publicListRow, "审核通过后服务应出现在匿名公开目录列表");

    const observerDetail = await fleet(h.base, "GET", `/api/fleet/v1/catalog/workloads/${WORKLOAD_ID}`);
    assert.equal(observerDetail.status, 200, `审核通过后 observer 目录详情读取失败：${observerDetail.text}`);
    const publicDetail = await pub(facade.base, "GET", `/api/wanxing/v1/catalog/workloads/${WORKLOAD_ID}`);
    assert.equal(publicDetail.status, 200, `审核通过后匿名公开目录详情读取失败：${publicDetail.text}`);

    const entry = publicDetail.json.workload;
    for (const row of [observerListRow, publicListRow, observerDetail.json.workload, entry]) {
      assertCatalogFields(row, created);
    }
    // 匿名公开面与 observer 直读在提交字段上逐项一致（sla_window 等实时读数按各自请求时刻计算，不比整对象）。
    const compareFields = ["id", "display_name", "kind", "owner", "status", "category", "description", "calling_method", "pricing", "playground", "entry", "listing"];
    for (const f of compareFields) {
      assert.deepEqual(entry[f], observerDetail.json.workload[f], `匿名公开目录详情字段 ${f} 应与 observer 一致`);
    }

    const providerView = await fleet(h.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}`);
    assert.equal(providerView.status, 200);
    assert.equal(providerView.json.listing.status, "approved");
    assert.equal(providerView.json.listing.rejection_reason, null);
    assert.equal(providerView.json.listing.listed, true);

    return `同一服务驳回后重新提交 pending（目录仍不可见）→ 审核通过 approved → observer 与匿名公开目录列表/详情均出现 ${WORKLOAD_ID}，`
      + `pricing(${entry.pricing.unit_price_usd} USD/call)、calling_method(${entry.calling_method})、`
      + `description/category/display_name/kind/owner 与提交一致`;
  } finally {
    await facade.close();
    await h.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const RUNNERS = {
  "acc-wx-lr-1": runScenario1,
  "acc-wx-lr-2": runScenario2,
};
const run = RUNNERS[scenario];
if (!run) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
const detail = await run();
console.log(`ok ${scenario} (fd-wanxing=${root}): ${detail}`);