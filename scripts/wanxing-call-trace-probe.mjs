#!/usr/bin/env node
// ── us-wx-call-trace 真跑探针（fd-wanxing Runtime Plane 实现）───────────────
//
// 用法：node scripts/wanxing-call-trace-probe.mjs <fd-wanxing-root> <acc-wx-trace-1|acc-wx-trace-2>
//
// 直接加载兄弟仓 fd-wanxing 的 fleet-observer 实现（真实 Express 应用 +
// 真实 SQLite 账本 + 真实回环 HTTP 上游），经稳定入口发起调用后按时间窗/
// 调用方回查 /api/fleet/v1/workloads/:id/invocations：
//   acc-wx-trace-1：经统一稳定入口的调用记录含时间、调用方凭据（workload-key
//                   的 caller/key_id/caller_kind）、HTTP 状态与计量数，且与
//                   workload 的 usage/cost 账单读数可对账（reconciliation）。
//   acc-wx-trace-2：被鉴权拒绝的调用（401 AUTH_REQUIRED）在轨迹里存在、
//                   outcome=rejected 并标注拒绝原因，不静默丢弃，也不计费。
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
  console.error("usage: node scripts/wanxing-call-trace-probe.mjs <fd-wanxing-root> <acc-wx-trace-1|acc-wx-trace-2>");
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

const PLATFORM_TOKEN = "wanxing-call-trace-probe-token";

function makeClock(start = 1_800_100_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; return t; } };
}

async function makeUpstream() {
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      if (req.url.startsWith("/health")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (req.url.startsWith("/boom")) {
        res.writeHead(500, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: false, error: "boom" }));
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
    display_name: `Trace probe ${id}`,
    owner: "platform",
    tenant: "tenant-a",
    entry_url: entryUrl,
    requirements: { health_url: "/health", timeout_ms: 5000, concurrency: 4, replicas: 1 },
    ...extra,
  };
}

async function runScenario1() {
  const clock = makeClock();
  const upstream = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-call-trace-1-"));
  const h = await makeObserver(clock, tmp);
  try {
    const created = await call(h.base, "POST", "/api/fleet/v1/workloads",
      declaration("wx-trace-1", upstream.base, { unit_price_usd: 0.0025 }));
    assert.equal(created.status, 201, `声明 workload 失败：${created.text}`);

    const issued = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-trace-1/keys",
      { label: "ops-key-runner", tenant: "tenant-a" });
    assert.equal(issued.status, 201, `签发调用方凭据失败：${issued.text}`);
    const key = issued.json;
    assert.ok(key?.key && key?.key_id, "调用方凭据缺少 secret 或 key_id");

    // 1) 经统一稳定入口的持凭据调用（200 ok）。
    const firstAt = clock.now();
    const okCall = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-trace-1/entry/run?step=1",
      { hello: "trace" }, { token: key.key });
    assert.equal(okCall.status, 200, `入口调用失败：${okCall.text}`);
    const firstWindowEnd = firstAt + 1000;

    // 2) 时间推进后第二笔经统一稳定入口的调用（上游 500 → failed，但仍计费）。
    clock.advance(5000);
    const secondAt = clock.now();
    const failedCall = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-1/entry/boom", undefined,
      { headers: { "x-wanxing-holder": "platform-ops", "x-wanxing-tenant": "tenant-a" } });
    assert.equal(failedCall.status, 500, `第二笔入口调用应返回上游 500，实际 ${failedCall.status}`);

    // 按调用时间窗回查：只命中第一笔。
    const windowed = await call(h.base, "GET",
      `/api/fleet/v1/workloads/wx-trace-1/invocations?since=${firstAt}&until=${firstWindowEnd}`);
    assert.equal(windowed.status, 200, `时间窗回查失败：${windowed.text}`);
    const wt = windowed.json;
    assert.equal(wt.contract, RUNTIME_CONTRACT);
    assert.equal(wt.workload_id, "wx-trace-1");
    assert.deepEqual(wt.filters, { outcome: null, tenant: null, caller: null, key_id: null, since: firstAt, until: firstWindowEnd });
    assert.equal(wt.summary.total, 1, "时间窗应只命中第一笔调用");
    assert.equal(wt.invocations.length, 1);
    const first = wt.invocations[0];
    assert.ok(Number.isFinite(first.started_at) && first.started_at >= firstAt && first.started_at <= firstWindowEnd);
    assert.ok(Number.isFinite(first.ended_at) && first.ended_at >= first.started_at);
    assert.ok(Number.isInteger(first.duration_ms) && first.duration_ms >= 0);
    assert.equal(first.http_status, 200);
    assert.equal(first.outcome, "ok");
    assert.equal(first.caller, "ops-key-runner", "轨迹应记录调用方凭据对应的 caller");
    assert.equal(first.caller_kind, "workload-key");
    assert.equal(first.key_id, key.key_id, "轨迹应记录调用方凭据 key_id");
    assert.equal(first.cost.usd, 0.0025, "轨迹应带计量数");
    assert.equal(wt.reconciliation.scope, "filtered");
    assert.equal(wt.reconciliation.matches_usage, null);

    // 全量轨迹 + 按调用方过滤 + 与账单读数对账。
    const full = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-1/invocations");
    assert.equal(full.status, 200);
    const ft = full.json;
    assert.equal(ft.summary.total, 2);
    assert.equal(ft.summary.ok, 1);
    assert.equal(ft.summary.failed, 1);
    assert.equal(ft.summary.rejected, 0);
    assert.equal(ft.pricing.priced, true);
    assert.equal(ft.pricing.unit_price_usd, 0.0025);
    assert.equal(ft.invocations.length, 2);
    const [latest, earlier] = ft.invocations;
    assert.equal(latest.http_status, 500);
    assert.equal(latest.error_code, "http_500");
    assert.equal(latest.outcome, "failed");
    assert.equal(latest.caller, "platform-ops");
    assert.equal(latest.cost.usd, 0.0025);
    assert.ok(latest.started_at >= secondAt);
    assert.equal(earlier.caller, "ops-key-runner");
    assert.equal(earlier.key_id, key.key_id);
    assert.equal(earlier.http_status, 200);
    assert.equal(earlier.cost.usd, 0.0025);

    const byCaller = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-1/invocations?caller=ops-key-runner");
    assert.equal(byCaller.status, 200);
    assert.equal(byCaller.json.summary.total, 1);
    assert.equal(byCaller.json.invocations[0].key_id, key.key_id);

    const view = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-1");
    assert.equal(view.status, 200);
    assert.equal(view.json.usage.calls_total, 2);
    assert.equal(view.json.cost.usd, 0.005);
    assert.deepEqual(ft.reconciliation, {
      scope: "all",
      usage_calls_total: 2,
      usage_cost_usd: 0.005,
      trace_accepted_calls: 2,
      trace_rejected_calls: 0,
      trace_cost_usd: 0.005,
      matches_usage: true,
    });
    return "时间窗/调用方回查命中；记录含 started_at/duration_ms/caller(caller_kind,key_id)/http_status/cost=0.0025；与 usage.calls_total=2、cost.usd=0.005 对账 matches_usage=true";
  } finally {
    await h.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function runScenario2() {
  const clock = makeClock();
  const upstream = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-call-trace-2-"));
  const h = await makeObserver(clock, tmp);
  try {
    const created = await call(h.base, "POST", "/api/fleet/v1/workloads",
      declaration("wx-trace-2", upstream.base, { unit_price_usd: 0.004 }));
    assert.equal(created.status, 201, `声明 workload 失败：${created.text}`);

    // 1) 被鉴权拒绝的调用（无凭据，带 proxy holder/tenant 提示）→ 401 AUTH_REQUIRED。
    const deniedAt = clock.now();
    const denied = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-2/entry/run", undefined, {
      token: null,
      headers: { "x-wanxing-holder": "denied-caller", "x-wanxing-tenant": "tenant-z" },
    });
    assert.equal(denied.status, 401);
    assert.equal(denied.json?.error?.code, "AUTH_REQUIRED", `应返回 AUTH_REQUIRED：${denied.text}`);

    // 2) 无任何调用方提示的鉴权拒绝 → caller/tenant 记为 unauthenticated。
    const bare = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-2/entry/run", undefined, { token: null });
    assert.equal(bare.status, 401);
    assert.equal(bare.json?.error?.code, "AUTH_REQUIRED");

    // 3) 一笔正常调用，用于证明拒绝记录与计费/usage 的边界。
    clock.advance(1000);
    const okCall = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-2/entry/run", undefined,
      { headers: { "x-wanxing-holder": "accepted-caller", "x-wanxing-tenant": "tenant-a" } });
    assert.equal(okCall.status, 200, `正常调用失败：${okCall.text}`);

    const trace = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-2/invocations");
    assert.equal(trace.status, 200, `轨迹回查失败：${trace.text}`);
    const t = trace.json;
    assert.equal(t.summary.total, 3, "被鉴权拒绝的调用不得静默丢弃");
    assert.equal(t.summary.ok, 1);
    assert.equal(t.summary.failed, 0);
    assert.equal(t.summary.rejected, 2);
    assert.equal(t.invocations.length, 3);

    const rejectedRows = t.invocations.filter((i) => i.outcome === "rejected");
    assert.equal(rejectedRows.length, 2);
    const hinted = rejectedRows.find((i) => i.caller === "denied-caller");
    assert.ok(hinted, "带调用方提示的拒绝记录应存在并记录 caller");
    assert.equal(hinted.http_status, 401);
    assert.equal(hinted.error_code, "AUTH_REQUIRED");
    assert.equal(hinted.tenant, "tenant-z");
    assert.equal(hinted.caller_kind, "anonymous");
    assert.equal(hinted.lease_id, null, "被拒绝调用不应有租约");
    assert.equal(hinted.cost.usd, null, "被拒绝调用不应计费");
    assert.ok(Number.isFinite(hinted.started_at));
    assert.ok(Number.isFinite(hinted.ended_at));
    assert.ok(Number.isFinite(hinted.duration_ms));
    assert.ok(hinted.started_at >= deniedAt);

    const bareRow = rejectedRows.find((i) => i.caller === "unauthenticated");
    assert.ok(bareRow, "无调用方提示的拒绝记录应标注 unauthenticated");
    assert.equal(bareRow.tenant, "unauthenticated");
    assert.equal(bareRow.error_code, "AUTH_REQUIRED");
    assert.equal(bareRow.http_status, 401);

    const rejectedOnly = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-2/invocations?outcome=rejected");
    assert.equal(rejectedOnly.status, 200);
    assert.equal(rejectedOnly.json.summary.rejected, 2);
    assert.ok(rejectedOnly.json.invocations.every((i) => i.error_code === "AUTH_REQUIRED" && i.outcome === "rejected"));

    const okRow = t.invocations.find((i) => i.outcome === "ok");
    assert.ok(okRow);
    assert.equal(okRow.caller, "accepted-caller");
    assert.equal(okRow.http_status, 200);
    assert.equal(okRow.cost.usd, 0.004);

    const view = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-trace-2");
    assert.equal(view.status, 200);
    assert.equal(view.json.usage.calls_total, 1);
    assert.equal(view.json.usage.calls_rejected, 2);
    assert.equal(view.json.cost.usd, 0.004);
    assert.deepEqual(t.reconciliation, {
      scope: "all",
      usage_calls_total: 1,
      usage_cost_usd: 0.004,
      trace_accepted_calls: 1,
      trace_rejected_calls: 2,
      trace_cost_usd: 0.004,
      matches_usage: true,
    });
    return "401 AUTH_REQUIRED 拒绝调用入轨迹 outcome=rejected/error_code=AUTH_REQUIRED/caller=denied-caller 或 unauthenticated（无租约、不计费）；total=3(rejected=2,ok=1)，usage.calls_total=1/calls_rejected=2，reconciliation.matches_usage=true";
  } finally {
    await h.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const RUNNERS = {
  "acc-wx-trace-1": runScenario1,
  "acc-wx-trace-2": runScenario2,
};
const run = RUNNERS[scenario];
if (!run) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
const detail = await run();
console.log(`ok ${scenario} (fd-wanxing=${root}): ${detail}`);
