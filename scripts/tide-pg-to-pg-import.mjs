#!/usr/bin/env node
// Tide 台账：本地 PG（权威源）→ 共享 PG（tide/tide/public）一致性导入。
//
// 背景（2026-12-22）：本地 PG 127.0.0.1:5432 的 tide 库仍是权威台账（facet
// 本地进程与 pump 仍在写）；共享 PG tide 库是空壳（role=tide, db=tide,
// schema=public）。本脚本把本地 PG 的全量表一致性快照搬到共享 PG。
//
// 设计要点（对照 scripts/tide-pg-migrate.sql 与 scripts/sqlite-to-pg-import.mjs）：
//   · 快照：源连接开 `REPEATABLE READ` 事务，整轮导入期间看到的是同一快照；
//     导入前后记录各表 count / max(id) / 最大时间戳，供对拍与回归判断。
//   · 幂等：默认对目标表 TRUNCATE ... RESTART IDENTITY CASCADE 后重灌，
//     重跑结果一致（不是追加）。`--no-truncate` 仅用于追增量场景（需自行保证无冲突）。
//   · JSONB：源侧已是 PG jsonb（node-pg 解析成对象/数组/标量）。入目标前统一
//     JSON.stringify（node-pg 把 JS 数组序列化成 PG 数组语法，jsonb 不认——
//     详见 sqlite-to-pg-import.mjs 注释）；空串/null 落 NULL。
//   · BIGINT：源侧即 PG，int8 以字符串返回，原样入 bigint 列即可。
//   · 外键拓扑序（与 migrate.sql FK 一一对应）：父表先灌；本地 PG 已强制 FK，
//     不存在 SQLite 时代的孤儿行，不再做反连接过滤。
//   · 序列：显式 id 灌入后 setval 到 max(id)+1，避免下一条新写撞主键。
//
// 用法：
//   node scripts/tide-pg-to-pg-import.mjs \
//     --src-host 127.0.0.1 --src-port 5432 --src-user chengsishi --src-db tide \
//     --target-uri "$TIDE_PG_URI" [--report /tmp/tide-import-report.json]
//
// 环境变量回退：SRC_PG_HOST / SRC_PG_PORT / SRC_PG_USER / SRC_PG_DATABASE；
// 目标可用 TIDE_PG_URI（或 TIDE_PG_HOST/PORT/DATABASE/USER/PASSWORD）。
// 密码只从环境/URI 读取，不写进仓库、日志或报告。

import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const pg = require("pg");

// FK 依赖顺序：wave_ledger → task_ledger → {task_claims, task_events}；
// wave_ledger → {wave_claims, wave_clusters, wave_escalations, wave_reviews}。
// 其余表无外键，追加在末尾。
const FK_ORDER = [
  "wave_ledger",
  "task_ledger",
  "task_claims",
  "task_events",
  "wave_claims",
  "wave_clusters",
  "wave_escalations",
  "wave_reviews",
];

// 记录快照时点用的时间戳候选列（存在才取 max）。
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
  const host = argOf(argv, "src-host") || process.env.SRC_PG_HOST || "127.0.0.1";
  const port = Number(argOf(argv, "src-port") || process.env.SRC_PG_PORT || 5432);
  const user = argOf(argv, "src-user") || process.env.SRC_PG_USER || process.env.USER || "chengsishi";
  const database = argOf(argv, "src-db") || process.env.SRC_PG_DATABASE || "tide";
  const password = process.env.SRC_PG_PASSWORD || "";
  return { host, port, user, database, password };
}

function targetConfig(argv) {
  const uri = argOf(argv, "target-uri") || process.env.TIDE_PG_URI || "";
  if (uri) return { connectionString: uri };
  const host = process.env.TIDE_PG_HOST || "127.0.0.1";
  const port = Number(process.env.TIDE_PG_PORT || 15432);
  const user = process.env.TIDE_PG_USER || "tide";
  const database = process.env.TIDE_PG_DATABASE || "tide";
  const password = process.env.TIDE_PG_PASSWORD || "";
  return { host, port, user, database, password };
}

/** 表的列元信息：column_name → data_type。 */
async function columnTypes(client) {
  const r = await client.query(
    "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema='public'",
  );
  const m = new Map();
  for (const row of r.rows) m.set(`${row.table_name}.${row.column_name}`, row.data_type);
  return m;
}

async function listTables(client) {
  const r = await client.query(
    "SELECT relname FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace ORDER BY 1",
  );
  return r.rows.map((x) => x.relname);
}

/** 入参来自源 PG 一行（对象）；按目标列类型转换出插值。 */
function rowValues(table, columns, obj, types) {
  return columns.map((col) => {
    const raw = obj[col];
    if (raw === null || raw === undefined) return null;
    const type = types.get(`${table}.${col}`) || "";
    if (type === "jsonb") {
      if (typeof raw === "string") {
        const s = raw.trim();
        return s ? raw : null; // 空串不是合法 JSON
      }
      return JSON.stringify(raw);
    }
    if (raw === "") return null;
    return raw;
  });
}

async function snapshotTable(src, table, columns, _types) {
  const colList = columns.map((c) => `"${c}"`).join(",");
  const rows = (await src.query(`SELECT ${colList} FROM "${table}"`)).rows;
  const tsCol = TS_COLUMNS.find((c) => columns.includes(c));
  let maxTs = null;
  if (tsCol) {
    let m = null;
    for (const r of rows) {
      const v = r[tsCol];
      if (v !== null && v !== undefined && (m === null || Number(v) > Number(m))) m = v;
    }
    maxTs = m;
  }
  let maxId = null;
  if (columns.includes("id")) {
    const r = await src.query(`SELECT MAX(id) AS m FROM "${table}"`);
    maxId = r.rows[0].m;
  }
  return { rows, count: rows.length, maxId, maxTs, tsCol };
}

/** 断连兜底监听：pg Client 断连会异步 emit 'error'，不挂监听器会直接 crash。 */
function attachError(client) {
  client.on("error", (e) => { if (isTransient(e)) console.warn(`  ⚠ 目标连接瞬态错误: ${e.message}`); });
  return client;
}

/** 断连判定：port-forward 偶发 reset / 后端被终止 / 隧道掉线重连窗口。 */
function isTransient(e) {
  const msg = String(e?.message || e);
  return /terminated unexpectedly|Connection reset|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|lost connection|connect ECONN/i.test(msg);
}

async function insertBatch(dst, colList, table, chunk, columns, types) {
  const params = [];
  const tuples = chunk.map((r) => {
    const vals = rowValues(table, columns, r, types);
    const holders = vals.map((v) => { params.push(v); return `$${params.length}`; });
    return `(${holders.join(",")})`;
  });
  await dst.query(`INSERT INTO "${table}" (${colList}) VALUES ${tuples.join(",")}`, params);
}

async function importTable({ src, dst, table, columns, types, truncate }) {
  const snap = await snapshotTable(src, table, columns, types);
  if (truncate) {
    await dst.current.query(`TRUNCATE TABLE "${table}" RESTART IDENTITY CASCADE`);
  }
  if (snap.rows.length === 0) return { table, source: snap.count, target: 0, maxId: snap.maxId, maxTs: snap.maxTs, tsCol: snap.tsCol };

  const colList = columns.map((c) => `"${c}"`).join(",");
  // 小批量：15432 是 kubectl port-forward，长续传大批次偶发 reset；批次越小
  // 单语句生命周期越短，断连重放代价越低。
  const batchSize = Number(process.env.TIDE_IMPORT_BATCH ?? 500);
  let inserted = 0;
  for (let start = 0; start < snap.rows.length; start += batchSize) {
    const chunk = snap.rows.slice(start, start + batchSize);
    let attempt = 0;
    for (;;) {
      try {
        await insertBatch(dst.current, colList, table, chunk, columns, types);
        break;
      } catch (e) {
        attempt += 1;
        if (!isTransient(e) || attempt > 6) throw e;
        console.warn(`  ⚠ ${table} 批次 ${start} 断连（第 ${attempt}/6 次重试）: ${e.message}`);
        // 重连目标侧再重放该批（整批幂等：失败前未提交，重放不产生重复行）。
        await dst.current.end().catch(() => {});
        dst.current = attachError(new pg.Client(dst.config));
        await dst.current.connect();
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
    inserted += chunk.length;
  }
  // BIGSERIAL 序列对齐：id 是显式灌入的，序列还停在 1 —— 不修则下一条 INSERT 撞 PK。
  if (columns.includes("id")) {
    await dst.current.query(
      `SELECT setval(pg_get_serial_sequence($1,'id'), COALESCE((SELECT MAX(id) FROM "${table}"), 1), true)`,
      [table],
    );
  }
  return { table, source: snap.count, target: inserted, maxId: snap.maxId, maxTs: snap.maxTs, tsCol: snap.tsCol };
}

async function main(argv = process.argv.slice(2)) {
  const truncate = !argv.includes("--no-truncate");
  const reportPath = argOf(argv, "report") || "/tmp/tide-pg-to-pg-import-report.json";

  const dstConfig = targetConfig(argv);
  const srcClient = new pg.Client(srcConfig(argv));
  const dstRef = { current: attachError(new pg.Client(dstConfig)), config: dstConfig };
  await srcClient.connect();
  await dstRef.current.connect();

  const started = Date.now();
  let snapshotNow = null;
  const results = [];
  try {
    // 源侧一致性快照：整轮导入在同一 REPEATABLE READ 事务内读数。
    await srcClient.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    snapshotNow = (await srcClient.query("SELECT now() AS t")).rows[0].t;

    const allTables = await listTables(srcClient);
    const ordered = [
      ...FK_ORDER.filter((t) => allTables.includes(t)),
      ...allTables.filter((t) => !FK_ORDER.includes(t)),
    ];
    const srcTypes = await columnTypes(srcClient);
    const dstTypes = await columnTypes(dstRef.current);

    for (const table of ordered) {
      const cols = [...srcTypes.keys()]
        .filter((k) => k.startsWith(`${table}.`))
        .map((k) => k.slice(table.length + 1));
      // 目标缺列时显式报错（不能静默丢列）；两边列名以源侧为准。
      for (const c of cols) {
        if (!dstTypes.has(`${table}.${c}`)) {
          throw new Error(`target tide 库缺列: ${table}.${c}（先跑 scripts/tide-pg-migrate.sql）`);
        }
      }
      const res = await importTable({ src: srcClient, dst: dstRef, table, columns: cols, types: dstTypes, truncate });
      results.push(res);
      console.log(`${table}: ${res.source} -> ${res.target} row(s) max(id)=${res.maxId ?? "-"}`);
    }
    await srcClient.query("COMMIT");
  } catch (e) {
    await srcClient.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await srcClient.end();
    await dstRef.current.end();
  }

  const report = {
    snapshotNow: String(snapshotNow),
    elapsedMs: Date.now() - started,
    truncate,
    tables: results,
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\nreport: ${reportPath}`);
  return 0;
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) {
  main().then((rc) => process.exit(rc)).catch((e) => { console.error(e); process.exit(1); });
}
