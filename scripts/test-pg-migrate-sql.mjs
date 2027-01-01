#!/usr/bin/env node
// test-pg-migrate-sql.mjs — acceptance for sqlite-to-postgres-migration 1.3
// Run: node scripts/test-pg-migrate-sql.mjs
//
// 判据 `migrate-idempotent`：迁移 SQL 在空库连跑两次无错（IF NOT EXISTS 全覆盖）。
//
// 覆盖两份基线：
//   · scripts/tide-pg-migrate.sql      —— tide 台账 30 张 public 表（12-31 增 share_* 四张）
//   · scripts/platform-pg-migrate.sql  —— Platform 六 schema（main/fleets/trace/
//     clusters/blueprints/task_flows）幂等基线
//
// 静态臂（恒跑）：CREATE TABLE / INDEX / SCHEMA 必须 IF NOT EXISTS；ALTER TABLE
// 必须带 IF NOT EXISTS；禁止破坏性语句（DROP TRIGGER IF EXISTS 这种幂等重建除外）。
// 活臂：本机有 postgres 二进制（initdb/pg_ctl/psql）时起一次性临时集群，两个文件
// 各连跑两次 ON_ERROR_STOP=1 均 rc=0，并核对表数；无二进制则显式 skip 具名。

import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIDE_SQL = path.join(ROOT, "scripts/tide-pg-migrate.sql");
const PLATFORM_SQL = path.join(ROOT, "scripts/platform-pg-migrate.sql");

const read = (p) => readFileSync(p, "utf8");

/** 违反幂等形态的语句行（导出供静态臂与负向对照共用）。 */
export function nonIdempotentLines(sql) {
  const bad = [];
  const lines = String(sql).split("\n");
  lines.forEach((l, i) => {
    const t = l.trim();
    if (/^CREATE\s+(TABLE|INDEX|UNIQUE\s+INDEX|SCHEMA)\b/i.test(t) && !/IF\s+NOT\s+EXISTS/i.test(t)) {
      bad.push(`${i + 1}: ${t.slice(0, 90)}`);
    }
    if (/^ALTER\s+TABLE\b/i.test(t) && !/IF\s+NOT\s+EXISTS/i.test(t)) {
      bad.push(`${i + 1}: ${t.slice(0, 90)}`);
    }
    if (/^(DROP|TRUNCATE)\b/i.test(t) && !/^DROP\s+TRIGGER\s+IF\s+EXISTS/i.test(t)) {
      bad.push(`${i + 1}: ${t.slice(0, 90)}`);
    }
  });
  return bad;
}

const tideSql = read(TIDE_SQL);
const platformSql = read(PLATFORM_SQL);

test("静态：两份迁移 SQL 的 DDL 全部是幂等形态（IF NOT EXISTS），无破坏性语句", () => {
  for (const [name, sql] of [["tide-pg-migrate.sql", tideSql], ["platform-pg-migrate.sql", platformSql]]) {
    assert.deepEqual(nonIdempotentLines(sql), [], `${name} 存在非幂等/破坏性语句`);
  }
});

test("静态：负向对照——非幂等的 CREATE / 破坏性 DROP TABLE 会被判红", () => {
  const bad = nonIdempotentLines("CREATE TABLE x (id int);\nDROP TABLE y;\nALTER TABLE z ADD COLUMN c int;\nCREATE INDEX i ON x(id);");
  assert.equal(bad.length, 4, `应恰好点名 4 条违规，实际 ${JSON.stringify(bad)}`);
  assert.ok(bad.some((x) => /CREATE TABLE x/.test(x)));
  assert.ok(bad.some((x) => /DROP TABLE y/.test(x)));
});

test("静态：tide 基线覆盖 30 张 public 表（含 task_ledger / wave_ledger / changes / direction_residue_events / tide_alert_acks / tide_alert_notifications / share_* 四张）", () => {
  const tables = [...tideSql.matchAll(/^CREATE TABLE IF NOT EXISTS\s+([a-z_][a-z0-9_]*)\s*\(/gm)].map((m) => m[1]);
  assert.equal(tables.length, 30, `tide-pg-migrate.sql 表数应为 30，实际 ${tables.length}`);
  for (const need of ["task_ledger", "task_events", "wave_ledger", "wave_reviews", "changes", "direction_residue_events", "share_packages", "share_receipts", "share_events", "share_page_marks"]) {
    assert.ok(tables.includes(need), `缺表 ${need}`);
  }
  assert.match(tideSql, /CREATE OR REPLACE VIEW sqlite_master AS/);
});

test("静态：platform 基线覆盖六个全局 schema 且表集非空", () => {
  for (const schema of ["main", "fleets", "trace", "clusters", "blueprints", "task_flows"]) {
    assert.match(platformSql, new RegExp(`CREATE SCHEMA IF NOT EXISTS ${schema};`), `缺 schema ${schema}`);
  }
  const n = [...platformSql.matchAll(/^CREATE TABLE IF NOT EXISTS\s+[a-z_]+\./gm)].length;
  assert.ok(n >= 100, `platform 表数异常少：${n}`);
});

/** 定位 postgres 二进制目录（initdb / pg_ctl / psql 同目录）。 */
function findPgBin(env = process.env) {
  const cands = [];
  if (env.PG_BIN) cands.push(env.PG_BIN);
  const pathDirs = String(env.PATH || "").split(path.delimiter).filter(Boolean);
  // PATH 里有 postgres 时取其目录（psql 可能单独装）
  for (const d of pathDirs) {
    if (existsSync(path.join(d, "psql")) && existsSync(path.join(d, "initdb"))) return d;
    cands.push(d);
  }
  for (const d of [...pathDirs, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]) {
    if (!d || !existsSync(d)) continue;
    for (const e of readdirSync(d)) {
      if (/^postgresql(@\d+)?$/.test(e) || /^postgresql-\d+(\.\d+)?$/.test(e)) {
        const b = path.join(d, e, "bin");
        if (existsSync(path.join(b, "initdb")) && existsSync(path.join(b, "psql"))) return b;
      }
    }
  }
  for (const b of ["/opt/homebrew/opt/postgresql@17/bin", "/opt/homebrew/opt/postgresql@16/bin", "/opt/homebrew/opt/postgresql@15/bin", "/usr/lib/postgresql/17/bin", "/usr/lib/postgresql/16/bin"]) {
    if (existsSync(path.join(b, "initdb")) && existsSync(path.join(b, "psql"))) return b;
  }
  // 扫描 /opt/homebrew/opt 下任意 postgresql@* 目录
  for (const root of ["/opt/homebrew/opt", "/usr/lib/postgresql"]) {
    if (!existsSync(root)) continue;
    for (const e of readdirSync(root)) {
      if (!e.startsWith("postgresql")) continue;
      const b = path.join(root, e, "bin");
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

test("活臂：空库连跑两份迁移 SQL 各两次均 rc=0 且表数正确", async (t) => {
  const bin = findPgBin();
  if (!bin) {
    t.skip("未找到 postgres 二进制（initdb/pg_ctl/psql）——跳过活臂");
    return;
  }
  const tmp = mkdtempSync(path.join(os.tmpdir(), `pg-migrate-sql-${process.pid}-`));
  const dataDir = path.join(tmp, "data");
  const logFile = path.join(tmp, "pg.log");
  const port = await freePort();
  let started = false;
  try {
    const init = spawnSync(path.join(bin, "initdb"), ["-D", dataDir, "-U", "postgres", "--auth=trust", "--no-sync", "-E", "UTF8"], {
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(init.status, 0, `initdb 失败: ${(init.stderr || init.stdout || "").slice(-500)}`);

    const start = spawnSync(
      path.join(bin, "pg_ctl"),
      ["-D", dataDir, "-l", logFile, "-o", `-k ${tmp} -p ${port} -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off`, "-w", "start"],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(start.status, 0, `pg_ctl start 失败: ${(start.stderr || start.stdout || "").slice(-500)}`);
    started = true;

    const psql = path.join(bin, "psql");
    const common = ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres"];
    const run = (args) => spawnSync(psql, [...common, ...args], { encoding: "utf8", timeout: 120_000 });

    // platform 基线里有 `ALTER FUNCTION ... OWNER TO platform`：role=platform 是
    // 生产集群的既定角色（见 platform-pg-migrate.sql 注释），空集群先把它建出来。
    const mkRole = run(["-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-c", "CREATE ROLE platform NOLOGIN"]);
    assert.equal(mkRole.status, 0, `CREATE ROLE platform 失败: ${mkRole.stderr || mkRole.stdout}`);

    for (const [label, dbName, sqlPath] of [["tide", "tide_check", TIDE_SQL], ["platform", "platform_check", PLATFORM_SQL]]) {
      const cdb = run(["-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-c", `CREATE DATABASE ${dbName}`]);
      assert.equal(cdb.status, 0, `${label} CREATE DATABASE 失败: ${cdb.stderr || cdb.stdout}`);
      if (label === "platform") {
        // 基线头部声明 pg_trgm 由管理员预装（此处不重复 CREATE EXTENSION），
        // 空集群按同一前置条件装好扩展再重放。
        const ext = run(["-d", dbName, "-v", "ON_ERROR_STOP=1", "-q", "-c", "CREATE EXTENSION IF NOT EXISTS pg_trgm"]);
        assert.equal(ext.status, 0, `CREATE EXTENSION pg_trgm 失败: ${ext.stderr || ext.stdout}`);
      }
      for (const round of [1, 2]) {
        const r = run(["-d", dbName, "-v", "ON_ERROR_STOP=1", "-q", "-f", sqlPath]);
        assert.equal(r.status, 0, `${label} 第 ${round} 次执行迁移 SQL 失败: ${(r.stderr || r.stdout || "").slice(-800)}`);
      }
    }

    const tideTables = run(["-d", "tide_check", "-tAc", "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'"]);
    assert.equal(tideTables.status, 0, tideTables.stderr);
    assert.equal(Number(String(tideTables.stdout).trim()), 30, `tide 迁移后 public 表数应为 30，实际 ${tideTables.stdout}`);

    const platformTables = run(["-d", "platform_check", "-tAc", "SELECT count(DISTINCT table_schema) FROM information_schema.tables WHERE table_schema IN ('main','fleets','trace','clusters','blueprints','task_flows')"]);
    assert.equal(platformTables.status, 0, platformTables.stderr);
    assert.equal(Number(String(platformTables.stdout).trim()), 6, `platform 迁移后应有 6 个全局 schema 有表，实际 ${platformTables.stdout}`);

    const platformCount = run(["-d", "platform_check", "-tAc", "SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('main','fleets','trace','clusters','blueprints','task_flows')"]);
    assert.ok(Number(String(platformCount.stdout).trim()) >= 100, `platform 迁移后表数异常少: ${platformCount.stdout}`);
  } finally {
    if (started) {
      spawnSync(path.join(bin, "pg_ctl"), ["-D", dataDir, "-m", "immediate", "-w", "stop"], { encoding: "utf8", timeout: 30_000 });
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});