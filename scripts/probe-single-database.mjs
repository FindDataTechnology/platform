#!/usr/bin/env node
// probe-single-database.mjs — acceptance probes for sqlite-to-postgres-migration 3.1
//
// 用法：
//   node scripts/probe-single-database.mjs A1
//   node scripts/probe-single-database.mjs A2
//   node scripts/probe-single-database.mjs A3
//   node scripts/probe-single-database.mjs all
//
// A1  PG 部署态：会话 / 波次 / 包安装 / 文档索引四类状态各写一条 → 全部落在
//     临时 PG 集群的对应表里；PLATFORM_DATA_DIR 下不新建任何 SQLite 文件。
// A2  并发写：两个真实子进程同时对同一批 offered 卡 claim → 每张卡恰好一次成功，
//     零 SQLITE_BUSY / 零 task.ledger_contended 事件。
// A3  无 PG URL 回退：resolvePlatformBackend 判 sqlite 且理由具名（点名缺的变量），
//     db.js initDb 走 SQLite 并打印具名回退日志、真实建出 sqlite 文件。
//
// 三个探针都起一次性临时 PG 集群（initdb/pg_ctl），不连任何生产库、不写生产数据。

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    rmSync(tmp, { recursive: true, force: true });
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
const r = resolvePlatformBackend(process.env, { kind: "main" });
const db = await import(ROOT + "/db.js");
await db.initDb();
const active = db.resolveDbBackend();
console.log("PROBE_JSON:" + JSON.stringify({ backend: r.backend, schema: r.schema, reason: r.reason, url: r.url, dbBackend: active.backend, dbReady: db.isDbReady(), names: PG_URL_ENV_NAMES }));
`);
    const env = cleanEnv({ PLATFORM_DATA_DIR: dataDir, DB_PATH: dbPath });
    const r = runChild(child, env);
    const out = parseProbeJson(r.stdout, "A3");
    assert.equal(out.backend, "sqlite", "无 PG URL 时 resolvePlatformBackend 应判 sqlite");
    assert.equal(out.url, null);
    assert.ok(out.reason && /回退 SQLite/.test(out.reason), `reason 必须具名回退：${out.reason}`);
    assert.ok(/未设置 PG URL/.test(out.reason), `reason 必须点名缺少 PG URL：${out.reason}`);
    for (const name of ["DAAS_DATABASE_URL", "PLATFORM_PG_URI", "PG_URL", "PG_DATABASE_URL"]) {
      assert.ok(out.names.includes(name), `PG_URL_ENV_NAMES 应含 ${name}`);
    }
    assert.match(r.stderr, /\[db\] 回退 SQLite/, `db.js 启动日志必须具名回退 SQLite:\n${r.stderr}`);
    assert.equal(out.dbBackend, "sqlite", "db.js 实际后端判定应为 sqlite");
    assert.equal(out.dbReady, true, "initDb 应就绪");
    assert.ok(existsSync(dbPath), "A3 回退 SQLite 必须真实建出 sqlite 文件");
    console.log(`A3 PASS: 未设 PG URL → backend=sqlite（具名：${out.reason}）；db.js 日志具名回退且真实建出 ${path.basename(dbPath)}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const which = (process.argv[2] || "all").toUpperCase();
const probes = { A1: probeA1, A2: probeA2, A3: probeA3 };
if (which === "ALL") {
  for (const k of ["A1", "A2", "A3"]) await probes[k]();
} else if (probes[which]) {
  await probes[which]();
} else {
  console.error(`未知探针: ${which}（支持 A1 / A2 / A3 / all）`);
  process.exit(2);
}