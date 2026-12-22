#!/usr/bin/env node
// Tide 台账：本地 PG（源）vs 共享 PG（目标）对拍。
//
// 每表核对：行数、max(id)、最大时间戳；并按主键做固定列序规范化指纹
// 比对——小表全量，大表按 hashtext(pk) 抽样（默认 1000 行，--sample 可调）。
// 输出 JSON 报告：/tmp/tide-pg-verify-report.json（密码不进报告）。
//
// 用法：
//   node scripts/tide-pg-verify.mjs [--sample 1000] [--report /tmp/xxx.json]
// 环境变量同 tide-pg-to-pg-import.mjs：SRC_PG_* / TIDE_PG_URI / TIDE_PG_*。

import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const require = createRequire(import.meta.url);
const pg = require("pg");

const TS_COLUMNS = [
  "created_at", "updated_at", "at", "opened_at", "started_at",
  "closed_at", "taken_at", "heartbeat_ts", "heartbeat_at",
];

function argOf(argv, name, dflt = null) {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const idx = argv.indexOf(`--${name}`);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith("--")) return argv[idx + 1];
  return dflt;
}

function srcConfig(argv) {
  return {
    host: argOf(argv, "src-host") || process.env.SRC_PG_HOST || "127.0.0.1",
    port: Number(argOf(argv, "src-port") || process.env.SRC_PG_PORT || 5432),
    user: argOf(argv, "src-user") || process.env.SRC_PG_USER || process.env.USER || "chengsishi",
    database: argOf(argv, "src-db") || process.env.SRC_PG_DATABASE || "tide",
    password: process.env.SRC_PG_PASSWORD || "",
  };
}

function targetConfig(argv) {
  const uri = argOf(argv, "target-uri") || process.env.TIDE_PG_URI || "";
  if (uri) return { connectionString: uri };
  return {
    host: process.env.TIDE_PG_HOST || "127.0.0.1",
    port: Number(process.env.TIDE_PG_PORT || 15432),
    user: process.env.TIDE_PG_USER || "tide",
    database: process.env.TIDE_PG_DATABASE || "tide",
    password: process.env.TIDE_PG_PASSWORD || "",
  };
}

async function listTables(client) {
  const r = await client.query(
    "SELECT relname FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace ORDER BY 1",
  );
  return r.rows.map((x) => x.relname);
}

async function columnsOf(client, table) {
  const r = await client.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",
    [table],
  );
  return r.rows.map((x) => x.column_name);
}

async function pkColumns(client, table) {
  const r = await client.query(
    `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
     WHERE i.indrelid=$1::regclass AND i.indisprimary ORDER BY a.attnum`,
    [table],
  );
  return r.rows.map((x) => x.attname);
}

function pkExpr(pks) {
  return pks.map((p) => `"${p}"`).join("||'~'||");
}

function fingerprint(cols, row) {
  // 固定列序的规范化指纹：不依赖 row_to_json 的物理列序（本地表与 migrate.sql
  // 列序可能不同，按物理序取 JSON 会把「列序差异」误判成「字段不一致」）。
  const canonical = cols.map((c) => `${c}=${JSON.stringify(row[c] ?? null)}`).join("|");
  return crypto.createHash("md5").update(canonical).digest("hex");
}

async function fingerprintMap(client, table, cols, pks, sample) {
  const colList = cols.map((c) => `"${c}"`).join(",");
  const pk = pkExpr(pks);
  let rows;
  if (sample && sample > 0) {
    rows = (await client.query(
      `SELECT ${pk} AS pk, ${colList} FROM "${table}" t
       WHERE hashtext(${pk}::text) % $1 = 0 ORDER BY pk LIMIT $2`,
      [sample, sample],
    )).rows;
  } else {
    rows = (await client.query(
      `SELECT ${pk} AS pk, ${colList} FROM "${table}" t ORDER BY pk`,
    )).rows;
  }
  const m = new Map();
  for (const r of rows) m.set(r.pk, fingerprint(cols, r));
  return m;
}

async function tableStats(client, table, cols) {
  const c = (await client.query(`SELECT count(*) AS n FROM "${table}"`)).rows[0].n;
  const stat = { count: Number(c), maxId: null, maxTs: null, tsCol: null };
  if (cols.includes("id")) {
    stat.maxId = (await client.query(`SELECT MAX(id) AS m FROM "${table}"`)).rows[0].m;
  }
  const tsCol = TS_COLUMNS.find((x) => cols.includes(x));
  if (tsCol) {
    stat.tsCol = tsCol;
    stat.maxTs = (await client.query(`SELECT MAX("${tsCol}") AS m FROM "${table}"`)).rows[0].m;
  }
  return stat;
}

async function main(argv = process.argv.slice(2)) {
  const sample = Number(argOf(argv, "sample") ?? 1000);
  const reportPath = argOf(argv, "report") || "/tmp/tide-pg-verify-report.json";

  const src = new pg.Client(srcConfig(argv));
  const dst = new pg.Client(targetConfig(argv));
  await src.connect();
  await dst.connect();

  const tables = await listTables(src);
  const report = { sample, tables: [], allMatch: true };
  try {
    for (const table of tables) {
      const cols = await columnsOf(src, table);
      const pks = await pkColumns(src, table);
      const s = await tableStats(src, table, cols);
      const d = await tableStats(dst, table, cols);

      const useSample = sample > 0 && s.count > sample * 2;
      const srcFp = await fingerprintMap(src, table, cols, pks, useSample ? sample : 0);
      const dstFp = await fingerprintMap(dst, table, cols, pks, useSample ? sample : 0);
      const missing = [...srcFp.keys()].filter((k) => !dstFp.has(k));
      const extra = [...dstFp.keys()].filter((k) => !srcFp.has(k));
      const changed = [...srcFp.keys()].filter((k) => dstFp.has(k) && dstFp.get(k) !== srcFp.get(k));

      const rowMatch = missing.length === 0 && extra.length === 0 && changed.length === 0;
      const match = s.count === d.count && String(s.maxId) === String(d.maxId) &&
        String(s.maxTs) === String(d.maxTs) && rowMatch;
      report.allMatch = report.allMatch && match;
      report.tables.push({
        table,
        source: s,
        target: d,
        sampled: useSample,
        fingerprintRows: srcFp.size,
        missing: missing.slice(0, 20),
        extra: extra.slice(0, 20),
        changed: changed.slice(0, 20),
        match,
      });
      console.log(`${table}: count ${s.count}/${d.count} maxId ${s.maxId}/${d.maxId} fp=${srcFp.size} match=${match}`);
    }
  } finally {
    await src.end();
    await dst.end();
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\nreport: ${reportPath} allMatch=${report.allMatch}`);
  return report.allMatch ? 0 : 1;
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) {
  main().then((rc) => process.exit(rc)).catch((e) => { console.error(e); process.exit(1); });
}
