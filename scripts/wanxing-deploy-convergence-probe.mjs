#!/usr/bin/env node
// ── us-wxr-deploy-convergence 真跑探针（fd-wanxing fleet-observer / wanxing-facade / import）──
//
// 用法：node scripts/wanxing-deploy-convergence-probe.mjs <fd-wanxing-root> <A1|A2>
//
// 判据（product-blueprints/wanxing-runtime.yaml → us-wxr-deploy-convergence）：
//   A1：Given 旧的 SQLite 数据目录；When 新版本启动；Then 历史数据可读并迁入 PG
//       （role/db 逻辑隔离），重启后读数不回退。
//       → 用真实 fd-wanxing SQLite 账本（observer/facade store）在旧数据目录写入历史行
//         → 跑新版本自带的迁移脚本 scripts/import-wanxing-pg.mjs 把历史数据迁入临时
//           PostgreSQL 集群（role=wanxing / database=wanxing_probe / schema
//           facade+observer+stats 逻辑隔离，public schema 不落表）
//         → 以 WANXING_PG_URI 启动「新版本」observer（真实 Express 应用）经 PG 读回
//           历史事件与设备 → 重启（第二个全新 Node 进程）读数不回退
//         → 旧 SQLite 目录在兼容期内仍可读（WANXING_BACKEND=sqlite）。
//   A2：Given 依赖（PG/上游）不可用；When 探针请求 /healthz 与 /readyz；Then liveness
//       仍 200，readiness 返回 503；/metrics 暴露 lease/queue 计数。
//       → 第 1 段（依赖不可用）：PG 端口不可达 + 上游 registry 不可达 → 新版本仍能启动并
//         服务探针：/healthz=200、/readyz=503（reasons 点名 store/stats_store/registry）、
//         /metrics=200（Prometheus 文本 up=1 ready=0；存储降级时不伪造 lease/queue 数值）。
//       → 第 2 段（依赖可用且有租约与排队）：同一版本以 WANXING_PG_URI 连临时 PG →
//         造 1 条活跃租约 + 两 cell 排队快照（最新快照口径合计 5）→ /readyz=200、
//         /metrics 暴露 wanxing_active_leases 1 与 wanxing_queue_depth 5。
//
// 真实依赖：本机 PostgreSQL 服务端二进制（initdb/pg_ctl，macOS Homebrew 或 PATH，可用
// PG_BIN 指定 bin 目录）。能力缺失/依赖缺失/断言失败一律具名非零退出，不 skip、不触网、
// 不读本机凭据。

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const rootArg = process.argv[2];
const scenario = process.argv[3];
if (!rootArg || !scenario) {
  console.error("usage: node scripts/wanxing-deploy-convergence-probe.mjs <fd-wanxing-root> <A1|A2>");
  process.exit(2);
}
const root = path.resolve(rootArg);
const story = "us-wxr-deploy-convergence";
const TOKEN = "wanxing-deploy-convergence-probe-token";
const NOW = Date.UTC(2026, 11, 30, 4, 0, 0); // fixed deterministic clock
const AGENT = "packs-probe-deploy";

class ProbeFailure extends Error {}
const fail = (msg) => { throw new ProbeFailure(msg); };

function run(cmd, args, { timeout = 120_000, ...opts } = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout, ...opts });
  if (r.error) throw new Error(`${path.basename(cmd)} 启动失败：${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(`${path.basename(cmd)} ${args.slice(0, 3).join(" ")}… 退出码 ${r.status}：${`${r.stderr || ""}${r.stdout || ""}`.slice(-800)}`);
  }
  return r;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

// PostgreSQL 服务端二进制：PATH 与常见 Homebrew / Debian 目录。
function pgTool(name) {
  const dirs = [process.env.PG_BIN, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].filter(Boolean);
  const suffixes = ["", "-17", "-16", "-15", "-14", "-19"];
  for (const dir of dirs) for (const sfx of suffixes) {
    const p = path.join(dir, `${name}${sfx}`);
    if (existsSync(p)) return p;
  }
  try {
    for (const ver of readdirSync("/usr/lib/postgresql")) {
      const p = path.join("/usr/lib/postgresql", ver, "bin", name);
      if (existsSync(p)) return p;
    }
  } catch { /* not a Debian layout */ }
  return null;
}

function checkImplementation() {
  const required = [
    "services/fleet-observer/store.js",
    "services/fleet-observer/observer.js",
    "services/wanxing-facade/store.js",
    "lib/pg-env.js",
    "lib/pg-sync.js",
    "scripts/sql/fleet-observer.sql",
    "scripts/sql/wanxing-facade.sql",
    "scripts/import-wanxing-pg.mjs",
    "node_modules/pg/package.json",
    "node_modules/express/package.json",
    "node_modules/better-sqlite3/package.json",
  ];
  const missing = required.filter((rel) => !existsSync(path.join(root, rel)));
  if (missing.length) fail(`fd-wanxing 检出缺部署面收敛实现/依赖：${missing.join(", ")}（root=${root}）`);
}

async function startEphemeralPg() {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    fail("本探针需以普通用户起临时 PostgreSQL（initdb 拒绝 root 运行）");
  }
  const initdb = pgTool("initdb");
  const pgCtl = pgTool("pg_ctl");
  if (!initdb || !pgCtl) {
    fail("找不到 PostgreSQL 服务端二进制 initdb/pg_ctl（安装本地 PostgreSQL，或设 PG_BIN 指向其 bin 目录）");
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), "wanxing-pg-probe-"));
  const data = path.join(dir, "data");
  const port = await freePort();
  try {
    run(initdb, ["-D", data, "-U", "postgres", "--auth=trust", "-E", "UTF8", "--locale=C"]);
    run(pgCtl, ["-D", data, "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1`, "-l", path.join(dir, "pg.log"), "-w", "start"], { timeout: 60_000 });
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`临时 PostgreSQL 起不来：${e.message}`);
  }
  return {
    port,
    async stop() {
      try { run(pgCtl, ["-D", data, "-m", "fast", "stop"], { timeout: 60_000 }); } catch { /* best-effort */ }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const pgForRoot = () => createRequire(path.join(root, "package.json"))("pg");

async function query(uri, sql, params = []) {
  const { Client } = pgForRoot();
  const c = new Client({ connectionString: uri });
  await c.connect();
  try { return (await c.query(sql, params)).rows; } finally { await c.end(); }
}

// 逻辑隔离：role=wanxing / database=wanxing_probe / schema=facade+observer+stats。
async function provisionLogicalDb(port) {
  const { Client } = pgForRoot();
  const admin = new Client({ connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres` });
  await admin.connect();
  try {
    await admin.query("CREATE ROLE wanxing LOGIN");
    await admin.query("CREATE DATABASE wanxing_probe OWNER wanxing");
  } finally { await admin.end(); }
  const uri = `postgresql://wanxing@127.0.0.1:${port}/wanxing_probe`;
  const owner = new Client({ connectionString: uri });
  await owner.connect();
  try {
    await owner.query("CREATE SCHEMA facade; CREATE SCHEMA observer; CREATE SCHEMA stats;");
  } finally { await owner.end(); }
  return uri;
}

// 旧 SQLite 数据目录：用 fd-wanxing 真实 SQLite 账本写入历史行（SQLite 模式由
// WANXING_BACKEND=sqlite 强制；目录放在 HOME 下不走 tmp，避免 PG 探测抢走后端）。
async function seedLegacySqlite(legacyDir) {
  process.env.WANXING_BACKEND = "sqlite";
  try {
    const { createEventStore } = await import(pathToFileURL(path.join(root, "services/fleet-observer/store.js")).href);
    const { createWanxingStore } = await import(pathToFileURL(path.join(root, "services/wanxing-facade/store.js")).href);
    const events = [
      { id: "probe-evt-1", source: "runner:probe", agent: AGENT, runner: "probe-runner", kind: "turn_started", ts: NOW - 3000, trace_id: "probe-trace-1", payload: {} },
      { id: "probe-evt-2", source: "runner:probe", agent: AGENT, runner: "probe-runner", kind: "turn_ended", ts: NOW - 2000, trace_id: "probe-trace-1", payload: { duration_ms: 420 } },
      { id: "probe-evt-3", source: "runner:probe", agent: AGENT, runner: "probe-runner", kind: "runner_stats", ts: NOW - 1000, trace_id: null, payload: {} },
    ];
    const ev = createEventStore({ file: path.join(legacyDir, "fleet-events.db") });
    ev.insertMany(events, NOW);
    ev.metaSet("probe_meta", "v1");
    ev.close();
    const facade = createWanxingStore({ file: path.join(legacyDir, "wanxing.db") });
    facade.deviceUpsert({ runnerId: "probe-runner", ownerEmail: "probe@x.com", name: "Probe Runner", tokenHash: "probe-token-hash", now: NOW });
    facade.close();
    return { eventIds: events.map((e) => e.id).sort() };
  } finally {
    delete process.env.WANXING_BACKEND;
  }
}

function runImport(legacyDir, uri) {
  const env = { ...process.env, WANXING_PG_URI: uri, WANXING_ALLOW_PG_IN_TESTS: "1" };
  delete env.WANXING_BACKEND;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["scripts/import-wanxing-pg.mjs", "--sqlite-dir", legacyDir], {
    cwd: root, encoding: "utf8", timeout: 180_000, env,
  });
  if (r.status !== 0) {
    fail(`scripts/import-wanxing-pg.mjs 退出码 ${r.status}：${`${r.stderr || ""}${r.stdout || ""}`.trim().slice(-600)}`);
  }
  return r.stdout;
}

// 「新版本启动」：全新 Node 进程里以 WANXING_PG_URI 起真实 observer（真实 Express + PG store），
// 经 HTTP 读回历史事件时间线与 facade 设备行，然后退出——第二个进程即「重启」。
function bootNewVersionOnce(legacyDir, uri) {
  const obsUrl = pathToFileURL(path.join(root, "services/fleet-observer/observer.js")).href;
  const facadeUrl = pathToFileURL(path.join(root, "services/wanxing-facade/store.js")).href;
  const code = `
import fs from "node:fs";
import http from "node:http";
const { createObserver } = await import(${JSON.stringify(obsUrl)});
const { createWanxingStore } = await import(${JSON.stringify(facadeUrl)});
const obs = createObserver({
  dataRoot: ${JSON.stringify(legacyDir)},
  ingestToken: ${JSON.stringify(TOKEN)},
  now: () => ${NOW},
  registryUrl: "",
});
const srv = http.createServer(obs.app);
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + srv.address().port;
const health = await fetch(base + "/healthz");
const tl = await fetch(base + "/api/fleet/v1/agents/" + ${JSON.stringify(AGENT)} + "/timeline", {
  headers: { authorization: "Bearer " + ${JSON.stringify(TOKEN)} },
});
const body = await tl.json();
const facade = createWanxingStore({ file: ${JSON.stringify(path.join(legacyDir, "wanxing.db"))} });
const device = facade.deviceByTokenHash("probe-token-hash");
facade.close();
fs.writeSync(1, JSON.stringify({
  healthz: health.status,
  timelineStatus: tl.status,
  eventIds: (body.events || []).map((e) => e.id).sort(),
  deviceOwner: device?.owner_email ?? null,
}) + "\\n");
srv.closeAllConnections?.();
await new Promise((r) => srv.close(r));
obs.close?.();
process.exit(0);
`;
  const env = { ...process.env, WANXING_PG_URI: uri, WANXING_ALLOW_PG_IN_TESTS: "1" };
  delete env.WANXING_BACKEND;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: root, encoding: "utf8", timeout: 120_000, env,
  });
  if (r.status !== 0) {
    fail(`新版本启动失败（PG 后端）退出码 ${r.status}：${`${r.stderr || ""}${r.stdout || ""}`.trim().slice(-700)}`);
  }
  const line = String(r.stdout).trim().split("\n").filter(Boolean).pop();
  try { return JSON.parse(line); } catch { fail(`新版本启动输出不可解析：${String(line).slice(0, 200)}`); }
}

async function runA1() {
  const legacyDir = mkdtempSync(path.join(os.homedir(), ".wanxing-deploy-probe-"));
  const pg = await startEphemeralPg();
  try {
    const uri = await provisionLogicalDb(pg.port);
    const seeded = await seedLegacySqlite(legacyDir);
    runImport(legacyDir, uri);

    // 逻辑隔离：迁移落 role=wanxing / db=wanxing_probe / schema facade+observer+stats，public 零表。
    const who = await query(uri, "SELECT current_user AS u, current_database() AS d");
    assert.equal(who[0].u, "wanxing");
    assert.equal(who[0].d, "wanxing_probe");
    const schemaTables = await query(uri, "SELECT schemaname AS s, count(*)::int AS n FROM pg_tables WHERE schemaname IN ('facade','observer','stats') GROUP BY 1 ORDER BY 1");
    for (const s of ["facade", "observer", "stats"]) {
      const row = schemaTables.find((r) => r.s === s);
      if (!row || row.n < 1) fail(`PG 逻辑隔离断：schema ${s} 没有迁移出的表`);
    }
    const pub = await query(uri, "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'");
    if (pub[0].n !== 0) fail(`PG 逻辑隔离断：public schema 出现 ${pub[0].n} 张表（应全部落 facade/observer/stats）`);
    const pgEvents = await query(uri, "SELECT id FROM observer.events WHERE id LIKE 'probe-evt-%' ORDER BY id");
    assert.deepEqual(pgEvents.map((r) => r.id), seeded.eventIds, "迁移后的 observer.events 应与旧库历史行一致");
    const pgDevices = await query(uri, "SELECT runner_id FROM facade.wanxing_devices WHERE token_hash = 'probe-token-hash'");
    assert.equal(pgDevices.length, 1, "迁移后的 facade.wanxing_devices 应含旧库设备行");

    // 新版本启动 → 历史数据可读；重启（全新进程）→ 读数不回退。
    const first = bootNewVersionOnce(legacyDir, uri);
    assert.equal(first.healthz, 200, `新版本 /healthz 应 200，实际 ${first.healthz}`);
    assert.equal(first.timelineStatus, 200, `新版本时间线应 200，实际 ${first.timelineStatus}`);
    assert.deepEqual(first.eventIds, seeded.eventIds, "新版本经 PG 应读回全部历史事件");
    assert.equal(first.deviceOwner, "probe@x.com", "新版本经 PG 应读回历史设备行");
    const second = bootNewVersionOnce(legacyDir, uri);
    assert.deepEqual(second, first, "重启后读数不回退（两次启动读到的历史数据应一致）");

    // 旧库读取兼容期：SQLite 目录仍可只读打开并读出历史行。
    process.env.WANXING_BACKEND = "sqlite";
    let sqliteCount = 0;
    try {
      const { createEventStore } = await import(pathToFileURL(path.join(root, "services/fleet-observer/store.js")).href);
      const ev = createEventStore({ file: path.join(legacyDir, "fleet-events.db") });
      sqliteCount = ev.rawSince(0).filter((e) => String(e.id).startsWith("probe-evt-")).length;
      ev.close();
    } finally {
      delete process.env.WANXING_BACKEND;
    }
    if (sqliteCount !== seeded.eventIds.length) fail(`旧 SQLite 目录兼容期读不到历史行（读到 ${sqliteCount} 行，应 ${seeded.eventIds.length}）`);

    return `旧 SQLite → PG（role=wanxing/db=wanxing_probe/schema facade+observer+stats，public 零表）迁移 ${seeded.eventIds.length} 事件 + 1 设备；新版本经 PG 读回一致、重启不回退、旧库仍可读`;
  } finally {
    await pg.stop();
    rmSync(legacyDir, { recursive: true, force: true });
  }
}

function prometheusHasCounter(text, nameRe) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#"));
  for (const line of lines) {
    const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{[^}]*\})?\s+(\S+)$/.exec(line.trim());
    if (!m) continue;
    if (!nameRe.test(m[1])) continue;
    if (/^[+-]?(?:\d+\.?\d*(?:[eE][+-]?\d+)?|NaN|\+Inf|-Inf)$/.test(m[2])) return true;
  }
  return false;
}

// 把 fd-wanxing 的三份幂等 DDL 落到临时 PG（空库建 schema + 表；与迁移脚本用的 DDL 相同）。
async function applySchemaDdl(uri) {
  const { Client } = pgForRoot();
  const c = new Client({ connectionString: uri });
  await c.connect();
  try {
    for (const rel of ["scripts/sql/fleet-observer.sql", "scripts/sql/fleet-stats.sql", "scripts/sql/wanxing-facade.sql"]) {
      await c.query(readFileSync(path.join(root, rel), "utf8"));
    }
  } finally { await c.end(); }
}

// A2 第 2 段：全新 Node 进程以临时 PG 起同一版本 observer（真实 Express + PG store），
// 经真实 HTTP 写 1 条活跃租约 + 两 cell 的排队快照（a 的更新快照 4 覆盖旧 2，b 为 1），
// 再抓 /readyz 与 /metrics 原文回来断言。
function bootHealthyMetricsOnce(healthyDir, uri) {
  const obsUrl = pathToFileURL(path.join(root, "services/fleet-observer/observer.js")).href;
  const code = `
import http from "node:http";
const { createObserver } = await import(${JSON.stringify(obsUrl)});
const obs = createObserver({
  dataRoot: ${JSON.stringify(healthyDir)},
  ingestToken: ${JSON.stringify(TOKEN)},
  registryUrl: "",
  now: () => ${NOW},
});
const srv = http.createServer(obs.app);
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + srv.address().port;
const auth = { authorization: "Bearer " + ${JSON.stringify(TOKEN)}, "content-type": "application/json" };
const out = {};
out.healthz = (await fetch(base + "/healthz")).status;
out.workload = (await fetch(base + "/api/fleet/v1/workloads", { method: "POST", headers: auth, body: JSON.stringify({
  id: "wx-metrics", kind: "agent-service", display_name: "Metrics Demo", owner: "platform", tenant: "tenant-a",
  entry_url: "http://127.0.0.1:1/", requirements: { health_url: "/health", timeout_ms: 5000, concurrency: 4, replicas: 1 },
}) })).status;
out.lease = (await fetch(base + "/api/fleet/v1/leases", { method: "POST", headers: auth, body: JSON.stringify({
  workload_id: "wx-metrics", tenant: "tenant-a", holder: "runner-1", ttl_ms: 60000,
}) })).status;
const ev = (id, agent, queued, ts) => ({ id, source: "cell-sampler", agent, runner: null, kind: "cell_stats", ts, payload: { executions: { running: 0, queued } } });
out.ingest = (await fetch(base + "/ingest", { method: "POST", headers: auth, body: JSON.stringify({ events: [
  ev("probe-cell-a-1", "cell:a@x.test", 2, ${NOW} - 20000),
  ev("probe-cell-b-1", "cell:b@x.test", 1, ${NOW} - 19000),
  ev("probe-cell-a-2", "cell:a@x.test", 4, ${NOW} - 10000),
] }) })).status;
out.readyz = (await fetch(base + "/readyz")).status;
const m = await fetch(base + "/metrics");
out.metrics = m.status;
out.contentType = m.headers.get("content-type") ?? "";
out.text = await m.text();
process.stdout.write(JSON.stringify(out) + "\\n");
srv.closeAllConnections?.();
await new Promise((r) => srv.close(r));
obs.close?.();
process.exit(0);
`;
  const env = { ...process.env, WANXING_PG_URI: uri, WANXING_ALLOW_PG_IN_TESTS: "1" };
  delete env.WANXING_BACKEND;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: root, encoding: "utf8", timeout: 120_000, env,
  });
  if (r.status !== 0) {
    fail(`A2 正常依赖段启动/造数失败，退出码 ${r.status}：${`${r.stderr || ""}${r.stdout || ""}`.trim().slice(-700)}`);
  }
  const line = String(r.stdout).trim().split("\n").filter(Boolean).pop();
  try { return JSON.parse(line); } catch { fail(`A2 正常依赖段输出不可解析：${String(line).slice(0, 200)}`); }
}

async function runA2() {
  // ── 第 1 段：依赖（PG 端口不可达 + 上游 registry 不可达）不可用 ──────────────
  const legacyDir = mkdtempSync(path.join(os.homedir(), ".wanxing-deploy-probe-"));
  const closedPort = await freePort(); // 无监听端口 = 依赖不可达
  process.env.WANXING_PG_URI = `postgresql://wanxing@127.0.0.1:${closedPort}/wanxing_probe`;
  process.env.WANXING_ALLOW_PG_IN_TESTS = "1";
  delete process.env.WANXING_BACKEND;
  try {
    const { createObserver } = await import(pathToFileURL(path.join(root, "services/fleet-observer/observer.js")).href);
    let obs;
    try {
      obs = createObserver({
        dataRoot: legacyDir,
        ingestToken: TOKEN,
        registryUrl: `http://127.0.0.1:${closedPort}`,
        now: () => NOW,
      });
    } catch (e) {
      fail(`依赖（PG/上游）不可用时新版本启动即崩溃（createObserver 抛错：${String(e?.message ?? e).slice(0, 200)}），/healthz 无法保持 200、/readyz 无法反映依赖`);
    }
    const srv = http.createServer(obs.app);
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    try {
      const health = await fetch(base + "/healthz");
      if (health.status !== 200) fail(`/healthz=${health.status}（依赖不可用时 liveness 应仍 200）`);
      const ready = await fetch(base + "/readyz");
      if (ready.status !== 503) fail(`/readyz=${ready.status}（依赖不可用时 readiness 应返回 503）`);
      const readyBody = await ready.json().catch(() => null);
      const reasons = Array.isArray(readyBody?.reasons) ? readyBody.reasons.map(String) : [];
      for (const dep of ["store:", "stats_store:", "registry:"]) {
        if (!reasons.some((r) => r.startsWith(dep))) {
          fail(`/readyz 503 的 reasons 未点名依赖 ${dep}（实际：${JSON.stringify(reasons).slice(0, 300)}）`);
        }
      }
      const metrics = await fetch(base + "/metrics");
      if (metrics.status !== 200) fail(`/metrics=${metrics.status}（依赖不可用时也要能抓，应 200）`);
      const ct = metrics.headers.get("content-type") ?? "";
      if (!/text\/plain/i.test(ct)) fail(`/metrics content-type=${ct}（应为 text/plain 的 Prometheus 文本）`);
      const text = await metrics.text();
      if (!/^wanxing_observer_up 1$/m.test(text)) fail(`降级时 /metrics 未给 wanxing_observer_up 1：${text.slice(0, 300)}`);
      if (!/^wanxing_observer_ready 0$/m.test(text)) fail(`降级时 /metrics 未给 wanxing_observer_ready 0：${text.slice(0, 300)}`);
      if (prometheusHasCounter(text, /lease/i) || prometheusHasCounter(text, /queue/i)) {
        fail("存储降级时 /metrics 不得把 lease/queue 计数写死成 0 冒充成功（应缺省，由 observer_ready 0 + /readyz reasons 表达）");
      }
    } finally {
      srv.closeAllConnections?.();
      await new Promise((r) => srv.close(r));
      obs.close?.();
    }
  } finally {
    delete process.env.WANXING_PG_URI;
    delete process.env.WANXING_ALLOW_PG_IN_TESTS;
    rmSync(legacyDir, { recursive: true, force: true });
  }

  // ── 第 2 段：依赖可用（真实临时 PG）且有活跃租约与排队 ────────────────────────
  const healthyDir = mkdtempSync(path.join(os.homedir(), ".wanxing-deploy-probe-"));
  const pg = await startEphemeralPg();
  try {
    const uri = await provisionLogicalDb(pg.port);
    await applySchemaDdl(uri);
    const r = bootHealthyMetricsOnce(healthyDir, uri);
    assert.equal(r.healthz, 200, `正常依赖 /healthz 应 200，实际 ${r.healthz}`);
    assert.equal(r.workload, 201, `造数：声明 workload 应 201，实际 ${r.workload}`);
    assert.equal(r.lease, 201, `造数：申请租约应 201，实际 ${r.lease}`);
    assert.equal(r.ingest, 200, `造数：/ingest 写入 cell_stats 应 200，实际 ${r.ingest}`);
    assert.equal(r.readyz, 200, `依赖可用时 /readyz 应 200（恢复路径），实际 ${r.readyz}`);
    assert.equal(r.metrics, 200, `/metrics 应 200，实际 ${r.metrics}`);
    if (!/text\/plain/i.test(r.contentType ?? "")) fail(`正常依赖 /metrics content-type=${r.contentType}（应为 text/plain）`);
    const text = String(r.text ?? "");
    if (!prometheusHasCounter(text, /lease/i)) fail(`/metrics 未暴露 lease 计数（Prometheus 数值行）：${text.slice(0, 400)}`);
    if (!prometheusHasCounter(text, /queue/i)) fail(`/metrics 未暴露 queue 计数（Prometheus 数值行）：${text.slice(0, 400)}`);
    if (!/^wanxing_active_leases 1$/m.test(text)) fail(`/metrics 未给出 wanxing_active_leases 1（1 条活跃租约）`);
    if (!/^wanxing_queue_depth 5$/m.test(text)) fail(`/metrics 未给出 wanxing_queue_depth 5（最新 cell_stats 快照：a→4 + b→1）`);
    return "依赖不可用（PG 端口不可达+上游 registry 不可达）：新版本仍可启动，/healthz=200、/readyz=503（reasons 点名 store/stats_store/registry）、/metrics=200（up=1 ready=0，不伪造 lease/queue 数值）；依赖可用且有租约/排队（临时 PG + 1 活跃租约 + 排队 5）：/readyz=200、/metrics 暴露 wanxing_active_leases 1 与 wanxing_queue_depth 5";
  } finally {
    await pg.stop();
    rmSync(healthyDir, { recursive: true, force: true });
  }
}

try {
  checkImplementation();
  let summary;
  if (scenario === "A1") summary = await runA1();
  else if (scenario === "A2") summary = await runA2();
  else fail(`unknown scenario ${scenario}（仅 A1|A2）`);
  console.log(`ok ${scenario} (fd-wanxing=${root}): ${summary}`);
} catch (e) {
  if (e instanceof ProbeFailure) {
    console.error(`fail ${story}.${scenario}: ${e.message}`);
    process.exit(1);
  }
  console.error(`fail ${story}.${scenario}: ${e?.stack || e}`);
  process.exit(1);
}