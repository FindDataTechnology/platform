#!/usr/bin/env node
// probe-single-database.mjs — acceptance probes for sqlite-to-postgres-migration 3.1
//
// 用法：
//   node scripts/probe-single-database.mjs A1
//   node scripts/probe-single-database.mjs A2
//   node scripts/probe-single-database.mjs A3
//   node scripts/probe-single-database.mjs A4
//   node scripts/probe-single-database.mjs A5
//   node scripts/probe-single-database.mjs A6
//   node scripts/probe-single-database.mjs A7
//   node scripts/probe-single-database.mjs all
//
// A1  PG 部署态：会话 / 波次 / 包安装 / 文档索引四类状态各写一条 → 全部落在
//     临时 PG 集群的对应表里；PLATFORM_DATA_DIR 下不新建任何 SQLite 文件。
// A2  并发写：两个真实子进程同时对同一批 offered 卡 claim → 每张卡恰好一次成功，
//     零 SQLITE_BUSY / 零 task.ledger_contended 事件。
// A3  运行时无 PG URL fail-closed：resolvePlatformBackend / db.initDb 均拒绝启动，
//     不创建 SQLite 文件；SQLite 仅在显式测试夹具模式下允许。
// A4  本地 bootstrap：ensurePlatformPgReady 对空库幂等执行平台迁移，缺 PG 配置
//     以 PLATFORM_PG_REQUIRED 明确失败。
// A5  本地启动实证：真实 server.js 连临时 PG 启动健康，平台表落 PG，数据目录无 .db。
// A6  FACET supply-store：走 openFacetDatabase 时写 PG（main_packs.mcp_servers），
//     不创建 packs.db。
// A7  FACET 服务本地启动：真实 facet/index.js 连临时 PG 健康，packs/fleets
//     表落 PG，数据目录无 .db。
//
// 这些探针都起一次性临时 PG 集群（initdb/pg_ctl），不连任何生产库、不写生产数据。

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIDE_SQL = path.join(ROOT, "scripts/tide-pg-migrate.sql");
const PLATFORM_SQL = path.join(ROOT, "scripts/platform-pg-migrate.sql");

function findPgBin(env = process.env) {
  if (env.PG_BIN && existsSync(path.join(env.PG_BIN, "initdb"))) return env.PG_BIN;
  for (const d of String(env.PATH || "").split(path.delimiter).filter(Boolean)) {
    if (existsSync(path.join(d, "initdb")) && existsSync(path.join(d, "psql"))) return d;
  }
  for (const root of ["/opt/homebrew/opt", "/usr/lib/postgresql", "/opt/homebrew/bin", "/usr/local/bin"]) {
    if (!existsSync(root)) continue;
    for (const e of readdirSync(root)) {
      if (!e.startsWith("postgresql") && root !== "/opt/homebrew/bin") continue;
      const b = root.endsWith("bin") ? root : path.join(root, e, "bin");
      if (existsSync(path.join(b, "initdb")) && existsSync(path.join(b, "psql"))) return b;
    }
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function withTempPg(fn) {
  const bin = findPgBin();
  if (!bin) throw new Error("未找到 postgres 二进制（initdb/pg_ctl/psql）；请设置 PG_BIN 或把 postgres bin 目录加入 PATH");
  const tmp = mkdtempSync(path.join(os.tmpdir(), `probe-single-db-${process.pid}-`));
  const dataDir = path.join(tmp, "data");
  const logFile = path.join(tmp, "pg.log");
  const port = await freePort();
  let started = false;
  const psql = path.join(bin, "psql");
  const runPsql = (args) => spawnSync(psql, ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", ...args], { encoding: "utf8", timeout: 120_000 });
  try {
    const init = spawnSync(path.join(bin, "initdb"), ["-D", dataDir, "-U", "postgres", "--auth=trust", "--no-sync", "-E", "UTF8"], { encoding: "utf8", timeout: 120_000 });
    if (init.status !== 0) throw new Error(`initdb 失败: ${(init.stderr || init.stdout || "").slice(-500)}`);
    const start = spawnSync(
      path.join(bin, "pg_ctl"),
      ["-D", dataDir, "-l", logFile, "-o", `-k ${tmp} -p ${port} -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off`, "-w", "start"],
      { encoding: "utf8", timeout: 120_000 },
    );
    if (start.status !== 0) throw new Error(`pg_ctl start 失败: ${(start.stderr || start.stdout || "").slice(-500)}`);
    started = true;
    await fn({ tmp, port, runPsql, applyDb: (dbName, sqlPath) => {
      const c = runPsql(["-d", "postgres", "-q", "-c", `CREATE DATABASE ${dbName}`]);
      assert.equal(c.status, 0, `CREATE DATABASE ${dbName}: ${c.stderr || c.stdout}`);
      const r = runPsql(["-d", dbName, "-v", "ON_ERROR_STOP=1", "-q", "-f", sqlPath]);
      assert.equal(r.status, 0, `apply ${path.basename(sqlPath)} → ${dbName}: ${(r.stderr || r.stdout || "").slice(-800)}`);
    } });
  } finally {
    if (started) spawnSync(path.join(bin, "pg_ctl"), ["-D", dataDir, "-m", "immediate", "-w", "stop"], { encoding: "utf8", timeout: 30_000 });
    // Child services can still be flushing logs while we tear the temp tree down.
    await new Promise((resolve) => setTimeout(resolve, 150));
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/** 干净子进程 env：剥掉本机继承来的 PG/DB 配置，避免误连生产库。 */
function cleanEnv(extra = {}) {
  const out = { ...process.env };
  for (const k of Object.keys(out)) {
    if (/^(DAAS_DATABASE_URL|PLATFORM_PG_URI|PLATFORM_PG_URL|PG_URL|PG_DATABASE_URL|PG_HOST|PG_PORT|PG_USER|PG_PASSWORD|PG_DATABASE|TIDE_PG_.*|TIDE_DB|DB_PATH|DB_BACKEND|PLATFORM_DB_BACKEND|TIDE_LEDGER_BACKEND|PLATFORM_DATA_DIR|CELL_ID|NODE_TEST_CONTEXT|TIDE_ALLOW_PG_IN_TESTS|SQLITE3_BIN)$/.test(k)) delete out[k];
  }
  return { ...out, TIDE_PG_ENV_FILE: "/nonexistent/probe-tide-pg.env", ...extra };
}

function runChild(file, env, timeout = 120_000) {
  const r = spawnSync(process.execPath, [file], { cwd: ROOT, env, encoding: "utf8", timeout });
  if (r.status !== 0) {
    throw new Error(`子进程失败 (${path.basename(file)}) rc=${r.status}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  }
  return r;
}

function parseProbeJson(stdout, label) {
  const line = String(stdout).split("\n").find((l) => l.startsWith("PROBE_JSON:"));
  assert.ok(line, `${label} 输出缺 PROBE_JSON 行:\n${stdout}`);
  return JSON.parse(line.slice("PROBE_JSON:".length));
}

// ── A1 ───────────────────────────────────────────────────────────────────────
async function probeA1() {
  await withTempPg(async ({ tmp, port, runPsql, applyDb }) => {
    const mkRole = runPsql(["-d", "postgres", "-q", "-c", "CREATE ROLE platform NOLOGIN"]);
    assert.equal(mkRole.status, 0, mkRole.stderr);
    // platform 基线两处前置：pg_trgm 扩展（索引 opclass）与 role platform（owner）。
    const cdb = runPsql(["-d", "postgres", "-q", "-c", "CREATE DATABASE platform_check"]);
    assert.equal(cdb.status, 0, cdb.stderr || cdb.stdout);
    const ext = runPsql(["-d", "platform_check", "-q", "-c", "CREATE EXTENSION IF NOT EXISTS pg_trgm"]);
    assert.equal(ext.status, 0, ext.stderr || ext.stdout);
    const ap = runPsql(["-d", "platform_check", "-v", "ON_ERROR_STOP=1", "-q", "-f", PLATFORM_SQL]);
    assert.equal(ap.status, 0, `apply platform-pg-migrate.sql: ${(ap.stderr || ap.stdout || "").slice(-800)}`);
    applyDb("tide_check", TIDE_SQL);

    // 不能用 tmp/data：withTempPg 把临时 PG 集群就放在 tmp/data。
    const dataDir = path.join(tmp, "app-data");
    mkdirSync(dataDir, { recursive: true });
    const child = path.join(tmp, "a1-child.mjs");
    writeFileSync(child, `
const ROOT = ${JSON.stringify(ROOT)};
const db = await import(ROOT + "/db.js");
await db.initDb();
const backend = db.resolveDbBackend();
if (backend.backend !== "pg") throw new Error("main backend 不是 pg: " + JSON.stringify(backend));
const now = Date.now();
db.upsertSession("probe-session-a1", "single-db probe", now, now, null, null, null, null);
db.appendMessage("probe-session-a1", "user", "hello from probe", now, null);
db.upsertInstalledPack({ packId: "probe-pack-a1", name: "probe pack", version: 1, manifest: { id: "probe-pack-a1" }, report: { ok: true }, source: "market" });
db.upsertDocument({ id: "probe-doc-a1", name: "probe.md", type: "text", status: "ready", added_at: now });
const wl = await import(ROOT + "/lib/wave-ledger.js");
const w = wl.createWave({ capacity: 2 });
wl.createTask({ taskId: "probe-task-a1", waveId: w.waveId, changeId: "probe-change-a1", repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/probe", acceptance: [{ id: "a", text: "done" }] });
console.log("PROBE_JSON:" + JSON.stringify({ waveId: w.waveId, sessionBackend: db.getDb().__platform?.backend ?? null }));
`);
    const env = cleanEnv({
      // Platform（main/fleets/...）走 PLATFORM_PG_URI；tide 台账走 TIDE_PG_*（独立库）。
      // 两者同属一个临时 PG 实例——正是「一个 Postgres 实例、库/schema 逻辑隔离」。
      PLATFORM_PG_URI: `postgresql://postgres@127.0.0.1:${port}/platform_check`,
      TIDE_PG_HOST: "127.0.0.1",
      TIDE_PG_PORT: String(port),
      TIDE_PG_USER: "postgres",
      TIDE_PG_DATABASE: "tide_check",
      PLATFORM_DATA_DIR: dataDir,
    });
    const r = runChild(child, env);
    const out = parseProbeJson(r.stdout, "A1");
    assert.equal(out.sessionBackend, "pg", "db.js 主库必须跑在 PG 上");

    const q = (dbName, sql) => {
      const x = runPsql(["-d", dbName, "-tAc", sql]);
      assert.equal(x.status, 0, x.stderr || x.stdout);
      return String(x.stdout).trim();
    };
    assert.equal(q("platform_check", "SELECT count(*) FROM main.chat_sessions WHERE id = 'probe-session-a1'"), "1", "会话应落 main.chat_sessions");
    assert.equal(q("platform_check", "SELECT count(*) FROM main.chat_messages WHERE session_id = 'probe-session-a1'"), "1", "消息应落 main.chat_messages");
    assert.equal(q("platform_check", "SELECT count(*) FROM main.installed_packs WHERE pack_id = 'probe-pack-a1'"), "1", "包安装应落 main.installed_packs");
    assert.equal(q("platform_check", "SELECT count(*) FROM main.documents WHERE id = 'probe-doc-a1'"), "1", "文档索引应落 main.documents");
    assert.equal(q("tide_check", `SELECT count(*) FROM wave_ledger WHERE wave_id = '${out.waveId}'`), "1", "波次应落 tide.wave_ledger");
    assert.equal(q("tide_check", "SELECT count(*) FROM task_ledger WHERE task_id = 'probe-task-a1'"), "1", "任务应落 tide.task_ledger");

    const files = readdirSync(dataDir, { recursive: true }).map(String);
    const sqliteFiles = files.filter((f) => /\.(db|sqlite|sqlite3)$/i.test(f));
    assert.deepEqual(sqliteFiles, [], `PLATFORM_DATA_DIR 下不得新建 SQLite 文件，实际: ${sqliteFiles.join(", ")}`);
    console.log(`A1 PASS: 会话/波次/包安装/文档索引全部落临时 PG；app-data 目录无 SQLite 文件（${files.length} 项: ${files.slice(0, 6).join(", ") || "空"}${files.length > 6 ? "…" : ""}）`);
  });
}

// ── A2 ───────────────────────────────────────────────────────────────────────
async function probeA2() {
  await withTempPg(async ({ tmp, port, runPsql, applyDb }) => {
    applyDb("tide_check", TIDE_SQL);
    const jobFile = path.join(tmp, "tasks.json");
    const worker = path.join(tmp, "a2-worker.mjs");
    writeFileSync(worker, `
const ROOT = ${JSON.stringify(ROOT)};
const ids = JSON.parse(process.env.PROBE_TASK_IDS);
const wl = await import(ROOT + "/lib/wave-ledger.js");
const results = [];
for (const id of ids) {
  try {
    const r = wl.claimTask(id, { agent: process.env.PROBE_AGENT });
    results.push({ id, ok: r.ok, code: r.code ?? null });
  } catch (e) {
    results.push({ id, ok: false, code: "THROW:" + (e && e.message ? e.message : String(e)) });
  }
}
console.log("PROBE_JSON:" + JSON.stringify(results));
`);

    const baseEnv = cleanEnv({
      TIDE_PG_HOST: "127.0.0.1",
      TIDE_PG_PORT: String(port),
      TIDE_PG_USER: "postgres",
      TIDE_PG_DATABASE: "tide_check",
      PLATFORM_DATA_DIR: path.join(tmp, "probe-data"),
    });
    // 父进程内导入 wave-ledger 造夹具（env 已指向临时 PG；cleanEnv 不污染父进程，这里直接设）
    Object.assign(process.env, baseEnv);
    const wl = await import("../lib/wave-ledger.js");
    const w = wl.createWave({ capacity: 24 });
    const N = 24;
    const ids = [];
    for (let i = 0; i < N; i++) {
      const id = `probe-race-${i}`;
      ids.push(id);
      wl.createTask({ taskId: id, waveId: w.waveId, changeId: `probe-change-${i}`, repo: "/tmp/repo", baseSha: "deadbeef", branch: `tide/${id}`, acceptance: [{ id: "a", text: "done" }] });
      const o = wl.offerTask(id);
      assert.equal(o.ok, true, `offerTask ${id} 失败: ${JSON.stringify(o)}`);
    }
    writeFileSync(jobFile, JSON.stringify(ids));

    const spawnWorker = (agent) => new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [worker], {
        cwd: ROOT,
        env: { ...baseEnv, PROBE_TASK_IDS: JSON.stringify(ids), PROBE_AGENT: agent },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => { out += d; });
      p.stderr.on("data", (d) => { err += d; });
      p.on("error", reject);
      p.on("close", (code) => {
        if (code !== 0) reject(new Error(`worker ${agent} rc=${code}\n${err.slice(-800)}`));
        else resolve(parseProbeJson(out, `A2 ${agent}`));
      });
    });
    const [r1, r2] = await Promise.all([spawnWorker("probe-worker-A"), spawnWorker("probe-worker-B")]);
    const all = [...r1, ...r2];
    // 注：code="busy" 是「这张卡已被别的 agent 领走」的语义码（busyFromClaim），
    // 不是 SQLite 写锁冲突；判据只禁 SQLITE_BUSY / SQLITE_LOCKED / database is locked。
    const bad = all.filter((x) => x.code && /SQLITE_BUSY|SQLITE_LOCKED|database is locked|LEDGER_LOCK/i.test(x.code));
    assert.deepEqual(bad, [], `并发 claim 不应出现 SQLITE_BUSY/锁冲突，实际: ${JSON.stringify(bad.slice(0, 5))}`);
    const thrown = all.filter((x) => String(x.code || "").startsWith("THROW:"));
    assert.deepEqual(thrown, [], `并发 claim 不应抛异常，实际: ${JSON.stringify(thrown.slice(0, 5))}`);

    const winners = new Map();
    for (const x of all.filter((x) => x.ok)) winners.set(x.id, (winners.get(x.id) || 0) + 1);
    for (const id of ids) {
      assert.equal(winners.get(id) ?? 0, 1, `卡 ${id} 应恰好被一个进程 claim 成功，实际 ${winners.get(id) ?? 0}；结果: ${JSON.stringify(all.filter((x) => x.id === id))}`);
    }

    const ev = runPsql(["-d", "tide_check", "-tAc", "SELECT count(*) FROM task_events WHERE kind = 'task.ledger_contended'"]);
    assert.equal(ev.status, 0, ev.stderr);
    assert.equal(String(ev.stdout).trim(), "0", "task_events 不得出现 task.ledger_contended");

    const active = runPsql(["-d", "tide_check", "-tAc", "SELECT count(*) FROM task_claims WHERE status = 'active'"]);
    assert.equal(active.status, 0, active.stderr);
    assert.equal(String(active.stdout).trim(), String(N), `task_claims active 行数应为 ${N}`);

    const lostCodes = [...new Set(all.filter((x) => !x.ok).map((x) => x.code||"(none)"))].sort();
    console.log(`A2 PASS: 2 进程 × ${N} 卡并发 claim，每卡恰好一次成功；失败码=${JSON.stringify(lostCodes)}，零 SQLITE_BUSY / 零 task.ledger_contended`);
  });
}

// ── A3 ───────────────────────────────────────────────────────────────────────
async function probeA3() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), `probe-single-db-a3-${process.pid}-`));
  try {
    const dataDir = path.join(tmp, "data");
    mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(tmp, "fleet.db");
    const child = path.join(tmp, "a3-child.mjs");
    writeFileSync(child, `
const ROOT = ${JSON.stringify(ROOT)};
const { resolvePlatformBackend, PG_URL_ENV_NAMES } = await import(ROOT + "/lib/platform-pg-url.js");
const r = resolvePlatformBackend({}, { kind: "main" });
const testCtx = resolvePlatformBackend({ NODE_TEST_CONTEXT: "1" }, { kind: "main" });
const testFlag = resolvePlatformBackend({ PLATFORM_ALLOW_SQLITE_TESTS: "1" }, { kind: "main" });
const db = await import(ROOT + "/db.js");
let initErr = null;
try { await db.initDb(); } catch (e) { initErr = { code: e.code ?? null, message: String(e.message || e) }; }
const active = db.resolveDbBackend();
const { openAgentMessageDb } = await import(ROOT + "/lib/agent-message-store.js");
let msgErr = null;
try { openAgentMessageDb({ env: {} }); } catch (e) { msgErr = { code: e.code ?? null, message: String(e.message || e) }; }
const { createKfDatabase } = await import(ROOT + "/server/archive/kf/db.js");
let kfErr = null;
try { createKfDatabase({}); } catch (e) { kfErr = { code: e.code ?? null, message: String(e.message || e) }; }
console.log("PROBE_JSON:" + JSON.stringify({
  backend: r.backend, schema: r.schema, reason: r.reason, url: r.url,
  testCtx: testCtx.backend, testFlag: testFlag.backend,
  dbBackend: active.backend, dbReady: db.isDbReady(), initError: initErr,
  msgError: msgErr, kfError: kfErr,
  names: PG_URL_ENV_NAMES,
}));
`);
    const env = cleanEnv({ PLATFORM_DATA_DIR: dataDir, DB_PATH: dbPath });
    const r = runChild(child, env);
    const out = parseProbeJson(r.stdout, "A3");
    assert.equal(out.backend, "error", "无 PG URL 时 resolvePlatformBackend 必须判 error（不得回退 SQLite）");
    assert.equal(out.url, null);
    assert.ok(out.reason && /PostgreSQL 必需/.test(out.reason), `reason 必须说明 PostgreSQL 必需：${out.reason}`);
    assert.ok(/不再回退 SQLite/.test(out.reason), `reason 必须明确不再回退 SQLite：${out.reason}`);
    assert.equal(out.testCtx, "sqlite", "node --test 测试夹具模式仍允许 SQLite");
    assert.equal(out.testFlag, "sqlite", "PLATFORM_ALLOW_SQLITE_TESTS=1 测试夹具模式仍允许 SQLite");
    for (const name of ["DAAS_DATABASE_URL", "PLATFORM_PG_URI", "PG_URL", "PG_DATABASE_URL"]) {
      assert.ok(out.names.includes(name), `PG_URL_ENV_NAMES 应含 ${name}`);
    }
    assert.match(r.stderr, /\[db\] fatal: PostgreSQL 必需/, `db.js 启动日志必须明确拒绝回退:\n${r.stderr}`);
    assert.equal(out.dbBackend, "error", "db.js 实际后端判定应为 error");
    assert.equal(out.dbReady, false, "initDb 不应就绪");
    assert.equal(out.initError?.code, "PLATFORM_PG_REQUIRED", "initDb 应抛 PLATFORM_PG_REQUIRED");
    assert.equal(out.msgError?.code, "PLATFORM_PG_REQUIRED", "agent message store 无 PG 应 fail-closed");
    assert.equal(out.kfError?.code, "PLATFORM_PG_REQUIRED", "kf store 无 PG 应 fail-closed");
    assert.ok(!existsSync(dbPath), "运行时不得创建 SQLite 文件 DB_PATH");
    const files = readdirSync(dataDir, { recursive: true }).map(String);
    assert.deepEqual(files.filter((f) => /\.(db|sqlite|sqlite3)$/i.test(f)), [], "PLATFORM_DATA_DIR 下不得创建 SQLite 文件");
    console.log(`A3 PASS: 无 PG URL → backend=error（${out.reason}）；db.initDb 抛 ${out.initError.code}，未创建任何 SQLite 文件；测试夹具模式仍为 sqlite`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ── A4 ───────────────────────────────────────────────────────────────────────
async function probeA4() {
  const { ensurePlatformPgReady } = await import("../lib/platform-pg-bootstrap.js");
  await withTempPg(async ({ port, runPsql }) => {
    // platform-pg-migrate.sql 固定 ALTER FUNCTION ... OWNER TO platform（平台 role 基线）
    const role = runPsql(["-d", "postgres", "-q", "-c", "CREATE ROLE platform NOLOGIN"]);
    assert.equal(role.status, 0, role.stderr || role.stdout);
    const created = runPsql(["-d", "postgres", "-q", "-c", "CREATE DATABASE bootstrap_check"]);
    assert.equal(created.status, 0, created.stderr || created.stdout);
    const url = `postgresql://postgres@127.0.0.1:${port}/bootstrap_check`;
    const quiet = { log() {}, warn() {} };

    // 1) 空库一次性 bootstrap（建扩展 + platform-pg-migrate.sql）
    await ensurePlatformPgReady({ env: { PLATFORM_PG_URI: url }, log: quiet });
    const q = (sql) => {
      const x = runPsql(["-d", "bootstrap_check", "-tAc", sql]);
      assert.equal(x.status, 0, x.stderr || x.stdout);
      return String(x.stdout).trim();
    };
    assert.equal(q("SELECT to_regclass('main.chat_sessions') IS NOT NULL"), "t", "bootstrap 应创建 main.chat_sessions");
    assert.equal(q("SELECT to_regclass('fleets.fleets') IS NOT NULL"), "t", "bootstrap 应创建 fleets.fleets");
    assert.equal(q("SELECT to_regclass('main.installed_packs') IS NOT NULL"), "t", "bootstrap 应创建 main.installed_packs");

    // 2) 幂等：重复执行不报错
    await ensurePlatformPgReady({ env: { PLATFORM_PG_URI: url }, log: quiet });

    // 3) 无 PG 配置 → PLATFORM_PG_REQUIRED
    await assert.rejects(
      () => ensurePlatformPgReady({ env: {}, log: quiet }),
      (e) => e?.code === "PLATFORM_PG_REQUIRED",
      "缺 PG 配置应抛 PLATFORM_PG_REQUIRED",
    );

    // 4) 连不上 → PLATFORM_PG_UNAVAILABLE（带脱敏 URL，不落口令）
    await assert.rejects(
      () => ensurePlatformPgReady({ env: { PLATFORM_PG_URI: "postgresql://u:secret@127.0.0.1:1/nope" }, log: quiet, timeoutMs: 500 }),
      (e) => e?.code === "PLATFORM_PG_UNAVAILABLE" && !/secret/.test(String(e.message)),
      "不可达 PG 应抛 PLATFORM_PG_UNAVAILABLE 且脱敏口令",
    );
    console.log("A4 PASS: ensurePlatformPgReady 对空库幂等建表、缺配置 PLATFORM_PG_REQUIRED、不可达 PLATFORM_PG_UNAVAILABLE（口令脱敏）");
  });
}

// ── A5 ───────────────────────────────────────────────────────────────────────
async function probeA5() {
  await withTempPg(async ({ tmp, port, runPsql }) => {
    const role = runPsql(["-d", "postgres", "-q", "-c", "CREATE ROLE platform NOLOGIN"]);
    assert.equal(role.status, 0, role.stderr || role.stdout);
    const created = runPsql(["-d", "postgres", "-q", "-c", "CREATE DATABASE platform_check"]);
    assert.equal(created.status, 0, created.stderr || created.stdout);

    const appPort = await freePort();
    const dataDir = path.join(tmp, "app-data");
    const homeDir = path.join(tmp, "home");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(homeDir, { recursive: true });
    const pgUrl = `postgresql://postgres@127.0.0.1:${port}/platform_check`;
    // 本地启动器（npm start/Electron/steward/facet）都会先跑 ensurePlatformPgReady；
    // 这里用同一入口完成扩展 + 基线 schema，再启动真实的 server.js。
    const { ensurePlatformPgReady } = await import("../lib/platform-pg-bootstrap.js");
    await ensurePlatformPgReady({ env: { PLATFORM_PG_URI: pgUrl }, log: { log() {}, warn() {} } });
    const env = cleanEnv({
      HOME: homeDir,
      PLATFORM_PG_URI: pgUrl,
      PLATFORM_DATA_DIR: dataDir,
      PORT: String(appPort),
      HOST: "127.0.0.1",
    });
    const child = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });

    const q = (sql) => {
      const x = runPsql(["-d", "platform_check", "-tAc", sql]);
      return x.status === 0 ? String(x.stdout).trim() : "";
    };
    try {
      const deadline = Date.now() + 90_000;
      let healthy = false;
      let tableReady = false;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`server.js 提前退出 code=${child.exitCode}\nstderr:\n${err.slice(-1500)}`);
        }
        if (!healthy) {
          try {
            const r = await fetch(`http://127.0.0.1:${appPort}/api/health`);
            healthy = r.ok;
          } catch { /* not up yet */ }
        }
        if (healthy && !tableReady) {
          tableReady = q("SELECT to_regclass('main.chat_sessions') IS NOT NULL") === "t";
        }
        if (healthy && tableReady) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.ok(healthy, `server.js 90s 内未健康监听 :${appPort}\nstdout:\n${out.slice(-1000)}\nstderr:\n${err.slice(-1000)}`);
      assert.ok(tableReady, "server.js 启动后 main.chat_sessions 未创建（未走 PG 迁移）");
      for (const t of ["main.chat_sessions", "main.installed_packs", "fleets.fleets", "clusters.dynamic_clusters"]) {
        assert.equal(q(`SELECT to_regclass('${t}') IS NOT NULL`), "t", `应存在表 ${t}`);
      }
      // 可选微信客服归档通道（KF）与交流中心也必须走同一 PG，不得懒建 kf.db / agent-messages.db。
      const kf = await fetch(`http://127.0.0.1:${appPort}/api/archive/kf/coverage`);
      assert.equal(kf.status, 200, `/api/archive/kf/coverage 应 200，实际 ${kf.status}: ${(await kf.text()).slice(0, 300)}`);
      assert.equal(q("SELECT to_regclass('kf.kf_cursor') IS NOT NULL"), "t", "kf schema 应落 PG");
      const comm = await fetch(`http://127.0.0.1:${appPort}/api/agent-messages?limit=1`);
      assert.equal(comm.status, 200, `/api/agent-messages 应 200，实际 ${comm.status}: ${(await comm.text()).slice(0, 300)}`);
      assert.equal(q("SELECT to_regclass('public.agent_messages') IS NOT NULL"), "t", "agent_messages 应落 PG public schema");
      const files = [
        ...readdirSync(dataDir, { recursive: true }),
        ...readdirSync(homeDir, { recursive: true }),
      ].map(String);
      const sqliteFiles = files.filter((f) => /\.(db|sqlite|sqlite3)$/i.test(f));
      assert.deepEqual(sqliteFiles, [], `本地启动数据目录不得产生 SQLite 文件：${sqliteFiles.join(", ")}`);
      assert.match(out + err, /backend=pg|opened .*schema|PostgreSQL/, "启动日志应显示 PG 后端");
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await new Promise((resolve) => {
          const t = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 4000);
          child.once("exit", () => { clearTimeout(t); resolve(); });
        });
      }
    }
    console.log("A5 PASS: 真实 server.js 连临时 PG 启动健康；main/fleets/clusters 表落 PG；数据目录无 SQLite 文件");
  });
}

// ── A6 ───────────────────────────────────────────────────────────────────────
async function probeA6() {
  await withTempPg(async ({ tmp, port, runPsql }) => {
    const role = runPsql(["-d", "postgres", "-q", "-c", "CREATE ROLE platform NOLOGIN"]);
    assert.equal(role.status, 0, role.stderr || role.stdout);
    const created = runPsql(["-d", "postgres", "-q", "-c", "CREATE DATABASE platform_check"]);
    assert.equal(created.status, 0, created.stderr || created.stdout);
    const pgUrl = `postgresql://postgres@127.0.0.1:${port}/platform_check`;
    const { ensurePlatformPgReady } = await import("../lib/platform-pg-bootstrap.js");
    await ensurePlatformPgReady({ env: { PLATFORM_PG_URI: pgUrl }, log: { log() {}, warn() {} } });

    const dataDir = path.join(tmp, "app-data");
    mkdirSync(dataDir, { recursive: true });
    const dbFile = path.join(tmp, "packs.db");
    const child = path.join(tmp, "a6-child.mjs");
    writeFileSync(child, `
const ROOT = ${JSON.stringify(ROOT)};
const { createSupplyStore } = await import(ROOT + "/gateway/supply-store.js");
const store = createSupplyStore({ file: ${JSON.stringify(dbFile)}, gatewayBase: "https://mcp.example.test", now: () => 1700000000000 });
store.upsertMcpServer({ actor: "probe@local", source: "migration", entry: {
  id: "/probe-mcp", display_name: "Probe MCP", description: "pg smoke", proxy_pass_url: "http://127.0.0.1:30840/mcp",
  num_tools: 1, tool_list: [{ name: "ping", description: "ping" }], tags: ["probe"], is_enabled: true, visibility: "public", groups: [],
}});
const rows = store.listMcpServers();
console.log("PROBE_JSON:" + JSON.stringify({ count: rows.length, id: rows[0]?.id ?? null }));
`);
    const env = cleanEnv({ PLATFORM_PG_URI: pgUrl, PLATFORM_DATA_DIR: dataDir });
    const r = runChild(child, env, 60_000);
    const out = parseProbeJson(r.stdout, "A6");
    assert.equal(out.count, 1, "supply store 应能列出刚写入的 MCP server");
    assert.equal(out.id, "/probe-mcp");
    assert.ok(!existsSync(dbFile), "A6 不得创建 packs.db SQLite 文件");
    const q = runPsql(["-d", "platform_check", "-tAc", "SELECT count(*) FROM main_packs.mcp_servers WHERE id = '/probe-mcp'"]);
    assert.equal(q.status, 0, q.stderr || q.stdout);
    assert.equal(String(q.stdout).trim(), "1", "supply store 应写 main_packs.mcp_servers");
    assert.match(r.stderr, /\[facet-store:packs\] backend=pg schema=main_packs/, "日志应显示 backend=pg schema=main_packs");
    console.log("A6 PASS: FACET supply-store 走 PG（main_packs.mcp_servers），未创建 packs.db");
  });
}

// ── A7 ───────────────────────────────────────────────────────────────────────
async function probeA7() {
  await withTempPg(async ({ tmp, port, runPsql }) => {
    const role = runPsql(["-d", "postgres", "-q", "-c", "CREATE ROLE platform NOLOGIN"]);
    assert.equal(role.status, 0, role.stderr || role.stdout);
    const created = runPsql(["-d", "postgres", "-q", "-c", "CREATE DATABASE platform_check"]);
    assert.equal(created.status, 0, created.stderr || created.stdout);
    const pgUrl = `postgresql://postgres@127.0.0.1:${port}/platform_check`;
    const { ensurePlatformPgReady } = await import("../lib/platform-pg-bootstrap.js");
    await ensurePlatformPgReady({ env: { PLATFORM_PG_URI: pgUrl }, log: { log() {}, warn() {} } });

    const appPort = await freePort();
    const dataDir = path.join(tmp, "app-data");
    const facetDataDir = path.join(tmp, "facet-data");
    const homeDir = path.join(tmp, "home");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(facetDataDir, { recursive: true });
    mkdirSync(homeDir, { recursive: true });
    const env = cleanEnv({
      HOME: homeDir,
      PLATFORM_PG_URI: pgUrl,
      PLATFORM_DATA_DIR: dataDir,
      FACET_DATA_ROOT: facetDataDir,
      PORT: String(appPort),
      HOST: "127.0.0.1",
    });
    const child = spawn(process.execPath, ["facet/index.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const q = (sql) => {
      const x = runPsql(["-d", "platform_check", "-tAc", sql]);
      return x.status === 0 ? String(x.stdout).trim() : "";
    };
    try {
      const deadline = Date.now() + 90_000;
      let healthy = false;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`facet/index.js 提前退出 code=${child.exitCode}\nstdout:\n${out.slice(-1200)}\nstderr:\n${err.slice(-1500)}`);
        }
        try {
          const r = await fetch(`http://127.0.0.1:${appPort}/api/health`);
          if (r.ok) { healthy = true; break; }
        } catch { /* not up yet */ }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.ok(healthy, `facet/index.js 90s 内未健康监听 :${appPort}\nstdout:\n${out.slice(-1000)}\nstderr:\n${err.slice(-1200)}`);
      for (const t of ["main_packs.packs", "fleets.fleets"]) {
        assert.equal(q(`SELECT to_regclass('${t}') IS NOT NULL`), "t", `应存在 FACET 表 ${t}`);
      }
      // 交流中心（agent message store）也要走同一 PG，不再落 ~/.facet/agent-messages.db。
      const comm = await fetch(`http://127.0.0.1:${appPort}/api/agent-messages?limit=1`);
      assert.equal(comm.status, 200, `/api/agent-messages 应 200，实际 ${comm.status}: ${(await comm.text()).slice(0, 300)}`);
      assert.equal(q("SELECT to_regclass('public.agent_messages') IS NOT NULL"), "t", "agent_messages 应落 PG public schema");
      const files = [
        ...readdirSync(dataDir, { recursive: true }),
        ...readdirSync(facetDataDir, { recursive: true }),
        ...readdirSync(homeDir, { recursive: true }),
      ].map(String);
      const sqliteFiles = files.filter((f) => /\.(db|sqlite|sqlite3)$/i.test(f));
      assert.deepEqual(sqliteFiles, [], `FACET 本地启动不得产生 SQLite 文件：${sqliteFiles.join(", ")}`);
      assert.match(out + err, /backend=pg/, "FACET 日志应显示 PG 后端");
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await new Promise((resolve) => {
          const t = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 4000);
          child.once("exit", () => { clearTimeout(t); resolve(); });
        });
      }
    }
    console.log("A7 PASS: 真实 facet/index.js 连临时 PG 启动健康；main_packs/fleets 表落 PG；数据目录无 SQLite 文件");
  });
}

const which = (process.argv[2] || "all").toUpperCase();
const probes = { A1: probeA1, A2: probeA2, A3: probeA3, A4: probeA4, A5: probeA5, A6: probeA6, A7: probeA7 };
if (which === "ALL") {
  for (const k of ["A1", "A2", "A3", "A4", "A5", "A6", "A7"]) await probes[k]();
} else if (probes[which]) {
  await probes[which]();
} else {
  console.error(`未知探针: ${which}（支持 A1 / A2 / A3 / A4 / A5 / A6 / A7 / all）`);
  process.exit(2);
}
