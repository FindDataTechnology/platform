#!/usr/bin/env node
// ── us-wx-deploy-serve 真跑探针（fd-wanxing Runtime Plane 实现）──────────────
//
// 用法：node scripts/wanxing-deploy-serve-probe.mjs <fd-wanxing-root> [--capture-receipt <path>]
//
// 直接加载兄弟仓 fd-wanxing 的 fleet-observer 实现（真实 Express 应用 +
// 真实 SQLite 账本 + 真实回环 HTTP 上游），真跑「发布一个服务并等待驻留」：
//   1. 声明 workload（发布服务）→ 服务 online，默认 listing=unlisted；
//   2. 等待健康探针自动跑出 healthy（驻留由周期探针确认，不手工伪造）；
//   3. 上架提交 + 审核通过 → 服务在目录可见（entry.stable_path 与
//      auth={required:true, scheme:"Bearer", credential:"workload-key"}）；
//   4. 经统一稳定门面 /api/fleet/v1/workloads/:id/entry/* 调用：
//      持 workload key 200、平台 service token 200；无凭据 401 AUTH_REQUIRED；
//      跨 workload 凭据 401 INVALID_CALLER_KEY（鉴权不通过不产生成功调用）；
//   5. 重启 observer（同一数据根重开 SQLite）：服务仍在、仍在目录、健康恢复
//      healthy、同一调用方凭据仍可 200 调用、用量计数保留 —— 部署一次即驻留。
//
// 找不到实现、断言失败时非零退出；不读取本机凭据、不触网（仅 127.0.0.1）。
// --capture-receipt <path> 会把本次真跑结果写成带日期的部署-驻留回执 JSON。

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const rootArg = process.argv[2];
if (!rootArg) {
  console.error("usage: node scripts/wanxing-deploy-serve-probe.mjs <fd-wanxing-root> [--capture-receipt <path>]");
  process.exit(2);
}
const receiptIdx = process.argv.indexOf("--capture-receipt");
const captureReceipt = receiptIdx >= 0 ? process.argv[receiptIdx + 1] : null;
if (receiptIdx >= 0 && !captureReceipt) {
  console.error("--capture-receipt requires a path");
  process.exit(2);
}

const root = path.resolve(rootArg);
const SUBJECT_FILES = [
  "services/fleet-observer/observer.js",
  "services/fleet-observer/workload-plane.js",
  "services/fleet-observer/store.js",
];
for (const rel of SUBJECT_FILES) {
  assert.ok(existsSync(path.join(root, rel)), `fd-wanxing 实现缺失：${path.join(root, rel)}`);
}
if (!existsSync(path.join(root, "node_modules", "express", "package.json"))
  || !existsSync(path.join(root, "node_modules", "better-sqlite3", "package.json"))) {
  throw new Error(`fd-wanxing 依赖未安装（node_modules 缺 express/better-sqlite3）：${root}`);
}

const { createObserver } = await import(pathToFileURL(path.join(root, "services/fleet-observer/observer.js")).href);
const { RUNTIME_CONTRACT } = await import(pathToFileURL(path.join(root, "services/fleet-observer/workload-plane.js")).href);

const PLATFORM_TOKEN = "wanxing-deploy-serve-probe-token";
const WORKLOAD_ID = "wx-deploy-serve";
const OTHER_WORKLOAD_ID = "wx-deploy-serve-other";
const CALLER_LABEL = "deploy-serve-caller";

const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");
const fileHash = (rel) => sha256Hex(readFileSync(path.join(root, rel)));

function git(args) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function shanghaiStamp(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  return { date, captured_at: `${date}T${get("hour")}:${get("minute")}:${get("second")}+08:00` };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function makeUpstream() {
  const seen = [];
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
      const echo = { from: "upstream", ok: true, echo: { method: req.method, url: req.url, body: parsed } };
      seen.push(echo);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(echo));
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${srv.address().port}`,
    seen,
    async close() {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    },
  };
}

async function startObserver(dataRoot) {
  const obs = createObserver({
    dataRoot,
    ingestToken: PLATFORM_TOKEN,
    leaseSweepIntervalMs: 25,
    workloadHealthIntervalMs: 120,
    workloadHealthTimeoutMs: 1500,
    managedInfraIntervalMs: 3_600_000,
    alertWebhookIntervalMs: 3_600_000,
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
    display_name: `Deploy serve probe ${id}`,
    owner: "platform",
    tenant: "tenant-a",
    entry_url: entryUrl,
    requirements: { health_url: "/health", timeout_ms: 5000, concurrency: 4, replicas: 2 },
    unit_price_usd: 0.002,
    ...extra,
  };
}

async function waitHealthy(base, id, timeoutMs = 15_000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const r = await call(base, "GET", `/api/fleet/v1/workloads/${id}`);
    if (r.status === 200) {
      last = r.json;
      if (r.json?.health?.status === "healthy") return { workload: r.json, waited_ms: Date.now() - started };
    }
    await sleep(40);
  }
  throw new Error(`${id} 等待驻留超时（health=${JSON.stringify(last?.health ?? null)}）`);
}

async function catalogIds(base) {
  const r = await call(base, "GET", "/api/fleet/v1/catalog/workloads");
  assert.equal(r.status, 200, `公开目录读取失败：${r.text}`);
  assert.equal(r.json?.contract, RUNTIME_CONTRACT);
  return r.json.workloads.map((w) => w.id);
}

async function runScenario() {
  const upstream = await makeUpstream();
  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-deploy-serve-"));
  let h = await startObserver(tmp);
  try {
    // ── 1. 发布一个服务（声明即 online），默认不在公开目录 ──────────────────
    const declaredAt = Date.now();
    const created = await call(h.base, "POST", "/api/fleet/v1/workloads", declaration(WORKLOAD_ID, upstream.base));
    assert.equal(created.status, 201, `声明 workload 失败：${created.text}`);
    const published = created.json;
    assert.equal(published.status, "online", "声明后服务应为 online");
    assert.equal(published.listing.status, "unlisted", "未提交上架前 listing 应为 unlisted");
    assert.equal(published.entry.stable_path, `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry`);

    // 第二 workload 用于验证跨 workload 凭据被拒（不提交上架，不进目录）。
    const other = await call(h.base, "POST", "/api/fleet/v1/workloads", declaration(OTHER_WORKLOAD_ID, upstream.base));
    assert.equal(other.status, 201, `第二个 workload 声明失败：${other.text}`);

    // 发布后尚未审核，公开目录不可见。
    const visibleBeforeApproval = (await catalogIds(h.base)).includes(WORKLOAD_ID);
    assert.equal(visibleBeforeApproval, false, "未审核通过前不得出现在公开目录");

    // ── 2. 等待驻留：健康探针自动把服务探成 healthy ─────────────────────────
    const residency = await waitHealthy(h.base, WORKLOAD_ID);
    assert.equal(residency.workload.status, "online");
    assert.equal(residency.workload.health.status, "healthy");
    assert.equal(residency.workload.health.reason, null);
    assert.ok(Number.isFinite(residency.workload.health.probed_at) && residency.workload.health.probed_at >= declaredAt,
      "health.probed_at 应为本次驻留探针的真实时间戳");

    // ── 3. 上架提交 + 审核通过 → 服务在目录可见 ─────────────────────────────
    const submitted = await call(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/submit`, {
      description: "deploy-serve 探针：一次声明即驻留的 agent 服务",
      category: "agent-service",
      calling_method: "POST /api/fleet/v1/workloads/wx-deploy-serve/entry/run",
      playground_enabled: false,
    });
    assert.equal(submitted.status, 200, `上架提交失败：${submitted.text}`);
    assert.equal(submitted.json.listing.status, "pending");
    assert.equal((await catalogIds(h.base)).includes(WORKLOAD_ID), false, "pending 阶段公开目录不可见");

    const approved = await call(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/listing/approve`, {});
    assert.equal(approved.status, 200, `上架审核通过失败：${approved.text}`);
    assert.equal(approved.json.listing.status, "approved");

    const catalog = await call(h.base, "GET", `/api/fleet/v1/catalog/workloads/${WORKLOAD_ID}`);
    assert.equal(catalog.status, 200, `目录读取失败：${catalog.text}`);
    const entry = catalog.json.workload;
    assert.equal(entry.id, WORKLOAD_ID);
    assert.equal(entry.status, "online");
    assert.equal(entry.listing.status, "approved");
    assert.equal(entry.entry.stable_path, `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry`);
    assert.deepEqual(entry.entry.auth, { required: true, scheme: "Bearer", credential: "workload-key" });
    assert.equal(entry.health.status, "healthy");
    assert.ok((await catalogIds(h.base)).includes(WORKLOAD_ID), "approved + online 服务应出现在公开目录");

    // ── 4. 凭据即门面：签发调用方凭据后经统一稳定入口调用 ───────────────────
    const issued = await call(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/keys`, {
      label: CALLER_LABEL, tenant: "tenant-a",
    });
    assert.equal(issued.status, 201, `签发调用方凭据失败：${issued.text}`);
    const key = issued.json;
    assert.ok(key?.key?.startsWith("wxk_") && key?.key_id, "调用方凭据缺少 wxk_ secret 或 key_id");

    const otherKeyIssued = await call(h.base, "POST", `/api/fleet/v1/workloads/${OTHER_WORKLOAD_ID}/keys`, {
      label: "other-workload-caller", tenant: "tenant-a",
    });
    assert.equal(otherKeyIssued.status, 201, `第二个 workload 签发凭据失败：${otherKeyIssued.text}`);
    const otherKey = otherKeyIssued.json;

    const withKey = await call(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry/run`, { hello: "deploy-serve" }, { token: key.key });
    assert.equal(withKey.status, 200, `持调用方凭据经稳定门面调用失败：${withKey.text}`);
    assert.equal(withKey.json?.from, "upstream");
    assert.deepEqual(withKey.json.echo, { method: "POST", url: "/run", body: { hello: "deploy-serve" } });
    assert.equal(withKey.headers.get("x-wanxing-workload"), WORKLOAD_ID);
    assert.ok(withKey.headers.get("x-wanxing-lease-id"), "入口调用应带租约");
    assert.ok(withKey.headers.get("x-wanxing-invocation-id"), "入口调用应落调用记录");

    const noAuth = await call(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry/run`, { hello: "no-auth" }, { token: null });
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.json?.error?.code, "AUTH_REQUIRED");

    const crossKey = await call(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry/run`, { hello: "cross" }, { token: otherKey.key });
    assert.equal(crossKey.status, 401);
    assert.equal(crossKey.json?.error?.code, "INVALID_CALLER_KEY");

    const withPlatform = await call(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry/run`, { hello: "platform" },
      { headers: { "x-wanxing-holder": "platform-ops", "x-wanxing-tenant": "tenant-a" } });
    assert.equal(withPlatform.status, 200, `平台 token 经稳定门面调用失败：${withPlatform.text}`);
    assert.equal(withPlatform.json?.from, "upstream");

    const usageBeforeRestart = (await call(h.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}`)).json.usage;
    assert.equal(usageBeforeRestart.calls_total, 2, "两次成功入口调用应计 2 次");
    assert.equal(usageBeforeRestart.calls_rejected, 2, "两次拒绝调用应计 rejected 2 次");

    // ── 5. 重启 observer：部署一次即驻留（同一数据根、同一凭据继续可用）──────
    await h.close();
    h = await startObserver(tmp);

    const afterRestartView = await call(h.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}`);
    assert.equal(afterRestartView.status, 200, "重启后 workload 应仍存在（驻留）");
    assert.equal(afterRestartView.json.status, "online");
    assert.equal(afterRestartView.json.listing.status, "approved");
    const afterRestartCatalogIds = await catalogIds(h.base);
    assert.ok(afterRestartCatalogIds.includes(WORKLOAD_ID), "重启后服务仍应在公开目录可见");

    const restartResidency = await waitHealthy(h.base, WORKLOAD_ID);
    assert.equal(restartResidency.workload.status, "online");
    assert.equal(restartResidency.workload.health.status, "healthy");

    const afterRestartCall = await call(h.base, "POST", `/api/fleet/v1/workloads/${WORKLOAD_ID}/entry/run`, { hello: "after-restart" }, { token: key.key });
    assert.equal(afterRestartCall.status, 200, `重启后同一调用方凭据应仍可经门面调用：${afterRestartCall.text}`);
    assert.equal(afterRestartCall.json?.from, "upstream");

    const usageAfterRestart = (await call(h.base, "GET", `/api/fleet/v1/workloads/${WORKLOAD_ID}`)).json.usage;
    assert.equal(usageAfterRestart.calls_total, 3, "重启前后成功调用计数应连续（3 次）");
    assert.equal(usageAfterRestart.calls_rejected, 2);

    const stamp = shanghaiStamp();
    const receipt = {
      schema: "wanxing-deploy-serve-receipt/v1",
      story: "us-wx-deploy-serve",
      scenario: "acc-wx-5",
      date: stamp.date,
      captured_at: stamp.captured_at,
      subject: {
        repo: "fd-wanxing",
        commit: git(["rev-parse", "HEAD"]),
        commit_date: git(["log", "-1", "--format=%ci"]),
        commit_subject: git(["log", "-1", "--format=%s"]),
        file_hashes: Object.fromEntries(SUBJECT_FILES.map((rel) => [rel, fileHash(rel)])),
      },
      scenarios: ["acc-wx-5"],
      verdict: {
        published: {
          workload_id: WORKLOAD_ID,
          kind: published.kind,
          status: published.status,
          listing_status: published.listing.status,
          entry_stable_path: published.entry.stable_path,
        },
        residency: {
          health_status: residency.workload.health.status,
          health_reason: residency.workload.health.reason,
          probed_at: residency.workload.health.probed_at,
          waited_ms: residency.waited_ms,
        },
        catalog: {
          visible_before_approval: visibleBeforeApproval,
          visible_after_approval: true,
          listing_status: entry.listing.status,
          status: entry.status,
          entry_stable_path: entry.entry.stable_path,
          entry_auth: entry.entry.auth,
          health_status: entry.health.status,
        },
        facade: {
          with_workload_key: {
            status: withKey.status,
            caller: CALLER_LABEL,
            caller_kind: "workload-key",
            key_id: key.key_id,
            lease_id: withKey.headers.get("x-wanxing-lease-id"),
            invocation_id: withKey.headers.get("x-wanxing-invocation-id"),
            upstream_echo_ok: withKey.json?.from === "upstream",
          },
          without_credential: { status: noAuth.status, error_code: noAuth.json?.error?.code ?? null },
          cross_workload_key: { status: crossKey.status, error_code: crossKey.json?.error?.code ?? null },
          with_platform_token: { status: withPlatform.status, caller_kind: "platform" },
        },
        restart_residency: {
          workload_persisted: true,
          status: afterRestartView.json.status,
          listing_status: afterRestartView.json.listing.status,
          catalog_visible: true,
          health_status: restartResidency.workload.health.status,
          same_credential_status: afterRestartCall.status,
          usage_calls_total: usageAfterRestart.calls_total,
          usage_calls_rejected: usageAfterRestart.calls_rejected,
          key_id: key.key_id,
        },
      },
    };

    if (captureReceipt) {
      mkdirSync(path.dirname(path.resolve(captureReceipt)), { recursive: true });
      writeFileSync(path.resolve(captureReceipt), `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
    }

    return {
      receipt,
      summary: `发布 ${WORKLOAD_ID} 即 online → 等待探针 healthy(${residency.waited_ms}ms) → 目录可见(approved) → `
        + `统一门面凭 workload-key 200/平台 token 200、无凭据 401 AUTH_REQUIRED、跨 workload 凭据 401 INVALID_CALLER_KEY → `
        + `重启后仍 online/healthy/目录可见、同一凭据仍 200、calls_total=${usageAfterRestart.calls_total}`
        + `${captureReceipt ? `；回执已写 ${captureReceipt}` : ""}`,
    };
  } finally {
    await h.close();
    await upstream.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const { summary } = await runScenario();
console.log(`ok acc-wx-5 (fd-wanxing=${root}): ${summary}`);
