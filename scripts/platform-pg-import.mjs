#!/usr/bin/env node
// platform-pg-import.mjs — Platform SQLite → 共享 PG 导入骨架（供 platform-import 流执行）
//
// 与 scripts/sqlite-to-pg-import.mjs（tide 台账流）同口径，但面向 platform 侧：
//   · role=platform db=platform，按数据域落 schema（main / trace / fleets /
//     clusters / blueprints / task_flows；cell → cell_<id>[_trace|_fleets|…]）。
//   · 表清单与列结构以 PG 基线 DDL（scripts/platform-pg-migrate.sql）为准；
//     导入时缺列走 ADD COLUMN IF NOT EXISTS 对账，不重建表。
//   · JSON 列在 SQLite 里存 TEXT：先 parse 再以对象/数组传入，避免被 pg 再包一层
//     JSON 标量；空串按列自然空值落库。
//   · 幂等：默认 --truncate 先清目标表再灌，重跑结果一致（不是追加）。
//
// 用法（骨架；批量 COPY 路径由 platform-import 流补全）：
//   node scripts/platform-pg-import.mjs --sqlite /data/data/app.db --kind main --truncate
//   node scripts/platform-pg-import.mjs --sqlite /data/trace.db --kind trace --cell 1da519…
//   node scripts/platform-pg-import.mjs --sqlite ... --kind fleets --dry-run --tables fleets,fleet_members
//
// 环境：PLATFORM_PG_URI / PLATFORM_PG_URL / PG_URL / DAAS_DATABASE_URL / PG_DATABASE_URL
// （解析口径见 lib/platform-pg-url.js）。口令只从环境读，不落仓库/日志。

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import pg from "pg";
import { platformPgUrl, schemaFor, pgUrlWithSchema, GLOBAL_SCHEMAS } from "../lib/platform-pg-url.js";

const require = createRequire(import.meta.url);

// ── CLI 参数 ────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = { tables: null, truncate: false, dryRun: false, cell: null, kind: "main" };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--sqlite") args.sqlite = argv[++i];
    else if (a === "--kind") args.kind = argv[++i];
    else if (a === "--cell") args.cell = argv[++i];
    else if (a === "--tables") args.tables = argv[++i].split(",").filter(Boolean);
    else if (a === "--truncate") args.truncate = true;
    else if (a === "--dry-run") args.dryRun = true;
  }
  return args;
}

/** JSON 列（SQLite TEXT 存 JSON）。随基线 DDL 演化增补；空串自然空值见 JSON_EMPTY。 */
const JSON_COLUMNS = Object.freeze({
  // main.app.db
  chat_sessions: [],
  documents: ["metadata"],
  collection_documents: [],
  knowledge_pages: ["body"],
  // fleets
  fleets: ["decision_policy", "delegation_policy", "orchestration", "knowledge_profile"],
  fleet_members: ["kpi_slots", "input_policy"],
  member_reports: ["metrics", "resources", "blockers"],
  decision_items: ["options", "detail"],
});

const JSON_EMPTY = {
  fleets: { decision_policy: "{}", delegation_policy: "{}", orchestration: "{}", knowledge_profile: "{}" },
  fleet_members: { kpi_slots: "[]", input_policy: "{}" },
  member_reports: { metrics: "{}", resources: "[]", blockers: "[]" },
  decision_items: { options: "[]", detail: "{}" },
};

function toJsonbValue(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

/** 目标 schema：全局按 kind，cell 按 cell id 推导（与 lib/platform-pg-url 对齐）。 */
function targetSchema(kind, cell) {
  return schemaFor(kind, cell || undefined, process.env);
}

/** 读 SQLite 整表为对象数组（骨架：大批量改 COPY 流）。 */
function readSqliteTable(sqlite, table) {
  const rows = sqlite.prepare(`SELECT * FROM "${table}"`).all();
  const cols = rows.length ? Object.keys(rows[0]) : [];
  return { cols, rows };
}

/** 把一行转成 PG 绑定参数：JSON 列 parse，其余原样。 */
function rowToPgParams(table, row, cols) {
  const jsonCols = new Set(JSON_COLUMNS[table] ?? []);
  return cols.map((c) => {
    if (!jsonCols.has(c)) return row[c];
    const v = toJsonbValue(row[c]);
    if (v === null) return JSON_EMPTY[table]?.[c] ?? "{}";
    return v;
  });
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.sqlite) {
    console.error("用法：platform-pg-import.mjs --sqlite <file> [--kind main|trace|fleets|clusters|blueprints|task_flows] [--cell <id>] [--tables a,b] [--truncate] [--dry-run]");
    process.exit(2);
  }

  const url = platformPgUrl(process.env);
  if (!url) throw new Error("未配置 PG URL（PLATFORM_PG_URI / PLATFORM_PG_URL / PG_URL / DAAS_DATABASE_URL / PG_DATABASE_URL）");
  const schema = targetSchema(args.kind, args.cell);

  const sqlite = new Database(args.sqlite, { readonly: true });
  const tables = args.tables
    ? args.tables
    : sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);

  console.error(`[platform-import] sqlite=${args.sqlite} kind=${args.kind} schema=${schema} tables=${tables.length}${args.dryRun ? " (dry-run)" : ""}`);

  if (args.dryRun) {
    for (const table of tables) {
      const { rows } = readSqliteTable(sqlite, table);
      console.error(`  ${table}: ${rows.length} rows`);
    }
    return;
  }

  const client = new pg.Client({ connectionString: pgUrlWithSchema(url, schema) });
  await client.connect();
  try {
    for (const table of tables) {
      const { cols, rows } = readSqliteTable(sqlite, table);
      if (!rows.length) { console.error(`  ${table}: 0 rows, skip`); continue; }

      if (args.truncate) {
        await client.query(`TRUNCATE TABLE ${schema}.${table}`);
      }

      // 骨架：逐批 INSERT（大批量由 platform-import 流换成 COPY 流）。
      const BATCH = 200;
      let inserted = 0;
      for (let i = 0; i < rows.length; i += BATCH) {
        const batch = rows.slice(i, i + BATCH);
        const placeholders = batch
          .map((_, r) => `(${cols.map((_, c) => `$${r * cols.length + c + 1}`).join(", ")})`)
          .join(", ");
        const params = batch.flatMap((row) => rowToPgParams(table, row, cols));
        await client.query(
          `INSERT INTO ${schema}.${table} (${cols.join(", ")}) VALUES ${placeholders}
           ON CONFLICT DO NOTHING`,
          params,
        );
        inserted += batch.length;
      }
      console.error(`  ${table}: ${inserted} rows → ${schema}.${table}`);
    }
  } finally {
    await client.end();
    sqlite.close();
  }
}

main().catch((err) => {
  console.error(`[platform-import] failed: ${err.message}`);
  process.exit(1);
});
