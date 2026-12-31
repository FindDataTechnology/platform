#!/usr/bin/env node
// ── us-wx-version-pin 真跑探针（fd-wanxing Runtime Plane 实现）─────────────
//
// 用法：node scripts/wanxing-version-pin-probe.mjs <fd-wanxing-root> <acc-wx-vp-1|acc-wx-vp-2>
//
// 直接加载兄弟仓 fd-wanxing 的 fleet-observer 实现（真实 Express 应用 +
// 真实 SQLite 账本 + 两个真实回环 HTTP 上游，分别代表 v1 / v2 版本）：
//   acc-wx-vp-1：workload 声明后签发绑定 v1 的调用方凭据（pinned_version=v1），
//                   提供者再发布 v2（active_version 切到 v2）；已锁凭据的调用仍落到
//                   v1 上游（响应头 X-Wanxing-Version=v1 + 响应体来自 v1 上游），
//                   未锁调用走 v2；调用轨迹 version 字段为 v1、caller_kind=workload-key、
//                   key_id 可回查。
//   acc-wx-vp-2：仍有 active 的 v1 锁定凭据时下线 v1 被拒 409 VERSION_IN_USE 并返回
//                   pinned_by；锁定调用在拒绝后仍可用（不静默切断）；吊销凭据后可下线，
//                   之后显式请求 v1 返回 410 VERSION_RETIRED 且入拒绝轨迹。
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
  console.error("usage: node scripts/wanxing-version-pin-probe.mjs <fd-wanxing-root> <acc-wx-vp-1|acc-wx-vp-2>");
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

const PLATFORM_TOKEN = "wanxing-version-pin-probe-token";

function makeClock(start = 1_800_200_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; return t; } };
}

async function makeUpstream(label) {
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
      res.end(JSON.stringify({
        ok: true,
        from: label,
        seen_version: req.headers["x-wanxing-version"] ?? null,
        echo: { method: req.method, url: req.url, body: parsed },
      }));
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
    display_name: `Version pin probe ${id}`,
    owner: "platform",
    tenant: "tenant-a",
    entry_url: entryUrl,
    requirements: { health_url: "/health", timeout_ms: 5000, concurrency: 4, replicas: 1 },
    ...extra,
  };
}

async function runScenario1() {
  const clock = makeClock();
  const upstreamV1 = await makeUpstream("v1");
  const upstreamV2 = await makeUpstream("v2");
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-version-pin-1-"));
  const h = await makeObserver(clock, tmp);
  try {
    const created = await call(h.base, "POST", "/api/fleet/v1/workloads",
      declaration("wx-vp-1", upstreamV1.base, { unit_price_usd: 0.003 }));
    assert.equal(created.status, 201, `声明 workload 失败：${created.text}`);

    // 调用方锁定 v1：签发绑定 v1 的调用方凭据。
    const issued = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-1/keys",
      { label: "pinned-consumer", tenant: "tenant-a", pinned_version: "v1" });
    assert.equal(issued.status, 201, `签发 v1 锁定凭据失败：${issued.text}`);
    const key = issued.json;
    assert.ok(key?.key && key?.key_id, "调用方凭据缺少 secret 或 key_id");
    assert.equal(key.pinned_version, "v1");
    assert.equal(key.active, true);

    // 提供者在调用方锁定 v1 之后发布 v2（active_version 切到 v2）。
    const published = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-1/versions",
      { version: "v2", entry_url: upstreamV2.base });
    assert.equal(published.status, 201, `发布 v2 失败：${published.text}`);
    assert.equal(published.json.active_version, "v2");
    assert.equal(published.json.version?.version, "v2");
    assert.equal(published.json.version?.active, true);

    // 已发布版本不可变：同 tag 不同入口应 409 VERSION_ALREADY_PUBLISHED。
    const immutable = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-1/versions",
      { version: "v2", entry_url: upstreamV1.base });
    assert.equal(immutable.status, 409, `同 tag 改入口应 409，实际 ${immutable.status}：${immutable.text}`);
    assert.equal(immutable.json?.error?.code, "VERSION_ALREADY_PUBLISHED");

    // 1) 已锁 v1 的调用：发布 v2 后仍落到 v1 上游。
    const pinnedCall = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-1/entry/run?step=pinned",
      { hello: "pinned" }, { token: key.key });
    assert.equal(pinnedCall.status, 200, `锁定 v1 的调用失败：${pinnedCall.text}`);
    assert.equal(pinnedCall.headers.get("x-wanxing-version"), "v1", "锁定调用响应头 X-Wanxing-Version 应为 v1");
    assert.equal(pinnedCall.json?.from, "v1", "锁定调用应落到 v1 上游");
    assert.equal(pinnedCall.json?.seen_version, "v1", "上游收到的 X-Wanxing-Version 应为 v1");
    assert.equal(pinnedCall.json?.echo?.body?.hello, "pinned");

    // 2) 未锁调用（平台凭据）：走新 active 版本 v2。
    clock.advance(1000);
    const platformCall = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-vp-1/entry/run?step=active",
      undefined, { headers: { "x-wanxing-holder": "platform-ops", "x-wanxing-tenant": "tenant-a" } });
    assert.equal(platformCall.status, 200, `未锁调用失败：${platformCall.text}`);
    assert.equal(platformCall.headers.get("x-wanxing-version"), "v2");
    assert.equal(platformCall.json?.from, "v2", "未锁调用应落到 v2 上游");
    assert.equal(platformCall.json?.seen_version, "v2");

    // 3) 调用轨迹：版本字段仍为 v1，且调用方凭据可回查。
    const trace = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-vp-1/invocations");
    assert.equal(trace.status, 200, `轨迹回查失败：${trace.text}`);
    const t = trace.json;
    assert.equal(t.contract, RUNTIME_CONTRACT);
    assert.equal(t.summary.total, 2);
    assert.equal(t.summary.ok, 2);
    assert.equal(t.summary.rejected, 0);

    const pinnedRow = t.invocations.find((i) => i.key_id === key.key_id);
    assert.ok(pinnedRow, "轨迹应包含锁定凭据的调用");
    assert.equal(pinnedRow.version, "v1", "调用轨迹版本字段仍应为 v1");
    assert.equal(pinnedRow.caller, "pinned-consumer");
    assert.equal(pinnedRow.caller_kind, "workload-key");
    assert.equal(pinnedRow.http_status, 200);
    assert.equal(pinnedRow.outcome, "ok");
    assert.equal(pinnedRow.cost.usd, 0.003);

    const platformRow = t.invocations.find((i) => i.caller === "platform-ops");
    assert.ok(platformRow, "轨迹应包含未锁调用");
    assert.equal(platformRow.version, "v2");
    assert.equal(platformRow.caller_kind, "platform");
    assert.equal(platformRow.http_status, 200);

    const byCaller = await call(h.base, "GET",
      "/api/fleet/v1/workloads/wx-vp-1/invocations?caller=pinned-consumer");
    assert.equal(byCaller.status, 200);
    assert.equal(byCaller.json.summary.total, 1);
    assert.equal(byCaller.json.invocations[0].version, "v1");
    assert.equal(byCaller.json.invocations[0].key_id, key.key_id);

    const versions = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-vp-1/versions");
    assert.equal(versions.status, 200, `版本列表失败：${versions.text}`);
    assert.equal(versions.json.active_version, "v2");
    const v1 = versions.json.versions.find((v) => v.version === "v1");
    const v2 = versions.json.versions.find((v) => v.version === "v2");
    assert.ok(v1 && v2, "版本列表应含 v1 与 v2");
    assert.equal(v1.active, false);
    assert.equal(v1.pinned_keys, 1, "v1 应显示 1 个锁定凭据");
    assert.equal(v2.active, true);
    assert.equal(v2.pinned_keys, 0);

    return "v1 凭据锁定后发布 v2：锁定调用走 v1 上游（X-Wanxing-Version=v1, from=v1），未锁调用走 v2；轨迹 version=v1、caller_kind=workload-key、key_id 可回查，v1 pinned_keys=1";
  } finally {
    await h.close();
    await upstreamV1.close();
    await upstreamV2.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function runScenario2() {
  const clock = makeClock();
  const upstreamV1 = await makeUpstream("v1");
  const upstreamV2 = await makeUpstream("v2");
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-version-pin-2-"));
  const h = await makeObserver(clock, tmp);
  try {
    const created = await call(h.base, "POST", "/api/fleet/v1/workloads",
      declaration("wx-vp-2", upstreamV1.base, { unit_price_usd: 0.002 }));
    assert.equal(created.status, 201, `声明 workload 失败：${created.text}`);

    const published = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-2/versions",
      { version: "v2", entry_url: upstreamV2.base });
    assert.equal(published.status, 201, `发布 v2 失败：${published.text}`);
    assert.equal(published.json.active_version, "v2");

    // 调用方仍锁定 v1。
    const issued = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-2/keys",
      { label: "pinned-v1-consumer", tenant: "tenant-a", pinned_version: "v1" });
    assert.equal(issued.status, 201, `签发 v1 锁定凭据失败：${issued.text}`);
    const key = issued.json;
    assert.equal(key.pinned_version, "v1");

    // 1) 提供者尝试下线 v1：被拒 409 VERSION_IN_USE，并列出锁定方。
    const blocked = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-2/versions/v1/retire",
      { reason: "provider wants v1 offline" });
    assert.equal(blocked.status, 409, `仍有锁定凭据时下线 v1 应被拒，实际 ${blocked.status}：${blocked.text}`);
    assert.equal(blocked.json?.error?.code, "VERSION_IN_USE");
    assert.equal(blocked.json?.error?.version, "v1");
    assert.ok(Array.isArray(blocked.json?.error?.pinned_by), "拒绝体应返回 pinned_by 锁定方清单");
    assert.equal(blocked.json.error.pinned_by.length, 1);
    assert.equal(blocked.json.error.pinned_by[0].key_id, key.key_id);
    assert.equal(blocked.json.error.pinned_by[0].label, "pinned-v1-consumer");
    assert.equal(blocked.json.error.pinned_by[0].key_prefix, key.key_prefix);

    // 下线被拒后 v1 仍在线，锁定调用仍可走 v1（不静默切断）。
    const stillThere = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-vp-2/versions");
    assert.equal(stillThere.status, 200);
    const v1Before = stillThere.json.versions.find((v) => v.version === "v1");
    assert.ok(v1Before, "v1 版本记录应仍存在");
    assert.notEqual(v1Before.status, "retired");
    assert.equal(v1Before.retired_at, null);
    assert.equal(v1Before.pinned_keys, 1);

    const pinnedCall = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-2/entry/run?step=before-retire",
      { hello: "still-v1" }, { token: key.key });
    assert.equal(pinnedCall.status, 200, `下线被拒后锁定调用仍应可用：${pinnedCall.text}`);
    assert.equal(pinnedCall.headers.get("x-wanxing-version"), "v1");
    assert.equal(pinnedCall.json?.from, "v1");

    // 2) 吊销锁定凭据后，下线 v1 才被允许。
    const revoked = await call(h.base, "POST", `/api/fleet/v1/workloads/wx-vp-2/keys/${key.key_id}/revoke`);
    assert.equal(revoked.status, 200, `吊销凭据失败：${revoked.text}`);
    assert.equal(revoked.json?.changed, true);
    assert.equal(revoked.json?.key?.active, false);
    assert.ok(revoked.json?.key?.revoked_at != null);

    clock.advance(1000);
    const retired = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-2/versions/v1/retire",
      { reason: "all pinned keys revoked" });
    assert.equal(retired.status, 200, `吊销锁定凭据后下线 v1 应成功：${retired.text}`);
    assert.equal(retired.json?.changed, true);
    assert.equal(retired.json?.version?.version, "v1");
    assert.equal(retired.json?.version?.status, "retired");
    assert.ok(retired.json?.version?.retired_at != null);

    // 3) 下线后显式请求 v1 返回 410 VERSION_RETIRED 并入拒绝轨迹。
    const afterRetire = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-vp-2/entry/run?step=retired",
      undefined, {
        headers: { "x-wanxing-holder": "late-caller", "x-wanxing-tenant": "tenant-a", "x-wanxing-version": "v1" },
      });
    assert.equal(afterRetire.status, 410, `下线后请求 v1 应 410，实际 ${afterRetire.status}：${afterRetire.text}`);
    assert.equal(afterRetire.json?.error?.code, "VERSION_RETIRED");

    // 已吊销的锁定凭据也不能再调用。
    const revokedCall = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-vp-2/entry/run?step=revoked",
      undefined, { token: key.key });
    assert.equal(revokedCall.status, 401, `已吊销凭据应 401，实际 ${revokedCall.status}：${revokedCall.text}`);
    assert.equal(revokedCall.json?.error?.code, "INVALID_CALLER_KEY");

    // active 的 v2 下线应被拒 409 VERSION_ACTIVE（版本保护仍成立）。
    const activeRetire = await call(h.base, "POST", "/api/fleet/v1/workloads/wx-vp-2/versions/v2/retire", {});
    assert.equal(activeRetire.status, 409);
    assert.equal(activeRetire.json?.error?.code, "VERSION_ACTIVE");

    const trace = await call(h.base, "GET", "/api/fleet/v1/workloads/wx-vp-2/invocations");
    assert.equal(trace.status, 200, `轨迹回查失败：${trace.text}`);
    const t = trace.json;
    assert.equal(t.summary.ok, 1, "下线前锁定调用应记为 ok");
    assert.equal(t.summary.rejected, 2, "下线后 v1 调用与撤销凭据调用应记为 rejected");
    const okRow = t.invocations.find((i) => i.outcome === "ok");
    assert.ok(okRow);
    assert.equal(okRow.version, "v1");
    assert.equal(okRow.caller, "pinned-v1-consumer");
    assert.equal(okRow.caller_kind, "workload-key");
    assert.equal(okRow.key_id, key.key_id);
    const retiredRow = t.invocations.find((i) => i.error_code === "VERSION_RETIRED");
    assert.ok(retiredRow, "下线后显式请求 v1 的拒绝应入轨迹");
    assert.equal(retiredRow.outcome, "rejected");
    assert.equal(retiredRow.http_status, 410);
    assert.equal(retiredRow.version, "v1");
    assert.equal(retiredRow.caller, "late-caller");
    assert.equal(retiredRow.lease_id, null);
    assert.equal(retiredRow.cost.usd, null);
    const invalidKeyRow = t.invocations.find((i) => i.error_code === "INVALID_CALLER_KEY");
    assert.ok(invalidKeyRow, "已吊销凭据调用应入拒绝轨迹");
    assert.equal(invalidKeyRow.outcome, "rejected");
    assert.equal(invalidKeyRow.http_status, 401);

    return "有 active 锁定凭据时 retire v1=409 VERSION_IN_USE（pinned_by 含 key_id/label/key_prefix）且锁定调用仍走 v1；吊销后 retire v1=200，v1 调用=410 VERSION_RETIRED 入拒绝轨迹，active v2 retire=409 VERSION_ACTIVE";
  } finally {
    await h.close();
    await upstreamV1.close();
    await upstreamV2.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const RUNNERS = {
  "acc-wx-vp-1": runScenario1,
  "acc-wx-vp-2": runScenario2,
};
const run = RUNNERS[scenario];
if (!run) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
const detail = await run();
console.log(`ok ${scenario} (fd-wanxing=${root}): ${detail}`);