#!/usr/bin/env node
// ── us-wx-retire-service 真跑探针（fd-wanxing Runtime Plane 实现）───────────────
//
// 用法：node scripts/wanxing-retire-probe.mjs <fd-wanxing-root> <acc-wx-retire-1|acc-wx-retire-2>
//
// 直接加载兄弟仓 fd-wanxing 的 fleet-observer 实现（真实 Express 应用 +
// 真实 SQLite 账本 + 真实回环 HTTP 上游），验证：
//   acc-wx-retire-1：已被调用方订阅的服务发起下架后，目录不再列出该服务；
//                   仍调用它的请求返回结构化的 410 WORKLOAD_RETIRED +
//                   迁移建议（error.migration_advice / error.migration），
//                   存量订阅者在 retirement.subscribers_notified 中收到通知。
//   acc-wx-retire-2：下架完成后查用量与结算，下架前的历史调用、结算金额与
//                   明细仍可查，reconciliation.matches_amount=true，
//                   不随下架消失。
//
// 找不到实现或断言失败时非零退出；不读取本机凭据、不触网（仅 127.0.0.1）。

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const rootArg = process.argv[2];
const scenario = process.argv[3];
if (!rootArg || !scenario) {
  console.error("usage: node scripts/wanxing-retire-probe.mjs <fd-wanxing-root> <acc-wx-retire-1|acc-wx-retire-2>");
  process.exit(2);
}
const root = path.resolve(rootArg);
for (const rel of ["services/fleet-observer/observer.js", "services/fleet-observer/workload-plane.js"]) {
  assert.ok(existsSync(path.join(root, rel)), `fd-wanxing 实现缺失：${path.join(root, rel)}`);
}
if (!existsSync(path.join(root, "node_modules", "express", "package.json"))
  || !existsSync(path.join(root, "node_modules", "better-sqlite3", "package.json"))) {
  throw new Error(`fd-wanxing 依赖未安装（node_modules 缺 express/better-sqlite3）：${root}`);
}

const { createObserver } = await import(pathToFileURL(path.join(root, "services/fleet-observer/observer.js")).href);
const { RUNTIME_CONTRACT } = await import(pathToFileURL(path.join(root, "services/fleet-observer/workload-plane.js")).href);

const PLATFORM_TOKEN = "wanxing-retire-probe-token";

function makeClock(start = 1_800_200_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; return t; } };
}

async function makeUpstream() {
  const hits = [];
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
      hits.push({ method: req.method, url: req.url, body: parsed });
      if (req.url.startsWith("/health")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, method: req.method, url: req.url, echo: parsed }));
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
    managedInfraIntervalMs: 3_600_000,
  });
  const srv = http.createServer(obs.app);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    obs,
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
    display_name: `Retire probe ${id}`,
    owner: "platform",
    tenant: "tenant-a",
    entry_url: entryUrl,
    requirements: { health_url: "/health", timeout_ms: 5000, concurrency: 4, replicas: 1 },
    ...extra,
  };
}

async function publish(h, base, id, extra = {}) {
  const declared = await call(h.base, "POST", "/api/fleet/v1/workloads", declaration(id, base, extra));
  assert.equal(declared.status, 201, `声明 workload 失败：${declared.text}`);
  const submitted = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/listing/submit`, {
    description: "退役路径探针服务：回声调用与结算",
    category: "mcp-tool",
    calling_method: `POST /api/fleet/v1/workloads/${id}/entry（Bearer 调用方凭据）`,
    playground_enabled: false,
  });
  assert.equal(submitted.status, 200, `提交上架失败：${submitted.text}`);
  const approved = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/listing/approve`, {});
  assert.equal(approved.status, 200, `审核通过失败：${approved.text}`);
  return approved.json.workload;
}

async function runScenario1() {
  const clock = makeClock();
  const upstream = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-retire-1-"));
  const h = await makeObserver(clock, tmp);
  try {
    const id = "wx-retire-1";
    await publish(h, upstream.base, id, { unit_price_usd: 0.003 });

    // 存量订阅者：签发调用方凭据并完成一次真实调用（服务已上架且可调用）。
    const issued = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/keys`, {
      label: "team-legacy", tenant: "tenant-a",
    });
    assert.equal(issued.status, 201, `签发调用方凭据失败：${issued.text}`);
    const key = issued.json;
    assert.ok(key?.key && key?.key_id && key?.key_prefix, "调用方凭据缺少 secret/key_id/key_prefix");
    const preCall = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/entry/echo`,
      { hello: "pre-retire" }, { token: key.key });
    assert.equal(preCall.status, 200, `下架前调用失败：${preCall.text}`);

    const catalogBefore = await call(h.base, "GET", "/api/fleet/v1/catalog/workloads");
    assert.equal(catalogBefore.status, 200, `目录读取失败：${catalogBefore.text}`);
    assert.equal(catalogBefore.json.contract, RUNTIME_CONTRACT);
    assert.equal(catalogBefore.json.workloads.length, 1, "下架前目录应列出该服务");
    assert.equal(catalogBefore.json.workloads[0].id, id);

    // 空迁移建议必须被拒（下架必须携带明确的迁移建议）。
    const invalid = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/retire`, {
      reason: "sunset", migration_advice: "",
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error.code, "INVALID_RETIREMENT");

    const advice = "请迁移到 wx-retire-next（同契约入口）；旧入口保留只读历史至 2027-01-31";
    const retired = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/retire`, {
      reason: "sunset", migration_advice: advice,
    });
    assert.equal(retired.status, 200, `下架失败：${retired.text}`);
    assert.equal(retired.json.status, "retired");
    assert.ok(retired.json.retirement.retired_at > 0);
    assert.equal(retired.json.retirement.reason, "sunset");
    assert.equal(retired.json.retirement.migration_advice, advice);
    assert.equal(retired.json.retirement.notice, advice);
    assert.equal(retired.json.retirement.subscribers_notified.length, 1, "存量订阅者应收到迁移通知");
    const notified = retired.json.retirement.subscribers_notified[0];
    assert.equal(notified.key_id, key.key_id);
    assert.equal(notified.label, "team-legacy");
    assert.equal(notified.key_prefix, key.key_prefix);
    assert.equal(notified.tenant, "tenant-a");

    // 目录不再列出该服务（列表为空、详情 404）。
    const catalogAfter = await call(h.base, "GET", "/api/fleet/v1/catalog/workloads");
    assert.equal(catalogAfter.status, 200);
    assert.deepEqual(catalogAfter.json.workloads, [], "下架后目录不应再列出该服务");
    const catalogDetail = await call(h.base, "GET", `/api/fleet/v1/catalog/workloads/${id}`);
    assert.equal(catalogDetail.status, 404);
    assert.equal(catalogDetail.json.error.code, "CATALOG_WORKLOAD_NOT_FOUND");

    // 仍调用它的请求（平台 token 与调用方凭据）返回结构化「已下架 + 迁移建议」错误。
    const hitsBefore = upstream.hits.length;
    for (const token of [PLATFORM_TOKEN, key.key]) {
      const gone = await call(h.base, "GET", `/api/fleet/v1/workloads/${id}/entry/echo`, undefined, { token });
      assert.equal(gone.status, 410, gone.text);
      assert.equal(gone.json.error.code, "WORKLOAD_RETIRED");
      assert.equal(gone.json.error.migration_advice, advice);
      assert.deepEqual(gone.json.error.migration, {
        advice, reason: "sunset", retired_at: retired.json.retirement.retired_at,
      });
      assert.ok(gone.json.error.message.includes("服务已下架"));
      assert.ok(gone.json.error.message.includes(advice));
    }
    assert.equal(upstream.hits.length, hitsBefore, "已下架服务的请求不得再触达上游");
    const lease = await call(h.base, "POST", "/api/fleet/v1/leases", { workload_id: id });
    assert.equal(lease.status, 410);
    assert.equal(lease.json.error.code, "WORKLOAD_RETIRED");
    assert.equal(lease.json.error.migration_advice, advice);

    return "目录移除；存量订阅者在 subscribers_notified；平台 token 与调用方凭据调用均 410 WORKLOAD_RETIRED + error.migration_advice/error.migration（advice/reason/retired_at），上游零触达";
  } finally {
    await h.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function runScenario2() {
  const clock = makeClock();
  const upstream = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-retire-2-"));
  const h = await makeObserver(clock, tmp);
  try {
    const id = "wx-retire-2";
    await publish(h, upstream.base, id, { unit_price_usd: 0.01, sla_target: 0.99 });
    const issued = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/keys`, {
      label: "team-legacy", tenant: "tenant-a",
    });
    assert.equal(issued.status, 201, `签发调用方凭据失败：${issued.text}`);
    const rawKey = issued.json.key;

    // 下架前的两笔计费调用与一笔结算。
    const c1 = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/entry/echo`, { n: 1 });
    assert.equal(c1.status, 200, `第一笔调用失败：${c1.text}`);
    const c2 = await call(h.base, "GET", `/api/fleet/v1/workloads/${id}/entry/echo?step=2`, undefined, { token: rawKey });
    assert.equal(c2.status, 200, `第二笔调用失败：${c2.text}`);
    const stl = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/settlements`, { note: "pre-retire" });
    assert.equal(stl.status, 201, `创建下架前结算失败：${stl.text}`);
    assert.equal(stl.json.settlement.calls_count, 2);
    assert.equal(stl.json.settlement.amount_usd, 0.02);
    assert.equal(stl.json.reconciliation.matches_amount, true);
    const settlementId = stl.json.settlement.id;
    const beforeDetail = await call(h.base, "GET", `/api/fleet/v1/workloads/${id}/settlements/${settlementId}`);
    assert.equal(beforeDetail.status, 200, `读取下架前结算明细失败：${beforeDetail.text}`);
    assert.equal(beforeDetail.json.invocations.length, 2);
    const preIds = beforeDetail.json.invocations.map((i) => i.id).sort();

    // 发起下架（已完成）。
    const advice = "请迁移到 wx-retire-next；旧轨迹与结算保留可查";
    const retired = await call(h.base, "POST", `/api/fleet/v1/workloads/${id}/retire`, {
      reason: "sunset", migration_advice: advice,
    });
    assert.equal(retired.status, 200, `下架失败：${retired.text}`);
    assert.equal(retired.json.status, "retired");

    // 下架后查用量与账单：历史调用、用量、结算金额与明细保持可查。
    const view = await call(h.base, "GET", `/api/fleet/v1/workloads/${id}`);
    assert.equal(view.status, 200);
    assert.equal(view.json.status, "retired");
    assert.equal(view.json.listing.listed, false);
    assert.equal(view.json.usage.calls_total, 2);
    assert.equal(view.json.cost.usd, 0.02);

    const inv = await call(h.base, "GET", `/api/fleet/v1/workloads/${id}/invocations?limit=50`);
    assert.equal(inv.status, 200, `下架后查轨迹失败：${inv.text}`);
    assert.equal(inv.json.pricing.unit_price_usd, 0.01);
    assert.equal(inv.json.summary.ok, 2, "下架前的历史计费调用应保持可查");
    const okCalls = inv.json.invocations.filter((i) => i.outcome === "ok");
    assert.equal(okCalls.length, 2);
    assert.deepEqual(okCalls.map((i) => i.id).sort(), preIds);
    assert.ok(okCalls.every((i) => i.cost.usd === 0.01));

    const stlList = await call(h.base, "GET", `/api/fleet/v1/workloads/${id}/settlements`);
    assert.equal(stlList.status, 200, `下架后查结算列表失败：${stlList.text}`);
    assert.equal(stlList.json.settlements.length, 1);
    assert.equal(stlList.json.settlements[0].id, settlementId);
    assert.equal(stlList.json.settlements[0].calls_count, 2);
    assert.equal(stlList.json.settlements[0].amount_usd, 0.02);

    const detail = await call(h.base, "GET", `/api/fleet/v1/workloads/${id}/settlements/${settlementId}`);
    assert.equal(detail.status, 200, `下架后查结算明细失败：${detail.text}`);
    assert.equal(detail.json.settlement.amount_usd, 0.02);
    assert.equal(detail.json.reconciliation.matches_amount, true);
    assert.equal(detail.json.reconciliation.item_count, 2);
    assert.equal(detail.json.invocations.length, 2);
    assert.deepEqual(detail.json.invocations.map((i) => i.id).sort(), preIds);
    assert.equal(detail.json.reconciliation.items_total_usd, 0.02);

    const sla = await call(h.base, "GET", `/api/fleet/v1/workloads/${id}/sla?window_hours=24`);
    assert.equal(sla.status, 200);
    assert.equal(sla.json.sla_window.calls, 2);
    assert.equal(sla.json.sla_window.availability, 1);

    return "下架后 usage.calls_total=2/cost.usd=0.02；结算列表与明细保留 2 条下架前调用、amount=0.02、reconciliation.matches_amount=true；SLA calls=2";
  } finally {
    await h.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const RUNNERS = {
  "acc-wx-retire-1": runScenario1,
  "acc-wx-retire-2": runScenario2,
};
const run = RUNNERS[scenario];
if (!run) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
const detail = await run();
console.log(`ok ${scenario} (fd-wanxing=${root}): ${detail}`);